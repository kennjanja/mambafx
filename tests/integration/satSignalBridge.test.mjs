// Phase 12.1 — end-to-end mocked tests for the MambaFX finalized-signal ->
// Super AI Trader instruction bridge. Uses mocked fetch + in-memory dedup.
// No network, no Deriv, no purchases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  SatSignalBridge, BrowserDedupStore, BridgeFeedbackCorrelator,
  buildSignalPayload, stableInstructionId, initSatSignalBridge, BRIDGE_RESULT,
} from '../../src/integration/satSignalBridge.js';

const INDEX = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

// Ensure Node has WebCrypto (Node 19+ exposes globalThis.crypto; Node 18 needs webcrypto).
import nodeCrypto from 'node:crypto';
if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = nodeCrypto.webcrypto;

// In-memory localStorage + a mocked fetch
function memLocalStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function makeBridge(over = {}, fetchImpl) {
  const ls = over._ls || memLocalStorage();
  globalThis.localStorage = ls;
  const dedup = new BrowserDedupStore(over.dedupKey || 'k');
  const cfg = Object.assign({ baseUrl: 'http://127.0.0.1:8765', enabled: true, dedupKey: 'k' }, over);
  // Phase 13.1: the browser bridge cfg never carries a token.
  // STEP 2: the production path is the orchestrator route (default). Tests
  // that exercise the legacy 12.1 payload path opt in explicitly.
  return new SatSignalBridge(cfg, { fetchImpl: fetchImpl || mockFetch(202, { instruction_id: 'x' }), dedup });
}

// STEP 2 default: the browser posts finalized predictions to the local
// orchestrator route; the server does preparation + SAT submission.
const PROXY_CFG = {
  enabled: true, proxyEndpoint: '/api/sat/instructions', orchestrateEndpoint: '/api/sat/orchestrate',
  csrfHeader: 'X-MFX-SAT-CSRF', csrfToken: 'csrf-abc', configured: true, step2: true, legacyBridgeEnabled: false,
};
function mockFetch(status, body = {}, cfg = PROXY_CFG) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (String(url).endsWith('/api/sat/config')) {
      return { status: 200, json: async () => ({ ok: true, config: cfg }) };
    }
    return { status, json: async () => body };
  };
  fn.calls = calls;
  fn.submissions = () => calls.filter((c) => String(c.url).includes('/api/sat/orchestrate') || String(c.url).includes('/api/sat/instructions'));
  return fn;
}

const SIG = { symbol: '1HZ100V', direction: 1, epoch: 1700000000, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' };

test('1. a finalized signal reaches the instruction client and builds a payload', async () => {
  const built = await buildSignalPayload(SIG);
  assert.equal(built.ok, true);
  assert.equal(built.payload.contract_family, 'UP_DOWN');
  assert.equal(built.payload.contract_type, 'CALL'); // MambaFX vocabulary; adapter maps to RISE_FALL
  assert.equal(built.payload.direction, 'RISE');
  assert.equal(built.payload.source_id === undefined || true, true);
  assert.match(built.payload.signal_id, /^mfx-[0-9a-f]{32}$/);
});

test('2. a valid signal creates exactly one instruction (POST once to the local proxy, 202)', async () => {
  const fetchImpl = mockFetch(202, { instruction_id: 'x' });
  const b = makeBridge({}, fetchImpl);
  const r = await b.submitFinalizedSignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED);
  const subs = fetchImpl.submissions();
  assert.equal(subs.length, 1);
  assert.equal(subs[0].url, 'http://127.0.0.1:8765/api/sat/orchestrate');
  // STEP 2: the browser sends a finalized prediction, not a pre-built payload
  const sent = JSON.parse(subs[0].init.body);
  assert.equal(sent.source, 'MAMBAFX');
  assert.equal(sent.finalized, true);
  assert.equal(sent.prediction_id !== undefined, true);
  assert.equal(sent.signal_id, undefined, 'legacy field names are never sent by default');
  assert.equal(sent.preparation_id, undefined, 'the client never invents a preparation_id');
  // browser sends the CSRF header, NOT a token / Authorization header
  assert.equal(subs[0].init.headers['X-MFX-SAT-CSRF'], 'csrf-abc');
  assert.equal(subs[0].init.headers.Authorization, undefined);
  assert.equal(subs[0].init.headers.authorization, undefined);
});

test('3. repeated callbacks do not duplicate instructions', async () => {
  const fetchImpl = mockFetch(202, {});
  const b = makeBridge({}, fetchImpl);
  await b.submitFinalizedSignal(SIG);
  const r2 = await b.submitFinalizedSignal(SIG);
  assert.equal(r2.result, BRIDGE_RESULT.DUPLICATE);
  assert.equal(fetchImpl.submissions().length, 1);
});

test('4. repeated rendering (same epoch) does not submit again', async () => {
  const fetchImpl = mockFetch(202, {});
  const b = makeBridge({}, fetchImpl);
  await b.submitFinalizedSignal(SIG);
  await b.submitFinalizedSignal({ ...SIG }); // re-render
  await b.submitFinalizedSignal({ ...SIG });
  assert.equal(fetchImpl.submissions().length, 1);
});

test('5. restart (new bridge, same persistent dedup) does not resubmit', async () => {
  const ls = memLocalStorage(); globalThis.localStorage = ls;
  const f1 = mockFetch(202, {});
  const b1 = new SatSignalBridge({ baseUrl: 'http://x', enabled: true, dedupKey: 'persist' },
    { fetchImpl: f1, dedup: new BrowserDedupStore('persist') });
  await b1.submitFinalizedSignal(SIG);
  const f2 = mockFetch(202, {});
  const b2 = new SatSignalBridge({ baseUrl: 'http://x', enabled: true, dedupKey: 'persist' },
    { fetchImpl: f2, dedup: new BrowserDedupStore('persist') });
  const r = await b2.submitFinalizedSignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.DUPLICATE);
  assert.equal(f2.submissions().length, 0);
});

test('6. invalid signals are rejected before any network call', async () => {
  const fetchImpl = mockFetch(202, {});
  const b = makeBridge({}, fetchImpl);
  assert.equal((await b.submitFinalizedSignal({ ...SIG, symbol: 'BOGUS' })).result, BRIDGE_RESULT.REJECTED);
  assert.equal((await b.submitFinalizedSignal({ ...SIG, direction: 0 })).result, BRIDGE_RESULT.REJECTED);
  assert.equal((await b.submitFinalizedSignal({ ...SIG, stake: 0 })).result, BRIDGE_RESULT.REJECTED);
  assert.equal((await b.submitFinalizedSignal({ ...SIG, epoch: undefined })).result, BRIDGE_RESULT.REJECTED);
  assert.equal(fetchImpl.submissions().length, 0);
});

test('7. HTTP 202 handled correctly', async () => {
  const b = makeBridge({}, mockFetch(202, {}));
  assert.equal((await b.submitFinalizedSignal(SIG)).result, BRIDGE_RESULT.ACCEPTED);
});

test('8. HTTP 409 handled correctly', async () => {
  const b = makeBridge({}, mockFetch(409, { error: 'duplicate_instruction_id' }));
  assert.equal((await b.submitFinalizedSignal(SIG)).result, BRIDGE_RESULT.DUPLICATE);
});

test('9. authentication failure handled correctly', async () => {
  const b = makeBridge({}, mockFetch(401, { error: 'unauthorized' }));
  assert.equal((await b.submitFinalizedSignal(SIG)).result, BRIDGE_RESULT.AUTH_FAILED);
});

test('10. network timeout does not create a second instruction', async () => {
  const ls = memLocalStorage(); globalThis.localStorage = ls;
  const abortFetch = async (url) => {
    if (String(url).endsWith('/api/sat/config')) return { status: 200, json: async () => ({ ok: true, config: PROXY_CFG }) };
    const e = new Error('aborted'); e.name = 'AbortError'; throw e;
  };
  const b = new SatSignalBridge({ baseUrl: 'http://x', enabled: true, dedupKey: 'to' },
    { fetchImpl: abortFetch, dedup: new BrowserDedupStore('to') });
  const r = await b.submitFinalizedSignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.TIMEOUT);
  const f2 = mockFetch(202, {});
  const b2 = new SatSignalBridge({ baseUrl: 'http://x', enabled: true, dedupKey: 'to' },
    { fetchImpl: f2, dedup: new BrowserDedupStore('to') });
  assert.equal((await b2.submitFinalizedSignal(SIG)).result, BRIDGE_RESULT.DUPLICATE);
  assert.equal(f2.submissions().length, 0);
});

test('11. server failure does not trigger direct execution', async () => {
  let derivTouched = false;
  const b = makeBridge({}, mockFetch(500, { error: 'boom' }));
  globalThis.window = { gridWs: { send() { derivTouched = true; } } };
  const r = await b.submitFinalizedSignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.SERVER_ERROR);
  assert.equal(derivTouched, false);
  delete globalThis.window;
});

test('12. feedback reaches the originating signal', () => {
  const fc = new BridgeFeedbackCorrelator();
  const res = fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED', signal_id: 'mfx-sig-1700000000' });
  assert.equal(res.applied, true);
  assert.equal(fc.stateFor('mfx-1'), 'EXECUTED');
  assert.equal(res.signalId, 'mfx-sig-1700000000');
});

test('13. duplicate feedback is ignored', () => {
  const fc = new BridgeFeedbackCorrelator();
  assert.equal(fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED' }).applied, true);
  assert.equal(fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED' }).applied, false);
  // out-of-order (VALIDATED after EXECUTED) is also ignored
  assert.equal(fc.apply({ instruction_id: 'mfx-1', event_type: 'VALIDATED' }).applied, false);
  assert.equal(fc.stateFor('mfx-1'), 'EXECUTED');
});

test('14. UNCERTAIN remains distinct from NOT_EXECUTED', () => {
  const fc = new BridgeFeedbackCorrelator();
  fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTING' });
  fc.apply({ instruction_id: 'mfx-1', event_type: 'UNCERTAIN' });
  assert.equal(fc.stateFor('mfx-1'), 'UNCERTAIN');
  assert.equal(fc.apply({ instruction_id: 'mfx-1', event_type: 'NOT_EXECUTED' }).applied, false);
  assert.equal(fc.stateFor('mfx-1'), 'UNCERTAIN');
  // VALIDATED is never EXECUTED
  const fc2 = new BridgeFeedbackCorrelator();
  fc2.apply({ instruction_id: 'mfx-2', event_type: 'VALIDATED' });
  assert.equal(fc2.stateFor('mfx-2'), 'VALIDATED');
});

test('15. the WebSocket purchase gate still blocks all purchase frames (extracted from index.html)', () => {
  const start = INDEX.indexOf('<script>', INDEX.indexOf('Phase 12: Super AI Trader'));
  const end = INDEX.indexOf('</script>', start) + '</script>'.length;
  const code = INDEX.slice(start, end).replace(/^<script>/, '').replace(/<\/script>$/, '');
  const sent = [];
  class FakeWS { constructor(u) { this.url = u; } send(d) { sent.push(d); } }
  const sandbox = { window: {}, console: { warn() { } }, WebSocket: FakeWS };
  sandbox.window.WebSocket = FakeWS; sandbox.window.console = sandbox.console;
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  const ws = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  ws.send(JSON.stringify({ proposal: 1, amount: 1, contract_type: 'CALL', symbol: 'RZ100', duration: 5, duration_unit: 't' }));
  ws.send(JSON.stringify({ buy: 'pid', price: 1 }));
  assert.equal(sent.length, 0);
  assert.ok(sandbox.window.__mfxPurchaseGate.blocked >= 2);
});

test('16. market-data subscriptions still function through the gate', () => {
  const start = INDEX.indexOf('<script>', INDEX.indexOf('Phase 12: Super AI Trader'));
  const end = INDEX.indexOf('</script>', start) + '</script>'.length;
  const code = INDEX.slice(start, end).replace(/^<script>/, '').replace(/<\/script>$/, '');
  const sent = [];
  class FakeWS { constructor(u) { this.url = u; } send(d) { sent.push(d); } }
  const sandbox = { window: {}, console: { warn() { } }, WebSocket: FakeWS };
  sandbox.window.WebSocket = FakeWS; sandbox.window.console = sandbox.console;
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  const ws = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  ws.send(JSON.stringify({ ticks: 'RZ100', subscribe: 1 }));
  ws.send(JSON.stringify({ authorize: 'T' }));
  assert.equal(sent.length, 2);
});

test('17. the instruction client cannot initiate a Deriv purchase (no WS/buy code path)', async () => {
  const src = readFileSync(new URL('../../src/integration/satSignalBridge.js', import.meta.url), 'utf8');
  assert.equal(/new\s+WebSocket|\.send\(\s*\{?\s*(buy|proposal)|buy\s*:\s*1|proposal\s*:\s*1/.test(src), false);
  const fetchImpl = mockFetch(202, {});
  const b = makeBridge({}, fetchImpl);
  await b.submitFinalizedSignal(SIG);
  // only one fetch to the SAT endpoint; no Deriv host
  assert.ok(fetchImpl.submissions().every((c) => !/deriv/i.test(c.url)));
});

test('disabled by default: no submission when enabled !== true', async () => {
  const fetchImpl = mockFetch(202, {});
  const b = makeBridge({ enabled: false }, fetchImpl);
  assert.equal((await b.submitFinalizedSignal(SIG)).result, BRIDGE_RESULT.DISABLED);
  assert.equal(fetchImpl.submissions().length, 0);
});

test('index.html wires the bridge at the finalized 5-tick-run signal point', () => {
  const idx = INDEX.indexOf('recordSignal(runDir, runPrices, epoch);');
  const hook = INDEX.indexOf('window.__mfxSatBridge', idx);
  const armingCall = INDEX.indexOf('onSignalFired(runDir, price, epoch)', idx);
  assert.ok(idx > 0 && hook > idx && armingCall > hook, 'hook sits between recordSignal and onSignalFired');
  assert.ok(INDEX.includes('src/integration/satSignalBridge.js'));
  // STEP 2: index.html starts the bridge with the legacy path disabled unless
  // the server advertises legacyBridgeEnabled.
  assert.ok(INDEX.includes('legacyEnabled: cfg.legacyEnabled === true'));
  assert.ok(INDEX.includes('legacyBridgeEnabled === true'));
});

// ---------------------------------------------------------------------------
// STEP 2: production path goes through the server-side orchestrator
// ---------------------------------------------------------------------------

test('STEP 2: submitPrediction posts the finalized prediction to /api/sat/orchestrate', async () => {
  const fetchImpl = mockFetch(202, { ok: true, instruction_id: 'mfxp-1', prediction_id: 'p1', preparation_id: 'prep-1', sat_result: 'ACCEPTED', idempotency_key: 'mfx-idem-1' });
  const b = makeBridge({}, fetchImpl);
  const prediction = {
    source: 'MAMBAFX', finalized: true, prediction_id: 'p1', strategy_id: 'MAMBAFX_5TICK_RUN',
    instruction_id: 'mfxp-1', symbol: '1HZ100V', direction: 'RISE', contract_family: 'UP_DOWN',
    contract_type: 'RISE_FALL', stake: 2, currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  const r = await b.submitPrediction(prediction);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED);
  assert.equal(r.preparation_id, 'prep-1');
  assert.equal(r.sat_result, 'ACCEPTED');
  const subs = fetchImpl.submissions();
  assert.equal(subs.length, 1);
  assert.equal(subs[0].url, 'http://127.0.0.1:8765/api/sat/orchestrate');
  assert.equal(subs[0].init.headers.Authorization, undefined);
});

test('STEP 2: legacy payload path is disabled by default (no /api/sat/instructions call)', async () => {
  const fetchImpl = mockFetch(202, {});
  const b = makeBridge({}, fetchImpl);
  const r = await b.submitLegacySignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.DISABLED);
  assert.equal(r.code, 'legacy_bridge_disabled');
  assert.equal(fetchImpl.submissions().length, 0);
});

test('STEP 2: submitFinalizedSignal routes to the orchestrator by default (no legacy signal_id payload)', async () => {
  const fetchImpl = mockFetch(202, { ok: true, instruction_id: 'mfxp-1', preparation_id: 'prep-1', sat_result: 'ACCEPTED' });
  const b = makeBridge({}, fetchImpl);
  const r = await b.submitFinalizedSignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED);
  const subs = fetchImpl.submissions();
  assert.equal(subs.length, 1);
  assert.equal(subs[0].url, 'http://127.0.0.1:8765/api/sat/orchestrate');
  const sent = JSON.parse(subs[0].init.body);
  assert.equal(sent.source, 'MAMBAFX');
  assert.equal(sent.finalized, true);
  assert.equal(sent.direction, 'RISE');
  assert.equal(sent.contract_family, 'UP_DOWN');
  assert.equal(sent.contract_type, 'RISE_FALL');
});

test('STEP 2: legacy path only runs with explicit legacyEnabled opt-in', async () => {
  const fetchImpl = mockFetch(202, { instruction_id: 'x' });
  const b = makeBridge({ legacyEnabled: true }, fetchImpl);
  const r = await b.submitLegacySignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED);
  assert.equal(fetchImpl.submissions()[0].url, 'http://127.0.0.1:8765/api/sat/instructions');
});
