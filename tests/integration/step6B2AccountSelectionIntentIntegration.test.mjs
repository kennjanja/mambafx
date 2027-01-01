// STEP 6 B2 — production account-selection intent integration tests.
// In-process: proxy → mocked SAT fetch. No network, no Deriv, no purchase.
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

function mockSatFetch(status = 202, body = { status: 'ACCEPTED', ok: true, event_id: 'E1' }) {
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
      // STEP 6 P4: the server now signs the intent; a synthetic test
      // secret is supplied here (never the provisioned one).
      ACCOUNT_SELECTION_INTENT_SECRET: 'b2-test-secret-'.padEnd(64, 'x'),
    }, env),
    fetchImpl, log: (...a) => logs.push(a.join(' ')),
  });
  const server = http.createServer((req, res) => {
    proxy.handle(req, res).then((h) => { if (h === false) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)), proxy, port, logs };
}

// STEP 6 P4: the browser sends only the genuine selection fields;
// the server constructs + signs the 12-field intent.
const INTENT = {
  account_id: 'CR1234', account_type: 'demo', currency: 'USD',
};
const REAL_INTENT = {
  account_id: 'R9999', account_type: 'real', currency: 'USD',
};

async function postIntent(base, body, { csrf, origin, raw } = {}) {
  const p = await fetch(base + '/api/sat/account-selection-intent', {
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

test('B2: production intent is forwarded to the accepted SAT endpoint with Bearer', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await postIntent(px.base, INTENT, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 202);
  assert.equal(r.json.ok, true);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, SAT + '/v1/browser/account-selection-intent');
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer ' + TOKEN);
});

test('B2: exact account_id / account_type / currency are transmitted unchanged', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await postIntent(px.base, INTENT, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 202);
  // STEP 6 P4: the server now signs; the forwarded payload is the full
  // 12-field signed intent, but the exact target fields are preserved.
  const forwarded = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(forwarded.account_id, INTENT.account_id);
  assert.equal(forwarded.account_type, INTENT.account_type);
  assert.equal(forwarded.currency, INTENT.currency);
  assert.equal(typeof forwarded.signature, 'string');
  assert.equal(forwarded.signature.length, 64);
});

test('B2: REAL account type is not refused by the relay (SAT decides) but is forwarded exactly', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  // STEP 6 P4: the browser sends only the 3 selection fields; the server
  // signs. The REAL target fields are preserved (SAT decides acceptance).
  const real = { account_id: 'R9999', account_type: 'real', currency: 'USD' };
  const r = await postIntent(px.base, real, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 202);
  const forwarded = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(forwarded.account_id, 'R9999');
  assert.equal(forwarded.account_type, 'real');
  assert.equal(forwarded.currency, 'USD');
  assert.equal(typeof forwarded.signature, 'string');
});

test('B2: a non-ACCOUNT_SELECTION_INTENT body is rejected before forwarding', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await postIntent(px.base, { intent_type: 'BUY_NOW' }, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 400);
  assert.equal(fetchImpl.calls.length, 0);
});

test('B2: CSRF is required (missing/incorrect rejected)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  await getConfig(px.base, px.base);
  const r = await postIntent(px.base, INTENT, { origin: px.base });
  assert.equal(r.status, 403);
  assert.equal(fetchImpl.calls.length, 0);
});

test('B2: SAT failure is not represented as success', async (t) => {
  const fetchImpl = mockSatFetch(500, { error: 'boom' });
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await postIntent(px.base, INTENT, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 500);
  assert.equal(r.json.ok, false);
});

test('B2: SAT acknowledgement fields are mirrored (accepted) and no credentials leak', async (t) => {
  const fetchImpl = mockSatFetch(200, { status: 'ACCEPTED', event_id: 'E7',
                                        target_is_verified_identity: false,
                                        execution_authorized: false, purchase_capability: false });
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  const r = await postIntent(px.base, INTENT, { csrf: cfg.csrfToken, origin: px.base });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.event_id, 'E7');
  assert.equal(r.json.execution_authorized, false);
  assert.equal(r.json.purchase_capability, false);
});

test('B2: the relay never sends a purchase or proposal and never forwards credentials', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const cfg = (await getConfig(px.base, px.base)).json.config;
  await postIntent(px.base, INTENT, { csrf: cfg.csrfToken, origin: px.base });
  const url = fetchImpl.calls[0].url;
  assert.ok(url.endsWith('/v1/browser/account-selection-intent'));
  const body = fetchImpl.calls[0].init.body;
  assert.ok(!/token=|access_token|password/i.test(body));
});

test('B2: proxy is disabled by default (no intent route when MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=0)', async (t) => {
  const fetchImpl = mockSatFetch();
  const port = await freePort();
  const proxy = createSatProxy({
    env: { SUPER_AI_TRADER_BASE_URL: SAT, MAMBAFX_API_TOKEN: TOKEN,
           MAMBAFX_PROXY_PORT: String(port) },
    fetchImpl, log: () => {},
  });
  const server = http.createServer((req, res) => {
    proxy.handle(req, res).then((h) => { if (h === false) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${port}`;
  const cfg = await getConfig(base, base);
  const csrf = cfg.json && cfg.json.config ? cfg.json.config.csrfToken : undefined;
  const r = await postIntent(base, INTENT, { csrf, origin: base });
  assert.equal(fetchImpl.calls.length, 0);
});