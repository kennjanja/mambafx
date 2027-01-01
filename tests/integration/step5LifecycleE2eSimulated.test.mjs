// STEP 5 — L4 SIMULATED end-to-end lifecycle (cross-repository test).
//
//   MambaFX prediction
//     -> REAL PreparationOrchestrator.prepareAndSubmit (real PreparationManager
//        + temp SQLite + TEST-ONLY mock readiness verifier)
//     -> REAL SatInstructionClient HTTP submit -> REAL SAT server ingestion
//        (validate_step2_payload + Store.add_step2_instruction, temp DB)
//     -> SIMULATED lifecycle on SAT (step5_harness_cli: real proposal_validation
//        + durable proposal-ID registry + immutable trade_binding; simulated
//        purchase/contract/settlement; evidence_kind="simulated")
//     -> REAL SAT feedback outbox + signing (HMAC over the raw JSON body)
//     -> REAL MambaFX FeedbackReceiver (signature accepted; replay rejected;
//        tampered rejected; schema validated)
//     -> REAL MambaFX FeedbackCorrelator (lifecycle display state: SETTLED)
//
// No Deriv, no browser, no purchase. The SAT DEMO verifier is
// NoEvidenceDemoAccountVerifier -> UNAVAILABLE; no TestSessionAuthorization is
// minted; genuine DEMO purchase stays BLOCKED.
//
// Staged under SAT `super_ai_trader/_step5_stage/`; approved destination:
// C:\Users\Administrator\mambafx\tests\integration\step5LifecycleE2eSimulated.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const MFX_ROOT = process.env.MFX_ROOT || 'C:\\Users\\Administrator\\mambafx';
const ST_ROOT = process.env.SAT_REPO || 'C:\\Users\\Administrator\\super-ai-trader';
const PY = process.env.SAT_PYTHON || path.join(ST_ROOT, '.venv', 'Scripts', 'python.exe');
const satPython = (() => { try { execFileSync(PY, ['--version'], { stdio: 'ignore' }); return PY; } catch { return 'python'; } })();
const mod = (rel) => import(pathToFileURL(path.join(MFX_ROOT, rel)).href);

const { createPreparationOrchestrator } = await mod('src/integration/preparationOrchestrator.mjs');
const { adaptStrategyPrediction } = await mod('src/integration/preparationInstructionAdapter.mjs');
const { SatInstructionClient, DedupStore, FeedbackCorrelator, LIFECYCLE_STATES } =
  await mod('src/integration/satInstructionClient.mjs');
const { openPreparationDatabase, PreparationRepository } = await mod('src/preparation/persistence/preparationRepository.mjs');
const { PreparationManager } = await mod('src/preparation/manager/preparationManager.mjs');
const { createMockReadinessVerifier } = await mod('src/preparation/readiness/readinessVerifier.mjs');
const { FeedbackReceiver, ReplayStore, FEEDBACK_SIGNATURE_HEADER, FEEDBACK_TIMESTAMP_HEADER } =
  await mod('src/integration/feedbackReceiver.mjs');
const ev = await import(pathToFileURL(path.join(ST_ROOT, 'super_ai_trader', '_step5_stage', 'step5_evidence.mjs')).href);

const MAMBAFX_TOKEN = 'm'.repeat(40);
const FEEDBACK_SECRET = 's'.repeat(64);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

async function bootSat(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sat-s5-e2e-'));
  const port = await freePort();
  const child = spawn(satPython, ['-m', 'super_ai_trader._step5_stage.step5_sat_server_boot',
    path.join(dir, 'executions.sqlite3'), String(port), 'g'.repeat(40), MAMBAFX_TOKEN], {
    cwd: ST_ROOT, env: { ...process.env, PYTHONPATH: ST_ROOT }, stdio: 'ignore',
  });
  t.after(() => {
    try { child.kill(); } catch {}
    for (let i = 0; i < 5; i += 1) { try { rmSync(dir, { recursive: true, force: true }); return; } catch {} }
  });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 300; i += 1) {
    try { const r = await fetch(base + '/health'); if (r.status === 200) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(up, 'SAT server did not start');
  return { base, dir, dbPath: path.join(dir, 'executions.sqlite3') };
}

async function bootMfx(t, satBase) {
  const prepDir = mkdtempSync(path.join(tmpdir(), 'mfx-s5-e2e-'));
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
function pred(family, iidHex) {
  const base = {
    source: 'MAMBAFX', finalized: true, prediction_id: 'pred-s5-' + iidHex.slice(0, 8),
    strategy_id: 'MAMBAFX_STEP5_SIM', instruction_id: 'mfxp-' + iidHex, symbol: '1HZ100V', direction: 'RISE',
    contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', stake: 2, currency: 'USD',
    duration: 5, duration_unit: 't', account_mode: 'DEMO',
    created_at: iso(NOW - 1000), expires_at: iso(NOW + 120000), epoch: 1700000000,
  };
  if (family === 'DIGITS') return { ...base, contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, symbol: '1HZ10V', barrier: 7 };
  if (family === 'HIGH_LOW') return { ...base, contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', selected_tick: 3 };
  return base;
}

function satRows(dbPath) {
  return JSON.parse(execFileSync(satPython, ['-c', `
import sys, json
sys.path.insert(0, r'${ST_ROOT}')
from super_ai_trader.store import Store
s = Store(r'${dbPath}')
rows = [dict(r) for r in s.list_executions(limit=500)]
print(json.dumps([{"id": r["instruction_id"], "state": r["state"],
  "instruction": json.loads(r["instruction_json"]),
  "report": json.loads(r["report_json"] or "{}")} for r in rows]))
`], { cwd: ST_ROOT, encoding: 'utf8' }));
}

function satHarness(storePath, instructionId) {
  const out = execFileSync(satPython, ['-m', 'super_ai_trader._step5_stage.step5_harness_cli',
    '--store', storePath, '--instruction', instructionId, '--scenario', 'normal', '--outcome', 'WON',
    '--secret', FEEDBACK_SECRET], {
    cwd: ST_ROOT, env: { ...process.env, PYTHONPATH: ST_ROOT }, encoding: 'utf8',
  });
  return JSON.parse((out || '').trim().split('\n').pop());
}

test('STEP5 L4 simulated end-to-end lifecycle across the three contract families', async (t) => {
  const sat = await bootSat(t);
  const orch = await bootMfx(t, sat.base);
  const sink = new ev.Step5EvidenceSink(path.join(sat.dir, 'evidence'));

  const cases = [
    ['UP_DOWN', pred('UP_DOWN', 'a'.repeat(32))],
    ['DIGITS', pred('DIGITS', 'b'.repeat(32))],
    ['HIGH_LOW', pred('HIGH_LOW', 'c'.repeat(32))],
  ];
  for (const [idx, [family, p]] of cases.entries()) {
    // 1. REAL MambaFX orchestrator -> HTTP -> REAL SAT ingestion.
    const prepared = await orch.prepareAndSubmit(p);
    assert.equal(prepared.ok, true, 'prepareAndSubmit failed: ' + JSON.stringify(prepared).slice(0, 600));
    assert.ok(['ACCEPTED', 'DUPLICATE'].includes(prepared.sat_result), JSON.stringify(prepared.sat_result));

    const rows = satRows(sat.dbPath);
    const row = rows.find((r) => r.id === p.instruction_id);
    assert.ok(row, 'SAT must persist the ingested instruction');
    assert.equal(row.state, 'VALIDATED');
    assert.equal(row.report.execution_status, 'NOT_EXECUTED');
    assert.equal(row.instruction.contract_family, family);
    assert.equal(row.instruction.instruction_id, p.instruction_id);

    // 2. SIMULATED lifecycle on SAT (real binding/registry; simulated purchase).
    const out = satHarness(sat.dbPath, p.instruction_id);
    assert.equal(out.ok, true, 'simulated lifecycle failed: ' + JSON.stringify(out).slice(0, 600));
    assert.equal(out.evidence_kind, 'simulated');
    assert.equal(out.genuine_demo, false);
    assert.equal(out.account_verification.account_mode, 'UNAVAILABLE');
    assert.equal(out.account_verification.verified, false);
    assert.equal(out.account_verification.test_session_authorization_minted, false);
    assert.equal(out.account_verification.genuine_demo_purchase, 'BLOCKED');
    const res = out.result;
    assert.ok(res.proposal_id, 'proposal_id present');
    assert.ok(res.contract_id, 'contract_id present');
    assert.ok(res.purchase_id, 'purchase_id present');
    assert.equal(res.settlement.evidence_kind, 'simulated');
    assert.equal(res.settlement.genuine_demo, false);
    assert.ok(res.lifecycle.includes('PROPOSAL_ID_RESERVED'));
    assert.ok(res.lifecycle.includes('CONTRACT_ID_BOUND'));
    assert.ok(res.lifecycle.includes('SETTLED'));
    assert.ok(res.feedback_signed, 'signed feedback present');

    // 3. REAL MambaFX feedback receiver: signed accepted, replay rejected, tamper rejected.
    const body = res.feedback_signed.body; // exact signed bytes
    const ts = String(res.feedback_signed.timestamp);
    const sig = String(res.feedback_signed.signature);
    const replayPath = path.join(sat.dir, `replay-${family}.json`);
    const receiver = new FeedbackReceiver({ enabled: true, secret: FEEDBACK_SECRET, replayStore: new ReplayStore(replayPath) });
    const headers = { 'content-type': 'application/json', [FEEDBACK_TIMESTAMP_HEADER]: ts, [FEEDBACK_SIGNATURE_HEADER]: sig };
    const first = await receiver.handleRequest({ headers, rawBody: body });
    assert.equal(first.status, 200, 'valid signed feedback must be accepted: ' + JSON.stringify(first).slice(0, 500));
    assert.equal(first.body.acknowledged, true);
    assert.equal(first.body.instruction_id, p.instruction_id);
    const second = await receiver.handleRequest({ headers, rawBody: body });
    assert.equal(second.status, 409, 'replayed feedback must be rejected');
    assert.equal(second.body.error, 'replay_detected');
    const tamperedBody = body.replace(/"contract_id":"[^"]+"/, '"contract_id":"tampered-contract-id"');
    assert.notEqual(tamperedBody, body, 'tamper must change the signed body');
    const tampered = await new FeedbackReceiver({ enabled: true, secret: FEEDBACK_SECRET, replayStore: new ReplayStore(path.join(sat.dir, `replay-t-${family}.json`)) })
      .handleRequest({ headers, rawBody: tamperedBody });
    assert.equal(tampered.status, 401, 'tampered feedback must be rejected');
    assert.equal(tampered.body.error, 'invalid_signature');

    // 4. REAL MambaFX lifecycle display state (FeedbackCorrelator keyed by instruction id).
    const correlator = new FeedbackCorrelator();
    const applied = correlator.apply(JSON.parse(body));
    assert.equal(applied.applied, true, 'correlator apply failed: ' + JSON.stringify(applied).slice(0, 400));
    assert.equal(correlator.stateFor(p.instruction_id), 'CONTRACT_SETTLED');
    assert.ok(LIFECYCLE_STATES.includes(correlator.stateFor(p.instruction_id)));

    sink.add(ev.buildSimulatedRecord({
      testId: ev.makeTestId(ev.LAYER_SIMULATED_E2E, family, idx + 1),
      family, contractType: row.instruction.contract_type, instructionId: p.instruction_id,
      preparationId: prepared.preparation_id || row.instruction.preparation_id || null,
      idempotencyKey: prepared.idempotency_key || row.instruction.idempotency_key || null,
      fingerprint: row.instruction.configuration_fingerprint || prepared.fingerprint || null,
      proposalId: res.proposal_id, purchaseId: res.purchase_id, contractId: res.contract_id,
      lifecycle: res.lifecycle, settlement: res.settlement,
      feedbackVerification: { accepted: first.status, replay: second.body.error, tamperedStatus: tampered.status, hmac: true },
      recoveryOutcome: 'not_needed', result: ev.RESULT_PASS,
      accountVerificationOutcome: out.account_verification.account_mode,
    }));
  }

  const summary = sink.summarize();
  assert.equal(summary.total, 3);
  assert.equal(summary.counts.PASS, 3);
  assert.equal(summary.genuine_demo_records, 0);
  assert.ok(sink.records().every((r) => r.evidence_kind === 'simulated' && r.genuine_demo === false));
  const written = sink.write('step5-l4-simulated-e2e-evidence.json');
  assert.ok(written);
}, { timeout: 240000 });
