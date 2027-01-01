# Phase 4 — Database, Journal, Durability and Recovery

## 1. SQLite dependency choice

- **Chosen:** Node.js built-in **`node:sqlite`** (`DatabaseSync`), available in the
  installed Node.js **v24.13.0** on Windows. No third-party dependency was
  installed (`better-sqlite3` was NOT added). This avoids native-compilation and
  maintenance burden on Windows and introduces no new package.
- Verified at audit time: `require('node:sqlite')` exposes `DatabaseSync` with
  `exec/prepare/run/get/all/close`.
- Rationale: MambaFX has no `package.json`/SQLite usage today, so the built-in
  driver is the lowest-friction, zero-dependency option that matches SAT's
  `sqlite3` semantics (synchronous API, transactions, PRAGMAs).

## 2. Schema compatibility (verbatim from SAT `store.py`)

Tables preserved with identical names, columns, types, constraints and indexes:

| Table | Key constraints |
|---|---|
| `executions` | `instruction_id` PK; `source_id` additive column |
| `execution_journal` | `entry_id` PK (SQLite cache of journal entries) |
| `idempotency_keys` | `key` PK |
| `source_instruction_keys` | PK `(source_id, instruction_id)`; index on `internal_instruction_id` |
| `child_instruction_keys` | PK `(parent_instruction_id, tick_event_id)` |
| `contracts` | `contract_id` PK; `instruction_id` UNIQUE |
| `settlements` | `contract_id` PK |
| `active_selection` | `singleton_id` PK CHECK(=1) |
| `feedback_outbox` | `feedback_id` PK; `event_key` UNIQUE |
| `reconciliation_events` | `reconciliation_id` PK |
| `schema_migrations` | `version` PK |

Indexes preserved: `idx_executions_state_created`, `idx_executions_created`.

Migration: `applySchema` is idempotent (`CREATE TABLE IF NOT EXISTS`) and adds
`source_id` via a `PRAGMA table_info(executions)` check (matching SAT's
`ALTER TABLE executions ADD COLUMN source_id TEXT`). Re-open is safe.

## 3. Transaction semantics

- Every state mutation in `ExecutionRepository` runs inside
  `BEGIN IMMEDIATE … COMMIT`, with `ROLLBACK` on error (no partial writes).
- `claimValidated` is an atomic conditional `UPDATE … WHERE state=VALIDATED`;
  it returns true only when exactly one row changed.
- `addInstruction` checks source-scoped duplicates and cross-source collisions
  inside one transaction and never overwrites an existing row.
- `recordIdempotencyKey` uses `INSERT OR IGNORE` → returns false on collision.

## 4. Durability configuration (unchanged from SAT)

- `PRAGMA journal_mode=WAL` — established once at open (durable file property);
  open fails if SQLite does not report `wal`.
- `PRAGMA synchronous=FULL` — connection-scoped.
- `PRAGMA busy_timeout=30000` — waits on contention.
- These are not silently changed.

## 5. Proposed Windows production database path (NOT activated in Phase 4)

- Proposed: `%APPDATA%\MambaFX\execution\executions.sqlite3` and
  `%APPDATA%\MambaFX\execution\journal\journal-YYYYMMDD.log`.
- **Not created/initialized/migrated in Phase 4.** All Phase 4 tests use
  isolated `mkdtempSync` temp directories.
- Existing SAT database (`super-ai-trader\data\executions.sqlite3`) and journals
  (`...\data\execution_journal`) were **never opened, migrated, altered or written**.
- Existing MambaFX data/journal locations were not touched.

### Future historical-data migration (documented, NOT performed)
1. Operate on a **copy** of the SAT DB + journal (never the originals).
2. Validate journal integrity (`integrityStatus()` must be clean) and run
   `recoverOnStartup` on the copy to derive expected states.
3. Apply the same schema (identical table names/columns) — no structural
   transformation needed; failed/conflicting rows are reported, not dropped.
4. Keep the append-only journal as the recovery source of truth; preserve
   original `journal_sequence`, `entry_id`, timestamps.
5. Perform migration only under explicit authorization with a backup + checksum.

### Backup / recovery strategy (documented)
- Back up the SQLite file (+ `-wal`/`-shm`) and the whole `journal/` directory
  together; restore both as a consistent pair.
- The journal is the recovery source of truth; the DB is a derived cache that
  can be reconciled from the journal.

## 6. Journal format (`journal-YYYYMMDD.log`, JSONL)

Each line is one immutable JSON object (SAT shape + optional `detail`):

```json
{"entry_id":"I-1-20260101T000000000000Z-ab12cd34","instruction_id":"I-1",
 "event":"purchase_clicked","state":"SUBMITTING_ORDER","report":{...},
 "contract_id":null,"error":null,"execution_attempt_id":null,
 "journal_sequence":7,"timestamp":"2026-01-01T00:00:00.000Z"}
```

- `journal_sequence` is monotonic, gap-free, duplicate-free; a gap/duplicate
  refuses an unordered append.
- Each append is written with one `appendFileSync` of a single line and then
  `fsync`.
- `readAll` is strict: malformed/truncated/invalid records raise
  `JournalCorruptionError`. `integrityStatus()` is the non-raising diagnostic view.

## 7. Partial/incomplete final line policy

- A truncated/partial final line (e.g. after a crash mid-write) is treated as a
  **corruption signal** on strict read (`JournalCorruptionError`) and reported
  by `integrityStatus()` — never silently skipped, rewritten or deleted.
- Earlier valid records are never modified; the file is never repaired or
  truncated automatically.
- Execution-safety consumers fail closed (the partial record may hide a click).

## 8. Recovery model

- `recoverOnStartup({ journal, store })`:
  1. Strict journal read → reconstruct latest state per instruction.
  2. `integrityStatus()` integrity summary.
  3. Reports UNCERTAIN attempts (never converts them to NOT_EXECUTED).
  4. `detectInconsistencies` reports journal/store state mismatches (never
     auto-fixes).
  5. Returns `retry_authorized: false` — never authorizes a retry.
- Replay is idempotent: re-reading the same journal produces the same state and
  writes nothing.
- UNCERTAIN is terminal (`TERMINAL_STATES`) and is distinct from NOT_EXECUTED;
  it is never retried automatically (deduplicator returns `isConsumed=true` and
  `authorizeAttempt=null`).
- Reconciliation (`reconcileUncertainAttempt`) appends a reconciliation event
  and never overwrites the original execution row/journal history.

## 9. Authorization evidence file

- `AuthorizationPolicy` writes an evidence JSON (`sait-authorization-1`) to its
  `statePath` (atomic temp-file + rename). It is **evidence only** — `load()`
  always starts DISARMED and ignores any persisted `ARMED`.
- Proposed production path: `%APPDATA%\MambaFX\execution\authorization_state.json`
  (not created in Phase 4).
