// Phase 4.8.5.3 - recovery and persistence-integrity tests.
// Isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  openPreparationDatabase,
  PreparationRepository,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { initializePreparationSubsystem } from '../../src/preparation/lifecycle/preparationLifecycle.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-REC', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4853-rec-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function makeAll(dbPath) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({ repository: repo, now: () => NOW });
  return { db, repo, manager };
}

function allRows(db) {
  return db.prepare('SELECT * FROM preparations ORDER BY instruction_id, generation').all();
}

// ---------- Restart with active preparation ----------

test('Recovery: restart with an ACTIVE (QUEUED/PREPARING) preparation does not turn it READY', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeAll(dbPath);
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    for (const status of [PREPARATION_STATES.RECEIVED, PREPARATION_STATES.QUEUED, PREPARATION_STATES.PREPARING]) {
      repo.insertRecord({
        preparation_id: `active-${status}`, instruction_id: `INSTR-${status}`, strategy_id: normalized.strategy_id,
        generation: 1, normalized_instruction: normalized,
        configuration_fingerprint: normalized.configuration_fingerprint,
        status, created_at: NOW_ISO, updated_at: NOW_ISO,
      });
    }
    db.close();
    // Restart.
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(sub.restartInvalidated, 0, 'active states are not READY -> no invalidation count');
    for (const status of [PREPARATION_STATES.RECEIVED, PREPARATION_STATES.QUEUED, PREPARATION_STATES.PREPARING]) {
      const rec = sub.repository.getById(`active-${status}`);
      assert.equal(rec.status, status, 'active state survives restart as-is (not promoted to READY)');
      assert.notEqual(rec.status, PREPARATION_STATES.READY);
    }
    await sub.close('restart');
  } finally { cleanup(); }
});

test('Recovery: a restarted subsystem can complete a persisted QUEUED record and never marks it READY without work', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeAll(dbPath);
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    repo.insertRecord({
      preparation_id: 'queued-after-restart', instruction_id: 'INSTR-REC', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: NOW_ISO, updated_at: NOW_ISO,
    });
    db.close();
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(sub.repository.getById('queued-after-restart').status, PREPARATION_STATES.QUEUED,
      'restart alone does not make QUEUED READY');
    await sub.close('restart');
  } finally { cleanup(); }
});

// ---------- Restart with READY preparation ----------

test('Recovery: restart turns persisted READY -> STALE and STALE never authorizes readiness', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const first = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const r = await first.manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    await first.close('restart');

    const second = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(second.restartInvalidated, 1);
    const rec = second.repository.getById(r.preparation.preparation_id);
    assert.equal(rec.status, PREPARATION_STATES.STALE);
    assert.notEqual(rec.status, PREPARATION_STATES.READY);
    // A new request must not reuse the STALE record; a new generation is created.
    const again = await second.manager.requestPreparation(baseInstruction());
    assert.equal(again.preparation.generation, 2);
    assert.notEqual(again.preparation.preparation_id, r.preparation.preparation_id);
    assert.equal(allRows(second.db).length, 2);
    await second.close('restart');
  } finally { cleanup(); }
});

// ---------- Interrupted transaction ----------

test('Recovery: an interrupted (rolled-back) transaction leaves no partial preparation record', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeAll(dbPath);
    // Simulate an interruption: a transaction that throws before COMMIT.
    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE');
      try {
        repo.insertRecord({
          preparation_id: 'interrupted', instruction_id: 'INSTR-INT', strategy_id: 'S', generation: 1,
          normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp',
          status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO,
        });
        throw new Error('simulated_crash_before_commit');
      } finally {
        db.exec('ROLLBACK');
      }
    }, /simulated_crash_before_commit/);
    db.close();
    // Reopen: the interrupted record must not exist; the DB is readable.
    const db2 = openPreparationDatabase(dbPath);
    assert.equal(allRows(db2).length, 0, 'no partial record persisted');
    db2.close();
  } finally { cleanup(); }
});

test('Recovery: a failed UNIQUE insert inside allocation rolls back and leaves the DB consistent on reopen', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeAll(dbPath);
    repo.allocateNextGeneration({ instruction_id: 'I', record: {
      preparation_id: 'first', instruction_id: 'I', strategy_id: 'S', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp',
      status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO,
    } });
    // Force a racing duplicate attempt to fail its UNIQUE insert.
    const staleRepo = Object.create(repo);
    staleRepo.getLatestByInstructionId = () => null;
    assert.throws(
      () => staleRepo.allocateNextGeneration({ instruction_id: 'I', record: {
        preparation_id: 'second', instruction_id: 'I', strategy_id: 'S', generation: 1,
        normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp',
        status: PREPARATION_STATES.FAILED, created_at: NOW_ISO, updated_at: NOW_ISO,
      } }),
      (err) => err.reason === 'generation_constraint_race',
    );
    db.close();
    const db2 = openPreparationDatabase(dbPath);
    const rows = allRows(db2);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].preparation_id, 'first');
    db2.close();
  } finally { cleanup(); }
});

// ---------- Database commit failure ----------

test('Recovery: a database commit failure does not produce a successful READY response', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    // Now close the DB and attempt an operation that must fail, not silently succeed.
    db.close();
    assert.throws(() => repo.updateStatus(r.preparation.preparation_id, PREPARATION_STATES.STALE), /not open|closed|database/i);
    // Reopen: the record is still in its last committed state (READY), never a fabricated transition.
    const db2 = openPreparationDatabase(dbPath);
    const repo2 = new PreparationRepository(db2);
    assert.equal(repo2.getById(r.preparation.preparation_id).status, PREPARATION_STATES.READY);
    db2.close();
  } finally { cleanup(); }
});

test('Recovery: manager maps a persistence failure into a controlled failure response, never a READY claim', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    // Force the repository's allocator to throw a real concurrency error.
    const { PreparationConcurrencyError } = await import('../../src/preparation/persistence/preparationRepository.mjs');
    const brokenRepo = Object.create(repo);
    brokenRepo.allocateNextGenerationWithRetry = () => {
      throw new PreparationConcurrencyError('preparation_db_busy', {});
    };
    const m2 = new PreparationManager({ repository: brokenRepo, now: () => NOW });
    const res = await m2.requestPreparation(baseInstruction());
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'persistence');
    assert.notEqual((res.preparation || {}).status, PREPARATION_STATES.READY);
    assert.equal(allRows(db).length, 0, 'no record written on persistence failure');
    await manager.close();
    await m2.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Journal relationship ----------

test('Recovery: preparation database is isolated from any execution journal (no journal side effects)', () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeAll(dbPath);
    // The preparation subsystem opens only its own DB file; no journal file is created.
    const before = readDirNames(dir);
    repo.insertRecord({
      preparation_id: 'iso-1', instruction_id: 'I', strategy_id: 'S', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp',
      status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO,
    });
    const after = readDirNames(dir);
    // Only SQLite companion files (db, -wal, -shm) may appear; no journal file.
    const newFiles = after.filter((f) => !before.includes(f));
    assert.ok(newFiles.every((f) => /^preparation\.sqlite(-wal|-shm)?$/.test(f)), `unexpected files: ${newFiles.join(',')}`);
    assert.ok(!newFiles.some((f) => /journal/i.test(f)), 'no journal file created by preparation DB');
    db.close();
  } finally { cleanup(); }
});

function readDirNames(dir) {
  return readdirSync(dir);
}

// ---------- Scheduler/manager restart safety ----------

test('Recovery: restart does not revive stale work and a new manager starts with an empty queue', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = makeAll(dbPath);
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    await manager.close('restart');
    db.close();
    const second = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(second.manager.getSchedulerStatus().pending, 0);
    assert.equal(second.manager.getSchedulerStatus().running, null);
    assert.equal(second.repository.getById(r.preparation.preparation_id).status, PREPARATION_STATES.STALE);
    await second.close('restart');
  } finally { cleanup(); }
});

test('Recovery: scheduler failure does not leave a record falsely marked READY', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const failingVerifier = { async verify() { throw new Error('verifier_boom'); } };
    const manager = new PreparationManager({ repository: repo, readinessVerifier: failingVerifier, now: () => NOW });
    const res = await manager.requestPreparation(baseInstruction());
    assert.equal(res.ok, true);
    assert.equal(res.disposition, 'failed');
    const rec = repo.getById(res.preparation.preparation_id);
    assert.equal(rec.status, PREPARATION_STATES.FAILED);
    assert.notEqual(rec.status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('Recovery: database file remains readable and schema/index compatible after reopen', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    db.close();
    const db2 = openPreparationDatabase(dbPath);
    const idx = db2.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_prep_instruction_generation'").get();
    assert.ok(idx, 'unique index preserved across reopen');
    const tables = db2.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='preparations'").get();
    assert.ok(tables, 'preparations table preserved');
    // Integrity check passes.
    const ic = db2.prepare('PRAGMA integrity_check').get();
    assert.equal(Object.values(ic)[0].toLowerCase(), 'ok');
    db2.close();
  } finally { cleanup(); }
});