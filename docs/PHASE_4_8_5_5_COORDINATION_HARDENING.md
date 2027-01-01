# Phase 4.8.5.5 — Durable Preparation Coordination and Race Hardening

**Status:** implemented, tested, awaiting independent review.
**Scope:** preparation subsystem only (`src/preparation/**`, `tests/preparation/**`, this doc).
**Boundaries preserved:** no change to `src/execution/**`, `src/market_data/**`, auth/ACL, `server.js`
wiring, strategy algorithms, market-data behaviour, legacy purchase pathways. PREPARATION READY
remains `configuration_verified_only_not_execution_authorized`.

---

## 1. Baseline preservation

| Item | Value |
|---|---|
| Repository | `C:\Users\Administrator\mambafx` |
| Branch | `phase12-single-execution-authority` |
| HEAD | `1e333c8a0ae22bf60f5c23a97891b81f006e4f10` |
| Modified tracked files | 13 (unchanged at end: the same 13 user-owned files) |
| Untracked paths | 23 (unchanged count at end; new files live inside the already-untracked `src/preparation/`, `tests/preparation/` directories) |

No reset, clean, checkout, restore, stash, commit or push was performed.

## 2. Files changed / created

Modified (inside the preparation subsystem — all previously untracked directories):

- `src/preparation/persistence/preparationRepository.mjs` — F-1/F-2/F-3/F-4/F-5/F-6 + migration
- `src/preparation/manager/preparationManager.mjs` — F-1 durable submit, F-2/F-3 race handling, F-4 recovery
- `src/preparation/models/preparationRecord.mjs` — `PREPARING -> EXPIRED`, coordination field docs
- `src/preparation/scheduler/preparationScheduler.mjs` — pass `fencing_token` through the job
- `src/preparation/lifecycle/preparationLifecycle.mjs` — optional `recoverOrphans` startup recovery

Created:

- `tests/preparation/phase4855DurableCoordination.test.mjs` (15 tests)
- `tests/preparation/phase4855CancellationRace.test.mjs` (6 tests)
- `tests/preparation/phase4855ExpiryRace.test.mjs` (7 tests)
- `tests/preparation/phase4855OrphanRecovery.test.mjs` (10 tests)
- `tests/preparation/phase4855DatabaseResponsiveness.test.mjs` (6 tests)
- `tests/preparation/phase4855TransactionSafety.test.mjs` (12 tests)
- `docs/PHASE_4_8_5_5_COORDINATION_HARDENING.md` (this document)

Minimal fixture amendments to two pre-existing Phase 4.8.5.3 tests (see §14): they seeded multiple
ACTIVE rows for the same `(instruction_id, fingerprint)`, which the new durable constraint now
correctly forbids; they were changed to use terminal rows / distinct fingerprints.

## 3. F-1 durable coordination design

### 3.1 Durable uniqueness (database is the authority)

A partial UNIQUE index is added (additive):

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_prep_active_instruction
  ON preparations(instruction_id, configuration_fingerprint)
  WHERE status IN ('RECEIVED','VALIDATING','QUEUED','PREPARING')
```

- At most ONE active preparation per instruction + configuration fingerprint, across all
  managers and processes sharing the database.
- Terminal / READY / STALE / NOT_READY rows are outside the index, so historical generations
  and legitimate re-preparation are unaffected.
- `uq_prep_instruction_generation` is kept untouched.

### 3.2 Atomic submit (`repository.submitOrJoinActive`)

One `BEGIN IMMEDIATE` transaction (bounded async retry wrapper) performs:

1. re-check for an ACTIVE row for `(instruction_id, fingerprint)` → `{ created:false, joined:'active' }`;
2. durable READY replay: latest READY row with the same fingerprint and `expires_at > now` →
   `{ created:false, joined:'ready' }` (an expired READY never blocks);
3. otherwise: allocate `generation = max(generation)+1`, issue a fresh monotonic
   `fencing_token`, INSERT the RECEIVED row with a fresh lease, COMMIT;
4. if the INSERT hits the active-constraint UNIQUE violation (lost race), re-read the winner
   inside the same attempt and return `{ created:false, joined:'active' }`.

Only `created:true` proceeds to `_queueOwnedRecord` → `VALIDATING` → `QUEUED` → scheduler enqueue.
A loser returns the winning record with a controlled disposition (`duplicate_in_progress`,
`duplicate_identical`, `idempotent_replay`, terminal names) and schedules **no job**.

## 4. Ownership / lease / fencing

Columns added (nullable, additive): `lease_owner_id`, `lease_acquired_at`,
`lease_expires_at`, `fencing_token`.

- **Owner identity:** `PreparationManager.ownerId` (default `prep-mgr:<host>:<pid>:<random>`),
  injectable for tests/cross-process.
- **Lease:** TTL default 30 s (`DEFAULT_LEASE_TTL_MS`), renewed periodically by the owner while
  the verifier runs (`renewLease`, timer unref'd, TTL/3 interval).
- **Fencing:** `fencing_token = MAX(fencing_token)+1` assigned at creation and at every
  recovery claim; monotonically increases across the table.
- **Fenced writes:** every owner status write is
  `updateStatusFenced(id, to, { from, fencing_token })` — a single `UPDATE ... WHERE
  preparation_id=? AND status=? AND fencing_token=?`. If no row matches it returns
  `{ ok:false, reason:'ownership_lost' | 'status_changed' | 'invalid_transition', current }`.
  Timestamps alone are never proof of ownership; a stale owner cannot publish READY after a
  claim/recovery has issued a new token.
- **Release:** on terminal states the lease is cleared (`lease_owner_id = NULL`); `releaseLease`
  marks a lease expired immediately (token preserved as stale).
- **Stale-owner detection:** `isLeaseOrphanedAt(record, now)` → no owner/token, no
  `lease_expires_at`, or `lease_expires_at <= now`.

## 5. F-2 cancellation during verification

- `cancelPreparation` is synchronous and durable: cancels pending scheduler jobs, cooperatively
  aborts the running verifier (AbortSignal), and persists `CANCELLED` via
  `repository.cancelActiveOrReady` (idempotent; terminal-safe; `WHERE status = observed`).
- Once CANCELLED is persisted the owner's fencing write to READY/NOT_READY/FAILED fails closed
  (the terminal state is never rewritten). A late verifier result is discarded.
- The pending `requestPreparation` resolves with `{ ok:true, disposition:'cancelled' }` — no
  unhandled rejection, no false READY. A verifier that throws after cancellation can no longer
  turn CANCELLED into FAILED.
- Cooperative abort: the verifier receives `ctx.abortSignal`; if it ignores the signal, its result
  is discarded on completion.

## 6. F-3 expiration during verification

- `ALLOWED_TRANSITIONS.PREPARING` now includes `EXPIRED`.
- Expiry before verification: `expireRecord` (`QUEUED -> EXPIRED`), verifier never called.
- Expiry during verification: a cooperative expiry timer aborts the wait; on completion the
  persisted state is re-inspected — an expired record becomes `EXPIRED`, the late readiness
  result is discarded, and `readiness_evidence` is not written.
- Failure handlers respect terminal states: a verifier error after EXPIRED/CANCELLED never rewrites
  the terminal state to FAILED.
- Caller receives `disposition:'expired'`.

## 7. F-4 orphaned active record recovery

- `manager.discoverOrphaned({ now })` → ACTIVE rows whose lease is missing/expired
  (`isLeaseOrphanedAt`). A valid lease is never stolen.
- `manager.recoverOrphanedPreparation(id)` → atomic `repository.claimOrphanedActive` inside
  `BEGIN IMMEDIATE` conditioned on observed `status` + `fencing_token` and orphaned lease; issues a
  new fencing token. Exactly one claimer wins; losers get `{ recovered:false, reason }`.
  - expired instruction → `EXPIRED`, never requeued;
  - `PREPARING` → explicit recovery-only `resetPreparingToQueued` (fenced) → fresh verification;
  - `QUEUED` → fresh verification via the serialized scheduler.
- `manager.recoverOrphanedPreparations()` processes all orphans; summary
  `{ discovered, recovered, skipped, results }`, idempotent.
- `initializePreparationSubsystem({ ..., recoverOrphans:true })` returns a `recovery` promise
  (initialization stays synchronous). Restart never implies READY without a fresh verification.
- CANCELLED/EXPIRED/FAILED/NOT_READY are never reused; recovery never creates a duplicate active
  record.

## 8. F-5 database responsiveness

- `openPreparationDatabase` uses a SHORT `busy_timeout` (`DEFAULT_BUSY_TIMEOUT_MS = 100 ms`,
  previously 30 000 ms). WAL + `synchronous=FULL` unchanged.
- New `withBusyRetryAsync(db, fn, opts)`: one `BEGIN IMMEDIATE` attempt per iteration; on
  BUSY/LOCKED the transaction is rolled back and the retry awaits a backoff timer (event-loop
  yielding). Bounded `attempts` (default 6, cap 20) and total `deadlineMs` (default 2 000 ms).
  A committed transaction is never retried. On exhaustion → typed
  `PreparationConcurrencyError('preparation_db_busy')`.
- Legacy synchronous `withBusyRetry` retained for direct synchronous callers/tests.
- `cancelActiveOrReady` is synchronous with at most 2 bounded attempts and fails safely with
  `{ ok:false, reason:'preparation_db_busy' }` under contention.

## 9. F-6 nested transaction safety

- `inTransaction()` rejects nested calls with a typed
  `PreparationTransactionError('nested_transaction_unsupported')` (checked via
  `db.isTransaction`), leaving the outer transaction intact. A raw nested `BEGIN` inside the
  callback is surfaced as the same typed error. `assertNoActiveTransaction(db)` is exported as a
  guard. `PreparationManager` maps these errors to controlled responses.

## 10. Migration safety

`applyCoordinationMigration(db)` runs inside one `BEGIN IMMEDIATE` transaction:

1. `ALTER TABLE ... ADD COLUMN` for the four lease/fencing columns (idempotent, `PRAGMA table_info`);
2. already-indexed → commit (idempotent);
3. detect pre-existing duplicate ACTIVE rows for one `(instruction_id, fingerprint)` → fail closed
   with `PreparationMigrationError('preparation_migration_conflict', {...})` **without deleting or
   rewriting rows**;
4. create `uq_prep_active_instruction`;
5. on any failure, `ROLLBACK` (DDL rolled back; legacy schema untouched).

`openPreparationDatabase` surfaces migration failure (fail-closed). Multiple processes cannot
apply conflicting migrations: the migration takes the write lock (`BEGIN IMMEDIATE`).
`uq_prep_instruction_generation` and historical generations are preserved; `PRAGMA
integrity_check` is asserted ok after migration/rollback.

## 11. Test results

Exact commands (PowerShell, repo root `C:\Users\Administrator\mambafx`):

| Command | Result | Exit |
|---|---|---|
| `node --test tests/preparation/*.test.mjs` | 195 pass / 0 fail (139 existing + 56 new) | 0 |
| `node --test tests/auth/*.test.mjs` | 81 pass / 0 fail | 0 |
| `node --test tests/execution/*.test.mjs` | 192 pass / 0 fail | 0 |
| `node --test tests/integration/*.test.mjs` | 181 pass / 0 fail | 0 |
| `node --test tests/*/*.test.mjs` (broad) | 2459 tests, 2455 pass, 4 fail (the 4 previously known) | 1 |

Broad-suite failures are the four previously known, unrelated ones: two missing
`reports/trade-signal-ticks-r100.json` fixture tests, one `reports/samples/manifest.json` hash
mismatch, one `riseFallDashboard` mock missing `classList.remove()`. No related failure.
(The pre-existing SAT live-server integration test showed one timing-sensitive failure in a
per-directory loop run and passed on re-run and in the broad suite; the file is user-modified and
unchanged by this phase.)

### Mandatory scenario coverage (all assert persisted DB state and actual verifier counts)

- **A. Duplicate prevention** — same manager (2, 10 concurrent), multiple managers sharing one DB,
  loser schedules nothing; **cross-process** via 2 and 10 separate Node.js processes: one active
  generation, one scheduled job, **one actual verifier invocation** total (child processes report
  their own `verifyCalls`; totals asserted = 1).
- **B. Fingerprint behaviour** — same fingerprint idempotent; changed stake / symbol / contract /
  duration each yields a distinct fingerprint + next generation; terminal record allows a new
  generation; history preserved.
- **C. Cancellation** — before verification starts (queued), while blocked, immediately before
  completion, duplicate cancel, throw-after-cancel, cancellation by another manager: final
  CANCELLED, controlled caller response, no unhandled rejection, no READY.
- **D. Expiration** — before verifier starts, during blocked verifier, immediately before
  completion, explicit PREPARING→EXPIRED, cooperative abort on expiry, throw-after-expiry:
  final EXPIRED, no FAILED substitution, no READY.
- **E. Recovery** — restart QUEUED, restart PREPARING, expired QUEUED, CANCELLED untouched,
  valid lease never stolen, two managers simultaneous recovery, **two processes simultaneous
  recovery** (exactly one recovery execution), previous owner cannot publish READY after transfer,
  idempotent repeat, no duplicate active record.
- **F. Database responsiveness** — separate-process write lock; event-loop heartbeat stays
  responsive (max gap < 600 ms vs the old 30 s wait); DB op fails safely with
  `preparation_db_busy` in < 4 s; no partial rows; async retry yields and succeeds after release;
  committed transaction never retried; deadline honoured.
- **G. Transaction safety** — simulated insert failure, simulated COMMIT failure, bounded lock
  timeout, migration conflict (fail-closed, no deletion), migration rollback, migration
  idempotency, nested transaction attempts, `PRAGMA integrity_check`.

## 12. Architectural boundaries

Unchanged: startup DISARMED, REAL trading refused, no grant minting/arming, no purchase pathway,
no Deriv purchases, no Playwright, no DTrader browser execution, no preparation router wiring,
no strategy algorithm changes, no market-data purchasing capability, no automatic retry of
UNCERTAIN execution, READY = `configuration_verified_only_not_execution_authorized`.
`src/execution/**` and `src/market_data/**` untouched (confirmed by `git status`).

## 13. Remaining limitations and risks

- The lease is time-based (30 s TTL, renewed every TTL/3); a process paused longer than the TTL
  could be claimed by recovery, but fencing prevents it from later writing READY — it simply
  loses ownership (controlled `ownership_lost`).
- Two managers in the *same* process sharing one DB connection object would share the SQLite
  connection; the design assumes one connection per manager (as in the existing tests).
- `preparation_lifecycle` orphan recovery is opt-in (`recoverOrphans:true`); a caller that does
  not request it still gets lazy recovery via subsequent submissions (which join/recovery through
  the durable path) — automatic background recovery is not wired into any application entrypoint
  (out of scope: no application integration this phase).
- Cross-process tests use a file barrier; the barrier has a 15 s timeout guard so a hung worker
  cannot deadlock the suite.
- `PREPARING -> QUEUED` recovery reset exists only through the explicitly named
  `resetPreparingToQueued` fenced method (recovery-only), never through the general transition
  table.
- Not implemented (out of scope): Phase 4.8.5.6 / 4.8.6 / Stage I; application wiring.

## 14. Fixture amendments to pre-existing tests

Two Phase 4.8.5.3 tests inserted multiple ACTIVE rows for the same `(instruction_id,
fingerprint)` to simulate generation races; the new `uq_prep_active_instruction` correctly
rejects that. They were minimally amended to use terminal rows / distinct fingerprints so they
still test generation-race handling without conflicting with the new durable invariant.
