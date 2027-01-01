# Phase 4 — Native Execution Foundation Architecture (MambaFX)

Repository: `C:\Users\Administrator\mambafx`
Branch: `phase12-single-execution-authority` (unchanged)
This document describes the native execution-safety foundation migrated from
Super AI Trader (SAT) into MambaFX. **No execution is activated in Phase 4**:
startup is DISARMED, REAL execution is rejected, and no Playwright purchase
controller exists yet.

## 1. Module layout (`src/execution/`)

```
src/execution/
├── index.mjs                              barrel (single import surface for future phases)
├── states.mjs                             State enum + ALLOWED transition table (SAT states.py)
├── authorization/
│   └── authorizationPolicy.mjs            AuthorizationPolicy, AuthorizationGrant, fingerprint
├── deduplication/
│   ├── executionDeduplicator.mjs          ExecutionDeduplicator (SAT dedup.py)
│   ├── singleUseCapability.mjs            SingleUseCapability + registry
│   └── submissionLock.mjs                 SubmissionLock (SAT _submission_lock primitive)
├── persistence/
│   ├── executionDatabase.mjs              node:sqlite schema + durability settings
│   └── executionRepository.mjs            ExecutionRepository (SAT store.py)
├── journal/
│   └── executionJournal.mjs               append-only JSONL journal (SAT journal.py)
└── recovery/
    ├── journalRecovery.mjs                replay, isRecoverable, reconciliation
    ├── journalProof.mjs                   verified-DEMO proof (SAT journal_proof.py)
    └── executionRecovery.mjs              recoverOnStartup orchestrator
```

There is exactly **one** authorization authority, **one** deduplication system,
**one** persistence layer, and **one** journal. No second Deriv connection, no
Python service, no Tkinter UI, no Playwright dependency is introduced.

## 2. Module responsibilities

### 2.1 `states.mjs`
Pure state machine: the 16 SAT states and the exact `ALLOWED` transition table
plus `TERMINAL` set. `transition(current, target)` throws
`IllegalStateTransitionError` on an illegal transition (SAT `ValueError`).
`EXECUTION_UNCERTAIN` is a terminal state and is distinct from any
NOT_EXECUTED concept.

### 2.2 `authorization/authorizationPolicy.mjs`
The single instruction-scoped authorization policy (SAT `authorization.py`).

- Startup is ALWAYS **DISARMED**. `load()` reads persisted evidence and ignores
  any persisted `ARMED` as authority (evidence only).
- `arm()` / `disarm()` bump a monotonic `generation`; a grant records the
  generation it was minted under so disarm invalidates outstanding grants.
- `authorize(instruction, capabilityFactory, now, accountMode)` mints a
  single-use `AuthorizationGrant` only when the policy is ARMED, the account is
  verified DEMO, the instruction is unexpired, and the deduplicator supplies a
  capability. Every refusal is journaled.
- `authorizeOperatorApproval(...)` mints a single-use operator grant while the
  policy stays DISARMED (Phase 17 semantics, DEMO-only, expiry-bounded).
- `permitsSubmission(grant, now)` is the cheap, side-effect-free final gate
  evaluated inside the submission lock.
- `consume(grant, instructionId, fingerprint)` consumes the grant + capability
  exactly once. `markDispatched(grant)` records a possibly-dispatched attempt
  that is never forgotten across disarm.
- Grants are **memory-only** (never durable), bound to the instruction
  fingerprint (instruction_id, prediction_id, symbol, contract_type,
  selected_tick, stake, currency, duration, duration_unit, account_mode,
  expires_at), DEMO-only, and capped at `MAX_GRANT_TTL_MS` (5 min).

### 2.3 `deduplication/executionDeduplicator.mjs`
Duplicate-execution prevention (SAT `dedup.py`). Authoritative sources are the
journal and the SQLite store; an in-memory cache is only an optimisation and
**any read failure fails closed (CONSUMED)**.

The purchase boundary (single authoritative definition):
- CONSUMED when: a journal `purchase_clicked` / `execution_uncertain` event; a
  store state `SUBMITTING_ORDER` (unresolved), `VERIFYING_EXECUTION`,
  `EXECUTED` or `EXECUTION_UNCERTAIN`; or a confirmed receipt (`contract_id`).
- Pre-click lifecycle events (`auto_execution_started`, `submitting_order`) are
  NOT dispatch evidence: when the store shows `VALIDATED` they prove a
  conclusive NOT_ATTEMPTED and the instruction is re-claimable with a fresh
  authorization.
- `authorizeAttempt(id)` issues a single-use in-process capability gated on
  dispatch evidence only; `consumeAttemptAuthorization` pops it once;
  `cancelAttemptAuthorization` drops it.

### 2.4 `deduplication/submissionLock.mjs`
`SubmissionLock` mirrors SAT's single `_submission_lock` as an async FIFO mutex:
`acquire(timeoutMs)`, `release()`, `withLock(fn)` (always releases in finally),
`isLocked`, `pendingCount`. Not connected to any purchase action in Phase 4.

### 2.5 `deduplication/singleUseCapability.mjs`
`SingleUseCapability` + `SingleUseCapabilityRegistry` — explicit issue-once /
consume-once helper usable as an `AuthorizationPolicy` capability factory.

### 2.6 `persistence/`
- `executionDatabase.mjs` opens an isolated SQLite DB via **`node:sqlite`**
  (`DatabaseSync`), applies the SAT schema (11 tables), and sets WAL +
  `synchronous=FULL` + `busy_timeout=30000` exactly as SAT `store.py`.
- `executionRepository.mjs` ports the Store methods: `addInstruction`
  (source-scoped dedup), `claimValidated`, `releaseClaim`, `updateExecution`,
  `recordIdempotencyKey`, `recordReconciliationEvent`, `listReconciliationEvents`,
  etc. All state changes are wrapped in `BEGIN IMMEDIATE … COMMIT / ROLLBACK`.

### 2.7 `journal/executionJournal.mjs`
Append-only JSONL journal (SAT `journal.py`). One JSON line per entry to daily
`journal-YYYYMMDD.log`; a monotonic `journal_sequence` is computed and validated
before each append (a sequence gap/duplicate refuses an unordered append);
each append is fsync'd. `readAll` is **strict** — any malformed/truncated/
invalid record raises `JournalCorruptionError`; `integrityStatus()` is the
non-raising diagnostic view. Files are never repaired, truncated or deleted.

### 2.8 `recovery/`
- `journalRecovery.mjs`: `recoverInstructionState`, `isRecoverable` (SAT
  `Recovery.is_recoverable`), `reconstructStatesFromJournal`,
  `detectInconsistencies`, `reconcileUncertainAttempt`.
- `journalProof.mjs`: fail-closed verified-DEMO proof (`verifiedDemoEvidence`,
  `verifiedDemoExecutionAttempts`, `verifiedDemoAttemptFor`) — requires a
  complete, ordered 4-event attempt (`auto_execution_started` →
  `account_mode_reverified` → `purchase_clicked` → `execution_confirmed`) with
  verified DEMO evidence at each step.
- `executionRecovery.mjs`: `recoverOnStartup({ journal, store })` — replays the
  journal, reports corruption and UNCERTAIN attempts, never authorizes retry.

## 3. Future integration contract (NOT activated in Phase 4)

A future Playwright execution controller will:
1. `const policy = new AuthorizationPolicy({ statePath, journal, accountModeChecker })`; `policy.load()` → DISARMED.
2. For an eligible prediction, call `policy.authorize(instruction, (id) => dedup.authorizeAttempt(id))`; a `null` grant means refuse.
3. Inside `submissionLock.withLock(...)`: evaluate `policy.permitsSubmission(grant)`; if admitted, `policy.markDispatched(grant)` then (future) the Playwright click.
4. Append journal events (`auto_execution_started`, `account_mode_reverified`, `purchase_clicked`, `execution_confirmed` / `execution_uncertain`) via the one journal.
5. `policy.consume(grant, id, fingerprint)` to burn the grant + capability.
6. On restart, `recoverOnStartup` replays the journal; UNCERTAIN stays UNCERTAIN and is never auto-retried; read-only reconciliation appends reconciliation events.

### Supporting the future bounded session-authorization design
The operator's future "authorize one session, process eligible fresh
predictions within that exact scope" workflow maps onto the existing primitives
without a new authority:
- one `policy.arm(actor)` per bounded session establishes an ARMED generation;
- each eligible prediction gets its own single-use grant (`policy.authorize`)
  bound to its fingerprint and capped by `MAX_GRANT_TTL_MS`;
- `policy.disarm()` (or a session expiry) bumps the generation and invalidates
  every outstanding grant instantly.
This workflow is **not implemented or activated in Phase 4**.

## 4. Startup DISARMED / REAL rejection

- `AuthorizationPolicy.load()` always sets state to DISARMED.
- `authorize` / `authorizeOperatorApproval` refuse when the account mode is not
  verified `DEMO` (`not_demo`, `account_mode_not_demo`, `account_mode_unverifiable`).
- No code path in `src/execution/` opens a socket, calls Playwright, or issues a
  Deriv `proposal`/`buy`/`sell` (verified by `tests/execution/phase4Boundaries.test.mjs`).
