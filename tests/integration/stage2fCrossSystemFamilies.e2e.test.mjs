// STEP 3 / Stage 2F -- cross-system e2e for DIGITS/DIGIT_MATCH and
// HIGH_LOW/HIGH_LOW_TICKS: MambaFX orchestrator -> real SAT Step-2 ingestion.
// Localhost only, temp DBs, no Deriv/purchase.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createPreparationOrchestrator } from '../../src/integration/preparationOrchestrator.mjs';
import { adaptStrategyPrediction } from '../../src/integration/preparationInstructionAdapter.mjs';
import { SatInstructionClient, DedupStore, SUBMIT_RESULT } from '../../src/integration/satInstructionClient.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { createMockReadinessVerifier } from '../../src/preparation/readiness/readinessVerifier.mjs';

const ST_ROOT = process.env.SAT_REPO || 'C:\\Users\\Administrator\\super-ai-trader';
const PY = process.env.SAT_PYTHON || path.join(ST_ROOT, '.venv', 'Scripts', 'python.exe');
const satPython = (() => { try { execFileSync(PY, ['--version'], { stdio: 'ignore' }); return PY; } catch { return 'python'; } })();
const MAMBAFX_TOKEN = 'm'.repeat(40);
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}
async function bootSat(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-2f-e2e-'));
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
async function bootMfx(t, satBase) {
  const prepDir = mkdtempSync(path.join(tmpdir(), 'mfx-2f-e2e-'));
  t.after(() => { for (let i = 0; i < 5; i += 1) { try { rmSync(prepDir, { recursive: true, force: true }); return; } catch {} } });
  const db = openPreparationDatabase(path.join(prepDir, 'preparation.sqlite'));
  const manager = new PreparationManager({
    repository: new PreparationRepository(db),
    readinessVerifier: createMockReadinessVerifier((n) => ({
      symbol: n.symbol, contract_family: n.contract_family, contract_type: n.contract_type,
      direction: n.direction, barrier: n.barrier, selected_tick: n.selected_tick, parameters: n.parameters,
      duration: n.duration, duration_unit: n.duration_unit,
      stake: n.stake, currency: n.currency, account_mode: 'DEMO',
    })),
  });
  t.after(async () => { try { await manager.close(); } catch {} try { db.close(); } catch {} });
  const client = new SatInstructionClient({
    baseUrl: satBase, token: MAMBAFX_TOKEN, enabled: true, timeoutMs: 5000,
    dedupStore: new DedupStore(path.join(prepDir, 'dedup.json')),
  });
  return createPreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction });
}
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
function pred(over = {}) {
  const id = 'mfxp-' + Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32);
  return {
    source: 'MAMBAFX', finalized: true, prediction_id: 'pred-2f-' + id.slice(5, 21),
    strategy_id: 'MAMBAFX_2F_RUN', instruction_id: id, symbol: '1HZ100V', direction: 'RISE',
    contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', stake: 2, currency: 'USD',
    duration: 5, duration_unit: 't', account_mode: 'DEMO',
    created_at: iso(NOW - 1000), expires_at: iso(NOW + 60000), epoch: 1700000000, ...over,
  };
}

test('e2e Stage 2F: DIGITS/DIGIT_MATCH and HIGH_LOW/HIGH_LOW_TICKS are ingested by the real SAT server', async (t) => {
  const sat = await bootSat(t);
  const orch = await bootMfx(t, sat.base);
  const cases = [
    pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, symbol: '1HZ10V', barrier: 7 }),
    pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: 3 }),
  ];
  for (const p of cases) {
    const r = await orch.prepareAndSubmit(p);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(['ACCEPTED', 'DUPLICATE'].includes(r.sat_result), JSON.stringify(r));
  }
  // SAT persisted the instructions with the correct family/type.
  const out = JSON.parse(execFileSync(satPython, ['-c', `
import sys, json
sys.path.insert(0, r'${ST_ROOT}')
from super_ai_trader.store import Store
s = Store(r'${path.join(sat.dir, 'executions.sqlite3')}')
rows = [dict(r) for r in s.list_executions(limit=500)]
print(json.dumps([{"id": r["instruction_id"], "family": json.loads(r["instruction_json"]).get("contract_family"),
  "type": json.loads(r["instruction_json"]).get("contract_type"),
  "params": json.loads(r["instruction_json"]).get("parameters"),
  "tick": json.loads(r["instruction_json"]).get("selected_tick")} for r in rows]))
`], { cwd: ST_ROOT, encoding: 'utf8' }));
  const fams = out.map((x) => x.family).sort();
  assert.deepEqual(fams, ['DIGITS', 'HIGH_LOW']);
  const dm = out.find((x) => x.family === 'DIGITS');
  assert.equal(dm.type, 'DIGIT_MATCH');
  assert.equal(dm.params.target_digit, 7);
  const hl = out.find((x) => x.family === 'HIGH_LOW');
  assert.equal(hl.type, 'HIGH_LOW_TICKS');
  assert.equal(hl.tick, 3);
});
