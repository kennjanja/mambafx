// STEP 6 P4 — server-side account-selection intent signing integration tests.
// In-process: proxy -> mocked SAT fetch. Uses a synthetic test secret only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createSatProxy } = require('../../src/integration/satProxy.js');

const TOKEN = 'm'.repeat(40);
const SAT = 'http://127.0.0.1:8765';
const TEST_SECRET = 'test-secret-'.padEnd(64, 'x');   // synthetic, NOT provisioned

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

// SAT-compatible canonical JSON + HMAC verify (mirrors the SAT validator).
function satCanonical(obj) {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = norm(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(obj));
}
function satVerify(secret, payload) {
  const clone = { ...payload }; delete clone.signature;
  const expected = crypto.createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.from(satCanonical(clone), 'utf8')).digest('hex');
  return payload.signature === expected;
}

let lastSignedPayload = null;
function mockSatFetch(status = 202, body = { status: 'ACCEPTED', ok: true, event_id: 'E1' }) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    lastSignedPayload = JSON.parse(init.body);
    return { status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

async function startProxy(env, fetchImpl) {
  const port = await freePort();
  const proxy = createSatProxy({
    env: Object.assign({
      SUPER_AI_TRADER_BASE_URL: SAT, MAMBAFX_API_TOKEN: TOKEN,
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '1', MAMBAFX_PROXY_PORT: String(port),
      ACCOUNT_SELECTION_INTENT_SECRET: TEST_SECRET,
    }, env),
    fetchImpl, log: () => {},
  });
  const server = http.createServer((req, res) => {
    proxy.handle(req, res).then((h) => { if (h === false) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

const TARGET = { account_id: 'CR1234', account_type: 'demo', currency: 'USD' };

async function postIntent(base, body, { csrf, origin } = {}) {
  const p = await fetch(base + '/api/sat/account-selection-intent', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' },
      csrf !== undefined ? { 'X-MFX-SAT-CSRF': csrf } : {},
      origin !== undefined ? { Origin: origin } : {}),
    body: JSON.stringify(body),
  });
  let json = null; try { json = await p.json(); } catch {}
  return { status: p.status, json };
}

async function getConfig(base, origin) {
  const p = await fetch(base + '/api/sat/config', { headers: origin ? { Origin: origin } : {} });
  let json = null; try { json = await p.json(); } catch {}
  return { status: p.status, json };
}

async function authed(base) {
  return (await getConfig(base, base)).json.config.csrfToken;
}

test('P4: server constructs and signs the exact 12-field SAT intent', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  const r = await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.equal(r.status, 202);
  const body = lastSignedPayload;
  assert.deepEqual(Object.keys(body).sort(), [
    'account_id', 'account_type', 'currency', 'event_id', 'event_seq',
    'issued_at_ms', 'nonce', 'provider', 'schema_version', 'signal_type',
    'signature', 'source_generation']);
  assert.equal(body.signal_type, 'ACCOUNT_SELECTION_INTENT');
  assert.equal(body.provider, 'DERIV');
  assert.equal(body.schema_version, 'mfx.deriv.account_selection_intent.v1');
});
// (additional assertions appended below by the runner)

test('P4: signature verifies with the SAT canonical/HMAC contract', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.equal(satVerify(TEST_SECRET, lastSignedPayload), true);
  assert.equal(lastSignedPayload.signature.length, 64);
});

test('P4: exact account target preserved from the browser event', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.equal(lastSignedPayload.account_id, 'CR1234');
  assert.equal(lastSignedPayload.account_type, 'demo');
  assert.equal(lastSignedPayload.currency, 'USD');
});

test('P4: missing secret fails closed (503, nothing sent to SAT)', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({ ACCOUNT_SELECTION_INTENT_SECRET: '' }, fetchImpl);
  t.after(() => px.close());
  const csrf = await authed(px.base);
  const r = await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'intent_signing_unavailable');
  assert.equal(fetchImpl.calls.length, 0);
});

test('P4: short secret (<32) fails closed', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({ ACCOUNT_SELECTION_INTENT_SECRET: 'short' }, fetchImpl);
  t.after(() => px.close());
  const csrf = await authed(px.base);
  const r = await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.equal(r.status, 503);
});

test('P4: client-supplied signature / metadata is rejected', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  for (const extra of [
    { signature: 'a'.repeat(64) }, { event_id: 'x' }, { nonce: 'n' },
    { issued_at_ms: 1 }, { source_generation: 1 }, { event_seq: 1 },
  ]) {
    const r = await postIntent(px.base, { ...TARGET, ...extra }, { csrf, origin: px.base });
    assert.equal(r.status, 400);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('P4: malformed account fields rejected before signing', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  for (const bad of [
    { account_id: 'cr1234', account_type: 'demo', currency: 'USD' },
    { account_id: 'CR 1234', account_type: 'demo', currency: 'USD' },
    { account_id: 'CR1234', account_type: 'REAL', currency: 'USD' },
    { account_id: 'CR1234', account_type: 'demo', currency: 'usd' },
    { account_id: 'CR1234', account_type: 'demo', currency: 'US' },
  ]) {
    const r = await postIntent(px.base, bad, { csrf, origin: px.base });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('P4: CSRF still required', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  await authed(px.base);
  const r = await postIntent(px.base, TARGET, { origin: px.base });
  assert.equal(r.status, 403);
  assert.equal(fetchImpl.calls.length, 0);
});

test('P4: SAT outage fails closed (502/504), no false acceptance', async (t) => {
  const failing = async () => { throw Object.assign(new Error('net'), { code: 'ECONNREFUSED' }); };
  const px = await startProxy({}, failing); t.after(() => px.close());
  const csrf = await authed(px.base);
  const r = await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.equal(r.status, 502);
  assert.equal(r.json.ok, false);
});

test('P4: fresh event_id/nonce/seq per call', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await postIntent(px.base, TARGET, { csrf, origin: px.base });
    seen.push({ ...lastSignedPayload });
  }
  const ids = new Set(seen.map((x) => x.event_id));
  const nonces = new Set(seen.map((x) => x.nonce));
  assert.equal(ids.size, 3);
  assert.equal(nonces.size, 3);
  assert.ok(seen[2].event_seq > seen[0].event_seq);
});

test('P4: secret never appears in the HTTP response', async (t) => {
  const fetchImpl = mockSatFetch();
  const px = await startProxy({}, fetchImpl); t.after(() => px.close());
  const csrf = await authed(px.base);
  const r = await postIntent(px.base, TARGET, { csrf, origin: px.base });
  assert.ok(!JSON.stringify(r.json).includes(TEST_SECRET));
  const cfg = await getConfig(px.base, px.base);
  assert.ok(!JSON.stringify(cfg.json).includes(TEST_SECRET));
});