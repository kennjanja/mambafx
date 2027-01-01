// Phase 4.9 (Workstream A) — Authenticated Preparation API integration.
// Exercises the REAL server.js HTTP path (not the router in isolation):
//   /api/preparation/{health,preparations,preparations/:id,history,status,cancel}
// Covers: auth (401), CSRF (403), Host/Origin, body limits, malformed JSON,
// invalid instruction, cancellation auth, no lease/fencing/repository leaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

const MFX_ROOT = process.cwd();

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

// Boots the real server.js on a free loopback port with an isolated data dir.
async function bootMfx(t) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx49-api-'));
  let stdoutBuf = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir,
      MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
      SUPER_AI_TRADER_TIMEOUT_MS: '3000',
      SUPER_AI_TRADER_ALLOWED_HOSTS: '127.0.0.1,localhost,::1',
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
  // Phase 4.9.3 F-03: wait (bounded) for the child to exit, then retry the cleanup (Windows holds
  // SQLite WAL/SHM handles briefly after process exit). Only the exact mkdtemp dir is removed.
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
  let setupToken = null;
  const m = stdoutBuf.match(/\[auth\]\s+([A-Za-z0-9_-]{20,})/);
  if (m) setupToken = m[1];
  assert.ok(setupToken, 'setup token not printed by server');
  const setupRes = await fetch(base + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MFX-Setup': '1', Origin: base },
    body: JSON.stringify({ token: setupToken, username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(setupRes.status, 200, 'initial setup failed');
  const loginRes = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(loginRes.status, 200, 'login failed');
  const loginBody = await loginRes.json();
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  return { base, port, cookie, csrf: loginBody.csrfToken };
}

// A valid normalized instruction shape accepted by the PreparationManager path.
function validInstruction(over = {}) {
  return {
    instruction_id: 'p49-api-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    strategy_id: 'phase49-test',
    symbol: '1HZ10V',
    contract_family: 'DIGITS',
    contract_type: 'DIGIT_MATCH',
    barrier: 8,
    duration: 1,
    duration_unit: 't',
    stake: 1,
    currency: 'USD',
    account_mode: 'DEMO',
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30_000).toISOString(),
    ...over,
  };
}

// Authenticated request helper (session cookie + CSRF + Origin).
function authed(base, cookie, csrf) {
  return (pathname, init = {}) => {
    const headers = new Headers(init.headers || {});
    if (cookie) headers.set('cookie', cookie);
    if ((init.method || 'GET').toUpperCase() !== 'GET') {
      if (csrf) headers.set('x-mfx-csrf', csrf);
      if (!headers.has('origin')) headers.set('origin', base);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    return fetch(base + pathname, { ...init, headers });
  };
}

test('Phase 4.9 A1: unauthenticated GET and POST return 401 (health, history, status, create, cancel)', async (t) => {
  const { base } = await bootMfx(t);
  for (const [method, p] of [
    ['GET', '/api/preparation/health'], ['GET', '/api/preparation/history'], ['GET', '/api/preparation/status'],
    ['POST', '/api/preparation/preparations'], ['POST', '/api/preparation/cancel'],
  ]) {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.equal(r.status, 401, `${method} ${p} must be 401 without a session`);
  }
});

test('Phase 4.9 A2: authenticated GET succeeds (health, status, history)', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const health = await call('/api/preparation/health');
  assert.equal(health.status, 200);
  const hb = await health.json();
  assert.equal(hb.ok, true);
  assert.equal(hb.execution_authorized, false);
  assert.equal(hb.readiness_verifier_unavailable, true, 'production must report readiness verification unavailable');
  const status = await call('/api/preparation/status');
  assert.equal(status.status, 200);
  const history = await call('/api/preparation/history');
  assert.equal(history.status, 200);
  assert.ok(Array.isArray((await history.json()).history));
});

test('Phase 4.9 A3: invalid CSRF on POST returns 403; no mutation occurs', async (t) => {
  const { base, cookie } = await bootMfx(t);
  // cookie present but NO csrf header -> 403
  const r = await fetch(base + '/api/preparation/preparations', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: base }, body: JSON.stringify(validInstruction()),
  });
  assert.equal(r.status, 403, 'POST without CSRF must be refused');
  // wrong csrf header -> 403
  const r2 = await fetch(base + '/api/preparation/preparations', {
    method: 'POST', headers: { cookie, 'x-mfx-csrf': 'wrong-token', 'content-type': 'application/json', origin: base }, body: JSON.stringify(validInstruction()),
  });
  assert.equal(r2.status, 403, 'POST with wrong CSRF must be refused');
});

test('Phase 4.9 A4: valid CSRF POST reaches the manager (create + retrieve)', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const ins = validInstruction();
  const create = await call('/api/preparation/preparations', { method: 'POST', body: JSON.stringify(ins) });
  const body = await create.json();
  assert.ok([200, 202].includes(create.status), 'valid authenticated POST should be accepted, got ' + create.status + ' ' + JSON.stringify(body));
  assert.equal(body.ok, true);
  const id = body.preparation_id || (body.preparation && body.preparation.preparation_id);
  assert.ok(id, 'response must carry preparation_id');
  const get = await call(`/api/preparation/preparations/${id}`);
  assert.equal(get.status, 200);
  const gb = await get.json();
  assert.equal(gb.ok, true);
});

test('Phase 4.9 A5: invalid Host and invalid Origin are rejected', async (t) => {
  const portal = await bootMfx(t);
  const { base, cookie, csrf } = portal;
  const call = authed(base, cookie, csrf);
  // Node's fetch rewrites the Host header, so forge it with http.request.
  const http = await import('node:http');
  const badHost = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: portal.port, path: '/api/preparation/health', method: 'GET', headers: { cookie, host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
    r.on('error', reject); r.end();
  });
  assert.ok(badHost === 400 || badHost === 403, 'invalid Host must be rejected, got ' + badHost);
  const badOrigin = await call('/api/preparation/preparations', { method: 'POST', headers: { origin: 'http://evil.example' }, body: JSON.stringify(validInstruction()) });
  assert.ok(badOrigin.status === 400 || badOrigin.status === 403, 'invalid Origin must be rejected, got ' + badOrigin.status);
});

test('Phase 4.9 A6: oversized JSON body (>16KB) is rejected without a crash', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const huge = validInstruction({ note: 'x'.repeat(20 * 1024) });
  const r = await call('/api/preparation/preparations', { method: 'POST', body: JSON.stringify(huge) });
  assert.ok(r.status === 413 || r.status === 400, 'oversized JSON must be rejected, got ' + r.status);
});

test('Phase 4.9 A7: malformed JSON and invalid instruction are rejected (400)', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const malformed = await call('/api/preparation/preparations', { method: 'POST', body: '{not-json' });
  assert.equal(malformed.status, 400, 'malformed JSON must be 400');
  const invalid = await call('/api/preparation/preparations', { method: 'POST', body: JSON.stringify({ nonsense: true }) });
  assert.ok(invalid.status === 400 || invalid.status === 422, 'invalid instruction must be 400/422, got ' + invalid.status);
});

test('Phase 4.9 A8: cancellation requires authentication and CSRF', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  // no session -> 401
  const noAuth = await fetch(base + '/api/preparation/cancel', { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ preparation_id: 'x' }) });
  assert.equal(noAuth.status, 401);
  // session but no CSRF -> 403
  const noCsrf = await fetch(base + '/api/preparation/cancel', { method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: base }, body: JSON.stringify({ preparation_id: 'x' }) });
  assert.equal(noCsrf.status, 403);
  // authenticated + CSRF, unknown id -> 404 (controlled)
  const call = authed(base, cookie, csrf);
  const unknown = await call('/api/preparation/cancel', { method: 'POST', body: JSON.stringify({ preparation_id: 'does-not-exist' }) });
  assert.ok(unknown.status === 404 || unknown.status === 200, 'controlled cancel response, got ' + unknown.status);
});

test('Phase 4.9 A9: responses never expose lease, fencing token, DB path, repository or secrets', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const health = await (await call('/api/preparation/health')).text();
  const create = await call('/api/preparation/preparations', { method: 'POST', body: JSON.stringify(validInstruction()) });
  const createText = await create.text();
  const all = health + createText;
  for (const forbidden of ['fencing_token', 'lease_owner_id', 'lease_acquired_at', 'lease_expires_at', 'preparation.sqlite', 'auth.sqlite', 'mfx_session']) {
    assert.ok(!all.includes(forbidden), `response must not expose "${forbidden}"`);
  }
});
// Phase 4.9.3 F-01: malformed / double-decoded identifiers must produce a controlled 400,
// never a generic 500. server.js decodes the pathname once; a raw "%25" arrives at the
// route as a bare "%", which must be rejected as invalid_id rather than throwing.
test('Phase 4.9.3 F-01: malformed percent-encoding returns controlled 400; valid encoded ids still work', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  for (const [method, p] of [
    ['GET', '/api/preparation/preparations/%25'],
    ['GET', '/api/preparation/requests/%25'],
    ['POST', '/api/preparation/requests/%25/cancel'],
  ]) {
    const r = await call(p, { method, body: method === 'POST' ? '{}' : undefined });
    assert.equal(r.status, 400, `${method} ${p} must be a controlled 400, got ${r.status}`);
    const b = await r.json();
    assert.equal(b.ok, false);
    assert.equal(b.error, 'invalid_id');
  }
  // Server-level malformed encoding stays 400 invalid_url.
  for (const p of ['/api/preparation/preparations/%E0%A4%A', '/api/preparation/preparations/%ZZ']) {
    const r = await call(p);
    assert.equal(r.status, 400, `malformed ${p} must be 400`);
    const b = await r.json();
    assert.equal(b.error, 'invalid_url');
  }
  // Valid percent-encoded identifiers continue to decode (unknown id -> controlled 404, not 500).
  const validEncoded = await call('/api/preparation/preparations/abc%31');
  assert.equal(validEncoded.status, 404);
  const validCancel = await call('/api/preparation/requests/abc%31/cancel', { method: 'POST', body: '{}' });
  assert.ok([404, 409].includes(validCancel.status), 'valid encoded cancel must be controlled, got ' + validCancel.status);
  // Authentication is still enforced on the malformed path (no session -> 401).
  const noAuth = await fetch(base + '/api/preparation/preparations/%25');
  assert.equal(noAuth.status, 401);
});
// Phase 4.9.3 F-07: the production readiness banner must be identical across health, scheduler,
// status and the POST /preparations response (no mock banner leaking in production).
test('Phase 4.9.3 F-07: production readiness banner is consistent across API responses', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const health = await (await call('/api/preparation/health')).json();
  const sched = await (await call('/api/preparation/scheduler')).json();
  const status = await (await call('/api/preparation/status')).json();
  const post = await (await call('/api/preparation/preparations', { method: 'POST', body: JSON.stringify(validInstruction()) })).json();
  const banner = health.scheduler.banner;
  assert.equal(banner, 'PRODUCTION_READINESS - DTRADER VERIFIER UNAVAILABLE');
  assert.equal(sched.scheduler.banner, banner);
  assert.equal(status.scheduler.banner, banner);
  assert.equal(post.scheduler.banner, banner, 'POST response must report the production banner');
  assert.equal(post.scheduler.banner.indexOf('MOCK_READINESS_ONLY'), -1);
  // Readiness/authorization state unchanged.
  assert.equal(health.readiness_verifier_unavailable, true);
  assert.equal(health.execution_authorized, false);
});
// Phase 4.9.3 F-02: public scheduler responses must not expose the raw internal preparation record.
// Only the explicit public allowlist (outcome/outcome.record public fields) may appear.
test('Phase 4.9.3 F-02: scheduler responses expose only approved public fields (no internal record)', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const call = authed(base, cookie, csrf);
  const ins = validInstruction({ instruction_id: 'f02-probe-1', idempotency_key: 'idem-f02-secret' });
  const post = await call('/api/preparation/preparations', { method: 'POST', body: JSON.stringify(ins) });
  const postText = await post.text();
  await new Promise((r) => setTimeout(r, 400));
  const schedText = await (await call('/api/preparation/scheduler')).text();
  const historyText = await (await call('/api/preparation/history')).text();
  for (const [name, body] of [['POST', postText], ['GET scheduler', schedText], ['GET history', historyText]]) {
    for (const forbidden of ['normalized_instruction', 'idempotency_key', 'browser_context_id', 'browser_page_id', 'fencing_token', 'lease_owner_id', 'lease_acquired_at', 'lease_expires_at', 'owner_id', 'idem-f02-secret', '"original"']) {
      assert.equal(body.includes(forbidden), false, `${name} must not expose ${forbidden}`);
    }
  }
  // Legitimate public outcome diagnostics remain available.
  const sched = JSON.parse(schedText);
  assert.ok(Array.isArray(sched.scheduler.recent));
  assert.ok(sched.scheduler.recent.length >= 1, 'scheduler must report recent job history');
  const entry = sched.scheduler.recent[sched.scheduler.recent.length - 1];
  assert.ok(entry.outcome && typeof entry.outcome === 'object');
  assert.ok(typeof entry.outcome.outcome === 'string');
  assert.equal(entry.outcome.outcome, 'not_ready');
  assert.equal(entry.outcome.failure_reason, 'readiness_verifier_unavailable');
  assert.equal(entry.outcome.record && entry.outcome.record.status, 'NOT_READY');
  assert.equal(entry.outcome.record.preparation_ready_means, 'configuration_verified_only_not_execution_authorized');
});