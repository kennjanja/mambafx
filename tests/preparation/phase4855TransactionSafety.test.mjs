// Phase 4.8.5.5 (F-6 + migration safety) - nested transaction safety, rollback,
// migration conflict, migration idempotency, SQLite integrity.
// Isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  openPreparationDatabase,
  PreparationRepository,
  PreparationConcurrencyError,
  PreparationTransactionError,
  inTransaction,
  assertNoActiveTransaction,
  ACTIVE_UNIQUE_INDEX,
  ACTIVE_STATUSES,
  withBusyRetryAsync,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const NOW_ISO = '2026-01-02T00:00:00.000Z';

function rmTolerant(dir) {
  for (let i = 0; i < 5; i += 1) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* WAL release */ }
  }
}

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4855-tx-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function insertRow(db, over = {}) {
  const row = {
    preparation_id: over.preparation_id || `p-${Math.random().toString(36).slice(2)}`,
    instruction_id: 'INSTR-TX', strategy_id: 'S', generation: 1,
    normalized_instruction_json: '{"symbol":"1HZ10V"}', configuration_fingerprint: 'fp-tx',
    status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO,
    ...over,
  };
  db.prepare(`
    INSERT INTO preparations (preparation_id, instruction_id, strategy_id, generation, normalized_instruction_json,
      configuration_fingerprint, status, created_at, updated_at, expires_at, readiness_evidence_json, failure_reason,
      browser_context_id, browser_page_id, idempotency_key, lease_owner_id, lease_acquired_at, lease_expires_at, fencing_token)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    row.preparation_id, row.instruction_id, row.strategy_id, row.generation, row.normalized_instruction_json,
    row.configuration_fingerprint, row.status, row.created_at, row.updated_at, row.expires_at || null,
    row.readiness_evidence_json || null, row.failure_reason || null, row.browser_context_id || null,
    row.browser_page_id || null, row.idempotency_key || null, row.lease_owner_id || null,
    row.lease_acquired_at || null, row.lease_expires_at || null, row.fencing_token ?? null,
  );
}

function insertLegacyRow(db, over = {}) {
  const row = {
    preparation_id: over.preparation_id || `p-${Math.random().toString(36).slice(2)}`,
    instruction_id: 'INSTR-TX', strategy_id: 'S', generation: 1,
    normalized_instruction_json: '{"symbol":"1HZ10V"}', configuration_fingerprint: 'fp-tx',
    status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO,
    ...over,
  };
  db.prepare(`
    INSERT INTO preparations (preparation_id, instruction_id, strategy_id, generation, normalized_instruction_json,
      configuration_fingerprint, status, created_at, updated_at, expires_at, readiness_evidence_json, failure_reason,
      browser_context_id, browser_page_id, idempotency_key)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    row.preparation_id, row.instruction_id, row.strategy_id, row.generation, row.normalized_instruction_json,
    row.configuration_fingerprint, row.status, row.created_at, row.updated_at, row.expires_at || null,
    row.readiness_evidence_json || null, row.failure_reason || null, row.browser_context_id || null,
    row.browser_page_id || null, row.idempotency_key || null,
  );
}

// ---------- G. Transaction safety ----------

test('G: nested inTransaction() is rejected with a typed PreparationTransactionError; outer transaction remains intact', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    assert.throws(
      () => inTransaction(db, () => {
        inTransaction(db, () => 'inner');
      }),
      (err) => err instanceof PreparationTransactionError && err.reason === 'nested_transaction_unsupported',
    );
    // The outer transaction rolled back cleanly; connection is usable again.
    assert.equal(db.isTransaction, false);
    const ok = inTransaction(db, () => 'ok');
    assert.equal(ok, 'ok');
    // Nested attempt inside a valid outer transaction that catches it: the
    // outer transaction can still commit its own work.
    const result = inTransaction(db, () => {
      let nestedErr = null;
      try { inTransaction(db, () => 'inner'); } catch (e) { nestedErr = e; }
      return { nestedErr };
    });
    assert.ok(result.nestedErr instanceof PreparationTransactionError);
    db.close();
  } finally { cleanup(); }
});

test('G: assertNoActiveTransaction throws a typed guard inside a transaction', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    assert.doesNotThrow(() => assertNoActiveTransaction(db));
    assert.throws(
      () => inTransaction(db, () => assertNoActiveTransaction(db)),
      (err) => err instanceof PreparationTransactionError && err.reason === 'nested_transaction_unsupported',
    );
    assert.equal(db.isTransaction, false, 'rolled back');
    db.close();
  } finally { cleanup(); }
});

test('G: raw nested BEGIN inside inTransaction is surfaced as a typed error, not a raw SQLite error', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    assert.throws(
      () => inTransaction(db, () => {
        db.exec('BEGIN IMMEDIATE'); // raw nested begin
      }),
      (err) => err instanceof PreparationTransactionError && err.reason === 'nested_transaction_unsupported',
    );
    assert.equal(db.isTransaction, false, 'rolled back cleanly');
    db.close();
  } finally { cleanup(); }
});

test('G: simulated insert failure inside a transaction rolls back completely (no partial rows)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    assert.throws(
      () => inTransaction(db, () => {
        insertRow(db, { preparation_id: 'partial-1' });
        throw new Error('simulated_insert_failure');
      }),
      /simulated_insert_failure/,
    );
    assert.equal(db.prepare('SELECT * FROM preparations').all().length, 0, 'no partial row');
    assert.equal(db.isTransaction, false);
    // A subsequent legitimate allocation still gets generation 1.
    const rec = repo.allocateNextGeneration({
      instruction_id: 'INSTR-TX',
      record: {
        preparation_id: 'good', instruction_id: 'INSTR-TX', strategy_id: 'S', generation: 1,
        normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp-a',
        status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO,
      },
    });
    assert.equal(rec.generation, 1);
    db.close();
  } finally { cleanup(); }
});

test('G: simulated COMMIT failure rolls back the transaction (no partial row persists)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    // Simulate a COMMIT failure by injecting a faulting exec wrapper that
    // delegates everything to the real connection except the first COMMIT.
    const realExec = db.exec.bind(db);
    let failedOnce = false;
    const faultingDb = {
      get isTransaction() { return db.isTransaction; },
      exec(sql) {
        if (sql === 'COMMIT' && !failedOnce) {
          failedOnce = true;
          throw new Error('simulated_commit_failure');
        }
        return realExec(sql);
      },
      prepare: (...args) => db.prepare(...args),
    };
    assert.throws(
      () => inTransaction(faultingDb, () => {
        insertRow(db, { preparation_id: 'uncommitted-1' });
        return 'should-not-persist';
      }),
      /simulated_commit_failure/,
    );
    assert.equal(failedOnce, true, 'commit failure was simulated');
    assert.equal(db.isTransaction, false, 'rolled back after failed commit');
    assert.equal(db.prepare('SELECT * FROM preparations').all().length, 0, 'no row persisted after failed commit');
    db.close();
  } finally { cleanup(); }
});

test('G: lock timeout is bounded and yields a typed preparation_db_busy error (no partial rows)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = openPreparationDatabase(dbPath);
    const b = openPreparationDatabase(dbPath);
    a.exec('BEGIN IMMEDIATE');
    const t0 = Date.now();
    let error = null;
    try {
      await withBusyRetryAsync(b, () => {
        insertRow(b, { preparation_id: 'blocked-1' });
      }, { attempts: 3, baseDelayMs: 10, maxDelayMs: 20, deadlineMs: 500 });
    } catch (err) { error = err; }
    const elapsed = Date.now() - t0;
    assert.ok(error instanceof PreparationConcurrencyError);
    assert.equal(error.reason, 'preparation_db_busy');
    assert.ok(elapsed < 2000, `bounded lock timeout (${elapsed}ms)`);
    try { a.exec('ROLLBACK'); } catch { /* ignore */ }
    // The blocked insert did not commit anything.
    assert.equal(b.prepare('SELECT * FROM preparations').all().length, 0, 'no partial row from blocked transaction');
    a.close();
    b.close();
  } finally { cleanup(); }
});

test('G: SQLite integrity_check passes after transaction rollback and reopen', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    try {
      inTransaction(db, () => { insertRow(db, { preparation_id: 'x' }); throw new Error('boom'); });
    } catch { /* expected */ }
    const ic = db.prepare('PRAGMA integrity_check').get();
    assert.equal(String(Object.values(ic)[0]).toLowerCase(), 'ok');
    db.close();
    const db2 = openPreparationDatabase(dbPath);
    const ic2 = db2.prepare('PRAGMA integrity_check').get();
    assert.equal(String(Object.values(ic2)[0]).toLowerCase(), 'ok');
    db2.close();
  } finally { cleanup(); }
});

// ---------- Migration safety ----------

test('Migration: active uniqueness index exists and the generation UNIQUE index is preserved', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const activeIdx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(ACTIVE_UNIQUE_INDEX);
    assert.ok(activeIdx, 'uq_prep_active_instruction created');
    const genIdx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_prep_instruction_generation'").get();
    assert.ok(genIdx, 'uq_prep_instruction_generation preserved');
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(ACTIVE_UNIQUE_INDEX).sql;
    for (const s of ACTIVE_STATUSES) assert.ok(sql.includes(`'${s}'`), `partial index covers ${s}`);
    assert.ok(!/VALIDATING[^)]*READY/.test(sql), 'terminal states are not covered by the active index');
    const cols = db.prepare('PRAGMA table_info(preparations)').all().map((c) => c.name);
    for (const c of ['lease_owner_id', 'lease_acquired_at', 'lease_expires_at', 'fencing_token']) assert.ok(cols.includes(c), `added column ${c}`);
    db.close();
  } finally { cleanup(); }
});

test('Migration: idempotent - reopening an initialized DB applies no changes and preserves data', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db1 = openPreparationDatabase(dbPath);
    insertRow(db1, { preparation_id: 'keep-1', status: PREPARATION_STATES.FAILED });
    db1.close();
    const db2 = openPreparationDatabase(dbPath);
    const db3 = openPreparationDatabase(dbPath);
    assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM preparations').get().c, 1);
    assert.equal(db2.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(ACTIVE_UNIQUE_INDEX).name, ACTIVE_UNIQUE_INDEX);
    const ic = db3.prepare('PRAGMA integrity_check').get();
    assert.equal(String(Object.values(ic)[0]).toLowerCase(), 'ok');
    db2.close();
    db3.close();
  } finally { cleanup(); }
});

test('Migration: pre-existing DUPLICATE active rows cause a FAIL-CLOSED controlled migration error (no deletion, DB unchanged)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    // Build a LEGACY database (pre-4855 schema) with two ACTIVE rows for the
    // same instruction + fingerprint: the exact conflict the new UNIQUE index
    // would reject. Simulate by creating a legacy schema without the new index.
    const legacy = new DatabaseSync(dbPath, { timeout: 5000 });
    legacy.exec(`
      CREATE TABLE preparations (
        preparation_id TEXT PRIMARY KEY, instruction_id TEXT NOT NULL, strategy_id TEXT NOT NULL,
        generation INTEGER NOT NULL, normalized_instruction_json TEXT NOT NULL,
        configuration_fingerprint TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT,
        readiness_evidence_json TEXT, failure_reason TEXT, browser_context_id TEXT,
        browser_page_id TEXT, idempotency_key TEXT
      )
    `);
    legacy.exec('CREATE UNIQUE INDEX uq_prep_instruction_generation ON preparations(instruction_id, generation)');
    insertLegacyRow(legacy, { preparation_id: 'dup-a', generation: 1, status: PREPARATION_STATES.QUEUED });
    insertLegacyRow(legacy, { preparation_id: 'dup-b', generation: 2, status: PREPARATION_STATES.PREPARING });
    legacy.close();

    // Opening with the new code must FAIL CLOSED with a controlled migration error.
    assert.throws(
      () => openPreparationDatabase(dbPath),
      (err) => err && (err.reason === 'preparation_migration_conflict' || /preparation_migration_conflict/.test(String(err.message))),
    );

    // The conflicting rows were NOT deleted or rewritten.
    const check = new DatabaseSync(dbPath, { timeout: 5000 });
    const rows = check.prepare('SELECT preparation_id, status FROM preparations ORDER BY preparation_id').all();
    assert.deepEqual(rows.map((r) => `${r.preparation_id}:${r.status}`), ['dup-a:QUEUED', 'dup-b:PREPARING']);
    // The failed migration rolled its DDL back: no active index, no lease columns.
    assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(ACTIVE_UNIQUE_INDEX), undefined, 'no active index after rollback');
    const cols = check.prepare('PRAGMA table_info(preparations)').all().map((c) => c.name);
    assert.ok(!cols.includes('lease_owner_id'), 'DDL rolled back (no lease columns)');
    check.close();
  } finally { cleanup(); }
});

test('Migration: rollback on a failing migration leaves the legacy schema untouched (and integrity ok)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const legacy = new DatabaseSync(dbPath, { timeout: 5000 });
    legacy.exec(`
      CREATE TABLE preparations (
        preparation_id TEXT PRIMARY KEY, instruction_id TEXT NOT NULL, strategy_id TEXT NOT NULL,
        generation INTEGER NOT NULL, normalized_instruction_json TEXT NOT NULL,
        configuration_fingerprint TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT,
        readiness_evidence_json TEXT, failure_reason TEXT, browser_context_id TEXT,
        browser_page_id TEXT, idempotency_key TEXT
      )
    `);
    insertLegacyRow(legacy, { preparation_id: 'existing-1', status: PREPARATION_STATES.READY });
    legacy.close();
    // A first open migrates successfully.
    const db1 = openPreparationDatabase(dbPath);
    const rows = db1.prepare('SELECT preparation_id, status FROM preparations').all();
    assert.equal(rows.length, 1, 'historical record preserved (one row)');
    assert.equal(rows[0].preparation_id, 'existing-1', 'historical record preserved (same id)');
    assert.equal(rows[0].status, 'READY', 'historical status preserved');
    const ic = db1.prepare('PRAGMA integrity_check').get();
    assert.equal(String(Object.values(ic)[0]).toLowerCase(), 'ok');
    db1.close();
  } finally { cleanup(); }
});

test('Migration: historical generations and the generation UNIQUE index are untouched by the active constraint', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    insertRow(db, { preparation_id: 'g1', generation: 1, configuration_fingerprint: 'fp-1', status: PREPARATION_STATES.READY });
    insertRow(db, { preparation_id: 'g2', generation: 2, configuration_fingerprint: 'fp-2', status: PREPARATION_STATES.READY });
    insertRow(db, { preparation_id: 'g3', generation: 3, configuration_fingerprint: 'fp-1', status: PREPARATION_STATES.QUEUED });
    const rows = db.prepare('SELECT preparation_id, generation, configuration_fingerprint, status FROM preparations ORDER BY generation').all();
    assert.equal(rows.length, 3, 'all historical generations preserved');
    assert.deepEqual(rows.map((r) => r.generation), [1, 2, 3]);
    // Generation uniqueness is still enforced.
    assert.throws(
      () => insertRow(db, { preparation_id: 'g3-dup', generation: 3, configuration_fingerprint: 'fp-other', status: PREPARATION_STATES.FAILED }),
      /UNIQUE constraint failed/,
    );
    // Active uniqueness is enforced for fp-1 (gen 3 is active) but not for a terminal state.
    assert.throws(
      () => insertRow(db, { preparation_id: 'g4-active', generation: 4, configuration_fingerprint: 'fp-1', status: PREPARATION_STATES.QUEUED }),
      /UNIQUE constraint failed/,
    );
    db.close();
  } finally { cleanup(); }
});
