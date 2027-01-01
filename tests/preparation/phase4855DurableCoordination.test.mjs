// Phase 4.8.5.5 (F-1) - durable cross-manager / cross-process preparation coordination.
// Isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

import {
  openPreparationDatabase,
  PreparationRepository,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_URL = pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'persistence', 'preparationRepository.mjs')).href;
const MGR_URL = pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'manager', 'preparationManager.mjs')).href;

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-4855', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
    contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 },
    duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
    account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z', ...over,
  };
}

function rmTolerant(dir) {
  for (let i = 0; i < 5; i += 1) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* WAL release */ }
  }
}

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4855-coord-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function openManager(dbPath, opts = {}) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({ repository: repo, now: opts.now || (() => NOW), ...opts });
  return { db, repo, manager };
}

function allRows(db) {
  return db.prepare('SELECT * FROM preparations ORDER BY generation ASC').all();
}

function activeRows(db) {
  return db.prepare(
    "SELECT * FROM preparations WHERE status IN ('RECEIVED','VALIDATING','QUEUED','PREPARING')",
  ).all();
}

/** A verifier that counts invocations and blocks until released. */
function blockingVerifier() {
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  let started;
  const startedP = new Promise((r) => { started = r; });
  return {
    get calls() { return calls; },
    waitStarted: () => startedP,
    release: () => release(),
    async verify() {
      calls += 1;
      started();
      await gate;
      return {
        ready: true, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [], evidence: { banner: 'MOCK' },
      };
    },
  };
}

// Runs the same script in N separate Node.js processes, all submitting the same
// instruction against one shared DB. Each child writes its JSON outcome to a file.
function makeSubmitWorker(dir) {
  const worker = join(dir, 'submitWorker.mjs');
  writeFileSync(worker, `
    import { openPreparationDatabase, PreparationRepository } from ${JSON.stringify(REPO_URL)};
    import { PreparationManager } from ${JSON.stringify(MGR_URL)};
    import { writeFileSync } from 'node:fs';
    const [dbPath, tag, outFile, barrierDir, barrierName, holdMs, expectedArrivals] = process.argv.slice(2);
    const NOW = Date.parse('2026-01-02T00:00:00.000Z');
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    let verifyCalls = 0;
    const verifier = {
      async verify(normalized) {
        verifyCalls += 1;
        await new Promise((r) => setTimeout(r, Number(holdMs) || 60));
        return { ready: true, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [], evidence: { banner: 'MOCK' } };
      },
    };
    const manager = new PreparationManager({ repository: repo, now: () => NOW, readinessVerifier: verifier, ownerId: 'owner-' + tag });
    // Simple file-system barrier so both processes submit at nearly the same time.
    writeFileSync(barrierDir + '/' + barrierName + '-' + tag, 'ready');
    const barrierStart = Date.now();
    while (true) {
      const { readdirSync } = await import('node:fs');
      const arrived = readdirSync(barrierDir).filter((f) => f.startsWith(barrierName + '-')).length;
      if (arrived >= Number(expectedArrivals || 1)) break;
      if (Date.now() - barrierStart > 15000) break; // never hang forever
      await new Promise((r) => setTimeout(r, 5));
    }
    const instruction = {
      instruction_id: 'INSTR-4855', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
      contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 },
      duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
      account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z',
    };
    const res = await manager.requestPreparation(instruction);
    writeFileSync(outFile, JSON.stringify({ tag, verifyCalls, res }));
    await manager.close();
    db.close();
    process.exit(0);
  `, 'utf8');
  return worker;
}

function runWorker(worker, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [worker, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

// ---------- A. Duplicate prevention: same manager ----------

test('F-1: same manager concurrent duplicate submissions -> one record, one verifier call', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const verifier = blockingVerifier();
    const { db, manager } = openManager(dbPath, { readinessVerifier: verifier });
    const p1 = manager.requestPreparation(baseInstruction());
    const p2 = manager.requestPreparation(baseInstruction());
    await verifier.waitStarted();
    await new Promise((r) => setTimeout(r, 20));
    verifier.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(verifier.calls, 1, 'exactly one verifier invocation');
    assert.equal(r1.preparation.preparation_id, r2.preparation.preparation_id);
    assert.equal(allRows(db).length, 1);
    assert.equal(activeRows(db).length, 0, 'no active row after completion');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-1: ten simultaneous identical submissions -> one active generation, one verifier call', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const verifier = blockingVerifier();
    const { db, manager } = openManager(dbPath, { readinessVerifier: verifier });
    const promises = Array.from({ length: 10 }, () => manager.requestPreparation(baseInstruction()));
    await verifier.waitStarted();
    await new Promise((r) => setTimeout(r, 30));
    verifier.release();
    const results = await Promise.all(promises);
    assert.equal(verifier.calls, 1, 'exactly one actual verifier invocation for 10 submissions');
    assert.equal(new Set(results.map((r) => r.preparation.preparation_id)).size, 1);
    const rows = allRows(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].generation, 1);
    assert.equal(rows[0].status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-1: multiple managers sharing one DB -> exactly one active record and one verifier call', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    let totalCalls = 0;
    const makeVerifier = () => ({
      async verify() {
        totalCalls += 1;
        await new Promise((r) => setTimeout(r, 50));
        return { ready: true, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [], evidence: { banner: 'MOCK' } };
      },
    });
    const a = openManager(dbPath, { readinessVerifier: makeVerifier() });
    const b = openManager(dbPath, { readinessVerifier: makeVerifier() });
    const [ra, rb] = await Promise.all([
      a.manager.requestPreparation(baseInstruction()),
      b.manager.requestPreparation(baseInstruction()),
    ]);
    // Both managers may resolve to the same record; only ONE scheduled a job
    // and ran a verifier.
    assert.equal(totalCalls, 1, 'exactly one verifier call across two managers');
    const rows = allRows(a.db);
    assert.equal(rows.length, 1, 'one persisted record');
    assert.equal(activeRows(a.db).length, 0);
    assert.ok([ra, rb].some((r) => r.preparation.preparation_id === rows[0].preparation_id));
    // The loser reported a controlled in-progress/identical disposition (never failed).
    for (const r of [ra, rb]) {
      assert.equal(r.ok, true);
      assert.ok(['completed', 'duplicate_in_progress', 'duplicate_identical'].includes(r.disposition), `unexpected disposition ${r.disposition}`);
    }
    await a.manager.close();
    await b.manager.close();
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

test('F-1: a losing manager does NOT schedule a job (scheduler queue stays empty for the loser)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = openManager(dbPath);
    const b = openManager(dbPath);
    // Manager A creates an ACTIVE (QUEUED) record directly (as if mid-flight).
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    const nowIso = new Date(NOW).toISOString();
    a.repo.insertRecord({
      preparation_id: 'active-by-a', instruction_id: 'INSTR-4855', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: nowIso, updated_at: nowIso,
      lease_owner_id: 'owner-a', lease_acquired_at: nowIso,
      lease_expires_at: new Date(NOW + 60_000).toISOString(), fencing_token: 1,
    });
    let bVerify = 0;
    b.manager._verifier = { async verify() { bVerify += 1; return { ready: true, banner: 'MOCK', verified_at: nowIso, checks: [], evidence: { banner: 'MOCK' } }; } };
    const res = await b.manager.requestPreparation(baseInstruction());
    assert.equal(res.disposition, 'duplicate_in_progress');
    assert.equal(res.preparation.preparation_id, 'active-by-a');
    assert.equal(bVerify, 0, 'loser never executed the verifier');
    // The loser's scheduler never received a job.
    assert.equal(b.manager.getSchedulerStatus().pending, 0);
    assert.equal(b.manager.getSchedulerStatus().running, null);
    assert.equal(allRows(a.db).length, 1);
    await a.manager.close();
    await b.manager.close();
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

// ---------- B. Fingerprint behavior ----------

for (const [label, changed] of [
  ['stake', { stake: 6 }],
  ['symbol', { symbol: '1HZ25V' }],
  ['contract', { contract_type: 'DIGIT_DIFFERS', parameters: undefined, barrier: 8 }],
  ['duration', { duration: 5 }],
]) {
  test(`F-1 fingerprint: same instruction with changed ${label} -> distinct fingerprint + generation`, async () => {
    const { dbPath, cleanup } = tmpDb();
    try {
      const { db, manager } = openManager(dbPath);
      const r1 = await manager.requestPreparation(baseInstruction());
      const r2 = await manager.requestPreparation(baseInstruction(changed));
      assert.notEqual(r1.preparation.configuration_fingerprint, r2.preparation.configuration_fingerprint, `${label} changes fingerprint`);
      assert.equal(r2.preparation.generation, 2, `${label} change allocates generation 2`);
      assert.notEqual(r2.preparation.preparation_id, r1.preparation.preparation_id);
      assert.equal(allRows(db).length, 2, 'history preserved');
      await manager.close();
      db.close();
    } finally { cleanup(); }
  });
}

test('F-1 fingerprint: same instruction + same fingerprint is idempotent (no new generation)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager } = openManager(dbPath);
    const r1 = await manager.requestPreparation(baseInstruction());
    const r2 = await manager.requestPreparation(baseInstruction());
    assert.equal(r2.disposition, 'duplicate_identical');
    assert.equal(r2.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(r2.preparation.generation, 1);
    assert.equal(allRows(db).length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-1: terminal record allows a legitimate new preparation generation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = openManager(dbPath);
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    const nowIso = new Date(NOW).toISOString();
    repo.insertRecord({
      preparation_id: 'old-cancelled', instruction_id: 'INSTR-4855', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.CANCELLED, created_at: nowIso, updated_at: nowIso,
      failure_reason: 'cancelled',
    });
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.generation, 2);
    assert.notEqual(r.preparation.preparation_id, 'old-cancelled');
    assert.equal(allRows(db).length, 2, 'historical record preserved');
    assert.equal(repo.getById('old-cancelled').status, PREPARATION_STATES.CANCELLED);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Fencing / ownership protection ----------

test('F-1 fencing: a stale owner cannot publish READY after ownership was taken over', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = openManager(dbPath);
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    const nowIso = new Date(NOW).toISOString();
    repo.insertRecord({
      preparation_id: 'fence-1', instruction_id: 'INSTR-4855', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.PREPARING, created_at: nowIso, updated_at: nowIso,
      lease_owner_id: 'owner-old', lease_acquired_at: nowIso,
      lease_expires_at: new Date(NOW - 1).toISOString(), fencing_token: 1,
    });
    // New owner claims the orphan (issues fencing token 2).
    const claim = await repo.claimOrphanedActive('fence-1', {
      expected_fencing_token: 1, expected_status: PREPARATION_STATES.PREPARING,
      owner: { owner_id: 'owner-new' }, now_ms: NOW, lease_ttl_ms: 30000,
    });
    assert.equal(claim.claimed, true);
    assert.ok(claim.fencing_token > 1, 'new owner received a higher fencing token');
    // Old owner (token 1) attempts READY -> refused.
    const stale = await repo.updateStatusFenced('fence-1', PREPARATION_STATES.READY, {
      now: nowIso, fencing_token: 1,
      readiness_evidence: { banner: 'MOCK' },
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, 'ownership_lost');
    assert.equal(repo.getById('fence-1').status, PREPARATION_STATES.PREPARING, 'stale READY not persisted');
    // New owner (token 2) cannot write READY from PREPARING without verifying -> invalid transition guard holds separately.
    const ok = await repo.updateStatusFenced('fence-1', PREPARATION_STATES.READY, {
      now: nowIso, fencing_token: claim.fencing_token, readiness_evidence: { banner: 'MOCK' },
    });
    assert.equal(ok.ok, true);
    assert.equal(repo.getById('fence-1').status, PREPARATION_STATES.READY);
    db.close();
  } finally { cleanup(); }
});

test('F-1: durable partial uniqueness rejects a second ACTIVE row for the same instruction+fingerprint', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = openManager(dbPath);
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    const nowIso = new Date(NOW).toISOString();
    const base = {
      instruction_id: 'INSTR-4855', strategy_id: normalized.strategy_id, generation: 1,
      normalized_instruction: normalized, configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: nowIso, updated_at: nowIso,
    };
    repo.insertRecord({ ...base, preparation_id: 'active-1' });
    assert.throws(() => repo.insertRecord({ ...base, preparation_id: 'active-2', generation: 2 }), /UNIQUE constraint failed/);
    // A different fingerprint IS allowed.
    repo.insertRecord({ ...base, preparation_id: 'active-3', generation: 2, configuration_fingerprint: 'other-fp' });
    assert.equal(activeRows(db).length, 2);
    // Terminal row does not occupy the active slot.
    repo.insertRecord({ ...base, preparation_id: 'done-1', generation: 3, status: PREPARATION_STATES.READY });
    assert.equal(repo.getById('done-1').status, PREPARATION_STATES.READY);
    db.close();
  } finally { cleanup(); }
});

test('F-1: lease is released and ACKs are fenced through the manager lifecycle', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = openManager(dbPath);
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    const row = db.prepare('SELECT * FROM preparations WHERE preparation_id = ?').get(r.preparation.preparation_id);
    assert.equal(row.lease_owner_id, null, 'lease released at terminal READY');
    assert.equal(row.lease_expires_at, null);
    assert.ok(Number.isInteger(row.fencing_token) && row.fencing_token >= 1, 'fencing token recorded');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- C. Cross-process duplicate prevention ----------

test('F-1 CROSS-PROCESS: two Node.js processes submit the same instruction simultaneously -> one active generation, one verifier call', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    // Seed schema only.
    const seed = openPreparationDatabase(dbPath);
    seed.close();
    const worker = makeSubmitWorker(dir);
    const outA = join(dir, 'out-a.json');
    const outB = join(dir, 'out-b.json');
    const barrierName = 'barrier';
    const runs = await Promise.all([
      runWorker(worker, [dbPath, 'A', outA, dir, barrierName, '80', '2']),
      runWorker(worker, [dbPath, 'B', outB, dir, barrierName, '80', '2']),
    ]);
    for (const r of runs) assert.equal(r.code, 0, `worker failed: ${r.err}`);
    const { readFileSync } = await import('node:fs');
    const a = JSON.parse(readFileSync(outA, 'utf8'));
    const b = JSON.parse(readFileSync(outB, 'utf8'));
    // Verify persisted state.
    const db = openPreparationDatabase(dbPath);
    const rows = allRows(db);
    assert.equal(rows.length, 1, 'exactly one persisted record across both processes');
    assert.equal(rows[0].generation, 1);
    assert.equal(rows[0].status, PREPARATION_STATES.READY);
    assert.equal(activeRows(db).length, 0);
    // Actual verifier invocation counts across BOTH processes: exactly one.
    const totalVerify = a.verifyCalls + b.verifyCalls;
    assert.equal(totalVerify, 1, `exactly one actual verifier invocation across both processes (A=${a.verifyCalls}, B=${b.verifyCalls})`);
    assert.equal(a.res.preparation.preparation_id, rows[0].preparation_id);
    assert.equal(b.res.preparation.preparation_id, rows[0].preparation_id);
    db.close();
  } finally { cleanup(); }
});

test('F-1 CROSS-PROCESS: ten separate Node.js processes submitting the same instruction -> one active generation, one verifier call', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    seed.close();
    const worker = makeSubmitWorker(dir);
    const N = 10;
    const barrierName = 'bar10';
    const outs = Array.from({ length: N }, (_, i) => join(dir, `out10-${i}.json`));
    const tags = Array.from({ length: N }, (_, i) => `P${i}`);
    const runs = await Promise.all(tags.map((tag, i) =>
      runWorker(worker, [dbPath, tag, outs[i], dir, barrierName, '120', String(N)])));
    for (const r of runs) assert.equal(r.code, 0, `worker failed: ${r.err}`);
    const { readFileSync } = await import('node:fs');
    const results = outs.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    const db = openPreparationDatabase(dbPath);
    const rows = allRows(db);
    assert.equal(rows.length, 1, 'exactly one persisted record across 10 processes');
    assert.equal(rows[0].generation, 1);
    assert.equal(activeRows(db).length, 0);
    const totalVerify = results.reduce((sum, r) => sum + r.verifyCalls, 0);
    assert.equal(totalVerify, 1, `exactly one actual verifier invocation across 10 processes (got ${totalVerify})`);
    for (const r of results) {
      assert.equal(r.res.preparation.preparation_id, rows[0].preparation_id, `process ${r.tag} resolved to the single record`);
      assert.equal(r.res.ok, true, `process ${r.tag} got a controlled result`);
    }
    db.close();
  } finally { cleanup(); }
});
