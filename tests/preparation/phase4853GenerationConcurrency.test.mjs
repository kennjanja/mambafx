// Phase 4.8.5.3 (R-PREP-1) - atomic generation allocation + concurrency safety.
// Uses isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';

import {
  openPreparationDatabase,
  PreparationRepository,
  PreparationConcurrencyError,
  isUniqueConstraintError,
  withBusyRetry,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-CONC', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
    contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 },
    duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
    account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z', ...over,
  };
}

function rmTolerant(dir) {
  for (let i = 0; i < 5; i += 1) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* WAL handle still releasing on Windows */ }
  }
}

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4853-gen-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function makeRepo(dbPath) {
  const db = openPreparationDatabase(dbPath);
  return { db, repo: new PreparationRepository(db) };
}

function recordFor(over = {}) {
  const now = new Date(NOW).toISOString();
  return {
    preparation_id: over.preparation_id || `p-${Math.random().toString(36).slice(2)}`,
    instruction_id: over.instruction_id || 'INSTR-CONC',
    strategy_id: 'S',
    generation: 1,
    normalized_instruction: { symbol: '1HZ10V' },
    configuration_fingerprint: over.configuration_fingerprint || 'fp-a',
    status: PREPARATION_STATES.RECEIVED,
    created_at: now,
    updated_at: now,
    expires_at: null,
    ...over,
  };
}

function allRows(db) {
  return db.prepare('SELECT * FROM preparations ORDER BY instruction_id, generation').all();
}

// ---------- Atomic allocation ----------

test('R-PREP-1: allocateNextGeneration assigns generation 1 then 2 atomically and preserves history', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const g1 = repo.allocateNextGeneration({ instruction_id: 'INSTR-CONC', record: recordFor({ preparation_id: 'g1' }) });
    assert.equal(g1.generation, 1);
    const g2 = repo.allocateNextGeneration({ instruction_id: 'INSTR-CONC', record: recordFor({ preparation_id: 'g2', configuration_fingerprint: 'fp-b' }) });
    assert.equal(g2.generation, 2);
    const rows = allRows(db);
    assert.deepEqual(rows.map((r) => r.generation), [1, 2]);
    assert.equal(repo.getById('g1').generation, 1, 'prior generation preserved');
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: allocateNextGeneration ignores any caller-supplied generation (no fabrication)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    const g1 = repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'a', generation: 99 }) });
    assert.equal(g1.generation, 1, 'generation is allocated, not trusted from input');
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: unique index still protects (instruction_id, generation) against direct duplicate insert', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    repo.insertRecord(recordFor({ preparation_id: 'u1', instruction_id: 'I', generation: 1 }));
    assert.throws(
      () => repo.insertRecord(recordFor({ preparation_id: 'u2', instruction_id: 'I', generation: 1 })),
      (err) => isUniqueConstraintError(err),
    );
    assert.equal(allRows(db).length, 1);
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: UNIQUE race is handled explicitly (typed generation_constraint_race, no row leaked)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    repo.insertRecord(recordFor({ preparation_id: 'winner', instruction_id: 'I', generation: 1 }));
    // Simulate a writer that committed generation 2 between our lookup and insert:
    // pre-insert generation 2 and call allocateNextGeneration once (it will read 2 and
    // try to insert 2 -> UNIQUE race). Use a fresh repository to prove the DB guard.
    // Phase 4.8.5.5: the pre-existing rows are TERMINAL so they do not occupy the
    // active-uniqueness slot; the race under test is on (instruction_id, generation).
    repo.insertRecord(recordFor({ preparation_id: 'other', instruction_id: 'I', generation: 2, status: PREPARATION_STATES.FAILED }));
    // Force a stale read: monkeypatch getLatestByInstructionId to pretend latest is 0.
    const stale = Object.create(repo);
    let reads = 0;
    stale.getLatestByInstructionId = () => {
      reads += 1;
      return null; // pretend no rows yet -> attempts generation 1 (already taken)
    };
    assert.throws(
      () => stale.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'loser', status: PREPARATION_STATES.FAILED }) }),
      (err) => err instanceof PreparationConcurrencyError && err.reason === 'generation_constraint_race',
    );
    assert.equal(reads, 1);
    // Rollback: the loser row must not exist, generations remain 1 and 2.
    assert.equal(repo.getById('loser'), null);
    assert.deepEqual(allRows(db).map((r) => r.generation), [1, 2]);
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: allocateNextGeneration rollback leaves no partial record on generic insert failure', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    // A record that fails assertRecordInvariants (forbidden field) inside the transaction.
    assert.throws(
      () => repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'bad', purchase: true }) }),
      /forbidden_field_present/,
    );
    assert.equal(allRows(db).length, 0, 'no partial preparation row');
    // A subsequent legitimate allocation still gets generation 1.
    const ok = repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'good' }) });
    assert.equal(ok.generation, 1);
    db.close();
  } finally { cleanup(); }
});

// ---------- Concurrency (same connection / manager) ----------

test('R-PREP-1: two simultaneous submissions for same instruction -> one record, one generation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const [a, b] = await Promise.all([
      manager.requestPreparation(baseInstruction()),
      manager.requestPreparation(baseInstruction()),
    ]);
    assert.equal(a.preparation.preparation_id, b.preparation.preparation_id);
    assert.equal(a.preparation.generation, 1);
    assert.deepEqual(allRows(db).map((r) => r.generation), [1]);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: multiple simultaneous submissions for same instruction -> one record', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => manager.requestPreparation(baseInstruction())),
    );
    const ids = new Set(results.map((r) => r.preparation.preparation_id));
    assert.equal(ids.size, 1);
    assert.equal(allRows(db).length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: concurrent different instructions each get their own generation 1', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const results = await Promise.all([
      manager.requestPreparation(baseInstruction({ instruction_id: 'A' })),
      manager.requestPreparation(baseInstruction({ instruction_id: 'B' })),
      manager.requestPreparation(baseInstruction({ instruction_id: 'C' })),
    ]);
    for (const r of results) assert.equal(r.preparation.generation, 1);
    assert.equal(new Set(results.map((r) => r.preparation.preparation_id)).size, 3);
    assert.equal(allRows(db).length, 3);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: concurrent same instruction with different fingerprints -> distinct generations, no duplicates', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const results = await Promise.all([
      manager.requestPreparation(baseInstruction({ stake: 5 })),
      manager.requestPreparation(baseInstruction({ stake: 6 })),
      manager.requestPreparation(baseInstruction({ stake: 7 })),
    ]);
    const generations = results.map((r) => r.preparation.generation).sort((x, y) => x - y);
    // All three were distinct configs; the newest committed result is serialized.
    assert.equal(new Set(results.map((r) => r.preparation.configuration_fingerprint)).size, 3);
    const rows = allRows(db);
    const genSet = new Set(rows.map((r) => r.generation));
    assert.equal(genSet.size, rows.length, 'no duplicate generation numbers');
    assert.ok(generations.every((g) => Number.isInteger(g) && g >= 1));
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: concurrent submissions with same fingerprint (serialized) are idempotent', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const results = await Promise.all([
      manager.requestPreparation(baseInstruction({ idempotency_key: 'k-1' })),
      manager.requestPreparation(baseInstruction({ idempotency_key: 'k-1' })),
      manager.requestPreparation(baseInstruction({ idempotency_key: 'k-1' })),
    ]);
    assert.equal(new Set(results.map((r) => r.preparation.preparation_id)).size, 1);
    assert.equal(allRows(db).length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Two repository instances sharing one isolated DB ----------

test('R-PREP-1: two repository instances sharing one DB allocate distinct, deterministic generations', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = makeRepo(dbPath);
    const b = makeRepo(dbPath);
    const r1 = a.repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'a1' }) });
    const r2 = b.repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'b1', configuration_fingerprint: 'fp-b' }) });
    assert.equal(r1.generation, 1);
    assert.equal(r2.generation, 2, 'second repository sees the committed first generation');
    assert.deepEqual(allRows(a.db).map((r) => r.generation), [1, 2]);
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

test('R-PREP-1: two managers on the same DB allocate without cross-talk (different instructions)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = makeRepo(dbPath);
    const b = makeRepo(dbPath);
    const mA = new PreparationManager({ repository: a.repo, now: () => NOW });
    const mB = new PreparationManager({ repository: b.repo, now: () => NOW });
    const [ra, rb] = await Promise.all([
      mA.requestPreparation(baseInstruction({ instruction_id: 'X' })),
      mB.requestPreparation(baseInstruction({ instruction_id: 'Y' })),
    ]);
    assert.equal(ra.preparation.status, 'READY');
    assert.equal(rb.preparation.status, 'READY');
    assert.deepEqual(allRows(a.db).map((r) => `${r.instruction_id}:${r.generation}`), ['X:1', 'Y:1']);
    await mA.close();
    await mB.close();
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

// ---------- Cross-process contention ----------

test('R-PREP-1: two child processes allocating generations on one DB yield no duplicates and no lost records', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const { db } = makeRepo(dbPath);
    db.close();
    const worker = join(dir, 'worker.mjs');
    writeFileSync(worker, `
      import { openPreparationDatabase, PreparationRepository } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'persistence', 'preparationRepository.mjs')).href)};
      const [dbPath, tag, count] = process.argv.slice(2);
      const db = openPreparationDatabase(dbPath);
      const repo = new PreparationRepository(db);
      const now = new Date().toISOString();
      for (let i = 0; i < Number(count); i += 1) {
        repo.allocateNextGenerationWithRetry({
          instruction_id: 'SHARED',
          record: {
            preparation_id: tag + '-' + i, instruction_id: 'SHARED', strategy_id: 'S', generation: 1,
            normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: tag + '-fp-' + i,
            status: 'RECEIVED', created_at: now, updated_at: now, expires_at: null,
          },
        });
      }
      db.close();
      process.stdout.write('done:' + tag);
    `, 'utf8');
    const { spawn } = await import('node:child_process');
    const run = (tag, count) => new Promise((resolve) => {
      const child = spawn(process.execPath, [worker, dbPath, tag, String(count)], { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (code) => resolve({ tag, code, err }));
    });
    const results = await Promise.all([run('A', 6), run('B', 6)]);
    for (const r of results) {
      assert.equal(r.code, 0, `worker ${r.tag} failed: ${r.err}`);
    }
    const { db: verifyDb } = makeRepo(dbPath);
    const rows = allRows(verifyDb);
    assert.equal(rows.length, 12, 'all 12 records committed (no lost records)');
    const gens = rows.map((r) => r.generation).sort((a, b) => a - b);
    assert.deepEqual(gens, Array.from({ length: 12 }, (_, i) => i + 1), 'generations 1..12 unique and contiguous');
    const ids = new Set(rows.map((r) => r.preparation_id));
    assert.equal(ids.size, 12, 'no duplicate preparation ids');
    verifyDb.close();
  } finally { cleanup(); }
});

// ---------- Busy / locked bounded retry ----------

test('R-PREP-1: withBusyRetry gives up after bounded attempts on persistent BUSY and never loops forever', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = openPreparationDatabase(dbPath);
    const b = openPreparationDatabase(dbPath);
    b.exec('PRAGMA busy_timeout=0');
    // Hold the write lock on connection A.
    a.exec('BEGIN IMMEDIATE');
    a.prepare('INSERT INTO preparations (preparation_id, instruction_id, strategy_id, generation, normalized_instruction_json, configuration_fingerprint, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('hold', 'H', 'S', 1, '{}', 'fp', 'RECEIVED', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    const repo = new PreparationRepository(b);
    const t0 = Date.now();
    assert.throws(
      () => repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'blocked' }), retry: { attempts: 2, baseDelayMs: 1, maxDelayMs: 2 } }),
      (err) => err instanceof PreparationConcurrencyError && err.reason === 'preparation_db_busy',
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 5000, `bounded retry finished quickly (took ${elapsed}ms)`);
    // Roll back the holder; the blocked transaction must not have committed anything.
    a.exec('ROLLBACK');
    assert.equal(repo.getById('blocked'), null);
    assert.equal(repo.getById('hold'), null);
    // After the lock is released the same allocation succeeds.
    const ok = repo.allocateNextGeneration({ instruction_id: 'I', record: recordFor({ preparation_id: 'unblocked' }) });
    assert.equal(ok.generation, 1);
    a.close();
    b.close();
  } finally { cleanup(); }
});

test('R-PREP-1: withBusyRetry succeeds when a cross-process lock is released within the retry budget', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const { db } = makeRepo(dbPath);
    db.close();
    // A child process holds BEGIN IMMEDIATE for ~60ms, then rolls back.
    const holder = join(dir, 'holder.mjs');
    const child = spawn(process.execPath, ['-e', `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(${JSON.stringify(dbPath)}, { timeout: 30000 });
      db.exec('BEGIN IMMEDIATE');
      db.exec("INSERT INTO preparations (preparation_id, instruction_id, strategy_id, generation, normalized_instruction_json, configuration_fingerprint, status, created_at, updated_at) VALUES ('h','H','S',1,'{}','f','RECEIVED','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')");
      setTimeout(() => { db.exec('ROLLBACK'); db.close(); process.exit(0); }, 80);
    `], { stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('close', resolve));
    await new Promise((r) => setTimeout(r, 30)); // let the child acquire the lock
    const b = openPreparationDatabase(dbPath);
    b.exec('PRAGMA busy_timeout=0');
    const out = withBusyRetry(b, () => 'committed', { attempts: 60, baseDelayMs: 5, maxDelayMs: 20 });
    assert.equal(out, 'committed');
    await exited;
    b.close();
  } finally { cleanup(); }
});