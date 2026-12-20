// Phase 13.1 — server-side SAT proxy security tests (MambaFX side).
// In-process http server around src/integration/satProxy.js with a mocked SAT
// fetchImpl. No network, no Deriv, no purchase.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSatProxy, validateSignal } = require('../../src/integration/satProxy.js');

const TOKEN = 'm'.repeat(40);
const SAT = 'http://127.0.0.1:8765';
// STEP 2: the legacy 12.1 field set (signal_id/run_id) is disabled by default
// and only reachable with an explicit operator opt-in. These tests cover the
// legacy contract itself, so they opt in explicitly.
const LEGACY_ON = { MAMBAFX_LEGACY_SIGNAL_BRIDGE_ENABLED: '1' };

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

function mockSatFetch(status = 202, body = { instruction_id: 'x', source_id: 'MAMBAFX', execution_status: 'NOT_EXECUTED' }) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return { status, json: async () => body }; };
  fn.calls = calls;
  return fn;
}

async function startProxy(env, fetchImpl) {
  const port = await freePort();
  const logs = [];
  const proxy = createSatProxy({
    env: Object.assign({
      SUPER_AI_TRADER_BASE_URL: SAT, MAMBAFX_API_TOKEN: TOKEN,
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '1', MAMBAFX_PROXY_PORT: String(port),
    }, env),
    fetchImpl, log: (...a) => logs.push(a.join(' ')),
  });
  const server = http.createServer((req, res) => {
    proxy.handle(req, res).then((h) => { if (h === false) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)), proxy, port, logs };
}

const VALID = {
  signal_id: 'mfx-' + 'a'.repeat(32), run_id: 'mfx-sig-1', contract_family: 'UP_DOWN',
  contract_type: 'CALL', direction: 'RISE', symbol: '1HZ100V', stake: '1', currency: 'USD',
  duration: 5, duration_unit: 't', account_mode: 'DEMO',
  created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString(),
};

async function post(base, body, { csrf, origin, raw, endpoint } = {}) {
  const p = await fetch(base + (endpoint || '/api/sat/instructions'), {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' },
      csrf !== undefined ? { 'X-MFX-SAT-CSRF': csrf } : {},
      origin !== undefined ? { Origin: origin } : {}),
    body: raw !== undefined ? raw : JSON.stringify(body),
  });
  let json = null; try { json = await p.json(); } catch {}
  return { status: p.status, json };
}

async function getConfig(base, origin) {
  const p = await fetch(base + '/api/sat/config', { headers: origin ? { Origin: origin } : {} });
  let json = null; try { json = await p.json(); } catch {}
  return { status: p.status, json };
}

test('proxy adds the Bearer token server-side and forwards to the fixed SAT endpoint', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy(LEGACY_ON, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 202);
  assert.equal(r.json.ok, true);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, SAT + '/v1/sources/MAMBAFX/instructions');
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer ' + TOKEN);
});

test('browser config never contains the token', async (t) => {
  const px = await startProxy({}, mockSatFetch()); t.after(() => px.close());
  const r = await getConfig(px.base, px.base);
  const text = JSON.stringify(r.json);
  assert.equal(text.includes(TOKEN), false);
  assert.equal(/"token"/.test(text), false);
  assert.equal(r.json.config.enabled, true);
  assert.equal(typeof r.json.config.csrfToken, 'string');
});

test('missing token => proxy fails safely (503) and never calls SAT', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({ MAMBAFX_API_TOKEN: '' }, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  assert.equal(cfg.configured, false);
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'proxy_not_configured');
  assert.equal(fetchImpl.calls.length, 0);
});

test('disabled submission (default) => 503 and no request sent', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({ MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0' }, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  assert.equal(cfg.enabled, false);
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'submission_disabled');
  assert.equal(fetchImpl.calls.length, 0);
});

test('wrong-origin request is rejected (403)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal(fetchImpl.calls.length, 0);
});

test('missing/wrong CSRF header is rejected (403)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  let r = await post(px.base, VALID, { origin: px.base });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'csrf_failed');
  r = await post(px.base, VALID, { csrf: 'wrong', origin: px.base });
  assert.equal(r.status, 403);
  assert.equal(fetchImpl.calls.length, 0);
});

test('invalid destination (SSRF) is rejected: only loopback SAT host allowed', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({ SUPER_AI_TRADER_BASE_URL: 'https://evil.example' }, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 503); // satOrigin invalid -> not configured
  assert.equal(fetchImpl.calls.length, 0);
});

test('oversized request is rejected (413)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const big = Object.assign({}, VALID, { signal_id: 'x'.repeat(20000) });
  const r = await post(px.base, big, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 413);
  assert.equal(fetchImpl.calls.length, 0);
});

test('malformed / unknown-field payload is rejected (400)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  let r = await post(px.base, null, { csrf: cfg.csrfToken, origin: px.base, raw: '{bad json' });
  assert.equal(r.status, 400);
  r = await post(px.base, Object.assign({}, VALID, { extra: 'x' }), { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'unexpected_field');
  assert.equal(fetchImpl.calls.length, 0);
});

test('proxy response is sanitized: never echoes Authorization/credentials', async (t) => {
  const fetchImpl = mockSatFetch(202, { instruction_id: 'x', source_id: 'MAMBAFX', echo: 'Bearer ' + TOKEN, Authorization: 'Bearer ' + TOKEN });
  const px = await startProxy(LEGACY_ON, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 202);
  const text = JSON.stringify(r.json);
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes('Authorization'), false);
  assert.equal(text.includes('echo'), false);
});

test('logs never contain the token', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy(LEGACY_ON, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  const all = px.logs.join(' ');
  assert.equal(all.includes(TOKEN), false);
});

test('upstream timeout => 504 sat_timeout', async (t) => {
  const fetchImpl = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  const px = await startProxy(Object.assign({ SUPER_AI_TRADER_TIMEOUT_MS: '600' }, LEGACY_ON), fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 504);
  assert.equal(r.json.error, 'sat_timeout');
});

test('upstream 409 duplicate is passed through and instruction id preserved', async (t) => {
  const fetchImpl = mockSatFetch(409, { error: 'duplicate_instruction_id', instruction_id: VALID.signal_id });
  const px = await startProxy(LEGACY_ON, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'duplicate_instruction_id');
  assert.equal(fetchImpl.calls[0].init.body.includes(VALID.signal_id), true);
});

// ---------------------------------------------------------------------------
// STEP 2: orchestrator route + legacy path disabled by default
// ---------------------------------------------------------------------------

const STEP2 = {
  instruction_id: 'mfxp-' + 'a'.repeat(32), prediction_id: 'pred-1', strategy_id: 'MAMBAFX_5TICK_RUN',
  contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE',
  symbol: '1HZ100V', stake: 2, currency: 'USD', duration: 5, duration_unit: 't',
  account_mode: 'DEMO', created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 60000).toISOString(),
  preparation_id: 'prep-123', idempotency_key: 'mfx-idem-abc',
  configuration_fingerprint: 'f'.repeat(64),
};

test('STEP 2: legacy /api/sat/instructions is disabled by default (410, no SAT call)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  assert.equal(cfg.legacyBridgeEnabled, false);
  assert.equal(cfg.step2, true);
  assert.equal(cfg.orchestrateEndpoint, '/api/sat/orchestrate');
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 410);
  assert.equal(r.json.error, 'legacy_bridge_disabled');
  assert.equal(r.json.use, '/api/sat/orchestrate');
  assert.equal(fetchImpl.calls.length, 0);
});

test('STEP 2: validateSignal accepts the canonical orchestrator payload and keeps legacy contract', () => {
  const step2 = validateSignal(STEP2);
  assert.equal(step2.ok, true);
  const legacy = validateSignal(VALID);
  assert.equal(legacy.ok, true);
  // STEP 2 identity invariants (rejected before forwarding)
  assert.equal(validateSignal({ ...STEP2, contract_family: 'DIGITS' }).ok, false);
  assert.equal(validateSignal({ ...STEP2, contract_type: 'DIGIT_MATCH' }).ok, false);
  assert.equal(validateSignal({ ...STEP2, direction: 'SIDEWAYS' }).ok, false);
  assert.equal(validateSignal({ ...STEP2, account_mode: 'REAL' }).ok, false);
  assert.equal(validateSignal({ ...STEP2, preparation_id: '' }).ok, false);
  assert.equal(validateSignal({ ...STEP2, extra: 'x' }).ok, false);
  assert.equal(validateSignal({ ...STEP2, symbol: 'BOGUS' }).ok, false);
});

test('STEP 2: /api/sat/orchestrate requires same-origin + CSRF and rejects legacy payloads', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const ep = { endpoint: '/api/sat/orchestrate' };
  let r = await post(px.base, {}, { ...ep, origin: px.base });
  assert.equal(r.status, 403);
  r = await post(px.base, {}, { ...ep, csrf: cfg.csrfToken, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  r = await post(px.base, VALID, { ...ep, csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'legacy_payload_not_accepted');
  assert.equal(fetchImpl.calls.length, 0);
});

test('STEP 2: /api/sat/orchestrate delegates to the orchestrator and returns sanitized status', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const calls = [];
  global.__mfxOrchestrator = {
    async prepareAndSubmit(prediction) {
      calls.push(prediction);
      return {
        ok: true, instruction_id: prediction.instruction_id, prediction_id: prediction.prediction_id,
        preparation_id: 'prep-xyz', idempotency_key: 'mfx-idem-1', configuration_fingerprint: 'a'.repeat(64),
        preparation_status: 'READY', sat_segment: 'sat_submitted', sat_result: 'ACCEPTED',
      };
    },
  };
  t.after(() => { global.__mfxOrchestrator = null; });
  const prediction = { source: 'MAMBAFX', finalized: true, prediction_id: 'p1', strategy_id: 'S',
    instruction_id: 'mfxp-1', symbol: '1HZ100V', direction: 'RISE', contract_family: 'UP_DOWN',
    contract_type: 'RISE_FALL', stake: 2, currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString() };
  const r = await post(px.base, prediction, { csrf: cfg.csrfToken, origin: px.base, endpoint: '/api/sat/orchestrate' });
  assert.equal(r.status, 202);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.preparation_id, 'prep-xyz');
  assert.equal(r.json.sat_result, 'ACCEPTED');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prediction_id, 'p1');
  // the browser-side route never touches SAT directly
  assert.equal(fetchImpl.calls.length, 0);
});

test('STEP 2: /api/sat/orchestrate returns 503 when the orchestrator is unavailable', async (t) => {
  const px = await startProxy({}, mockSatFetch()); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  global.__mfxOrchestrator = null;
  const r = await post(px.base, { source: 'MAMBAFX', finalized: true, prediction_id: 'p' }, { csrf: cfg.csrfToken, origin: px.base, endpoint: '/api/sat/orchestrate' });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'orchestrator_unavailable');
});
