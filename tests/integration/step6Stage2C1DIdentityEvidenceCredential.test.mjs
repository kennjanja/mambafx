// STEP 6 Stage 2 PKG-E C1-D — MambaFX dedicated identity-evidence credential
// integration tests.
//
// Isolated harness only: boots the REAL server.js on a free loopback port with
// a temp data directory and a local fake SAT HTTP server. No live SAT service
// is contacted; no Deriv session, no account selection, no purchase.
//
// Covers (mission §6):
//   1. Correct dedicated credential is sent on GET /v1/browser/identity-evidence
//   2. Missing dedicated credential fails closed
//   3. Empty dedicated credential fails closed
//   4. Malformed dedicated credential fails closed
//   5. Global SAT token (SUPER_AI_TRADER_TOKEN) is NOT used as fallback
//   6. MAMBAFX_API_TOKEN is NOT used as fallback
//   7. SAT 401 handled safely
//   8. SAT 403 handled safely
//   9. Malformed SAT response cannot become verified identity
//  10. Valid response still passes existing signature + evidence validation
//  11. Credential absent from browser-visible responses
//  12. Credential absent from logs and errors
//  13. Browser session authentication remains enforced
//  14. CSRF protection remains enforced
//  15. Account-selection routes retain original authentication behaviour
//  16. Instruction/execution proxy routes retain original authentication
//  17. No MambaFX purchase capability introduced
//
// Run: node --test tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { signEvidencePayload, EVIDENCE_SCHEMA_VERSION } from '../../src/integration/accountIdentityVerifier.mjs';

const MFX_ROOT = process.cwd();

// Synthetic, test-only values. NOT the provisioned credential.
const DEDICATED_TOKEN = 'c1d' + '1234567890abcdef'.repeat(8);      // 128 hex-ish chars
const GLOBAL_SAT_TOKEN = 'G'.repeat(48);
const MFX_API_TOKEN = 'm'.repeat(48);
const EVIDENCE_SECRET = 'S'.repeat(48);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

async function waitUp(url, tries = 300) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Local fake SAT: records every request and returns a scripted response.
// ---------------------------------------------------------------------------
async function startFakeSat() {
  const state = {
    status: 200,
    body: null,          // JSON-serializable body (or raw string for malformed)
    raw: false,
    hang: false,
    requests: [],
  };
  const port = await freePort();
  const server = http.createServer((req, res) => {
    let chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      state.requests.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization || null,
      });
      if (state.hang) { return; /* never respond -> timeout */ }
      if (state.raw) {
        res.writeHead(state.status, { 'Content-Type': 'application/json' });
        res.end(typeof state.body === 'string' ? state.body : JSON.stringify(state.body));
        return;
      }
      res.writeHead(state.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state.body || {}));
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((r) => server.close(r)),
  };
}

// Signed evidence record (valid by default). Mirrors the SAT issuer shape.
function evidence(over = {}) {
  const now = Date.now();
  const base = {
    schema_version: EVIDENCE_SCHEMA_VERSION,
    provider: 'DERIV',
    evidence_id: 'ev-' + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2),
    login_id: 'CR1234',
    account_mode: 'DEMO',
    is_virtual: true,
    currency: 'USD',
    owner_id: 'owner-1',
    session_generation: 1,
    observation_seq: 1,
    observed_at_ms: now,
    expires_at_ms: now + 30_000,
    stable_observation_count: 1,
    provenance: 'browser_live_account_api',
    session_status: 'ACTIVE',
    revocation: { revoked: false, reason: null },
    ...over,
  };
  return { ...base, signature: signEvidencePayload(EVIDENCE_SECRET, base) };
}

// Two sequential, independent, signed observations -> VERIFIED_SIGNATURE.
function validPair() {
  const now = Date.now();
  const first = evidence({ observation_seq: 1, observed_at_ms: now, expires_at_ms: now + 30_000, stable_observation_count: 1 });
  const second = evidence({ observation_seq: 2, observed_at_ms: now + 1200, expires_at_ms: now + 31_200, stable_observation_count: 2 });
  return [first, second];
}

// Boot the REAL server.js with isolated data dir + explicit env overrides.
async function bootMfx(t, extraEnv = {}) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx-c1d-'));
  let stdoutBuf = '';
  let stderrBuf = '';
  const env = Object.assign({}, process.env, {
    PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
    MAMBAFX_DATA_DIR: dataDir,
    MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'),
    MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
    MAMBAFX_IDENTITY_EVIDENCE_DB: path.join(dataDir, 'identity.sqlite3'),
    SUPER_AI_TRADER_TIMEOUT_MS: '1500',
    SUPER_AI_TRADER_ALLOWED_HOSTS: '127.0.0.1,localhost,::1',
    SUPER_AI_TRADER_SUPERVISE: '0',
    MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0',
    // Explicitly control the C1-D surface for this isolated child.
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '0',
    DERIV_IDENTITY_STABLE_INTERVAL_MS: '50',
  });
  // Isolate from the live .env loadLocalEnvFile() would otherwise apply: an
  // explicit '' is NOT undefined, so loadLocalEnvFile() will not override it
  // with the real provisioned credential.
  for (const k of ['MAMBAFX_IDENTITY_EVIDENCE_TOKEN', 'SUPER_AI_TRADER_TOKEN', 'MAMBAFX_API_TOKEN', 'ACCOUNT_SELECTION_INTENT_SECRET', 'DERIV_IDENTITY_EVIDENCE_SECRET']) {
    env[k] = '';
  }
  Object.assign(env, extraEnv);

  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
  child.stderr.on('data', (d) => { stderrBuf += d.toString(); });
  const childExit = new Promise((resolve) => { child.once('exit', resolve); });
  t.after(async () => {
    try { child.kill(); } catch {}
    await Promise.race([childExit, new Promise((r) => setTimeout(r, 2000))]);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { rmSync(dataDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
  });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/api/auth/session'), 'MFX server did not start');
  const m = stdoutBuf.match(/\[auth\]\s+([A-Za-z0-9_-]{20,})/);
  assert.ok(m, 'setup token not printed by server');
  const setupRes = await fetch(base + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MFX-Setup': '1', Origin: base },
    body: JSON.stringify({ token: m[1], username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(setupRes.status, 200, 'initial setup failed');
  const loginRes = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(loginRes.status, 200, 'login failed');
  const loginBody = await loginRes.json();
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  // SAT proxy CSRF nonce (same-origin only, non-credential, per-process).
  let satCsrf = '';
  try {
    const cfgRes = await fetch(base + '/api/sat/config', { headers: { cookie, origin: base } });
    const cfgBody = await cfgRes.json();
    satCsrf = (cfgBody && cfgBody.config && cfgBody.config.csrfToken) || '';
  } catch { /* config route unavailable in some configs */ }
  return {
    base, port, cookie, csrf: loginBody.csrfToken, satCsrf,
    getLogs: () => ({ stdout: stdoutBuf, stderr: stderrBuf }),
  };
}

function authed(srv, pathname, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('cookie', srv.cookie);
  if ((init.method || 'GET').toUpperCase() !== 'GET') {
    headers.set('x-mfx-csrf', srv.csrf);
    if (!headers.has('origin')) headers.set('origin', srv.base);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  }
  return fetch(srv.base + pathname, { ...init, headers });
}

async function getIdentity(srv) {
  const r = await authed(srv, '/api/browser/identity');
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  return { status: r.status, body, text };
}

// ---------------------------------------------------------------------------
// 1. Correct dedicated credential used for the identity-evidence request
// ---------------------------------------------------------------------------
test('C1-D 1: dedicated MAMBAFX_IDENTITY_EVIDENCE_TOKEN is sent as Bearer to GET /v1/browser/identity-evidence', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const [e1, e2] = validPair();
  sat.state.status = 200;
  // Respond with e1 on first call then e2 on second call.
  let calls = 0;
  sat.state.body = e1;
  const origRequests = sat.state.requests;
  // Mutate body between requests via a tiny interceptor on state.requests length.
  const timer = setInterval(() => {
    if (origRequests.length >= 1 && sat.state.body === e1) { sat.state.body = e2; }
  }, 5);
  t.after(() => clearInterval(timer));

  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    SUPER_AI_TRADER_TOKEN: GLOBAL_SAT_TOKEN,     // must never be used
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,            // must never be used
  });
  const r = await getIdentity(srv);
  assert.ok(sat.state.requests.length >= 1, 'SAT identity-evidence endpoint was not called');
  for (const req of sat.state.requests) {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/v1/browser/identity-evidence');
    assert.equal(req.authorization, 'Bearer ' + DEDICATED_TOKEN);
    assert.notEqual(req.authorization, 'Bearer ' + GLOBAL_SAT_TOKEN);
    assert.notEqual(req.authorization, 'Bearer ' + MFX_API_TOKEN);
  }
  // Response carries no credential in any form.
  assert.equal(r.text.includes(DEDICATED_TOKEN), false);
  assert.equal(r.text.includes('Authorization'), false);
  // Capability flags must be false regardless of state.
  assert.equal(r.body.execution_authorized, false);
  assert.equal(r.body.purchase_capability, false);
  assert.equal(r.body.readiness_capability, false);
});

// ---------------------------------------------------------------------------
// 2. Missing dedicated credential fails closed (no SAT call)
// ---------------------------------------------------------------------------
test('C1-D 2: missing MAMBAFX_IDENTITY_EVIDENCE_TOKEN fails closed (UNAVAILABLE/missing_token, no SAT call)', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 200; sat.state.body = evidence();
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    SUPER_AI_TRADER_TOKEN: GLOBAL_SAT_TOKEN,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  const r = await getIdentity(srv);
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'UNAVAILABLE');
  assert.equal(r.body.reason, 'missing_token');
  assert.equal(r.body.ok, false);
  assert.equal(r.body.execution_authorized, false);
  assert.equal(sat.state.requests.length, 0, 'no SAT request may be made without a dedicated credential');
});

// ---------------------------------------------------------------------------
// 3. Empty dedicated credential fails closed
// ---------------------------------------------------------------------------
test('C1-D 3: empty MAMBAFX_IDENTITY_EVIDENCE_TOKEN fails closed (no SAT call)', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: '   ',
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    SUPER_AI_TRADER_TOKEN: GLOBAL_SAT_TOKEN,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.state, 'UNAVAILABLE');
  assert.equal(r.body.reason, 'missing_token');
  assert.equal(sat.state.requests.length, 0);
});

// ---------------------------------------------------------------------------
// 4. Malformed dedicated credential fails closed
// ---------------------------------------------------------------------------
test('C1-D 4: malformed MAMBAFX_IDENTITY_EVIDENCE_TOKEN fails closed (no SAT call)', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  for (const bad of ['short-token', 'has space inside the value 1234567890', 'has\tcontrol\tchars\t12345678901234567890']) {
    const srv = await bootMfx(t, {
      MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
      MAMBAFX_IDENTITY_EVIDENCE_TOKEN: bad,
      DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
      SUPER_AI_TRADER_URL: sat.base,
      SUPER_AI_TRADER_TOKEN: GLOBAL_SAT_TOKEN,
      MAMBAFX_API_TOKEN: MFX_API_TOKEN,
    });
    const r = await getIdentity(srv);
    assert.equal(r.body.state, 'UNAVAILABLE', `expected UNAVAILABLE for malformed token`);
    assert.equal(r.body.reason, 'malformed_token');
    assert.equal(r.text.includes(bad), false);
  }
  assert.equal(sat.state.requests.length, 0);
});

// ---------------------------------------------------------------------------
// 5. Global SAT token is NOT used as fallback
// ---------------------------------------------------------------------------
test('C1-D 5: SUPER_AI_TRADER_TOKEN is never used as a fallback credential', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 200; sat.state.body = evidence();
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    SUPER_AI_TRADER_TOKEN: GLOBAL_SAT_TOKEN,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.reason, 'missing_token');
  assert.equal(sat.state.requests.length, 0);
  // Also: when a dedicated token IS present but SAT rejects it, no retry with global token.
  sat.state.status = 401; sat.state.body = { error: 'unauthorized' };
  const srv2 = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    SUPER_AI_TRADER_TOKEN: GLOBAL_SAT_TOKEN,
  });
  await getIdentity(srv2);
  assert.ok(sat.state.requests.length >= 1);
  for (const req of sat.state.requests) {
    assert.notEqual(req.authorization, 'Bearer ' + GLOBAL_SAT_TOKEN);
  }
});

// ---------------------------------------------------------------------------
// 6. MAMBAFX_API_TOKEN is NOT used as fallback
// ---------------------------------------------------------------------------
test('C1-D 6: MAMBAFX_API_TOKEN is never used as a fallback credential', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 401; sat.state.body = { error: 'unauthorized' };
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.reason, 'missing_token');
  assert.equal(sat.state.requests.length, 0);
});

// ---------------------------------------------------------------------------
// 7. SAT 401 handled safely
// ---------------------------------------------------------------------------
test('C1-D 7: SAT 401 is handled safely (UNAVAILABLE/unauthorized, no credential leak)', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 401; sat.state.body = { error: 'unauthorized' };
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const r = await getIdentity(srv);
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'UNAVAILABLE');
  assert.equal(r.body.reason, 'unauthorized');
  assert.equal(r.body.ok, false);
  assert.equal(r.body.execution_authorized, false);
  assert.equal(r.text.includes(DEDICATED_TOKEN), false);
  // advisory check: a rejection must not trigger an alternate-credential retry
  assert.equal(sat.state.requests.length, 1);
});

// ---------------------------------------------------------------------------
// 8. SAT 403 handled safely
// ---------------------------------------------------------------------------
test('C1-D 8: SAT 403 is handled safely (UNAVAILABLE/loopback_only)', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 403; sat.state.body = { error: 'loopback_only' };
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.state, 'UNAVAILABLE');
  assert.equal(r.body.reason, 'loopback_only');
  assert.equal(r.body.ok, false);
  assert.equal(r.body.execution_authorized, false);
});

// ---------------------------------------------------------------------------
// 9. Malformed SAT response cannot become verified identity
// ---------------------------------------------------------------------------
test('C1-D 9: malformed SAT response cannot become verified identity', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  // (a) non-JSON body
  sat.state.status = 200; sat.state.raw = true; sat.state.body = 'not-json{{{';
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const a = await getIdentity(srv);
  assert.notEqual(a.body.state, 'VERIFIED_SIGNATURE');
  assert.equal(a.body.ok, false);
  assert.equal(a.body.execution_authorized, false);

  // (b) JSON but not a valid evidence object (missing fields)
  sat.state.raw = false; sat.state.status = 200; sat.state.body = { hello: 'world' };
  const srv2 = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const b = await getIdentity(srv2);
  assert.notEqual(b.body.state, 'VERIFIED_SIGNATURE');
  assert.equal(b.body.ok, false);
  assert.equal(b.body.state, 'INVALID', 'schema rejection maps to INVALID');
  assert.equal(b.body.execution_authorized, false);
});

// ---------------------------------------------------------------------------
// 10. Valid response still passes existing signature + evidence validation
// ---------------------------------------------------------------------------
test('C1-D 10: valid signed evidence (two stable observations) -> VERIFIED_SIGNATURE with all flags false', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const [e1, e2] = validPair();
  sat.state.status = 200;
  let n = 0;
  sat.state.body = e1;
  const timer = setInterval(() => {
    if (sat.state.requests.length >= 1 && n === 0) { sat.state.body = e2; n = 1; }
  }, 5);
  t.after(() => clearInterval(timer));
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.state, 'VERIFIED_SIGNATURE', JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.execution_authorized, false);
  assert.equal(r.body.purchase_capability, false);
  assert.equal(r.body.readiness_capability, false);
  assert.equal(r.body.deriv_account_identity, 'UNAVAILABLE');
  assert.equal(r.body.target_is_verified_identity, false);
  // A forged signature must NOT verify.
  const forged = evidence();
  forged.signature = '0'.repeat(64);
  sat.state.body = forged;
  const srv2 = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const r2 = await getIdentity(srv2);
  assert.notEqual(r2.body.state, 'VERIFIED_SIGNATURE');
  assert.equal(r2.body.state, 'INVALID');
});

// ---------------------------------------------------------------------------
// 11. Credential absent from browser-visible responses
// ---------------------------------------------------------------------------
test('C1-D 11: dedicated credential is absent from browser-visible responses', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 401; sat.state.body = { error: 'unauthorized' };
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const endpoints = ['/api/browser/identity', '/api/sat/config', '/api/unified/lifecycle', '/api/browser/status'];
  for (const ep of endpoints) {
    const r = await authed(srv, ep);
    const text = await r.text();
    assert.equal(text.includes(DEDICATED_TOKEN), false, `token leaked via ${ep}`);
    assert.equal(text.includes('Bearer'), false, `Authorization header leaked via ${ep}`);
  }
});

// ---------------------------------------------------------------------------
// 12. Credential absent from logs and errors
// ---------------------------------------------------------------------------
test('C1-D 12: dedicated credential is absent from logs and error output', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 500; sat.state.body = { error: 'internal' };
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const r = await getIdentity(srv);
  assert.equal(r.text.includes(DEDICATED_TOKEN), false);
  const logs = srv.getLogs();
  assert.equal(logs.stdout.includes(DEDICATED_TOKEN), false, 'token leaked in stdout');
  assert.equal(logs.stderr.includes(DEDICATED_TOKEN), false, 'token leaked in stderr');
});

// ---------------------------------------------------------------------------
// 13. Browser session authentication remains enforced
// ---------------------------------------------------------------------------
test('C1-D 13: browser session authentication remains enforced for /api/browser/identity', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 200; sat.state.body = evidence();
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const unauthenticated = await fetch(srv.base + '/api/browser/identity');
  assert.equal(unauthenticated.status, 401);
  // Even with the dedicated credential supplied by a browser-shaped request, no session -> 401.
  const withBearer = await fetch(srv.base + '/api/browser/identity', {
    headers: { Authorization: 'Bearer ' + DEDICATED_TOKEN },
  });
  assert.equal(withBearer.status, 401);
  assert.equal(sat.state.requests.length, 0, 'no SAT request for unauthenticated caller');
});

// ---------------------------------------------------------------------------
// 14. CSRF protection remains enforced
// ---------------------------------------------------------------------------
test('C1-D 14: CSRF protection remains enforced on account-selection / instruction proxy routes', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_BASE_URL: sat.base,
    SUPER_AI_TRADER_URL: sat.base,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  // Missing bloom CSRF header -> 403 invalid_csrf (global session CSRF gate)
  const noCsrf = await fetch(srv.base + '/api/sat/account-selection-intent', {
    method: 'POST',
    headers: { cookie: srv.cookie, origin: srv.base, 'content-type': 'application/json' },
    body: JSON.stringify({ account_id: 'CR1234', account_type: 'demo', currency: 'USD' }),
  });
  assert.equal(noCsrf.status, 403, 'missing CSRF must be rejected');
  const noCsrfBody = await noCsrf.json();
  assert.equal(noCsrfBody.error, 'invalid_csrf');
  // Wrong CSRF token -> 403
  const badCsrf = await fetch(srv.base + '/api/sat/account-selection-intent', {
    method: 'POST',
    headers: { cookie: srv.cookie, origin: srv.base, 'content-type': 'application/json', 'x-mfx-csrf': srv.csrf, 'x-mfx-sat-csrf': 'wrong' },
    body: JSON.stringify({ account_id: 'CR1234', account_type: 'demo', currency: 'USD' }),
  });
  assert.equal(badCsrf.status, 403, 'invalid CSRF must be rejected');
  const wrongOrigin = await fetch(srv.base + '/api/sat/account-selection-intent', {
    method: 'POST',
    headers: { cookie: srv.cookie, origin: 'http://evil.example', 'content-type': 'application/json', 'x-mfx-csrf': srv.csrf, 'x-mfx-sat-csrf': srv.satCsrf },
    body: JSON.stringify({ account_id: 'CR1234', account_type: 'demo', currency: 'USD' }),
  });
  assert.equal(wrongOrigin.status, 403, 'cross-origin must be rejected');
  assert.equal(sat.state.requests.length, 0, 'no SAT call on rejected CSRF');
});

// ---------------------------------------------------------------------------
// 15. Account-selection routes retain their original authentication behaviour
// ---------------------------------------------------------------------------
test('C1-D 15: account-selection route retains its original authentication behaviour', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  sat.state.status = 202; sat.state.body = { status: 'ACCEPTED', ok: true, event_id: 'E1' };
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_BASE_URL: sat.base,
    SUPER_AI_TRADER_URL: sat.base,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
    ACCOUNT_SELECTION_INTENT_SECRET: 'x'.repeat(64),
  });
  // Unauthenticated request to the account-selection route is rejected with 401.
  const unauth = await fetch(srv.base + '/api/sat/account-selection-intent', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account_id: 'CR1234', account_type: 'demo', currency: 'USD' }),
  });
  assert.equal(unauth.status, 401);
  // The dedicated identity-evidence token alone (no browser session) is NOT accepted here.
  const withDedicatedOnly = await fetch(srv.base + '/api/sat/account-selection-intent', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-mfx-sat-csrf': srv.satCsrf, 'x-mfx-csrf': srv.csrf,
      origin: srv.base,
      Authorization: 'Bearer ' + DEDICATED_TOKEN,
    },
    body: JSON.stringify({ account_id: 'CR1234', account_type: 'demo', currency: 'USD' }),
  });
  assert.equal(withDedicatedOnly.status, 401, 'dedicated token alone must not authorize account selection');
  // With a valid session + same-origin CSRF the proxy proceeds using MAMBAFX_API_TOKEN (never the dedicated token).
  const ok = await fetch(srv.base + '/api/sat/account-selection-intent', {
    method: 'POST',
    headers: {
      cookie: srv.cookie, origin: srv.base, 'content-type': 'application/json',
      'x-mfx-sat-csrf': srv.satCsrf, 'x-mfx-csrf': srv.csrf,
    },
    body: JSON.stringify({ account_id: 'CR1234', account_type: 'demo', currency: 'USD' }),
  });
  assert.ok([200, 202, 400, 422, 503].includes(ok.status), 'unexpected account-selection status ' + ok.status);
  for (const req of sat.state.requests) {
    assert.notEqual(req.authorization, 'Bearer ' + DEDICATED_TOKEN);
  }
});

// ---------------------------------------------------------------------------
// 16. Instruction/execution proxy routes retain their original authentication
// ---------------------------------------------------------------------------
test('C1-D 16: instruction proxy retains its original authentication behaviour', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  // /api/sat/config is session-gated: unauthenticated -> 401.
  const unauth = await fetch(srv.base + '/api/sat/config');
  assert.equal(unauth.status, 401);
  // /api/sat/instructions POST without session -> 401.
  const unauthPost = await fetch(srv.base + '/api/sat/instructions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(unauthPost.status, 401);
  // Authenticated config returns the proxy config and never includes the dedicated token.
  const cfg = await authed(srv, '/api/sat/config');
  const text = await cfg.text();
  assert.equal(text.includes(DEDICATED_TOKEN), false);
  assert.equal(sat.state.requests.length, 0, 'no SAT request from unauthenticated checks');
});

// ---------------------------------------------------------------------------
// 17. No MambaFX purchase capability introduced
// ---------------------------------------------------------------------------
test('C1-D 17: no MambaFX purchase capability introduced by the identity route', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const [e1, e2] = validPair();
  sat.state.status = 200;
  let n = 0;
  sat.state.body = e1;
  const timer = setInterval(() => {
    if (sat.state.requests.length >= 1 && n === 0) { sat.state.body = e2; n = 1; }
  }, 5);
  t.after(() => clearInterval(timer));
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_ENABLED: '1',
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
    MAMBAFX_API_TOKEN: MFX_API_TOKEN,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.execution_authorized, false);
  assert.equal(r.body.purchase_capability, false);
  assert.equal(r.body.readiness_capability, false);
  assert.equal(r.body.deriv_account_identity, 'UNAVAILABLE');
  assert.equal(r.body.target_is_verified_identity, false);
  // No purchase/purchase-like route exists in the MFX server.
  const purchase = await fetch(srv.base + '/api/purchase', { method: 'POST', headers: { cookie: srv.cookie, 'x-mfx-csrf': srv.csrf, origin: srv.base, 'content-type': 'application/json' }, body: '{}' });
  assert.ok(purchase.status === 404 || purchase.status === 401 || purchase.status === 403, 'unexpected purchase route status ' + purchase.status);
});

// ---------------------------------------------------------------------------
// Representative safety: disabled flag stays DISABLED (no behavior change)
// ---------------------------------------------------------------------------
test('C1-D safety: MAMBAFX_IDENTITY_EVIDENCE_ENABLED unset -> DISABLED, no SAT call', async (t) => {
  const sat = await startFakeSat(); t.after(() => sat.close());
  const srv = await bootMfx(t, {
    MAMBAFX_IDENTITY_EVIDENCE_TOKEN: DEDICATED_TOKEN,
    DERIV_IDENTITY_EVIDENCE_SECRET: EVIDENCE_SECRET,
    SUPER_AI_TRADER_URL: sat.base,
  });
  const r = await getIdentity(srv);
  assert.equal(r.body.state, 'DISABLED');
  assert.equal(r.body.reason, 'identity_evidence_disabled');
  assert.equal(sat.state.requests.length, 0);
});
