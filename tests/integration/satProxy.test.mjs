// Phase 13.1 — server-side SAT proxy security tests (MambaFX side).
// In-process http server around src/integration/satProxy.js with a mocked SAT
// fetchImpl. No network, no Deriv, no purchase.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSatProxy } = require('../../src/integration/satProxy.js');

const TOKEN = 'm'.repeat(40);
const SAT = 'http://127.0.0.1:8765';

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

async function post(base, body, { csrf, origin, raw } = {}) {
  const p = await fetch(base + '/api/sat/instructions', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' },
      csrf !== undefined ? { 'X-MFX-CSRF': csrf } : {},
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
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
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
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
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
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  const all = px.logs.join(' ');
  assert.equal(all.includes(TOKEN), false);
});

test('upstream timeout => 504 sat_timeout', async (t) => {
  const fetchImpl = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  const px = await startProxy({ SUPER_AI_TRADER_TIMEOUT_MS: '600' }, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 504);
  assert.equal(r.json.error, 'sat_timeout');
});

test('upstream 409 duplicate is passed through and instruction id preserved', async (t) => {
  const fetchImpl = mockSatFetch(409, { error: 'duplicate_instruction_id', instruction_id: VALID.signal_id });
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await post(px.base, VALID, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'duplicate_instruction_id');
  assert.equal(fetchImpl.calls[0].init.body.includes(VALID.signal_id), true);
});
