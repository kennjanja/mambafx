// Phase 4 — Native SQLite persistence (execution store).
// Ported from SAT `super_ai_trader/store.py` schema + transaction semantics.
//
// Uses Node's built-in `node:sqlite` (DatabaseSync) — no third-party dependency.
// Preserves the SAT table names, columns, constraints, indexes, WAL +
// synchronous=FULL + busy_timeout durability settings, and the exact
// duplicate/idempotency/claim behaviors.
//
// SAFETY: this module NEVER opens an existing production database. Callers pass
// an explicit isolated path (tests use a temp dir). Production DB location is a
// separate, explicitly-authorized decision (see docs/PHASE_4_DATABASE_AND_JOURNAL.md).

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function utcNow() { return new Date().toISOString(); }

// ---------------------------------------------------------------------------
// Schema (verbatim from SAT store.py)
// ---------------------------------------------------------------------------
const EXECUTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS executions (
    instruction_id TEXT PRIMARY KEY,
    prediction_id TEXT NOT NULL,
    state TEXT NOT NULL,
    instruction_json TEXT NOT NULL,
    report_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source_id TEXT
)`;

const JOURNAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS execution_journal (
    entry_id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    event TEXT NOT NULL,
    state TEXT,
    report_json TEXT NOT NULL,
    contract_id TEXT,
    error TEXT,
    timestamp TEXT NOT NULL
)`;

const IDEMPOTENCY_SCHEMA = `
CREATE TABLE IF NOT EXISTS idempotency_keys (
    key TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    contract_id TEXT,
    created_at TEXT NOT NULL
)`;

const SOURCE_KEYS_SCHEMA = `
CREATE TABLE IF NOT EXISTS source_instruction_keys (
    source_id TEXT NOT NULL,
    instruction_id TEXT NOT NULL,
    internal_instruction_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (source_id, instruction_id)
)`;

const SCHEMA_MIGRATIONS = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
)`;

const CHILD_KEYS_SCHEMA = `
CREATE TABLE IF NOT EXISTS child_instruction_keys (
    parent_instruction_id TEXT NOT NULL,
    tick_event_id TEXT NOT NULL,
    instruction_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (parent_instruction_id, tick_event_id)
)`;

const CONTRACTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS contracts (
    contract_id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL UNIQUE,
    prediction_id TEXT,
    status TEXT NOT NULL DEFAULT 'OPEN',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
)`;

const SETTLEMENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS settlements (
    contract_id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    outcome TEXT NOT NULL,
    buy_price TEXT NOT NULL,
    payout TEXT NOT NULL,
    profit_loss TEXT NOT NULL,
    currency TEXT,
    settlement_json TEXT NOT NULL,
    settled_at TEXT NOT NULL
)`;

const ACTIVE_SELECTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS active_selection (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    symbol TEXT NOT NULL,
    selection_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
)`;

const FEEDBACK_OUTBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS feedback_outbox (
    feedback_id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    event_key TEXT NOT NULL UNIQUE,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    delivered_at TEXT
)`;

const RECONCILIATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS reconciliation_events (
    reconciliation_id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    execution_attempt_id TEXT,
    event TEXT NOT NULL,
    status TEXT NOT NULL,
    contract_id TEXT,
    trade_ref_id TEXT,
    settlement_pnl TEXT,
    source TEXT,
    evidence_json TEXT NOT NULL,
    created_at TEXT NOT NULL
)`;

export const SCHEMA_TABLES = Object.freeze([
    'executions', 'execution_journal', 'idempotency_keys', 'source_instruction_keys',
    'child_instruction_keys', 'contracts', 'settlements', 'active_selection',
    'feedback_outbox', 'reconciliation_events', 'schema_migrations',
]);

function applySchema(db) {
    db.exec(EXECUTIONS_SCHEMA);
    db.exec(JOURNAL_SCHEMA);
    db.exec(IDEMPOTENCY_SCHEMA);
    db.exec(SCHEMA_MIGRATIONS);
    db.exec(CHILD_KEYS_SCHEMA);
    db.exec(SOURCE_KEYS_SCHEMA);
    db.exec("CREATE INDEX IF NOT EXISTS idx_source_keys_internal ON source_instruction_keys(internal_instruction_id)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_executions_state_created ON executions(state, created_at)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_executions_created ON executions(created_at)");
    // Migration-safe additive column (matches SAT store.py's ALTER TABLE migration).
  const cols = db.prepare('PRAGMA table_info(executions)').all().map((r) => r.name);
  if (!cols.includes('source_id')) {
    db.exec('ALTER TABLE executions ADD COLUMN source_id TEXT');
  }
  db.exec(CONTRACTS_SCHEMA);
    db.exec(SETTLEMENTS_SCHEMA);
    db.exec(ACTIVE_SELECTION_SCHEMA);
    db.exec(FEEDBACK_OUTBOX_SCHEMA);
    db.exec(RECONCILIATION_SCHEMA);
}

/**
 * Open (creating if absent) a NEW isolated execution database.
 * Fails loudly if the path aliases a directory or cannot be created.
 */
export function openExecutionDatabase(dbPath) {
    if (!dbPath || typeof dbPath !== 'string') throw new Error('openExecutionDatabase: dbPath required');
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath, { timeout: 30000 });

    // Durability settings, matching SAT store.py:
    //  - WAL journal mode (durable property of the file), established first.
    //  - synchronous=FULL (connection-scoped)
    //  - busy_timeout=30000 ms (contention waits instead of failing)
    const mode = db.prepare('PRAGMA journal_mode=WAL').get();
    const modeVal = mode && Object.values(mode)[0];
    if (String(modeVal).toLowerCase() !== 'wal') {
        db.close();
        throw new Error(`Cannot enable WAL journal mode on ${dbPath}: SQLite reported ${JSON.stringify(modeVal)}`);
    }
    db.exec('PRAGMA synchronous=FULL');
    db.exec('PRAGMA busy_timeout=30000');
    applySchema(db);
    return db;
}

/** Run `fn` inside a SQLite transaction (BEGIN IMMEDIATE … COMMIT / ROLLBACK). */
export function inTransaction(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const out = fn();
        db.exec('COMMIT');
        return out;
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
    }
}

export default openExecutionDatabase;
