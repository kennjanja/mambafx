// Phase 12.1 — cross-process end-to-end (mocked, isolated temp DB):
//   finalized MambaFX signal -> satSignalBridge (real fetch)
//   -> Super AI Trader POST /v1/sources/MAMBAFX/instructions (real server)
//   -> 202 ACCEPTED + stored with MAMBAFX provenance.
// No Deriv, no purchase. Spawns the Python server with a temp DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import nodeCrypto from 'node:crypto';

import { SatSignalBridge, BrowserDedupStore, BRIDGE_RESULT } from '../../src/integration/satSignalBridge.js';

if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = nodeCrypto.webcrypto;

const ST_ROOT = process.env.SAT_REPO || 'C:\\Users\\Administrator\\super-ai-trader';
const PY = process.env.SAT_PYTHON || path.join(ST_ROOT, '.venv', 'Scripts', 'python.exe');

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

test('end-to-end: finalized signal -> bridge -> real SAT endpoint -> 202 accepted', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-e2e-'));
  const port = await freePort();
  const runner = path.join(dir, 'boot_server.py');
  const dbPath = path.join(dir, 'executions.sqlite3');
  writeFileSync(runner, `
import os, sys
sys.path.insert(0, r'${ST_ROOT}')
import super_ai_trader.server as srv
from super_ai_trader.store import Store
class TmpStore(Store):
    def __init__(self, path=None):
        super().__init__(r'${dbPath}')
srv.Store = TmpStore
os.environ['SUPER_AI_TRADER_HOST'] = '127.0.0.1'
os.environ['SUPER_AI_TRADER_PORT'] = '${port}'
os.environ['SUPER_AI_TRADER_TOKEN'] = '${'g'.repeat(40)}'
os.environ['MAMBAFX_API_TOKEN'] = '${'m'.repeat(40)}'
os.environ['MAMBAFX_INSTRUCTION_INGEST_ENABLED'] = '1'
srv.run_server()
`, 'utf8');

  const child = spawn(PY, [runner], { cwd: ST_ROOT, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch {} });

  // wait for /health
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(base + '/health'); if (r.status === 200) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(up, 'Super AI Trader server did not start');

  globalThis.localStorage = memLocalStorage();
  const dedup = new BrowserDedupStore('e2e-dedup');
  const bridge = new SatSignalBridge(
    { baseUrl: base, token: 'm'.repeat(40), enabled: true, dedupKey: 'e2e-dedup', timeoutMs: 5000 },
    { dedup, fetchImpl: globalThis.fetch },
  );
  const sig = { symbol: '1HZ100V', direction: 1, epoch: 1700000000, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' };
  const r = await bridge.submitFinalizedSignal(sig);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED, JSON.stringify(r));
  assert.equal(r.http_status, 202);
  assert.equal(r.body.source_id, 'MAMBAFX');
  assert.equal(r.body.execution_status, 'NOT_EXECUTED');

  // duplicate: second submit from the same bridge is deduped locally (no second POST)
  const r2 = await bridge.submitFinalizedSignal(sig);
  assert.equal(r2.result, BRIDGE_RESULT.DUPLICATE);

  // A fresh bridge (restart) with the same persisted dedup must also not resubmit.
  const bridge2 = new SatSignalBridge(
    { baseUrl: base, token: 'm'.repeat(40), enabled: true, dedupKey: 'e2e-dedup', timeoutMs: 5000 },
    { dedup: new BrowserDedupStore('e2e-dedup'), fetchImpl: globalThis.fetch },
  );
  const r3 = await bridge2.submitFinalizedSignal(sig);
  assert.equal(r3.result, BRIDGE_RESULT.DUPLICATE);
});

test('end-to-end auth failure: wrong token -> AUTH_FAILED (no purchase, no state change)', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-e2e-auth-'));
  const port = await freePort();
  const runner = path.join(dir, 'boot_server.py');
  writeFileSync(runner, `
import os, sys
sys.path.insert(0, r'${ST_ROOT}')
import super_ai_trader.server as srv
from super_ai_trader.store import Store
class TmpStore(Store):
    def __init__(self, path=None):
        super().__init__(r'${path.join(dir, 'executions.sqlite3')}')
srv.Store = TmpStore
os.environ['SUPER_AI_TRADER_HOST'] = '127.0.0.1'
os.environ['SUPER_AI_TRADER_PORT'] = '${port}'
os.environ['SUPER_AI_TRADER_TOKEN'] = '${'g'.repeat(40)}'
os.environ['MAMBAFX_API_TOKEN'] = '${'m'.repeat(40)}'
os.environ['MAMBAFX_INSTRUCTION_INGEST_ENABLED'] = '1'
srv.run_server()
`, 'utf8');
  const child = spawn(PY, [runner], { cwd: ST_ROOT, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(base + '/health'); if (r.status === 200) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(up);
  globalThis.localStorage = memLocalStorage();
  const bridge = new SatSignalBridge(
    { baseUrl: base, token: 'wrong-token', enabled: true, dedupKey: 'auth-dedup', timeoutMs: 5000 },
    { dedup: new BrowserDedupStore('auth-dedup'), fetchImpl: globalThis.fetch },
  );
  const r = await bridge.submitFinalizedSignal({ symbol: '1HZ100V', direction: -1, epoch: 1700000001, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' });
  assert.equal(r.result, BRIDGE_RESULT.AUTH_FAILED);
});
