# Phase 4 — SAT → MambaFX Migration Map

Maps every migrated SAT safety capability to its native MFX module and tests.
SAT source inspected under `C:\Users\Administrator\super-ai-trader\super_ai_trader\`
(read-only; not modified).

| SAT source (file / symbol) | Existing behavior | Native MFX destination | Ported tests |
|---|---|---|---|
| `states.py` — `State`, `ALLOWED`, `TERMINAL`, `transition()` | 16-state enum + exact allowed-transition table; illegal transition raises | `src/execution/states.mjs` — `State`, `ALLOWED_TRANSITIONS`, `TERMINAL_STATES`, `transition()`, `IllegalStateTransitionError` | `tests/execution/phase4Recovery.test.mjs` (state use), `phase4Boundaries.test.mjs` |
| `authorization.py` — `AuthorizationPolicy` (load/arm/disarm/authorize/authorize_operator_approval/permits_submission/consume/mark_dispatched/cancel) | Instruction-scoped autonomous + operator authorization; startup DISARMED; generation invalidation; DEMO-only; expiry-capped; single-use memory-only grant; journaled refusals | `src/execution/authorization/authorizationPolicy.mjs` — `AuthorizationPolicy` (camelCase: `load/arm/disarm/authorize/authorizeOperatorApproval/permitsSubmission/consume/markDispatched/cancel`, plus `hasDispatched/isDispatchedGrant/status`) | `tests/execution/phase4Authorization.test.mjs` (27 tests) |
| `authorization.py` — `instruction_fingerprint()` | SHA-256 of validated param tuple | `instructionFingerprint()` in `authorizationPolicy.mjs` | `phase4Authorization.test.mjs` |
| `authorization.py` — `AuthorizationGrant`, `DISARMED/ARMED`, `MAX_GRANT_TTL`, `EV_*` | Grant object + constants | `makeGrant`, `DISARMED/ARMED`, `MAX_GRANT_TTL_MS`, `EV_*` | `phase4Authorization.test.mjs` |
| `dedup.py` — `ExecutionDeduplicator.is_consumed/_is_consumed/_is_dispatch_consumed/authorize_attempt/consume_attempt_authorization/cancel_attempt_authorization/is_executed/already_executed_result` | Durable duplicate prevention; fail-closed reads; purchase-boundary definition; single-use capabilities | `src/execution/deduplication/executionDeduplicator.mjs` — `ExecutionDeduplicator` (`isConsumed/internal`, `authorizeAttempt`, `consumeAttemptAuthorization`, `cancelAttemptAuthorization`, `isExecuted`, `alreadyExecutedResult`) | `tests/execution/phase4Deduplicator.test.mjs` (16 tests) |
| `dedup.py` — `DuplicateExecutionError` | Error type | `DuplicateExecutionError` | `phase4Deduplicator.test.mjs` |
| `dedup.py` — one-use capability (`authorize_attempt` returns `object()`) | In-memory single-use capability | `src/execution/deduplication/singleUseCapability.mjs` — `SingleUseCapability`, `SingleUseCapabilityRegistry` (+ deduplicator's opaque capability) | `phase4Deduplicator.test.mjs` |
| `AutoExecutionWorker._submission_lock` (RLock over purchase boundary) | Serialises the purchase submission boundary | `src/execution/deduplication/submissionLock.mjs` — `SubmissionLock` (async FIFO mutex, `acquire/release/withLock/isLocked/pendingCount`) | `tests/execution/phase4Lock.test.mjs` (8 tests) |
| `store.py` — `Store.__init__` schema (`executions`, `execution_journal`, `idempotency_keys`, `source_instruction_keys`, `child_instruction_keys`, `contracts`, `settlements`, `active_selection`, `feedback_outbox`, `reconciliation_events`, `schema_migrations`), WAL/synchronous=FULL/busy_timeout | SQLite schema + durability | `src/execution/persistence/executionDatabase.mjs` — `openExecutionDatabase`, `SCHEMA_TABLES`, `inTransaction` | `tests/execution/phase4Persistence.test.mjs` (14 tests) |
| `store.py` — `add_instruction_detailed`, `claim_validated`, `release_claim`, `update_execution`, `record_journal_entry`, `record_idempotency_key`, `get_idempotency_key`, `get_execution_by_id`, `record_reconciliation_event`, `list_reconciliation_events`, `has_child_tick_instruction`, `source_instruction_exists`, `list_source_instruction_keys` | Transactional repository methods + source-scoped dedup | `src/execution/persistence/executionRepository.mjs` — `ExecutionRepository` (camelCase equivalents) | `phase4Persistence.test.mjs`, `phase4Deduplicator.test.mjs` |
| `journal.py` — `ExecutionJournal.append/read_all/last_state_for/contract_ids_for/find_corruption/integrity_status`, `JournalEntry`, `JournalCorruptionError`, `_validate_entry`, `_highest_journal_sequence` | Append-only JSONL, strict fail-closed read, sequence integrity, never repairs/deletes | `src/execution/journal/executionJournal.mjs` — `ExecutionJournal`, `JournalEntry`, `JournalCorruptionError`, `validateEntry` | `tests/execution/phase4Journal.test.mjs` (12 tests) |
| `journal_proof.py` — `verified_demo_execution_attempts`, `verified_demo_attempt_for`, `verified_demo_contract_ids` + `account_evidence.verified_demo_evidence` | Fail-closed verified-DEMO proof over ordered 4-event attempts | `src/execution/recovery/journalProof.mjs` — `verifiedDemoExecutionAttempts`, `verifiedDemoAttemptFor`, `verifiedDemoContractIds`, `verifiedDemoEvidence` | `tests/execution/phase4Recovery.test.mjs` |
| `recovery.py` — `recover_instruction_state`, `is_recoverable`, journal replay | Recovery only when boundary not crossed; never retries UNCERTAIN | `src/execution/recovery/journalRecovery.mjs` + `executionRecovery.mjs` — `recoverInstructionState`, `isRecoverable`, `reconstructStatesFromJournal`, `detectInconsistencies`, `reconcileUncertainAttempt`, `recoverOnStartup` | `tests/execution/phase4Recovery.test.mjs` (16 tests) |
| Reconciliation event persistence (`store.record_reconciliation_event`, `list_reconciliation_events`) | Append-only reconciliation records; never overwrite execution row | `ExecutionRepository.recordReconciliationEvent/listReconciliationEvents`, `reconcileUncertainAttempt` | `phase4Persistence.test.mjs`, `phase4Recovery.test.mjs` |

## Semantic differences (Node vs Python)

| Area | SAT (Python) | Native MFX (Node) | Behavior preserved? |
|---|---|---|---|
| Threading locks | `threading.RLock` | Cooperative single-thread + async FIFO mutex (`SubmissionLock`) | Yes — mutual exclusion + ordering preserved; JS is single-threaded so there is no preemption inside a synchronous section |
| Journal writer lock | `msvcrt`/`fcntl` cross-process file lock + per-dir RLock | In-process single-threaded synchronous append + fsync (append is atomic within the process) | Yes for single-process desktop app; cross-process locking noted as a limitation |
| SQLite driver | Python `sqlite3` | Node built-in `node:sqlite` (`DatabaseSync`) | Yes — same schema, WAL, `synchronous=FULL`, `busy_timeout=30000`, `BEGIN IMMEDIATE` transactions |
| Grant object | frozen dataclass with `capability` callable | frozen plain object with `capability` | Yes |
| Capability identity | `object()` | `{}` (object identity) | Yes — identity comparison (`Map` key) |
| Timestamps | `datetime` aware UTC | `Date` (UTC) / ISO strings | Yes — UTC used everywhere |
| `read_all` corruption | raises `JournalCorruptionError` | raises `JournalCorruptionError` (same strictness) | Yes |
| Entry id | `instruction_id-YYYYMMDDTHHMMSSffffffZ` | same prefix + random suffix (collision-safe) | Yes (still unique + instruction-scoped) |

## Deliberately NOT migrated in Phase 4

- Playwright browser manager / purchase controller (`browser.py`, `browser_engine.py`).
- Tkinter UI.
- SAT HTTP/signal service.
- Kenderiv integration (prohibited).
- Any live execution activation.
