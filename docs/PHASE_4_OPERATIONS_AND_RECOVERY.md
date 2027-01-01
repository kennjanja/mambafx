# Phase 4 — Operations and Recovery

## 1. Startup behavior (DISARMED)
- `AuthorizationPolicy.load()` ALWAYS sets state to **DISARMED**, clears
  outstanding grants and minted map, ignores any persisted `ARMED` (evidence
  only) and fails closed on corrupt/unrecognised evidence.
- Startup must remain DISARMED; no code in Phase 4 arms the policy automatically.
- REAL execution is rejected (account mode must be verified DEMO).

## 2. Execution states
The 16 SAT states are preserved. `EXECUTION_UNCERTAIN` is terminal and distinct
from any NOT_EXECUTED concept. `transition()` enforces the exact ALLOWED table.

## 3. UNCERTAIN handling
- UNCERTAIN is persisted in the store and journal (`execution_uncertain` event /
  `EXECUTION_UNCERTAIN` state).
- **An uncertain purchase is never retried automatically.** The deduplicator
  returns `isConsumed=true` and `authorizeAttempt=null` for an UNCERTAIN attempt.
- A missing contract ID does not prove the purchase did not occur (UNCERTAIN
  stays unresolved).
- Recovery never converts UNCERTAIN into NOT_EXECUTED without conclusive evidence.

## 4. Recovery process
On startup call `recoverOnStartup({ journal, store })`:
1. Strict journal read + reconstruct latest state per instruction (journal is
   the source of truth; store is a derived cache).
2. `integrityStatus()` reports journal integrity.
3. UNCERTAIN attempts are reported (`retry_authorized: false`).
4. `detectInconsistencies` reports journal/store mismatches (reported, not fixed).
5. Replay is idempotent.
- **Partial final line policy:** a truncated final line is a corruption signal on
  strict read and is reported; earlier valid records are never rewritten;
  files are never auto-repaired/deleted; execution-safety consumers fail closed.

## 5. Reconciliation
- `reconcileUncertainAttempt({ store, journal }, {...})` appends a
  reconciliation event (`reconciliation_events`) and never overwrites the
  original execution row or journal history.
- Evidence that is inconclusive leaves the attempt UNCERTAIN (unresolved).
- Conflicting evidence accumulates as additional append-only events.

## 6. Storage locations
- **Phase 4 tests:** isolated `mkdtempSync` temp dirs only.
- **Proposed production (NOT created in Phase 4):**
  - DB: `%APPDATA%\MambaFX\execution\executions.sqlite3`
  - Journal: `%APPDATA%\MambaFX\execution\journal\journal-YYYYMMDD.log`
  - Auth evidence: `%APPDATA%\MambaFX\execution\authorization_state.json`
- **Not touched:** existing SAT `data\executions.sqlite3` and
  `data\execution_journal`; any existing MambaFX databases/journals; `.env`,
  credentials, browser profiles.

## 7. Backup and restore
- Back up the SQLite DB (+ `-wal`/`-shm`) and the `journal/` directory together
  as a consistent pair.
- The journal is the source of truth for recovery; the DB can be reconciled
  from the journal if needed.

## 8. Failure handling
- Any journal/report read failure → fail closed (treated as CONSUMED).
- Duplicate instruction / idempotency collisions → rejected, original row kept.
- Lock: `withLock` always releases in `finally`; acquire timeout rejects
  without leaking the lock; double release is a no-op.
- Journal append refuses past a corrupt journal (unordered append blocked);
  append is fsync'd.

## 9. Operational limitations (Phase 4)
- No Playwright execution controller yet (separate phase).
- No live execution; startup DISARMED; REAL rejected.
- Cross-process journal locking is not implemented (MambaFX is a single desktop
  app; JS is single-threaded within the process). Documented as a limitation.
- The recovery orchestrator is not yet wired into app startup (explicit
  operation for now); it performs no I/O beyond the journal/store passed in and
  never contacts Deriv.
- `node:sqlite` is the chosen built-in dependency (Node v24.13.0); no
  third-party package added.
