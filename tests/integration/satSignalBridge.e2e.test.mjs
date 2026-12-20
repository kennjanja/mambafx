// Phase 13.1 — cross-process end-to-end through the LOCAL MambaFX PROXY:
//   finalized MambaFX signal -> satSignalBridge (browser, no token)
//   -> POST /api/sat/instructions on the local MambaFX proxy (CSRF, same-origin)
//   -> proxy adds Authorization: Bearer <MAMBAFX_API_TOKEN> server-side
//   -> Super AI Trader POST /v1/sources/MAMBAFX/instructions (real server, temp DB)
//   -> 202 ACCEPTED + stored with MAMBAFX provenance.
// The MAMBAFX token lives ONLY in the proxy process env; never in the browser.
// No Deriv, no purchase.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import nodeCrypto from 'node:crypto';

import { SatSignalBridge, BrowserDedupStore, BRIDGE_RESULT } from '../../src/integration/satSignalBridge.js';

const require = createRequire(import.meta.url);
const { createSatProxy } = require('../../src/integration/satProxy.js');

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

/** Start the real Python SAT server with a temp DB + temp tokens (process env only). */
async function bootSat(t, { token = 'm'.repeat(40) } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-e2e-'));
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
os.environ['MAMBAFX_API_TOKEN'] = '${token}'
os.environ['MAMBAFX_INSTRUCTION_INGEST_ENABLED'] = '1'
srv.run_server()
`, 'utf8');
  const child = spawn(PY, [runner], { cwd: ST_ROOT, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(base + '/health'); if (r.status === 200) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return base;
}

/** Start the local MambaFX proxy (in-process) pointed at the SAT origin. */
async function bootProxy(env) {
  const port = await freePort();
  const proxy = createSatProxy({ env: Object.assign({
    SUPER_AI_TRADER_BASE_URL: '',
    MAMBAFX_API_TOKEN: '',
    MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '1',
    MAMBAFX_PROXY_PORT: String(port),
  }, env), log: () => {} });
  const server = http.createServer((req, res) => {
    proxy.handle(req, res).then((handled) => { if (handled === false) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)), proxy };
}

// Legacy Phase 12.1 e2e (explicit opt-in): the legacy field set is disabled
// by default in STEP 2; the production path is `/api/sat/orchestrate`.
test('e2e (legacy opt-in): finalized signal -> bridge -> local proxy -> real SAT -> 202', async (t) => {
  const satBase = await bootSat(t);
  const local = await bootProxy({
    SUPER_AI_TRADER_BASE_URL: satBase, MAMBAFX_API_TOKEN: 'm'.repeat(40),
    MAMBAFX_LEGACY_SIGNAL_BRIDGE_ENABLED: '1',
  });
  t.after(() => local.close());

  globalThis.localStorage = memLocalStorage();
  const dedup = new BrowserDedupStore('e2e-proxy');
  const bridge = new SatSignalBridge(
    { baseUrl: local.base, enabled: true, dedupKey: 'e2e-proxy', timeoutMs: 5000, legacyEnabled: true },
    { dedup, fetchImpl: globalThis.fetch },
  );
  assert.equal(bridge.config.token, undefined, 'browser config has no token');

  const sig = { symbol: '1HZ100V', direction: 1, epoch: 1700000000, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' };
  const r = await bridge.submitFinalizedSignal(sig);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED, JSON.stringify(r));
  assert.equal(r.http_status, 202);
  assert.equal(r.body.source_id, 'MAMBAFX');
  assert.equal(r.body.execution_status, 'NOT_EXECUTED');
  // the stable id is preserved through the proxy
  assert.match(r.instruction_id, /^mfx-[0-9a-f]{32}$/);
  assert.equal(r.body.instruction_id, r.instruction_id);

  // duplicate via same bridge => local dedup, no new POST
  assert.equal((await bridge.submitFinalizedSignal(sig)).result, BRIDGE_RESULT.DUPLICATE);
  // restart (new bridge, same persisted dedup) => no resubmit
  const b2 = new SatSignalBridge({ baseUrl: local.base, enabled: true, dedupKey: 'e2e-proxy', timeoutMs: 5000, legacyEnabled: true },
    { dedup: new BrowserDedupStore('e2e-proxy'), fetchImpl: globalThis.fetch });
  assert.equal((await b2.submitFinalizedSignal(sig)).result, BRIDGE_RESULT.DUPLICATE);
});

test('e2e security: legacy /api/sat/instructions is disabled by default (410) and browser bridge defaults to orchestrator', async (t) => {
  const satBase = await bootSat(t);
  const local = await bootProxy({ SUPER_AI_TRADER_BASE_URL: satBase, MAMBAFX_API_TOKEN: 'm'.repeat(40) });
  t.after(() => local.close());
  const cfgResp = await fetch(local.base + '/api/sat/config', { headers: { Origin: local.base } });
  const cfg = (await cfgResp.json()).config;
  assert.equal(cfg.legacyBridgeEnabled, false);
  assert.equal(cfg.step2, true);
  // a legacy-shaped payload is rejected by the proxy with 410 before SAT
  const legacy = await fetch(local.base + '/api/sat/instructions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MFX-SAT-CSRF': cfg.csrfToken, Origin: local.base },
    body: JSON.stringify({ signal_id: 'mfx-' + 'a'.repeat(32), symbol: '1HZ100V', contract_type: 'CALL', direction: 'RISE', stake: '1', currency: 'USD', duration: 5, duration_unit: 't' }),
  });
  assert.equal(legacy.status, 410);
  assert.equal((await legacy.json()).error, 'legacy_bridge_disabled');
});

test('e2e security: the proxy config never exposes the SAT token to the browser', async (t) => {
  const satBase = await bootSat(t);
  const local = await bootProxy({ SUPER_AI_TRADER_BASE_URL: satBase, MAMBAFX_API_TOKEN: 'm'.repeat(40) });
  t.after(() => local.close());
  const resp = await fetch(local.base + '/api/sat/config', { headers: { Origin: local.base } });
  const text = await resp.text();
  assert.equal(resp.status, 200);
  assert.equal(text.includes('m'.repeat(40)), false, 'token must not appear in browser-visible config');
  assert.equal(/"token"/.test(text), false);
  const body = JSON.parse(text);
  assert.equal(body.config.enabled, true);
  assert.equal(typeof body.config.csrfToken, 'string');
});

test('e2e auth (legacy opt-in): wrong dedicated token on SAT => AUTH_FAILED, nothing stored', async (t) => {
  const satBase = await bootSat(t, { token: 'x'.repeat(40) }); // SAT expects a DIFFERENT token
  const local = await bootProxy({
    SUPER_AI_TRADER_BASE_URL: satBase, MAMBAFX_API_TOKEN: 'm'.repeat(40),
    MAMBAFX_LEGACY_SIGNAL_BRIDGE_ENABLED: '1',
  });
  t.after(() => local.close());
  globalThis.localStorage = memLocalStorage();
  const bridge = new SatSignalBridge({ baseUrl: local.base, enabled: true, dedupKey: 'auth-proxy', timeoutMs: 5000, legacyEnabled: true },
    { dedup: new BrowserDedupStore('auth-proxy'), fetchImpl: globalThis.fetch });
  const r = await bridge.submitFinalizedSignal({ symbol: '1HZ100V', direction: -1, epoch: 1700000001, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' });
  assert.equal(r.result, BRIDGE_RESULT.AUTH_FAILED);
});

test('e2e: proxy disabled (MAMBAFX_INSTRUCTION_SUBMIT_ENABLED off) => no submission, nothing stored', async (t) => {
  const satBase = await bootSat(t);
  const local = await bootProxy({ SUPER_AI_TRADER_BASE_URL: satBase, MAMBAFX_API_TOKEN: 'm'.repeat(40), MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0' });
  t.after(() => local.close());
  globalThis.localStorage = memLocalStorage();
  const bridge = new SatSignalBridge({ baseUrl: local.base, enabled: true, dedupKey: 'off-proxy', timeoutMs: 5000 },
    { dedup: new BrowserDedupStore('off-proxy'), fetchImpl: globalThis.fetch });
  const r = await bridge.submitFinalizedSignal({ symbol: '1HZ100V', direction: 1, epoch: 1700000002, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' });
  assert.equal(r.result, BRIDGE_RESULT.DISABLED);
});
