// Phase 12 — Super AI Trader instruction-only client tests (MambaFX side).
// Uses mocked fetch; never touches the network or Deriv.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  buildInstructionPayload,
  stableInstructionId,
  DedupStore,
  SatInstructionClient,
  FeedbackCorrelator,
  SUBMIT_RESULT,
  ENDPOINT_PATH,
} from '../../src/integration/satInstructionClient.mjs';

function signal(over = {}) {
  return {
    finalized: true,
    symbol: '1HZ100V',
    direction: 1,
    epoch: 1700000000,
    stake: '1.00',
    currency: 'USD',
    duration: 5,
    durationUnit: 't',
    signalId: 'SIG-1',
    ...over,
  };
}

function tmpDedup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mfx-sat-'));
  return { file: path.join(dir, 'dedup.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function mockFetch(status, body = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

test('finalized signal produces one instruction payload', () => {
  const built = buildInstructionPayload(signal());
  assert.equal(built.ok, true);
  assert.equal(built.payload.contract_family, 'UP_DOWN');
  assert.equal(built.payload.contract_type, 'RISE_FALL');
  assert.equal(built.payload.direction, 'RISE');
  assert.equal(built.payload.account_mode, 'DEMO');
  assert.equal(built.payload.symbol, '1HZ100V');
});

test('incomplete / non-finalized signal produces no instruction', () => {
  assert.equal(buildInstructionPayload({ ...signal(), finalized: false }).ok, false);
  assert.equal(buildInstructionPayload({ ...signal(), symbol: 'BOGUS' }).ok, false);
  assert.equal(buildInstructionPayload({ ...signal(), direction: 'sideways' }).ok, false);
  assert.equal(buildInstructionPayload({ ...signal(), stake: '0' }).ok, false);
});

test('stable id is deterministic for the same finalized signal', () => {
  assert.equal(stableInstructionId(signal()), stableInstructionId(signal()));
  assert.notEqual(stableInstructionId(signal()), stableInstructionId(signal({ epoch: 1700000001 })));
});

test('duplicate signal produces no second instruction submission', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, { instruction_id: 'x' });
    const c = new SatInstructionClient({ baseUrl: 'http://127.0.0.1:8765', token: 't', enabled: true,
      fetchImpl, dedupFile: t.file });
    const r1 = await c.submit(signal());
    assert.equal(r1.result, SUBMIT_RESULT.ACCEPTED);
    const r2 = await c.submit(signal());
    assert.equal(r2.result, SUBMIT_RESULT.DUPLICATE);
    assert.equal(fetchImpl.calls.length, 1, 'network only hit once');
  } finally { t.cleanup(); }
});

test('restart/recovery does not resubmit the same signal', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, {});
    const c1 = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    await c1.submit(signal());
    // simulate process restart: brand new client, same dedup file
    const fetch2 = mockFetch(202, {});
    const c2 = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl: fetch2, dedupFile: t.file });
    const r = await c2.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.DUPLICATE);
    assert.equal(fetch2.calls.length, 0);
  } finally { t.cleanup(); }
});

test('HTTP 202 is handled correctly', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, { instruction_id: 'x' });
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.ACCEPTED);
    assert.equal(fetchImpl.calls[0].url, 'http://x' + ENDPOINT_PATH);
    assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer t');
  } finally { t.cleanup(); }
});

test('HTTP 409 is handled correctly', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(409, { error: 'duplicate_instruction_id' });
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.DUPLICATE);
  } finally { t.cleanup(); }
});

test('authentication failures are handled safely', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(401, { error: 'unauthorized' });
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 'bad', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.AUTH_FAILED);
  } finally { t.cleanup(); }
});

test('invalid instructions are rejected before any network call', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, {});
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit({ ...signal(), finalized: false });
    assert.equal(r.result, SUBMIT_RESULT.REJECTED);
    assert.equal(fetchImpl.calls.length, 0);
  } finally { t.cleanup(); }
});

test('server 5xx is reported as SERVER_ERROR (no direct execution)', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(500, { error: 'boom' });
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.SERVER_ERROR);
  } finally { t.cleanup(); }
});

test('server timeout does not trigger direct execution and keeps the id', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.TIMEOUT);
    // id remains locked; retrying the same signal does NOT submit again
    const fetch2 = mockFetch(202, {});
    const c2 = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl: fetch2, dedupFile: t.file });
    const r2 = await c2.submit(signal());
    assert.equal(r2.result, SUBMIT_RESULT.DUPLICATE);
    assert.equal(fetch2.calls.length, 0);
  } finally { t.cleanup(); }
});

test('network failure does not trigger direct execution', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = async () => { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; };
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: true, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.NETWORK_ERROR);
  } finally { t.cleanup(); }
});

test('disabled client never submits', async () => {
  const t = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, {});
    const c = new SatInstructionClient({ baseUrl: 'http://x', token: 't', enabled: false, fetchImpl, dedupFile: t.file });
    const r = await c.submit(signal());
    assert.equal(r.result, SUBMIT_RESULT.DISABLED);
    assert.equal(fetchImpl.calls.length, 0);
  } finally { t.cleanup(); }
});

test('feedback is correlated to the original signal', () => {
  const fc = new FeedbackCorrelator();
  const res = fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED', signal_id: 'SIG-1' });
  assert.equal(res.applied, true);
  assert.equal(fc.stateFor('mfx-1'), 'EXECUTED');
  assert.equal(res.signalId, 'SIG-1');
});

test('duplicate feedback is harmless', () => {
  const fc = new FeedbackCorrelator();
  assert.equal(fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED' }).applied, true);
  assert.equal(fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED' }).applied, false);
  assert.equal(fc.stateFor('mfx-1'), 'EXECUTED');
});

test('out-of-order feedback does not regress state', () => {
  const fc = new FeedbackCorrelator();
  fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTED' });
  const r = fc.apply({ instruction_id: 'mfx-1', event_type: 'VALIDATED' });
  assert.equal(r.applied, false);
  assert.equal(fc.stateFor('mfx-1'), 'EXECUTED');
});

test('VALIDATED is not treated as EXECUTED', () => {
  const fc = new FeedbackCorrelator();
  fc.apply({ instruction_id: 'mfx-1', event_type: 'VALIDATED' });
  assert.equal(fc.stateFor('mfx-1'), 'VALIDATED');
  assert.notEqual(fc.stateFor('mfx-1'), 'EXECUTED');
});

test('UNCERTAIN is not treated as NOT_EXECUTED', () => {
  const fc = new FeedbackCorrelator();
  fc.apply({ instruction_id: 'mfx-1', event_type: 'EXECUTING' });
  fc.apply({ instruction_id: 'mfx-1', event_type: 'UNCERTAIN' });
  assert.equal(fc.stateFor('mfx-1'), 'UNCERTAIN');
  const r = fc.apply({ instruction_id: 'mfx-1', event_type: 'NOT_EXECUTED' });
  assert.equal(r.applied, false);
  assert.equal(fc.stateFor('mfx-1'), 'UNCERTAIN');
});

test('feedback application never initiates a purchase', () => {
  const fc = new FeedbackCorrelator();
  fc.apply({ instruction_id: 'mfx-1', event_type: 'CONTRACT_SETTLED', outcome: 'WIN' });
  assert.equal(fc.stateFor('mfx-1'), 'CONTRACT_SETTLED');
  // no fetch / no client reference exists in FeedbackCorrelator at all
});


// ---------------------------------------------------------------------------
// STEP 3 U-2 — canonical DIGIT_MATCH payload + strict SAT client validation
// ---------------------------------------------------------------------------
test('U-2: SatInstructionClient rejects a DIGIT_MATCH payload missing parameters.target_digit', async () => {
  const dedup = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, { accepted: true });
    const client = new SatInstructionClient({ baseUrl: 'http://127.0.0.1:9', token: 't', enabled: true, fetchImpl, dedupStore: new DedupStore(dedup.file) });
    const payload = {
      instruction_id: 'mfxp-u2-1', prediction_id: 'pred-u2-1', strategy_id: 'S1',
      contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null,
      symbol: '1HZ100V', stake: '1.00', currency: 'USD', duration: 1, duration_unit: 't',
      account_mode: 'DEMO', created_at: '2030-01-01T00:00:00Z', expires_at: '2030-01-01T00:01:00Z',
    };
    const res = await client.submitPayload({ ...payload, contract_type: 'DIGIT_MATCH' }, payload);
    assert.equal(res.result, SUBMIT_RESULT.REJECTED);
    assert.equal(res.code, 'target_digit_required');
    assert.equal(fetchImpl.calls.length, 0);
  } finally { dedup.cleanup(); }
});

test('U-2: SatInstructionClient rejects a DIGIT_MATCH payload carrying a top-level barrier', async () => {
  const dedup = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, { accepted: true });
    const client = new SatInstructionClient({ baseUrl: 'http://127.0.0.1:9', token: 't', enabled: true, fetchImpl, dedupStore: new DedupStore(dedup.file) });
    const payload = {
      instruction_id: 'mfxp-u2-2', prediction_id: 'pred-u2-2', strategy_id: 'S1',
      contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null,
      symbol: '1HZ100V', stake: '1.00', currency: 'USD', duration: 1, duration_unit: 't',
      account_mode: 'DEMO', created_at: '2030-01-01T00:00:00Z', expires_at: '2030-01-01T00:01:00Z',
      barrier: 5, parameters: { target_digit: 5 },
    };
    const res = await client.submitPayload(payload, payload);
    assert.equal(res.result, SUBMIT_RESULT.REJECTED);
    assert.equal(res.code, 'unexpected_barrier');
    assert.equal(fetchImpl.calls.length, 0);
  } finally { dedup.cleanup(); }
});

test('U-2: SatInstructionClient accepts a canonical DIGIT_MATCH payload and sends parameters.target_digit', async () => {
  const dedup = tmpDedup();
  try {
    const fetchImpl = mockFetch(202, { accepted: true });
    const client = new SatInstructionClient({ baseUrl: 'http://127.0.0.1:9', token: 't', enabled: true, fetchImpl, dedupStore: new DedupStore(dedup.file) });
    const payload = {
      instruction_id: 'mfxp-u2-3', prediction_id: 'pred-u2-3', strategy_id: 'S1',
      contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null,
      symbol: '1HZ100V', stake: '1.00', currency: 'USD', duration: 1, duration_unit: 't',
      account_mode: 'DEMO', created_at: '2030-01-01T00:00:00Z', expires_at: '2030-01-01T00:01:00Z',
      parameters: { target_digit: 7 },
    };
    const res = await client.submitPayload(payload, payload);
    assert.equal(res.result, SUBMIT_RESULT.ACCEPTED);
    assert.equal(fetchImpl.calls.length, 1);
    const sent = JSON.parse(fetchImpl.calls[0].init.body);
    assert.deepEqual(sent.parameters, { target_digit: 7 });
    assert.equal(sent.barrier, undefined);
  } finally { dedup.cleanup(); }
});
