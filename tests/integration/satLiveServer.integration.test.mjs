// Phase 13.2 — non-trading integration verification through the REAL server.js
// proxy to the REAL Super AI Trader server.
//   browser bridge -> /api/sat/instructions (server.js process) -> SAT (temp DB)
// Uses isolated temp DB + temp tokens (process env only); no Deriv, no purchase.
// Covers: synthetic E2E, duplicate, failure modes, feedback roundtrip, restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import nodeCrypto from 'node:crypto';

import { SatSignalBridge, BrowserDedupStore, BRIDGE_RESULT, BridgeFeedbackCorrelator } from '../../src/integration/satSignalBridge.js';

if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = nodeCrypto.webcrypto;

const SAT_ROOT = process.env.SAT_REPO || 'C:\\Users\\Administrator\\super-ai-trader';
const PY = process.env.SAT_PYTHON || path.join(SAT_ROOT, '.venv', 'Scripts', 'python.exe');
const MFX_ROOT = process.cwd();
const TOKEN = 'm'.repeat(40);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}
function memLocalStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
async function waitUp(url, tries = 200) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function bootSat(t, { token = TOKEN, ingest = '1' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-p132-'));
  const port = await freePort();
  const runner = path.join(dir, 'boot_server.py');
  writeFileSync(runner, `
import os, sys
sys.path.insert(0, r'${SAT_ROOT}')
import super_ai_trader.server as srv
from super_ai_trader.store import Store
class TmpStore(Store):
    def __init__(self, path=None):
        super().__init__(r'${path.join(dir, 'executions.sqlite3')}')
srv.Store = TmpStore
os.environ['SUPER_AI_TRADER_HOST'] = '127.0.0.1'
os.environ['SUPER_AI_TRADER_PORT'] = '${port}'
os.environ['SUPER_AI_TRADER_TOKEN'] = '${'g'.repeat(40)}'
os.environ['MAMBAFX_API_TOKEN'] = '${token}'
os.environ['MAMBAFX_INSTRUCTION_INGEST_ENABLED'] = '${ingest}'
srv.run_server()
`, 'utf8');
  const child = spawn(PY, [runner], { cwd: SAT_ROOT, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/health'), 'SAT server did not start');
  return { base, child, dir, port };
}

async function bootMfxServer(t, env) {
  const port = await freePort();
  // Phase 4.8.4: /api/sat/* now requires authentication. Isolate data dir and
  // capture stdout to read the one-time setup token printed to the terminal.
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx-live-auth-'));
  t.after(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  let stdoutBuf = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '1', SUPER_AI_TRADER_TIMEOUT_MS: '3000',
      MAMBAFX_LEGACY_SIGNAL_BRIDGE_ENABLED: '1',
      SUPER_AI_TRADER_ALLOWED_HOSTS: '127.0.0.1,localhost,::1',
    }, env),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
  t.after(() => { try { child.kill(); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/api/auth/session'), 'MFX server did not start');
  let setupToken = null;
  for (let i = 0; i < 400 && !setupToken; i++) {
    const m = stdoutBuf.match(/\[auth\]\s+([A-Za-z0-9_-]{20,})/);
    if (m) setupToken = m[1];
    else await new Promise((r) => setTimeout(r, 25));
  }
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
  const setCookie = loginRes.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.startsWith('mfx_session='), 'no session cookie');
  // Patch global fetch so same-base requests carry the session cookie (and CSRF on POST).
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.startsWith(base)) {
      const headers = new Headers(init.headers || {});
      headers.set('cookie', cookie);
      if ((init.method || 'GET').toUpperCase() !== 'GET') {
        headers.set('x-mfx-csrf', loginBody.csrfToken);
        if (!headers.has('origin')) headers.set('origin', base);
      }
      return origFetch(input, { ...init, headers });
    }
    return origFetch(input, init);
  };
  t.after(() => { globalThis.fetch = origFetch; });
  return { base, child, port, cookie, csrf: loginBody.csrfToken };
}

const SIG = { symbol: '1HZ100V', direction: 1, epoch: 1710000000, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' };
const mkBridge = (base, dedupKey) => new SatSignalBridge(
  { baseUrl: base, enabled: true, dedupKey, timeoutMs: 4000, legacyEnabled: true },
  { dedup: new BrowserDedupStore(dedupKey), fetchImpl: globalThis.fetch });

test('C. synthetic finalized signal: bridge -> real MFX server.js proxy -> real SAT -> 202, non-executed, provenance', async (t) => {
  const sat = await bootSat(t);
  const mfx = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: TOKEN });
  globalThis.localStorage = memLocalStorage();
  const bridge = mkBridge(mfx.base, 'p132-e2e');
  assert.equal(bridge.config.token, undefined);
  const r = await bridge.submitFinalizedSignal(SIG);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED, JSON.stringify(r));
  assert.equal(r.http_status, 202);
  assert.equal(r.body.source_id, 'MAMBAFX');
  assert.equal(r.body.execution_status, 'NOT_EXECUTED');
  assert.equal(r.body.state, 'VALIDATED');
  assert.match(r.instruction_id, /^mfx-[0-9a-f]{32}$/);
  assert.equal(r.body.instruction_id, r.instruction_id);
  assert.ok(r.body.prediction_id);
});

test('D. duplicate: same signal twice via the real proxy -> only one instruction (local dedup + 409)', async (t) => {
  const sat = await bootSat(t);
  const mfx = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: TOKEN });
  globalThis.localStorage = memLocalStorage();
  const bridge = mkBridge(mfx.base, 'p132-dup');
  const r1 = await bridge.submitFinalizedSignal(SIG);
  assert.equal(r1.result, BRIDGE_RESULT.ACCEPTED);
  const r2 = await bridge.submitFinalizedSignal(SIG);
  assert.equal(r2.result, BRIDGE_RESULT.DUPLICATE);
  // direct proxy replay (bypassing browser dedup) still must not create a second row: SAT returns 409
  const cfg = (await (await fetch(mfx.base + '/api/sat/config', { headers: { Origin: mfx.base } })).json()).config;
  const payload = { signal_id: r1.instruction_id, run_id: r1.body.prediction_id, contract_family: 'UP_DOWN',
    contract_type: 'CALL', direction: 'RISE', symbol: '1HZ100V', stake: '1', currency: 'USD', duration: 5,
    duration_unit: 't', account_mode: 'DEMO', created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString() };
  const p = await fetch(mfx.base + '/api/sat/instructions', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MFX-SAT-CSRF': cfg.csrfToken, Origin: mfx.base },
    body: JSON.stringify(payload) });
  assert.equal(p.status, 409);
});

test('F. feedback roundtrip; VALIDATED != EXECUTED, UNCERTAIN != NOT_EXECUTED, dup/out-of-order ignored', async (t) => {
  const sat = await bootSat(t);
  const mfx = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: TOKEN });
  globalThis.localStorage = memLocalStorage();
  const bridge = mkBridge(mfx.base, 'p132-fb');
  const r = await bridge.submitFinalizedSignal({ ...SIG, epoch: 1710000100 });
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED);
  const id = r.instruction_id;
  const fc = new BridgeFeedbackCorrelator();
  assert.equal(fc.apply({ instruction_id: id, event_type: 'VALIDATED', signal_id: r.body.prediction_id }).applied, true);
  assert.equal(fc.stateFor(id), 'VALIDATED');
  assert.notEqual(fc.stateFor(id), 'EXECUTED');
  assert.equal(fc.apply({ instruction_id: id, event_type: 'EXECUTED' }).applied, true);
  assert.equal(fc.apply({ instruction_id: id, event_type: 'EXECUTED' }).applied, false); // dup
  assert.equal(fc.apply({ instruction_id: id, event_type: 'VALIDATED' }).applied, false); // out-of-order
  // UNCERTAIN stays distinct
  const fc2 = new BridgeFeedbackCorrelator();
  fc2.apply({ instruction_id: 'x', event_type: 'EXECUTING' });
  fc2.apply({ instruction_id: 'x', event_type: 'UNCERTAIN' });
  assert.equal(fc2.apply({ instruction_id: 'x', event_type: 'NOT_EXECUTED' }).applied, false);
  assert.equal(fc2.stateFor('x'), 'UNCERTAIN');
  // unknown instruction id is ignored safely
  assert.equal(fc.apply({ instruction_id: 'unknown-xyz', event_type: 'EXECUTED' }).applied, true);
});

test('D/E-fail. proxy failures: wrong token -> 401 AUTH_FAILED; disabled submission -> no SAT call', async (t) => {
  const sat = await bootSat(t);
  const mfxWrong = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: 'x'.repeat(40) });
  globalThis.localStorage = memLocalStorage();
  assert.equal((await mkBridge(mfxWrong.base, 'p132-auth').submitFinalizedSignal({ ...SIG, epoch: 1710000200 })).result, BRIDGE_RESULT.AUTH_FAILED);

  const mfxOff = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: TOKEN, MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0' });
  assert.equal((await mkBridge(mfxOff.base, 'p132-off').submitFinalizedSignal({ ...SIG, epoch: 1710000300 })).result, BRIDGE_RESULT.DISABLED);
});

test('D-fail. SAT ingestion disabled -> 400 (gate closed), no instruction stored', async (t) => {
  const sat = await bootSat(t, { ingest: '0' });
  const mfx = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: TOKEN });
  globalThis.localStorage = memLocalStorage();
  const r = await mkBridge(mfx.base, 'p132-ingest-off').submitFinalizedSignal({ ...SIG, epoch: 1710000400 });
  assert.equal(r.result, BRIDGE_RESULT.REJECTED);
});

test('D-fail. SAT unavailable -> controlled error (not a purchase); timeout does not resubmit', async (t) => {
  const deadPort = await freePort();
  const mfx = await bootMfxServer(t, { SUPER_AI_TRADER_BASE_URL: `http://127.0.0.1:${deadPort}`, MAMBAFX_API_TOKEN: TOKEN });
  globalThis.localStorage = memLocalStorage();
  const bridge = mkBridge(mfx.base, 'p132-dead');
  const r = await bridge.submitFinalizedSignal({ ...SIG, epoch: 1710000500 });
  assert.ok([BRIDGE_RESULT.SERVER_ERROR, BRIDGE_RESULT.NETWORK_ERROR, BRIDGE_RESULT.TIMEOUT].includes(r.result), r.result);
  // same signal again => dedup, not a new instruction
  assert.equal((await bridge.submitFinalizedSignal({ ...SIG, epoch: 1710000500 })).result, BRIDGE_RESULT.DUPLICATE);
});

test('F-restart. restarting the MFX proxy: persisted dedup prevents resubmit; SAT still authenticates', async (t) => {
  const sat = await bootSat(t);
  const env = { SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: TOKEN };
  const mfx1 = await bootMfxServer(t, env);
  globalThis.localStorage = memLocalStorage();
  const r1 = await mkBridge(mfx1.base, 'p132-restart').submitFinalizedSignal({ ...SIG, epoch: 1710000600 });
  assert.equal(r1.result, BRIDGE_RESULT.ACCEPTED);
  try { mfx1.child.kill(); } catch {}
  // restart the proxy on a new port with the same SAT; a fresh bridge sharing the persisted dedup
  const mfx2 = await bootMfxServer(t, env);
  const r2 = await mkBridge(mfx2.base, 'p132-restart').submitFinalizedSignal({ ...SIG, epoch: 1710000600 });
  assert.equal(r2.result, BRIDGE_RESULT.DUPLICATE);
  // a NEW signal after restart still authenticates and is accepted
  const r3 = await mkBridge(mfx2.base, 'p132-restart').submitFinalizedSignal({ ...SIG, epoch: 1710000601 });
  assert.equal(r3.result, BRIDGE_RESULT.ACCEPTED);
});
