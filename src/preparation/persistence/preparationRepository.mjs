/**
 * Phase 4.8 - Category 1 preparation persistence.
 *
 * Uses Node's built-in `node:sqlite` (DatabaseSync), matching the existing
 * execution-store conventions (WAL, synchronous=FULL, busy_timeout). It opens
 * its own preparation database file (caller supplies an explicit isolated
 * path) and NEVER opens or alters the execution database or journal.
 *
 * Schema (additive, preparation-only):
 *   preparations(
 *     preparation_id PRIMARY KEY,
 *     instruction_id, strategy_id,
 *     generation INTEGER,
 *     normalized_instruction_json,
 *     configuration_fingerprint,
 *     status, created_at, updated_at, expires_at,
 *     readiness_evidence_json, failure_reason,
 *     browser_context_id, browser_page_id,
 *     idempotency_key
 *   )
 *
 * Restart invalidation: when a repository is opened, any persisted record in
 * READY status is transitioned to STALE, because browser readiness cannot be
 * assumed across a restart. A persisted READY record is NEVER treated as
 * current readiness and NEVER authorizes execution.
 *
 * Phase 4.8.5.3 hardening:
 *   - R-PREP-1: generation allocation is atomic (BEGIN IMMEDIATE lookup+insert)
 *     with explicit UNIQUE-constraint race handling and bounded busy/locked
 *     retry (see allocateNextGeneration / allocateNextGenerationWithRetry).
 *   - R-PREP-3: updateStatus() centrally enforces ALLOWED_TRANSITIONS inside a
 *     transaction (read + guarded write), rejecting invalid transitions with a
 *     typed PreparationRecordError('invalid_transition').
 *
 * Phase 4.8.5.5 (durable coordination and race hardening):
 *   - F-1: a partial UNIQUE index uq_prep_active_instruction guarantees at most
 *     ONE ACTIVE (RECEIVED/VALIDATING/QUEUED/PREPARING) preparation per
 *     (instruction_id, configuration_fingerprint) across ALL managers and
 *     processes sharing this database. A durable lease (owner id + lease
 *     timestamps) plus a monotonic fencing token is stored on the ACTIVE row;
 *     every mutating write by an owner is conditioned on that token, so a
 *     stale owner can never publish READY after its lease expired/took over.
 *     The authoritative create/join decision is made inside ONE BEGIN
 *     IMMEDIATE transaction (submitOrJoinActive).
 *   - F-2/F-3: cancellation and expiry are durable terminal transitions that
 *     an owner cannot override; the owner's guarded writes fail closed.
 *   - F-4: claimOrphanedActive atomically claims orphaned ACTIVE records
 *     (lease invalid/expired, or lease-less) with a new fencing token.
 *   - F-5: busy handling uses a SHORT async busy_timeout (no 30s synchronous
 *     wait), a bounded total deadline, and event-loop-yielding async retry
 *     outside any transaction. BEGIN IMMEDIATE atomicity is preserved.
 *   - F-6: nested inTransaction() calls are rejected with a typed error.
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  PREPARATION_STATES,
  TERMINAL_STATES,
  assertRecordInvariants,
  isValidTransition,
  PreparationRecordError,
} from '../models/preparationRecord.mjs';

function isTerminalState(status) {
  return TERMINAL_STATES.includes(status);
}

/**
 * True when an ACTIVE record's ownership lease is missing or expired at
 * `nowMs` (so it is orphaned and may be recovered). A record with a lease
 * expiring strictly after `nowMs` is NOT orphaned.
 */
export function isLeaseOrphanedAt(record, nowMs) {
  if (!record) return false;
  if (!record.lease_owner_id || !record.fencing_token) return true;
  if (!record.lease_expires_at) return true;
  return Date.parse(record.lease_expires_at) <= nowMs;
}

/** Default owner identity: host + pid + random suffix (unique per manager/process). */
export function makeOwnerId(label = 'prep') {
  return `${label}:${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
}

export function utcNow() {
  return new Date().toISOString();
}

const PREPARATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS preparations (
    preparation_id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    normalized_instruction_json TEXT NOT NULL,
    configuration_fingerprint TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    readiness_evidence_json TEXT,
    failure_reason TEXT,
    browser_context_id TEXT,
    browser_page_id TEXT,
    idempotency_key TEXT
)`;

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_prep_instruction ON preparations(instruction_id)',
  'CREATE INDEX IF NOT EXISTS idx_prep_strategy ON preparations(strategy_id)',
  'CREATE INDEX IF NOT EXISTS idx_prep_created ON preparations(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_prep_idem ON preparations(idempotency_key)',
  'CREATE INDEX IF NOT EXISTS idx_prep_fingerprint ON preparations(configuration_fingerprint)',
];

/** Phase 4.8.5.5 (F-1): additive lease/fencing columns. */
const COORDINATION_COLUMNS = Object.freeze([
  ['lease_owner_id', 'TEXT'],
  ['lease_acquired_at', 'TEXT'],
  ['lease_expires_at', 'TEXT'],
  ['fencing_token', 'INTEGER'],
]);

/** ACTIVE states covered by the durability uniqueness constraint (F-1). */
export const ACTIVE_STATUSES = Object.freeze(['RECEIVED', 'VALIDATING', 'QUEUED', 'PREPARING']);
const ACTIVE_STATUS_SQL = ACTIVE_STATUSES.map((s) => `'${s}'`).join(',');
export const ACTIVE_UNIQUE_INDEX = 'uq_prep_active_instruction';
export const ACTIVE_UNIQUE_INDEX_SQL = `CREATE UNIQUE INDEX IF NOT EXISTS ${ACTIVE_UNIQUE_INDEX} ON preparations(instruction_id, configuration_fingerprint) WHERE status IN (${ACTIVE_STATUS_SQL})`;

/** Default lease duration for a preparation owner (F-1). */
export const DEFAULT_LEASE_TTL_MS = 30_000;

/** Busy handling defaults (F-5): short sync busy_timeout + bounded async deadline. */
export const DEFAULT_BUSY_TIMEOUT_MS = 100;
export const DEFAULT_OPERATION_DEADLINE_MS = 2_000;

function applySchema(db) {
  db.exec(PREPARATIONS_SCHEMA);
  for (const sql of INDEXES) db.exec(sql);
  applyGenerationUniqueMigration(db);
  applyCoordinationMigration(db);
}

/** Pool of monotonic fencing tokens, guarded by the partial unique index. */
function nextFencingToken(db) {
  const row = db.prepare('SELECT COALESCE(MAX(fencing_token), 0) AS m FROM preparations').get();
  return (row && typeof row.m === 'number' ? row.m : 0) + 1;
}

/**
 * Phase 4.8.4 migration: add a UNIQUE index on (instruction_id, generation)
 * to protect against conflicting concurrent generations (cross-process).
 * Safe migration: first verify existing records do not violate the constraint.
 * If duplicates exist, do NOT delete data - throw a clear migration error so
 * an operator can resolve it explicitly.
 */
export class PreparationMigrationError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'PreparationMigrationError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

function applyGenerationUniqueMigration(db) {
  const existing = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='uq_prep_instruction_generation'",
    )
    .get();
  if (existing) return;
  const dup = db
    .prepare(
      'SELECT instruction_id, generation, COUNT(*) AS c FROM preparations GROUP BY instruction_id, generation HAVING c > 1 LIMIT 1',
    )
    .get();
  if (dup) {
    throw new Error(
      "preparation_migration_conflict: duplicate (instruction_id, generation) rows exist; resolve before adding UNIQUE constraint",
    );
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS uq_prep_instruction_generation ON preparations(instruction_id, generation)',
  );
}

/**
 * Phase 4.8.5.5 (F-1) additive, non-destructive migration:
 *   1. ADD COLUMN lease_owner_id / lease_acquired_at / lease_expires_at /
 *      fencing_token (nullable; existing rows untouched).
 *   2. Detect pre-existing duplicate ACTIVE rows for the same
 *      (instruction_id, configuration_fingerprint). If any exist, FAIL CLOSED
 *      with PreparationMigrationError - never delete or pick a winner.
 *   3. Create the partial UNIQUE index uq_prep_active_instruction.
 *
 * The whole migration runs inside ONE BEGIN IMMEDIATE transaction so two
 * processes cannot apply conflicting migrations, and any failure rolls the
 * DDL back completely (verified by tests). Re-running is idempotent.
 */
function applyCoordinationMigration(db) {
  if (db.isTransaction) {
    throw new PreparationMigrationError('preparation_migration_in_transaction', null);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const cols = new Set(db.prepare('PRAGMA table_info(preparations)').all().map((c) => c.name));
    for (const [name, type] of COORDINATION_COLUMNS) {
      if (!cols.has(name)) {
        db.exec(`ALTER TABLE preparations ADD COLUMN ${name} ${type}`);
      }
    }
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(ACTIVE_UNIQUE_INDEX);
    if (idx) {
      db.exec('COMMIT');
      return;
    }
    const dup = db.prepare(
      `SELECT instruction_id, configuration_fingerprint, COUNT(*) AS c FROM preparations WHERE status IN (${ACTIVE_STATUS_SQL}) GROUP BY instruction_id, configuration_fingerprint HAVING c > 1 LIMIT 1`,
    ).get();
    if (dup) {
      throw new PreparationMigrationError('preparation_migration_conflict', {
        instruction_id: dup.instruction_id,
        configuration_fingerprint: dup.configuration_fingerprint,
        active_rows: dup.c,
        message: 'multiple active preparation rows exist for one instruction/configuration; resolve before adding the active uniqueness constraint',
      });
    }
    db.exec(ACTIVE_UNIQUE_INDEX_SQL);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (err instanceof PreparationMigrationError) throw err;
    throw new PreparationMigrationError('preparation_migration_failed', {
      message: err && err.message ? err.message : String(err),
    });
  }
}

/**
 * Open (creating if absent) a NEW isolated preparation database.
 */
export function openPreparationDatabase(dbPath, opts = {}) {
  if (!dbPath || typeof dbPath !== 'string') {
    throw new Error('openPreparationDatabase: dbPath required');
  }
  mkdirSync(dirname(dbPath), { recursive: true });
  const busyTimeoutMs = Number.isFinite(Number(opts.busyTimeoutMs))
    ? Math.max(0, Math.min(5000, Number(opts.busyTimeoutMs)))
    : DEFAULT_BUSY_TIMEOUT_MS;
  const db = new DatabaseSync(dbPath, { timeout: busyTimeoutMs });
  const mode = db.prepare('PRAGMA journal_mode=WAL').get();
  const modeVal = mode && Object.values(mode)[0];
  if (String(modeVal).toLowerCase() !== 'wal') {
    db.close();
    throw new Error(`Cannot enable WAL journal mode on ${dbPath}`);
  }
  db.exec('PRAGMA synchronous=FULL');
  // F-5: SHORT busy_timeout for preparation. A long synchronous wait starves
  // the event loop; contention is handled by the bounded async retry helpers
  // instead (see withBusyRetryAsync).
  db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
  applySchema(db);
  return db;
}

/**
 * Phase 4.8.5.5 (F-6): nested transactions are UNSUPPORTED.
 *
 * inTransaction() begins an IMMEDIATE transaction and commits/rolls back.
 * Calling it again while a transaction is already active on the same
 * connection would leak a raw SQLite error ('cannot start a transaction
 * within a transaction'); instead a typed PreparationTransactionError is
 * thrown and the outer transaction is left intact for the caller to roll
 * back/commit.
 */
export class PreparationTransactionError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'PreparationTransactionError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

export function inTransaction(db, fn) {
  if (db.isTransaction) {
    throw new PreparationTransactionError('nested_transaction_unsupported', {
      message: 'inTransaction() does not support nested transactions',
    });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    // A raw nested-transaction SQLite error (e.g. from raw db.exec inside fn)
    // is surfaced with a typed, controlled error.
    if (!(err instanceof PreparationTransactionError) && /cannot start a transaction within a transaction/i.test(String(err && err.message))) {
      throw new PreparationTransactionError('nested_transaction_unsupported', {
        message: err.message,
      });
    }
    throw err;
  }
}

/** Typed guard: throws if a transaction is already active on the connection. */
export function assertNoActiveTransaction(db) {
  if (db.isTransaction) {
    throw new PreparationTransactionError('nested_transaction_unsupported', {
      message: 'nested transaction: a transaction is already active on this connection',
    });
  }
}

/* ------------------------------------------------------------------------- *
 * Phase 4.8.5.3 (R-PREP-1) - SQLite concurrency helpers
 * ------------------------------------------------------------------------- */

export const SQLITE_CONSTRAINT_UNIQUE = 2067;
export const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
export const SQLITE_BUSY = 5;
export const SQLITE_BUSY_SNAPSHOT = 517;
export const SQLITE_LOCKED = 6;
export const SQLITE_LOCKED_SHAREDCACHE = 262;

const BUSY_CODES = new Set([SQLITE_BUSY, SQLITE_BUSY_SNAPSHOT]);
const LOCKED_CODES = new Set([SQLITE_LOCKED, SQLITE_LOCKED_SHAREDCACHE]);

export function isUniqueConstraintError(err) {
  if (!err) return false;
  if (
    err.errcode === SQLITE_CONSTRAINT_UNIQUE ||
    err.errcode === SQLITE_CONSTRAINT_PRIMARYKEY
  ) {
    return true;
  }
  return /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(String(err.message || ''));
}

export function isBusyOrLockedError(err) {
  if (!err) return false;
  if (BUSY_CODES.has(err.errcode) || LOCKED_CODES.has(err.errcode)) return true;
  return /database is locked|database table is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(
    String(err.message || ''),
  );
}

/**
 * Typed, controlled concurrency error. Used to signal a UNIQUE generation race
 * or an exhausted busy/locked retry budget - never an unhandled SQLite error.
 */
export class PreparationConcurrencyError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'PreparationConcurrencyError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

const DEFAULT_BUSY_RETRY = Object.freeze({ attempts: 4, baseDelayMs: 10, maxDelayMs: 80 });

function sleepSync(ms) {
  if (!(ms > 0)) return;
  // Synchronous bounded backoff used ONLY by the legacy synchronous
  // withBusyRetry path (kept for direct synchronous callers/tests). The async
  // path (withBusyRetryAsync) never blocks the event loop.
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* bounded spin */
  }
}

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms > 0 ? ms : 0));
}

function isNestedTransactionError(err) {
  return /cannot (commit|rollback) - no transaction is active|cannot start a transaction within a transaction/i.test(
    String(err && err.message),
  );
}

/**
 * Synchronous bounded retry (legacy, retained for direct synchronous callers).
 * The manager/async API uses withBusyRetryAsync which never blocks the event
 * loop. A transaction that throws is always rolled back by inTransaction(); the
 * retry only re-runs work that did NOT commit.
 */
export function withBusyRetry(db, fn, opts = {}) {
  const attempts = Math.max(1, Math.min(10, Math.floor(Number(opts.attempts)) || DEFAULT_BUSY_RETRY.attempts));
  const baseDelayMs = Math.max(0, Number(opts.baseDelayMs) || DEFAULT_BUSY_RETRY.baseDelayMs);
  const maxDelayMs = Math.max(0, Number(opts.maxDelayMs) || DEFAULT_BUSY_RETRY.maxDelayMs);
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return inTransaction(db, fn);
    } catch (err) {
      lastErr = err;
      if (!isBusyOrLockedError(err) || attempt === attempts) break;
      sleepSync(Math.min(maxDelayMs, baseDelayMs * attempt));
    }
  }
  if (isBusyOrLockedError(lastErr)) {
    throw new PreparationConcurrencyError('preparation_db_busy', {
      attempts,
      errcode: lastErr && lastErr.errcode,
      message: lastErr && lastErr.message,
    });
  }
  throw lastErr;
}

/**
 * Phase 4.8.5.5 (F-5): asynchronous bounded retry with EVENT-LOOP YIELDING.
 *
 * Each attempt runs ONE BEGIN IMMEDIATE transaction synchronously (the SQLite
 * connection is synchronous). On SQLITE_BUSY/SQLITE_LOCKED the transaction has
 * already been rolled back and we await a backoff delay (yielding to the event
 * loop) before a fresh attempt. A committed transaction is NEVER retried.
 *
 * Budgets: bounded attempts (default 6, hard cap 20) AND a total deadline
 * (default 2000ms) measured from the first attempt; when the deadline passes
 * the caller receives PreparationConcurrencyError('preparation_db_busy').
 */
export async function withBusyRetryAsync(db, fn, opts = {}) {
  const attempts = Math.max(1, Math.min(20, Math.floor(Number(opts.attempts)) || 6));
  const baseDelayMs = Math.max(0, Number(opts.baseDelayMs) || DEFAULT_BUSY_RETRY.baseDelayMs);
  const maxDelayMs = Math.max(0, Number(opts.maxDelayMs) || 120);
  const deadlineMs = Math.max(1, Number(opts.deadlineMs) || DEFAULT_OPERATION_DEADLINE_MS);
  const startedAt = Date.now();
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return inTransaction(db, fn);
    } catch (err) {
      lastErr = err;
      if (err instanceof PreparationTransactionError) throw err;
      if (!isBusyOrLockedError(err) || attempt === attempts) break;
      const remaining = deadlineMs - (Date.now() - startedAt);
      if (remaining <= 0) break;
      const delay = Math.min(maxDelayMs, baseDelayMs * attempt, remaining);
      await sleepAsync(delay);
    }
  }
  if (isBusyOrLockedError(lastErr)) {
    throw new PreparationConcurrencyError('preparation_db_busy', {
      attempts,
      elapsed_ms: Date.now() - startedAt,
      deadline_ms: deadlineMs,
      errcode: lastErr && lastErr.errcode,
      message: lastErr && lastErr.message,
    });
  }
  throw lastErr;
}

function rowToRecord(row) {
  if (!row) return null;
  return {
    preparation_id: row.preparation_id,
    instruction_id: row.instruction_id,
    strategy_id: row.strategy_id,
    generation: row.generation,
    normalized_instruction: JSON.parse(row.normalized_instruction_json),
    configuration_fingerprint: row.configuration_fingerprint,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    expires_at: row.expires_at || null,
    readiness_evidence: row.readiness_evidence_json ? JSON.parse(row.readiness_evidence_json) : null,
    failure_reason: row.failure_reason || null,
    browser_context_id: row.browser_context_id || null,
    browser_page_id: row.browser_page_id || null,
    idempotency_key: row.idempotency_key || null,
    lease_owner_id: row.lease_owner_id || null,
    lease_acquired_at: row.lease_acquired_at || null,
    lease_expires_at: row.lease_expires_at || null,
    fencing_token: typeof row.fencing_token === 'number' ? row.fencing_token : null,
  };
}

/**
 * Phase 4.8.5.9: ADMINISTRATIVE transition allow-list.
 *
 * An administrative (non-owner, unfenced) transition may ONLY move a record
 * along these edges. Everything else is refused with a typed error. In
 * particular, READY publication is FORBIDDEN administratively: only the
 * owner-fenced updateStatusFenced() path (after a real verifier run) may
 * produce READY / NOT_READY / FAILED.
 *
 *   READY -> STALE        (markStale / administrative invalidation)
 *
 * CANCELLED and EXPIRED are NOT in this table: they have dedicated, terminal-
 * safe administrative methods (adminCancelNonTerminal / adminExpireRecord).
 */
export const ADMINISTRATIVE_TRANSITIONS = Object.freeze({
  [PREPARATION_STATES.READY]: Object.freeze([PREPARATION_STATES.STALE]),
});

/** Statuses an administrative operation can never produce or overwrite. */
export const ADMIN_FORBIDDEN_TARGETS = Object.freeze([
  PREPARATION_STATES.READY,
  PREPARATION_STATES.NOT_READY,
  PREPARATION_STATES.FAILED,
  PREPARATION_STATES.RECEIVED,
  PREPARATION_STATES.VALIDATING,
  PREPARATION_STATES.QUEUED,
  PREPARATION_STATES.PREPARING,
]);

/** True when `from -> to` is an allowed ADMINISTRATIVE transition. */
export function isAdministrativeTransition(from, to) {
  const allowed = ADMINISTRATIVE_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

/**
 * Administrative operations must never manufacture or alter readiness
 * evidence. Refuse any attempt to pass evidence (typed error).
 */
function assertNoAdministrativeEvidence(kind, options) {
  if (options && (options.readiness_evidence !== undefined || options.readinessEvidence !== undefined)) {
    throw new PreparationRecordError('administrative_evidence_forbidden', {
      operation: kind,
      message: 'administrative operations must not publish or alter readiness evidence',
    });
  }
}

export class PreparationRepository {
  constructor(db) {
    if (!db) throw new Error('PreparationRepository: db required');
    this._db = db;
  }

  /**
   * On open/restart: any persisted READY record becomes STALE. Returns the
   * number of records invalidated.
   */
  invalidateReadyOnRestart({ now = utcNow() } = {}) {
    const stmt = this._db.prepare(
      'UPDATE preparations SET status = ?, updated_at = ? WHERE status = ?',
    );
    const res = stmt.run(PREPARATION_STATES.STALE, now, PREPARATION_STATES.READY);
    return res && typeof res.changes === 'number' ? res.changes : 0;
  }

  insertRecord(record) {
    assertRecordInvariants(record);
    const stmt = this._db.prepare(`
      INSERT INTO preparations (
        preparation_id, instruction_id, strategy_id, generation,
        normalized_instruction_json, configuration_fingerprint, status,
        created_at, updated_at, expires_at, readiness_evidence_json,
        failure_reason, browser_context_id, browser_page_id, idempotency_key,
        lease_owner_id, lease_acquired_at, lease_expires_at, fencing_token
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    stmt.run(
      record.preparation_id,
      record.instruction_id,
      record.strategy_id,
      record.generation,
      JSON.stringify(record.normalized_instruction),
      record.configuration_fingerprint,
      record.status,
      record.created_at,
      record.updated_at,
      record.expires_at || null,
      record.readiness_evidence ? JSON.stringify(record.readiness_evidence) : null,
      record.failure_reason || null,
      record.browser_context_id || null,
      record.browser_page_id || null,
      record.idempotency_key || null,
      record.lease_owner_id || null,
      record.lease_acquired_at || null,
      record.lease_expires_at || null,
      typeof record.fencing_token === 'number' ? record.fencing_token : null,
    );
    return this.getById(record.preparation_id);
  }

  /** All ACTIVE records (RECEIVED/VALIDATING/QUEUED/PREPARING), oldest first. */
  listActive() {
    const rows = this._db
      .prepare(`SELECT * FROM preparations WHERE status IN (${ACTIVE_STATUS_SQL}) ORDER BY created_at ASC, generation ASC`)
      .all();
    return rows.map(rowToRecord);
  }

  /**
   * Phase 4.8.5.5 (F-1): ATOMIC create-or-join of the ACTIVE preparation for an
   * instruction + configuration fingerprint.
   *
   * Inside ONE BEGIN IMMEDIATE transaction:
   *   - re-check for an existing ACTIVE record for (instruction_id, fingerprint);
   *   - if found, JOIN it (no insert);
   *   - otherwise allocate the next generation, INSERT the record with a fresh
   *     lease and monotonic fencing token, and COMMIT.
   * The partial UNIQUE index uq_prep_active_instruction is the durable backstop:
   * if a racing process commits first, the INSERT fails with SQLITE_CONSTRAINT
   * and we re-read the winner inside the same attempt (never a second row).
   *
   * @returns {{ created: boolean, record: object, fencing_token: number|null }}
   */
  async submitOrJoinActive(spec = {}, opts = {}) {
    const { instruction_id, configuration_fingerprint } = spec;
    const record = spec.record;
    const owner = spec.owner;
    if (!instruction_id || typeof instruction_id !== 'string') {
      throw new Error('submitOrJoinActive: instruction_id required');
    }
    if (!record || typeof record !== 'object') {
      throw new Error('submitOrJoinActive: record required');
    }
    if (!owner || !owner.owner_id) {
      throw new Error('submitOrJoinActive: owner { owner_id } required');
    }
    const leaseTtlMs = Math.max(1, Number(spec.lease_ttl_ms) || DEFAULT_LEASE_TTL_MS);
    const nowMs = Number.isFinite(Number(spec.now_ms)) ? Number(spec.now_ms) : Date.now();
    return withBusyRetryAsync(this._db, () => {
      const active = this._db
        .prepare(
          `SELECT * FROM preparations WHERE instruction_id = ? AND configuration_fingerprint = ? AND status IN (${ACTIVE_STATUS_SQL}) LIMIT 1`,
        )
        .get(instruction_id, configuration_fingerprint);
      if (active) {
        return { created: false, record: rowToRecord(active), fencing_token: active.fencing_token ?? null, joined: 'active' };
      }
      // Phase 4.8.5.5: durable READY idempotency replay. A still-fresh READY
      // record for the same instruction+fingerprint is reused without creating
      // a new generation (an expired READY never blocks re-preparation).
      const latestFingerprint = this.getLatestByInstructionAndFingerprint(instruction_id, configuration_fingerprint);
      if (latestFingerprint && latestFingerprint.status === PREPARATION_STATES.READY) {
        const expiresMs = latestFingerprint.expires_at ? Date.parse(latestFingerprint.expires_at) : null;
        if (expiresMs === null || expiresMs > nowMs) {
          return { created: false, record: latestFingerprint, fencing_token: latestFingerprint.fencing_token ?? null, joined: 'ready' };
        }
      }
      const latest = this.getLatestByInstructionId(instruction_id);
      const nextGeneration = latest ? latest.generation + 1 : 1;
      const token = nextFencingToken(this._db);
      const acquiredAt = new Date(nowMs).toISOString();
      const candidate = {
        ...record,
        instruction_id,
        configuration_fingerprint,
        generation: nextGeneration,
        created_at: record.created_at || acquiredAt,
        updated_at: record.updated_at || acquiredAt,
        lease_owner_id: owner.owner_id,
        lease_acquired_at: acquiredAt,
        lease_expires_at: new Date(nowMs + leaseTtlMs).toISOString(),
        fencing_token: token,
      };
      try {
        this.insertRecord(candidate);
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          // Race: another process committed an ACTIVE row for this
          // instruction+fingerprint. Join the winner (no second row).
          const winner = this._db
            .prepare(
              `SELECT * FROM preparations WHERE instruction_id = ? AND configuration_fingerprint = ? AND status IN (${ACTIVE_STATUS_SQL}) LIMIT 1`,
            )
            .get(instruction_id, configuration_fingerprint);
          if (winner) {
            return { created: false, record: rowToRecord(winner), fencing_token: winner.fencing_token ?? null };
          }
          throw new PreparationConcurrencyError('active_preparation_constraint_race', {
            instruction_id,
            configuration_fingerprint,
          });
        }
        throw err;
      }
      return { created: true, record: this.getById(candidate.preparation_id), fencing_token: token };
    }, opts);
  }

  /**
   * Phase 4.8.5.5 (F-1): guarded, owner-fenced status update.
   *
   * The UPDATE is conditioned on (preparation_id, status = from, fencing_token
   * = token). If NO row matches (lease expired/taken over, or the record moved
   * to CANCELLED/EXPIRED/terminal), the write is refused and the persisted
   * state is left untouched: an owner can never publish READY after losing
   * ownership. Returns { ok: true, record } or { ok: false, reason, current }.
   */
  async updateStatusFenced(preparation_id, to, { now = utcNow(), from, fencing_token, readiness_evidence, failure_reason } = {}) {
    if (!PREPARATION_STATES[to]) {
      throw new PreparationRecordError('status_invalid', { status: to });
    }
    if (!Number.isInteger(fencing_token)) {
      throw new Error('updateStatusFenced: fencing_token required');
    }
    return withBusyRetryAsync(this._db, () => {
      const existing = this.getById(preparation_id);
      if (!existing) return { ok: false, reason: 'preparation_not_found', current: null };
      if (existing.status === to && existing.fencing_token === fencing_token) {
        return { ok: true, record: existing };
      }
      if (from && existing.status !== from) {
        return { ok: false, reason: 'status_changed', current: existing };
      }
      if (existing.fencing_token !== fencing_token) {
        return { ok: false, reason: 'ownership_lost', current: existing };
      }
      if (!isValidTransition(existing.status, to)) {
        return { ok: false, reason: 'invalid_transition', current: existing };
      }
      const updated = {
        ...existing,
        status: to,
        updated_at: now,
        readiness_evidence: readiness_evidence !== undefined ? readiness_evidence : existing.readiness_evidence,
        failure_reason: failure_reason !== undefined ? failure_reason : existing.failure_reason,
      };
      assertRecordInvariants(updated);
      const res = this._db
        .prepare(
          `UPDATE preparations SET status = ?, updated_at = ?, readiness_evidence_json = ?, failure_reason = ?,
             lease_owner_id = CASE WHEN ? IN ('READY','NOT_READY','EXPIRED','FAILED','CANCELLED') THEN NULL ELSE lease_owner_id END,
             lease_expires_at = CASE WHEN ? IN ('READY','NOT_READY','EXPIRED','FAILED','CANCELLED') THEN NULL ELSE lease_expires_at END
           WHERE preparation_id = ? AND status = ? AND fencing_token = ?`,
        )
        .run(
          updated.status,
          updated.updated_at,
          updated.readiness_evidence ? JSON.stringify(updated.readiness_evidence) : null,
          updated.failure_reason || null,
          to,
          to,
          preparation_id,
          existing.status,
          fencing_token,
        );
      if (!res || res.changes !== 1) {
        const current = this.getById(preparation_id);
        return { ok: false, reason: 'ownership_lost', current };
      }
      return { ok: true, record: this.getById(preparation_id) };
    });
  }

  /**
   * Phase 4.8.5.5 (F-2) / Phase 4.8.5.7 (F-C): ADMINISTRATIVE cancellation of a
   * non-terminal record. This is an OPERATOR/ADMINISTRATIVE operation, NOT an
   * owner write: it is NOT conditioned on a fencing token and may act on a
   * record with a valid owner lease. It preserves terminal-state rules
   * (CANCELLED is final, terminal states cannot be cancelled) and never
   * authorizes anything.
   *
   * Contract for callers: the preparation manager's explicit operator-facing
   * `cancelPreparation` API is the only sanctioned caller. No remote route or
   * operator UI is wired in this phase. See ADMINISTRATIVE_MUTATIONS below.
   */
  adminCancelNonTerminal(preparation_id, { now = utcNow(), failure_reason = 'cancelled', ...rest } = {}) {
    assertNoAdministrativeEvidence('adminCancelNonTerminal', rest);
    try {
      return withBusyRetry(this._db, () => {
        const existing = this.getById(preparation_id);
        if (!existing) return { ok: false, reason: 'not_found', status: null };
        if (existing.status === PREPARATION_STATES.CANCELLED) {
          return { ok: true, status: existing.status, idempotent: true };
        }
        if (isTerminalState(existing.status)) {
          return { ok: false, reason: `cannot_cancel_${existing.status.toLowerCase()}`, status: existing.status };
        }
        if (!isValidTransition(existing.status, PREPARATION_STATES.CANCELLED)) {
          return { ok: false, reason: `cannot_cancel_${existing.status.toLowerCase()}`, status: existing.status };
        }
        const res = this._db
          .prepare(
            `UPDATE preparations SET status = ?, updated_at = ?, failure_reason = ?, lease_owner_id = NULL, lease_expires_at = NULL
             WHERE preparation_id = ? AND status = ?`,
          )
          .run(PREPARATION_STATES.CANCELLED, now, failure_reason, preparation_id, existing.status);
        if (!res || res.changes !== 1) {
          const current = this.getById(preparation_id);
          if (current && current.status === PREPARATION_STATES.CANCELLED) {
            return { ok: true, status: current.status, idempotent: true };
          }
          return { ok: false, reason: 'concurrent_status_change', status: current ? current.status : null };
        }
        return { ok: true, status: PREPARATION_STATES.CANCELLED };
      }, { attempts: 2, baseDelayMs: 10, maxDelayMs: 40 });
    } catch (err) {
      if (err instanceof PreparationConcurrencyError) {
        const current = this.getById(preparation_id);
        return { ok: false, reason: 'preparation_db_busy', status: current ? current.status : null };
      }
      throw err;
    }
  }

  /**
   * Phase 4.8.5.5 (F-3) / Phase 4.8.5.7 (F-C): ADMINISTRATIVE expiry of an
   * ACTIVE or READY record. OPERATOR/ADMINISTRATIVE operation, NOT an owner
   * write (not conditioned on a fencing token). EXPIRED is terminal.
   *
   * Sanctioned callers: the preparation manager when the OWNER path evaluates
   * expiry (see expireIfOwned for owner-triggered expiry), orphan recovery of
   * an already-expired record, and explicit operator/administrative expiry.
   */
  async adminExpireRecord(preparation_id, { now = utcNow(), failure_reason = 'preparation_expired', ...rest } = {}) {
    assertNoAdministrativeEvidence('adminExpireRecord', rest);
    return withBusyRetryAsync(this._db, () => {
      const existing = this.getById(preparation_id);
      if (!existing) return { ok: false, reason: 'not_found', status: null };
      if (existing.status === PREPARATION_STATES.EXPIRED) {
        return { ok: true, status: existing.status, idempotent: true };
      }
      if (isTerminalState(existing.status)) {
        return { ok: false, reason: `cannot_expire_${existing.status.toLowerCase()}`, status: existing.status };
      }
      if (!isValidTransition(existing.status, PREPARATION_STATES.EXPIRED)) {
        return { ok: false, reason: `cannot_expire_${existing.status.toLowerCase()}`, status: existing.status };
      }
      const res = this._db
        .prepare(
          `UPDATE preparations SET status = ?, updated_at = ?, failure_reason = ?, lease_owner_id = NULL, lease_expires_at = NULL
           WHERE preparation_id = ? AND status = ?`,
        )
        .run(PREPARATION_STATES.EXPIRED, now, failure_reason, preparation_id, existing.status);
      if (!res || res.changes !== 1) {
        const current = this.getById(preparation_id);
        if (current && current.status === PREPARATION_STATES.EXPIRED) {
          return { ok: true, status: current.status, idempotent: true };
        }
        return { ok: false, reason: 'concurrent_status_change', status: current ? current.status : null };
      }
      return { ok: true, status: PREPARATION_STATES.EXPIRED };
    });
  }

  /**
   * Phase 4.8.5.7 (F-C): OWNER-FENCED expiry.
   *
   * Persists EXPIRED only when the caller still holds the record: conditioned
   * on (status = observed status, fencing_token = token). A stale owner (wrong
   * token) receives { ok:false, reason:'ownership_lost', current } and the
   * newer owner's record is NEVER mutated. Idempotent when the record is
   * already EXPIRED (reports expired:true).
   */
  async expireIfOwned(preparation_id, { fencing_token, now = utcNow(), failure_reason = 'preparation_expired' } = {}) {
    if (!Number.isInteger(fencing_token)) {
      throw new Error('expireIfOwned: fencing_token required');
    }
    return withBusyRetryAsync(this._db, () => {
      const existing = this.getById(preparation_id);
      if (!existing) return { ok: false, reason: 'preparation_not_found', current: null };
      if (existing.status === PREPARATION_STATES.EXPIRED) {
        // Already terminal: idempotent result (no rewrite, no lease change).
        return { ok: true, status: existing.status, idempotent: true, expired: true, record: existing };
      }
      if (existing.status === PREPARATION_STATES.CANCELLED) {
        return { ok: false, reason: 'cancelled', cancelled: true, current: existing };
      }
      if (isTerminalState(existing.status)) {
        return { ok: false, reason: `terminal_${existing.status.toLowerCase()}`, current: existing };
      }
      if (existing.fencing_token !== fencing_token) {
        return { ok: false, reason: 'ownership_lost', current: existing };
      }
      if (!isValidTransition(existing.status, PREPARATION_STATES.EXPIRED)) {
        return { ok: false, reason: 'invalid_transition', current: existing };
      }
      const res = this._db
        .prepare(
          `UPDATE preparations SET status = ?, updated_at = ?, failure_reason = ?, lease_owner_id = NULL, lease_expires_at = NULL
           WHERE preparation_id = ? AND status = ? AND fencing_token = ?`,
        )
        .run(PREPARATION_STATES.EXPIRED, now, failure_reason, preparation_id, existing.status, fencing_token);
      if (!res || res.changes !== 1) {
        const current = this.getById(preparation_id);
        if (current && current.status === PREPARATION_STATES.EXPIRED) {
          return { ok: true, status: current.status, idempotent: true, expired: true, record: current };
        }
        return { ok: false, reason: 'ownership_lost', current };
      }
      return { ok: true, status: PREPARATION_STATES.EXPIRED, expired: true, record: this.getById(preparation_id) };
    });
  }

  /**
   * Phase 4.8.5.7 (F-C): ADMINISTRATIVE status transition (non-owner).
   * OPERATOR/ADMINISTRATIVE operation: does NOT require a fencing token. Used
   * for restart invalidation (READY -> STALE) and administrative invalidation.
   *
   * Phase 4.8.5.9 (LOW-1): the allow-list is explicit and narrowly scoped:
   *   - ONLY READY -> STALE is permitted (see ADMINISTRATIVE_TRANSITIONS).
   *   - READY / NOT_READY / FAILED / RECEIVED / VALIDATING / QUEUED / PREPARING
   *     are FORBIDDEN targets: administrative methods can never publish READY
   *     or manufacture readiness evidence. READY/NOT_READY/FAILED are produced
   *     only by the owner-fenced updateStatusFenced() path after a verifier run.
   *   - readiness evidence is REFUSED (typed error) and never written here.
   *   - fencing_token and lease owner are NEVER modified here.
   *
   * Trusted internal primitive, NOT an authenticated operator action; no remote
   * operator surface exists.
   */
  adminUpdateStatus(preparation_id, status, { now = utcNow(), readiness_evidence, failure_reason } = {}) {
    if (!PREPARATION_STATES[status]) {
      throw new PreparationRecordError('status_invalid', { status });
    }
    // Phase 4.8.5.9: refuse administrative readiness evidence (never manufaced).
    assertNoAdministrativeEvidence('adminUpdateStatus', { readiness_evidence });
    return withBusyRetry(this._db, () => {
      const existing = this.getById(preparation_id);
      if (!existing) throw new Error('preparation_not_found');
      // Phase 4.8.5.9: explicit ADMINISTRATIVE allow-list. READY/NOT_READY/FAILED
      // and every other non-listed target are refused BEFORE any state change.
      if (ADMIN_FORBIDDEN_TARGETS.includes(status) || !isAdministrativeTransition(existing.status, status)) {
        if (existing.status === status) return existing; // identical target: idempotent no-op
        throw new PreparationRecordError('administrative_transition_forbidden', {
          preparation_id,
          from: existing.status,
          to: status,
          message: 'administrative transitions may only move READY -> STALE; READY publication requires the owner-fenced path',
        });
      }
      if (!isValidTransition(existing.status, status)) {
        throw new PreparationRecordError('invalid_transition', { preparation_id, from: existing.status, to: status });
      }
      // Administrative transition never accepts readiness evidence; preserve the
      // existing evidence untouched (READY -> STALE keeps the READY evidence as
      // historical audit evidence).
      const updated = {
        ...existing,
        status,
        updated_at: now,
        failure_reason: failure_reason !== undefined ? failure_reason : existing.failure_reason,
      };
      assertRecordInvariants(updated);
      const res = this._db
        .prepare(
          `UPDATE preparations SET status = ?, updated_at = ?, failure_reason = ?
           WHERE preparation_id = ? AND status = ?`,
        )
        .run(
          updated.status,
          updated.updated_at,
          updated.failure_reason || null,
          preparation_id,
          existing.status,
        );
      if (!res || res.changes !== 1) {
        const current = this.getById(preparation_id);
        const from = current ? current.status : existing.status;
        if (!isAdministrativeTransition(from, status)) {
          throw new PreparationRecordError('administrative_transition_forbidden', { preparation_id, from, to: status });
        }
        if (!isValidTransition(from, status)) {
          throw new PreparationRecordError('invalid_transition', { preparation_id, from, to: status });
        }
        throw new PreparationConcurrencyError('preparation_concurrent_status_change', {
          preparation_id,
          expected_from: existing.status,
          observed_from: from,
          to: status,
        });
      }
      return this.getById(preparation_id);
    });
  }

  /**
   * Phase 4.8.5.5 (F-3) legacy name retained as an explicit ADMINISTRATIVE
   * alias. NOT owner-fenced. Prefer expireIfOwned() for owner-triggered expiry;
   * prefer adminExpireRecord() to make the administrative nature explicit.
   * Phase 4.8.5.9: forwarded to adminExpireRecord (never produces READY, never
   * accepts readiness evidence).
   */
  async expireRecord(preparation_id, opts = {}) {
    return this.adminExpireRecord(preparation_id, opts);
  }

  /**
   * Phase 4.8.5.5 (F-2) legacy name retained as an explicit ADMINISTRATIVE
   * alias. NOT owner-fenced. Prefer adminCancelNonTerminal().
   * Phase 4.8.5.9: forwarded to adminCancelNonTerminal (never produces READY,
   * never accepts readiness evidence).
   */
  cancelActiveOrReady(preparation_id, opts = {}) {
    return this.adminCancelNonTerminal(preparation_id, opts);
  }

  /**
   * Phase 4.8.5.3 (R-PREP-3) legacy generic transition. Phase 4.8.5.7 (F-C):
   * reclassified as ADMINISTRATIVE (non-owner) and retained only for
   * administrative maintenance (READY -> STALE). Owner paths MUST use
   * updateStatusFenced(). Phase 4.8.5.9 (LOW-1): the administrative allow-list
   * means this alias can NO LONGER publish READY/NOT_READY/FAILED; it can only
   * perform an allowed administrative transition (READY -> STALE).
   */
  updateStatus(preparation_id, status, opts = {}) {
    return this.adminUpdateStatus(preparation_id, status, opts);
  }

  /**
   * Phase 4.8.5.5 (F-1): renew a still-valid lease for the current owner.
   * Refused (ownership_lost) if the fencing token no longer matches.
   */
  async renewLease(preparation_id, { fencing_token, now_ms = Date.now(), lease_ttl_ms = DEFAULT_LEASE_TTL_MS } = {}) {
    if (!Number.isInteger(fencing_token)) throw new Error('renewLease: fencing_token required');
    const ttl = Math.max(1, Number(lease_ttl_ms) || DEFAULT_LEASE_TTL_MS);
    return withBusyRetryAsync(this._db, () => {
      const acquiredAt = new Date(now_ms).toISOString();
      const expiresAt = new Date(now_ms + ttl).toISOString();
      const res = this._db
        .prepare(
          `UPDATE preparations SET lease_acquired_at = ?, lease_expires_at = ?
           WHERE preparation_id = ? AND fencing_token = ? AND status IN (${ACTIVE_STATUS_SQL})`,
        )
        .run(acquiredAt, expiresAt, preparation_id, fencing_token);
      if (!res || res.changes !== 1) {
        return { ok: false, reason: 'ownership_lost', current: this.getById(preparation_id) };
      }
      return { ok: true, record: this.getById(preparation_id) };
    });
  }

  /**
   * Phase 4.8.5.5 (F-4): claim an orphaned ACTIVE record for recovery.
   *
   * An ACTIVE record is orphaned when its lease is missing or expired at
   * `now_ms` (lease_expires_at IS NULL or <= now). A record with a VALID lease
   * is NEVER claimable. The claim is ATOMIC inside BEGIN IMMEDIATE: it re-reads
   * the row, verifies orphanhood + matched status + matched fencing token, then
   * rewrites lease_owner_id / lease timestamps and issues a NEW monotonically
   * increasing fencing token, conditioned on the row still carrying the
   * expected status and fencing token. Exactly one claimer can win; the
   * previous owner (old token) can never write again.
   *
   * @returns {{ claimed: boolean, record?: object, fencing_token?: number, reason?: string }}
   */
  async claimOrphanedActive(preparation_id, {
    expected_fencing_token, expected_status, owner, now_ms = Date.now(), lease_ttl_ms = DEFAULT_LEASE_TTL_MS,
  } = {}) {
    if (!owner || !owner.owner_id) throw new Error('claimOrphanedActive: owner required');
    const ttl = Math.max(1, Number(lease_ttl_ms) || DEFAULT_LEASE_TTL_MS);
    return withBusyRetryAsync(this._db, () => {
      const existing = this.getById(preparation_id);
      if (!existing) return { claimed: false, reason: 'not_found' };
      if (!ACTIVE_STATUSES.includes(existing.status)) {
        return { claimed: false, reason: 'not_active', record: existing };
      }
      if (expected_status && existing.status !== expected_status) {
        return { claimed: false, reason: 'status_changed', record: existing };
      }
      if (!isLeaseOrphanedAt(existing, now_ms)) {
        return { claimed: false, reason: 'lease_valid', record: existing };
      }
      const observedToken = Number.isInteger(expected_fencing_token) ? expected_fencing_token : null;
      if ((existing.fencing_token ?? null) !== observedToken) {
        return { claimed: false, reason: 'fencing_token_changed', record: existing };
      }
      const token = nextFencingToken(this._db);
      const acquiredAt = new Date(now_ms).toISOString();
      const expiresAt = new Date(now_ms + ttl).toISOString();
      const res = this._db
        .prepare(
          `UPDATE preparations SET lease_owner_id = ?, lease_acquired_at = ?, lease_expires_at = ?, fencing_token = ?, updated_at = ?
           WHERE preparation_id = ? AND status = ? AND fencing_token IS ?
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        )
        .run(
          owner.owner_id, acquiredAt, expiresAt, token, acquiredAt,
          preparation_id, existing.status, observedToken, new Date(now_ms).toISOString(),
        );
      if (!res || res.changes !== 1) {
        return { claimed: false, reason: 'claim_lost' };
      }
      return { claimed: true, record: this.getById(preparation_id), fencing_token: token };
    });
  }

  /**
   * Phase 4.8.5.5 (F-4): recovery-only reset of an orphaned PREPARING record
   * back to QUEUED so it receives FRESH verification under the new owner.
   *
   * PREPARING has no ordinary QUEUED edge in ALLOWED_TRANSITIONS (a normal
   * preparation never moves backwards). This method is the single, explicitly
   * named exception, available ONLY to the current fencing-token owner and
   * only from PREPARING -> QUEUED; it runs inside BEGIN IMMEDIATE and is
   * conditioned on (status = PREPARING, fencing_token = token). It never
   * touches terminal states and never produces READY.
   */
  async resetPreparingToQueued(preparation_id, { now = utcNow(), fencing_token } = {}) {
    if (!Number.isInteger(fencing_token)) throw new Error('resetPreparingToQueued: fencing_token required');
    return withBusyRetryAsync(this._db, () => {
      const existing = this.getById(preparation_id);
      if (!existing) return { ok: false, reason: 'preparation_not_found' };
      if (existing.fencing_token !== fencing_token) {
        return { ok: false, reason: 'ownership_lost', current: existing };
      }
      if (existing.status !== PREPARATION_STATES.PREPARING) {
        return { ok: false, reason: 'not_preparing', current: existing };
      }
      const res = this._db
        .prepare(
          `UPDATE preparations SET status = ?, updated_at = ?
           WHERE preparation_id = ? AND status = ? AND fencing_token = ?`,
        )
        .run(PREPARATION_STATES.QUEUED, now, preparation_id, PREPARATION_STATES.PREPARING, fencing_token);
      if (!res || res.changes !== 1) {
        return { ok: false, reason: 'ownership_lost', current: this.getById(preparation_id) };
      }
      return { ok: true, record: this.getById(preparation_id) };
    });
  }

  /**
   * Phase 4.8.5.5: mark an ACTIVE record's lease as EXPIRED immediately (the
   * owner relinquished it). The fencing token is preserved so the old owner's
   * token remains stale; a recovery claim issues a fresh token. Fenced by the
   * owner's token.
   */
  async releaseLease(preparation_id, { fencing_token, now_ms = Date.now() } = {}) {
    if (!Number.isInteger(fencing_token)) throw new Error('releaseLease: fencing_token required');
    const nowIso = new Date(now_ms).toISOString();
    return withBusyRetryAsync(this._db, () => {
      const res = this._db
        .prepare(
          `UPDATE preparations SET lease_expires_at = ?, updated_at = ?
           WHERE preparation_id = ? AND fencing_token = ? AND status IN (${ACTIVE_STATUS_SQL})`,
        )
        .run(nowIso, nowIso, preparation_id, fencing_token);
      return { ok: Boolean(res && res.changes === 1) };
    });
  }

  getById(preparation_id) {
    const row = this._db.prepare('SELECT * FROM preparations WHERE preparation_id = ?').get(preparation_id);
    return rowToRecord(row);
  }

  getLatestByInstructionId(instruction_id) {
    const row = this._db
      .prepare('SELECT * FROM preparations WHERE instruction_id = ? ORDER BY generation DESC, created_at DESC LIMIT 1')
      .get(instruction_id);
    return rowToRecord(row);
  }

  /** Latest record for an instruction filtered by configuration fingerprint. */
  getLatestByInstructionAndFingerprint(instruction_id, configuration_fingerprint) {
    const row = this._db
      .prepare(
        'SELECT * FROM preparations WHERE instruction_id = ? AND configuration_fingerprint = ? ORDER BY generation DESC LIMIT 1',
      )
      .get(instruction_id, configuration_fingerprint);
    return rowToRecord(row);
  }

  getByIdempotencyKey(idempotency_key) {
    const row = this._db
      .prepare('SELECT * FROM preparations WHERE idempotency_key = ? ORDER BY created_at DESC LIMIT 1')
      .get(idempotency_key);
    return rowToRecord(row);
  }

  listRecent({ limit = 50 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
    const rows = this._db
      .prepare('SELECT * FROM preparations ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit);
    return rows.map(rowToRecord);
  }

  listByStrategy(strategy_id, { limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = this._db
      .prepare('SELECT * FROM preparations WHERE strategy_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(strategy_id, safeLimit);
    return rows.map(rowToRecord);
  }

  /**
   * Phase 4.8.5.3 (R-PREP-1): atomic generation allocation + insertion.
   *
   * The latest-generation lookup and the INSERT run in ONE BEGIN IMMEDIATE
   * transaction, so concurrent writers (same connection, another repository
   * instance, or another process) serialize on the SQLite write lock and
   * cannot allocate the same generation. The existing UNIQUE index
   * uq_prep_instruction_generation protects the DB even if the lock is
   * bypassed; a constraint race is handled explicitly (typed error, rollback)
   * instead of surfacing an unhandled SQLite exception.
   *
   * Returns ONE authoritative committed record - never a fabricated
   * generation. On any failure the transaction is rolled back, leaving no
   * partial preparation row behind.
   *
   * @param {object} spec
   * @param {string} spec.instruction_id
   * @param {object} spec.record   - full record (generation is allocated here)
   * @param {object} [spec.retry]  - bounded busy-retry options
   */
  allocateNextGeneration(spec = {}) {
    const { instruction_id, record, retry } = spec;
    if (!instruction_id || typeof instruction_id !== 'string') {
      throw new Error('allocateNextGeneration: instruction_id required');
    }
    if (!record || typeof record !== 'object') {
      throw new Error('allocateNextGeneration: record required');
    }
    const baseNow = record.created_at || utcNow();
    return withBusyRetry(
      this._db,
      () => {
        const latest = this.getLatestByInstructionId(instruction_id);
        const nextGeneration = latest ? latest.generation + 1 : 1;
        // Phase 4.8.5.5: the legacy allocator also assigns a fencing token when
        // the caller did not supply one (an ACTIVE row is always fenced).
        const token = typeof record.fencing_token === 'number' ? record.fencing_token : nextFencingToken(this._db);
        const candidate = {
          ...record,
          instruction_id,
          generation: nextGeneration,
          created_at: record.created_at || baseNow,
          updated_at: record.updated_at || baseNow,
          fencing_token: token,
        };
        try {
          this.insertRecord(candidate);
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            // Phase 4.8.5.5 (F-1): distinguish the two UNIQUE constraints.
            const msg = String(err.message || '');
            if (msg.includes('configuration_fingerprint')) {
              // uq_prep_active_instruction: an ACTIVE preparation already
              // exists for this instruction + fingerprint. Do NOT fabricate a
              // second active record; abort (rollback) and signal it.
              throw new PreparationConcurrencyError('active_preparation_exists', {
                instruction_id,
                configuration_fingerprint: candidate.configuration_fingerprint,
              });
            }
            // Another writer committed this generation between read and insert.
            // Do NOT fabricate a generation: abort (rollback) and signal a race.
            throw new PreparationConcurrencyError('generation_constraint_race', {
              instruction_id,
              attempted_generation: nextGeneration,
            });
          }
          throw err;
        }
        return this.getById(candidate.preparation_id);
      },
      retry,
    );
  }

  /**
   * Phase 4.8.5.3 (R-PREP-1): bounded retry wrapper around the atomic
   * allocation primitive. If another committed writer won the same generation,
   * re-run the atomic allocation (bounded attempts). Never fabricates a row and
   * never retries indefinitely.
   */
  allocateNextGenerationWithRetry(spec = {}, opts = {}) {
    const maxAttempts = Math.max(1, Math.min(8, Math.floor(Number(opts.attempts)) || 4));
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return this.allocateNextGeneration(spec);
      } catch (err) {
        lastErr = err;
        if (!(err instanceof PreparationConcurrencyError) || err.reason !== 'generation_constraint_race') {
          throw err;
        }
      }
    }
    throw new PreparationConcurrencyError('generation_allocation_contention', {
      instruction_id: spec && spec.instruction_id,
      attempts: maxAttempts,
      cause: lastErr && lastErr.message ? lastErr.message : String(lastErr),
    });
  }

  /**
   * Create a new generation of a preparation for a changed configuration.
   * Returns the new record; keeps prior generations for history.
   *
   * Phase 4.8.5.3: the generation number is allocated ATOMICALLY inside a
   * transaction (no caller-supplied generation is trusted).
   */
  createNextGeneration(existing, patch) {
    if (!existing || typeof existing !== 'object' || !existing.instruction_id) {
      throw new Error('createNextGeneration: existing record required');
    }
    const now = utcNow();
    const base = {
      ...existing,
      ...patch,
      preparation_id: patch.preparation_id || randomUUID(),
      created_at: patch.created_at || now,
      updated_at: now,
    };
    return this.allocateNextGenerationWithRetry({
      instruction_id: existing.instruction_id,
      record: base,
      retry: patch && patch.retry,
    });
  }
}

export default openPreparationDatabase;
