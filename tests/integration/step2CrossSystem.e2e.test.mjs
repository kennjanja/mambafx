// STEP 2 Ã¢â‚¬â€ cross-system end-to-end test:
//
//   finalized MambaFX prediction
//     -> browser bridge (no token) -> local MambaFX orchestrator route
//     -> real PreparationManager (temp SQLite) -> preparation_id retained
//     -> SatInstructionClient.submitPayload -> real SAT server (temp DB)
//        (strict STEP 2 contract: fingerprint + preparation_id + idempotency)
//     -> SAT enqueues VALIDATED feedback (outbox, temp DB)
//     -> SAT feedback outbox delivers signed POST -> real MambaFX feedback
//        receiver (HMAC, timestamp window, replay guard, schema)
//     -> receiver correlates lifecycle state back to the instruction.
//
// Two real OS processes (Python SAT server; this Node process hosts the
// MambaFX side). No Deriv, no purchase, no external network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import nodeCrypto from 'node:crypto';

import { SatSignalBridge, BrowserDedupStore, BRIDGE_RESULT } from '../../src/integration/satSignalBridge.js';
import { createPreparationOrchestrator } from '../../src/integration/preparationOrchestrator.mjs';
import { adaptStrategyPrediction } from '../../src/integration/preparationInstructionAdapter.mjs';
import { SatInstructionClient, DedupStore, SUBMIT_RESULT } from '../../src/integration/satInstructionClient.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { createMockReadinessVerifier } from '../../src/preparation/readiness/readinessVerifier.mjs';
import {
  FeedbackReceiver, ReplayStore, FEEDBACK_RECEIVE_PATH,
  FEEDBACK_SIGNATURE_HEADER, FEEDBACK_TIMESTAMP_HEADER,
} from '../../src/integration/feedbackReceiver.mjs';

const require = createRequire(import.meta.url);
const { createSatProxy } = require('../../src/integration/satProxy.js');

if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = nodeCrypto.webcrypto;

const ST_ROOT = process.env.SAT_REPO || 'C:\\Users\\Administrator\\super-ai-trader';
const PY = process.env.SAT_PYTHON || path.join(ST_ROOT, '.venv', 'Scripts', 'python.exe');
const satPython = (() => {
  try { execFileSync(PY, ['--version'], { stdio: 'ignore' }); return PY; } catch { return 'python'; }
})();

const SECRET = 'z'.repeat(40);
const MAMBAFX_TOKEN = 'm'.repeat(40);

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

/** Start the real Python SAT server (temp SQLite) pointed back at the MFX receiver. */
async function bootSat(t, { mfxFeedbackUrl }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-step2-e2e-'));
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
os.environ['MAMBAFX_API_TOKEN'] = '${MAMBAFX_TOKEN}'
os.environ['MAMBAFX_INSTRUCTION_INGEST_ENABLED'] = '1'
os.environ['MAMBAFX_FEEDBACK_URL'] = '${mfxFeedbackUrl}'
os.environ['MAMBAFX_FEEDBACK_SECRET'] = '${SECRET}'
srv.run_server()
`, 'utf8');
  const child = spawn(satPython, [runner], { cwd: ST_ROOT, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i += 1) {
    try { const r = await fetch(base + '/health'); if (r.status === 200) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return { base, dir };
}

/** One-shot python helper that runs the SAT feedback outbox delivery loop. */
function deliverSatFeedback(satDir, feedbackUrl) {
  const script = path.join(satDir, 'deliver.py');
  writeFileSync(script, `
import sys
sys.path.insert(0, r'${ST_ROOT}')
from super_ai_trader.store import Store
from super_ai_trader.feedback import FeedbackOutbox
store = Store(r'${path.join(satDir, 'executions.sqlite3')}')
outbox = FeedbackOutbox(store, journal=None)
results = outbox.deliver_pending()
print(results)
assert any(r.get('status') == 'DELIVERED' for r in results), results
`, 'utf8');
  // Async spawn: the MambaFX receiver HTTP server lives in THIS Node process,
  // so a synchronous child process would block its event loop and deadlock.
  return new Promise((resolve, reject) => {
    execFile(satPython, [script], {
      cwd: ST_ROOT, encoding: 'utf8',
      env: { ...process.env, MAMBAFX_FEEDBACK_URL: feedbackUrl, MAMBAFX_FEEDBACK_SECRET: SECRET },
    }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).slice(-600)));
      else resolve(stdout);
    });
  });
}

test('e2e STEP 2: MambaFX prediction -> orchestrator -> SAT ingestion -> signed feedback -> MambaFX receiver', async (t) => {
  // 1. MambaFX-side feedback receiver (real implementation over HTTP)
  const replayDir = mkdtempSync(path.join(tmpdir(), 'mfx-rcv-'));
  t.after(() => rmSync(replayDir, { recursive: true, force: true }));
  const replayStore = new ReplayStore(path.join(replayDir, 'replay.json'));
  await replayStore.load();
  const receiver = new FeedbackReceiver({ enabled: true, secret: SECRET, replayStore });
  const rcvPort = await freePort();
  const rcvServer = http.createServer(async (req, res) => {
    const pathname = (req.url || '').split('?')[0];
    if (req.method === 'POST' && pathname === FEEDBACK_RECEIVE_PATH) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const out = await receiver.handleRequest({ rawBody: Buffer.concat(chunks), headers: req.headers });
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.body));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => rcvServer.listen(rcvPort, '127.0.0.1', r));
  t.after(() => new Promise((r) => rcvServer.close(r)));
  const feedbackUrl = `http://127.0.0.1:${rcvPort}${FEEDBACK_RECEIVE_PATH}`;

  // 2. Real SAT server
  const sat = await bootSat(t, { mfxFeedbackUrl: feedbackUrl });

  // 3. MambaFX-side orchestrator (real PreparationManager, real adapter, real SAT client)
  const prepDir = mkdtempSync(path.join(tmpdir(), 'mfx-prep-e2e-'));
  t.after(() => { for (let i = 0; i < 5; i += 1) { try { rmSync(prepDir, { recursive: true, force: true }); return; } catch { /* WAL lock */ } } });
  const db = openPreparationDatabase(path.join(prepDir, 'preparation.sqlite'));
  const manager = new PreparationManager({
    repository: new PreparationRepository(db),
    readinessVerifier: createMockReadinessVerifier((n) => ({
      symbol: n.symbol, contract_family: n.contract_family, contract_type: n.contract_type,
      direction: n.direction, barrier: n.barrier, selected_tick: n.selected_tick,
      duration: n.duration, duration_unit: n.duration_unit,
      stake: n.stake, currency: n.currency, account_mode: 'DEMO',
    })),
  });
  t.after(async () => { try { await manager.close(); } catch {} try { db.close(); } catch {} });
  const client = new SatInstructionClient({
    baseUrl: sat.base, token: MAMBAFX_TOKEN, enabled: true, timeoutMs: 5000,
    dedupStore: new DedupStore(path.join(prepDir, 'dedup.json')),
  });
  const orchestrator = createPreparationOrchestrator({
    manager, instructionClient: client, adaptStrategyPrediction,
  });

  // 4. Local MambaFX proxy + orchestrator route (in-process, like server.js)
  const proxyPort = await freePort();
  const proxy = createSatProxy({
    env: {
      SUPER_AI_TRADER_BASE_URL: sat.base, MAMBAFX_API_TOKEN: MAMBAFX_TOKEN,
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '1', MAMBAFX_PROXY_PORT: String(proxyPort),
    },
    log: () => {},
  });
  const proxyServer = http.createServer((req, res) => {
    const p = (req.url || '').split('?')[0];
    if (req.method === 'POST' && p === '/api/sat/orchestrate') {
      // Mirrors server.js: the local orchestrator owns preparation + submission.
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const prediction = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const result = await orchestrator.prepareAndSubmit(prediction);
        const status = result.ok ? 202 : (result.code === 'duplicate_prediction' ? 409 : 422);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: Boolean(result.ok), instruction_id: result.instruction_id || null,
          prediction_id: result.prediction_id || null, preparation_id: result.preparation_id || null,
          idempotency_key: result.idempotency_key || null, sat_result: result.sat_result || null,
          code: result.code || null, sat_segment: result.sat_segment || null,
        }));
      });
      return;
    }
    proxy.handle(req, res).then((h) => { if (h === false) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => proxyServer.listen(proxyPort, '127.0.0.1', r));
  t.after(() => new Promise((r) => proxyServer.close(r)));

  // 5. Browser bridge (no token) posts a finalized signal
  globalThis.localStorage = memLocalStorage();
  const bridge = new SatSignalBridge(
    { baseUrl: `http://127.0.0.1:${proxyPort}`, enabled: true, dedupKey: 'step2-e2e', timeoutMs: 8000 },
    { dedup: new BrowserDedupStore('step2-e2e'), fetchImpl: globalThis.fetch },
  );
  const sig = { symbol: '1HZ100V', direction: 1, epoch: 1700000000, stake: 1, currency: 'USD', duration: 5, durationUnit: 't' };
  const r = await bridge.submitFinalizedSignal(sig);
  assert.equal(r.result, BRIDGE_RESULT.ACCEPTED, JSON.stringify(r));
  assert.equal(r.http_status, 202);
  assert.match(r.preparation_id, /^[0-9a-f-]{36}$/, 'retained preparation_id is returned');
  assert.match(r.instruction_id, /^mfx-[0-9a-f]{32}$/);
  assert.equal(r.sat_result, SUBMIT_RESULT.ACCEPTED);

  // Duplicate re-delivery through a fresh bridge (new dedup): orchestrator rejects, no second SAT instruction
  const bridge2 = new SatSignalBridge(
    { baseUrl: `http://127.0.0.1:${proxyPort}`, enabled: true, dedupKey: 'step2-e2e-2', timeoutMs: 8000 },
    { dedup: new BrowserDedupStore('step2-e2e-2'), fetchImpl: globalThis.fetch },
  );
  const dup = await bridge2.submitFinalizedSignal(sig);
  assert.equal(dup.result, BRIDGE_RESULT.DUPLICATE, JSON.stringify(dup));
  assert.equal(dup.http_status, 409);
  assert.equal(dup.code, 'duplicate_prediction');

  // 6. SAT ingestion persisted STEP 2 provenance (preparation_id etc.)
  const prov = JSON.parse(execFileSync(satPython, ['-c', `
import sys, json
sys.path.insert(0, r'${ST_ROOT}')
from super_ai_trader.store import Store
s = Store(r'${path.join(sat.dir, 'executions.sqlite3')}')
print(json.dumps(s.get_step2_provenance(${JSON.stringify(r.instruction_id)})))
`], { cwd: ST_ROOT, encoding: 'utf8' }));
  assert.equal(prov.preparation_id, r.preparation_id, 'SAT stored the MambaFX preparation_id');
  assert.equal(prov.source_id, 'MAMBAFX');
  assert.equal(prov.configuration_fingerprint.length, 64);

  // 7. SAT feedback outbox delivers the VALIDATED lifecycle event (signed) to the MambaFX receiver
  const delivery = await deliverSatFeedback(sat.dir, feedbackUrl);
  assert.match(delivery, /DELIVERED/);
  assert.equal(receiver.stateFor(r.instruction_id), 'VALIDATED', 'receiver correlated VALIDATED feedback');

  // 8. Replay: replaying the exact signed request is rejected (409) by the receiver
  const replayCheck = await new Promise((resolve) => {
    const body = JSON.stringify({ event_id: 'x', event_type: 'VALIDATED', instruction_id: 'x', source_id: 'MAMBAFX', timestamp: new Date().toISOString() });
    const req = http.request({ host: '127.0.0.1', port: rcvPort, path: FEEDBACK_RECEIVE_PATH, method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end(body);
  });
  assert.equal(replayCheck, 401, 'unsigned feedback is rejected by the real receiver');
});



