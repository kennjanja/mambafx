// STEP 4 — Unified MambaFX application acceptance tests.
// Covers: SAT supervisor single-instance/fail-closed/graceful-stop semantics,
// server-side legacy purchase-path fence, and the authenticated unified status
// endpoint (DISARMED, SAT sole execution authority, no purchase capability).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { createSatSupervisor, SAT_SUPERVISOR_STATE } from '../../src/integration/satSupervisor.mjs';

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

async function bootMfx(t, extraEnv = {}) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx-step4-'));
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
      SUPER_AI_TRADER_SUPERVISE: '0',
      ...extraEnv,
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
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
  return { base, port, cookie, csrf: loginBody.csrfToken };
}

// ---------------- Supervisor unit tests ----------------

test('STEP4 supervisor: disabled by default and never spawns SAT', async () => {
  let spawned = 0;
  const sup = createSatSupervisor({ enabled: false, satRepoDir: MFX_ROOT, spawnFn: () => { spawned += 1; return new EventEmitter(); } });
  const st = await sup.start();
  assert.equal(st.state, SAT_SUPERVISOR_STATE.DISABLED);
  assert.equal(spawned, 0);
  assert.equal(st.execution_authorized, false);
  assert.equal(st.purchase_capability, false);
});

function fakeChild() {
  const c = new EventEmitter();
  c.pid = 4242;
  c.killed = false;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = () => { c.killed = true; c.emit('exit', 0, 'SIGTERM'); return true; };
  return c;
}

test('STEP4 supervisor: single-instance start spawns exactly one SAT authority and reports AVAILABLE', async () => {
  let spawnCount = 0;
  const child = fakeChild();
  const sup = createSatSupervisor({
    enabled: true, satRepoDir: MFX_ROOT,
    spawnFn: () => { spawnCount += 1; return child; },
    healthFn: async () => ({ ok: true, statusCode: 200 }),
    startTimeoutMs: 2000,
  });
  const [a, b] = await Promise.all([sup.start(), sup.start()]);
  assert.equal(a.state, SAT_SUPERVISOR_STATE.AVAILABLE);
  assert.equal(b.state, SAT_SUPERVISOR_STATE.AVAILABLE);
  assert.equal(spawnCount, 1, 'duplicate start must not spawn a second SAT authority');
  const st = await sup.start();
  assert.equal(st.state, SAT_SUPERVISOR_STATE.AVAILABLE);
  assert.equal(spawnCount, 1);
  assert.equal(st.execution_authorized, false);
  const stopped = await sup.stop();
  assert.equal(stopped.state, SAT_SUPERVISOR_STATE.STOPPED);
});

test('STEP4 supervisor: failed health check fails closed (UNAVAILABLE, never READY)', async () => {
  const child = fakeChild();
  const sup = createSatSupervisor({
    enabled: true, satRepoDir: MFX_ROOT,
    spawnFn: () => child,
    healthFn: async () => ({ ok: false, statusCode: 0, error: 'down' }),
    startTimeoutMs: 400,
  });
  const st = await sup.start();
  assert.equal(st.state, SAT_SUPERVISOR_STATE.UNAVAILABLE);
  assert.equal(st.execution_authorized, false);
  assert.equal(st.purchase_capability, false);
  await sup.stop();
});

test('STEP4 supervisor: missing SAT repo fails closed without spawning', async () => {
  let spawned = 0;
  const sup = createSatSupervisor({ enabled: true, satRepoDir: path.join(MFX_ROOT, 'no-such-sat-repo'), spawnFn: () => { spawned += 1; return fakeChild(); } });
  const st = await sup.start();
  assert.equal(st.state, SAT_SUPERVISOR_STATE.UNAVAILABLE);
  assert.equal(st.last_error, 'sat_repo_missing');
  assert.equal(spawned, 0);
});

// ---------------- Server-side legacy fence + unified status ----------------

test('STEP4 server: legacy purchase routes are fenced server-side (410 delegation to SAT)', async (t) => {
  const { base } = await bootMfx(t);
  for (const p of ['/ws/otp', '/ws/buy', '/ws/proposal', '/api/legacy/otp', '/api/legacy/buy', '/api/legacy/proposal']) {
    const r = await fetch(base + p, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 410, `${p} should be fenced with 410`);
    const j = await r.json();
    assert.equal(j.error, 'legacy_execution_retired');
    assert.equal(j.delegate_to, 'super_ai_trader');
    assert.equal(j.execution_authority, 'super_ai_trader');
  }
});

test('STEP4 server: /api/unified/status requires auth and reports DISARMED SAT-authority state', async (t) => {
  const { base, cookie } = await bootMfx(t);
  const unauth = await fetch(base + '/api/unified/status', { headers: { Origin: base } });
  assert.equal(unauth.status, 401, 'unified status must be session-gated');

  const r = await fetch(base + '/api/unified/status', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.application, 'mambafx-unified');
  assert.equal(j.execution_authority, 'super_ai_trader');
  assert.equal(j.safety.disarmed, true);
  assert.equal(j.safety.execution_authorized, false);
  assert.equal(j.safety.purchase_capability, false);
  assert.equal(j.legacy_execution.retired, true);
  assert.equal(j.legacy_execution.purchase_capability, false);
  // Supervisor disabled in default test env; must NOT claim AVAILABLE/READY.
  assert.equal(j.sat_supervisor.state, 'DISABLED');
  assert.equal(j.sat_supervisor.execution_authorized, false);
});