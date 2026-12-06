import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandleTradeEngine } from '../../src/trading/candleTradeEngine.js';

const config = { stake: '1.00', duration: '1', unit: 'm', market: 'R_10',
  account: { accountId: 'VRTC1', currency: 'USD', isVirtual: true, generation: 1 } };
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
function harness(initial = []) {
  const rows = new Map(initial.map(s => [s.accountId, structuredClone(s)]));
  const calls = [], values = { market: 'R_10', result: { status: 'open' } };
  let held = false;
  const store = {
    async list() { return [...rows.values()].map(s => structuredClone(s)); },
    async save(s) { rows.set(s.accountId, structuredClone(s)); },
  };
  const ownership = {
    async acquire() { if (held) throw new Error('Already owned'); held = true; },
    async release(drain) { await drain(); held = false; },
  };
  const broker = {
    async authorize() { return { accountId: 'VRTC1', currency: 'USD', isVirtual: true, generation: 1 }; },
    async propose(arg) { calls.push(['proposal', arg]); return { id: 'proposal', price: 1 }; },
    async serverTime() { return 1000; },
    async buy() { calls.push(['buy']); return { contractId: String(100 + calls.filter(x => x[0] === 'buy').length), transactionId: '42' }; },
    async contract(order) { calls.push(['contract', order.contractId]); return values.result; },
    async recover(order, id) { if (!id) throw new Error('uncertain'); return { contractId: id, transactionId: '42' }; },
  };
  const make = () => createCandleTradeEngine({ broker, store, ownership, market: () => values.market });
  return { broker, store, ownership, make, calls, rows, values };
}

test('auto trades one flat-stake order at a time and repeats only after confirmed settlement', async () => {
  const h = harness(), engine = h.make();
  await engine.start(1, config);
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
  await engine.pulse();
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
  h.values.result = { status: 'lost', profit: -1 };
  h.values.market = 'R_25';
  await engine.pulse();
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 2);
  const proposals = h.calls.filter(c => c[0] === 'proposal').map(c => c[1]);
  assert.deepEqual(proposals.map(p => [p.symbol, p.dir, p.stake, p.duration, p.unit]),
    [['R_10', 1, 1, 1, 'm'], ['R_25', 1, 1, 1, 'm']]);
  await assert.rejects(engine.manual(-1, config), /Stop automatic/);
  engine.stop();
  h.values.result = { status: 'won', profit: 0.8 };
  await engine.pulse();
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 2);
});

test('stop while a proposal is outstanding prevents its purchase', async () => {
  const h = harness(), gate = deferred();
  h.broker.propose = async () => gate.promise;
  const engine = h.make(), start = engine.start(-1, config);
  await new Promise(resolve => setImmediate(resolve));
  engine.stop();
  gate.resolve({ id: 'p', price: 1 });
  await assert.rejects(start, /cancelled/);
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 0);
});

test('market changes before purchase cancel rather than buying the old market', async () => {
  const h = harness(), gate = deferred();
  h.broker.propose = async () => gate.promise;
  const engine = h.make(), order = engine.manual(1, config);
  await new Promise(resolve => setImmediate(resolve));
  h.values.market = 'R_25';
  gate.resolve({ id: 'p', price: 1 });
  await assert.rejects(order, /cancelled/);
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 0);
});

test('an uncertain buy is persisted and never retried, including after reload', async () => {
  const h = harness();
  h.broker.buy = async () => { h.calls.push(['buy']); throw new Error('connection interrupted'); };
  const engine = h.make();
  await assert.rejects(engine.start(1, config), /uncertain/);
  assert.equal(h.rows.get('VRTC1').phase, 'unknown');
  await engine.pulse();
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
  const reload = harness([...h.rows.values()]), restored = reload.make();
  await restored.restore();
  await assert.rejects(restored.manual(-1, config), /uncertain/);
  assert.equal(reload.calls.filter(c => c[0] === 'buy').length, 0);
  reload.values.result = { status: 'lost', profit: -1 };
  await restored.reconcileId('101');
  assert.equal(reload.rows.get('VRTC1').phase, 'settled');
  assert.equal(reload.calls.filter(c => c[0] === 'buy').length, 0);
});

test('open or incomplete settlement stays pending and auto resumes after Deriv confirms the result', async () => {
  const h = harness(), engine = h.make();
  await engine.start(-1, config);
  h.values.result = { status: 'open' };
  await engine.pulse();
  assert.equal(engine.snapshot().running, true);
  assert.equal(engine.snapshot().state.phase, 'open');
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
  h.values.result = { status: 'pending' };
  await engine.pulse();
  assert.equal(engine.snapshot().running, true);
  assert.match(engine.snapshot().message, /Awaiting Deriv settlement confirmation/);
  h.values.result = { status: 'won', profit: 0.8 };
  await engine.pulse();
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 2);
});

test('switching from demo to real or reconnecting cannot silently redirect an auto session', async () => {
  for (const changed of [
    { accountId: 'CR1', currency: 'USD', isVirtual: false, generation: 1 },
    { accountId: 'VRTC1', currency: 'USD', isVirtual: true, generation: 2 },
  ]) {
    const h = harness(), engine = h.make();
    await engine.start(1, config);
    h.values.result = { status: 'won', profit: 0.8 };
    h.broker.authorize = async () => changed;
    await engine.pulse();
    assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
    assert.equal(engine.snapshot().running, false);
    assert.match(engine.snapshot().message, /Account changed/);
  }
});

test('stopping while settlement is being checked prevents the next purchase', async () => {
  const h = harness(), engine = h.make(), gate = deferred();
  await engine.start(1, config);
  h.broker.contract = async () => gate.promise;
  const pulse = engine.pulse();
  engine.stop();
  gate.resolve({ status: 'lost', profit: -1 });
  await pulse;
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
});

test('the buy intent is durable before purchase and an open contract restores stopped', async () => {
  const h = harness(), engine = h.make();
  h.broker.buy = async () => {
    assert.equal(h.rows.get('VRTC1').phase, 'buying');
    return { contractId: '101', transactionId: '42' };
  };
  await engine.start(1, config);
  const reload = harness([...h.rows.values()]), restored = reload.make();
  await restored.restore();
  assert.equal(restored.snapshot().running, false);
  assert.equal(restored.snapshot().state.phase, 'open');
  await restored.pulse();
  assert.equal(reload.calls.filter(c => c[0] === 'buy').length, 0);
});

test('storage failure before purchase and invalid settings do not buy', async () => {
  const h = harness(), engine = h.make();
  await assert.rejects(engine.manual(1, { ...config, stake: '1.001' }), /two decimal/);
  await assert.rejects(engine.manual(1, { ...config, duration: '11', unit: 't' }), /duration/);
  h.store.save = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(engine.manual(1, config), /storage unavailable/);
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 0);
});

test('a definite Deriv rejection stops without leaving an uncertain purchase', async () => {
  const h = harness(), engine = h.make();
  h.broker.buy = async () => { const error = new Error('Rejected'); error.code = 'InvalidContractProposal'; throw error; };
  await assert.rejects(engine.start(1, config), /Deriv rejected/);
  assert.equal(h.rows.get('VRTC1').phase, 'rejected');
  assert.equal(engine.snapshot().state, null);
  assert.equal(engine.snapshot().running, false);
});

test('corrupt persisted records cannot be mistaken for an empty trading history', async () => {
  const h = harness([{ accountId: 'VRTC1', phase: 'unexpected' }]), engine = h.make();
  await assert.rejects(engine.manual(1, config), /invalid/);
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 0);
});

test('a new order waits for a pending ownership release and reacquires the lock', async () => {
  const h = harness(), engine = h.make(), gate = deferred();
  await engine.manual(1, config);
  const release = h.ownership.release;
  h.ownership.release = async drain => { await gate.promise; await release(drain); };
  h.values.result = { status: 'won', profit: 0.8 };
  const settle = engine.pulse();
  await new Promise(resolve => setImmediate(resolve));
  const next = engine.manual(-1, config);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 1);
  gate.resolve();
  await settle;
  await next;
  assert.equal(h.calls.filter(c => c[0] === 'buy').length, 2);
});
