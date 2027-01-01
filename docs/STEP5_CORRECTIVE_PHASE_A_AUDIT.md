# STEP 5 — CORRECTIVE STAGE 1 — PHASE A
# READ-ONLY CORRECTIVE AUDIT: MONITORING AND SETTLEMENT INTERRUPTION RECOVERY

**Audit type:** strictly read-only. No repository file was modified in Phase A.
Temporary probes were written only under `%TEMP%` (outside both repositories).

---

## 0. Repository baseline (verified before any change)

| Repo | Branch | HEAD | Matches authorized baseline |
|---|---|---|---|
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | YES |

- Full `git status --porcelain=v1` captured to `%TEMP%\step5_corrective_git_before.txt`.
  Working tree is **not clean** (pre-existing STEP 2–4 modified files plus the
  untracked STEP 5 files) — preserved untouched.
- SHA-256 preservation manifest of 32 relevant existing files written outside
  the repositories: `%TEMP%\step5_corrective_preservation_manifest.json`
  (0 missing). Includes lifecycle/store/feedback/journal modules, STEP 5 test
  files, and the Phase 3/4/5 reports in both repos.
- Existing STEP 5 reports and evidence present: Phase 3/4/5 reports (both
  repos) and `%TEMP%\step5_phase4_evidence.json`.

---

## 1. Current monitoring lifecycle (traced)

The durable monitoring/settlement lifecycle **already exists** and is the
accepted production path. It is **separate** from the simulated executor
(`step5_harness` / `SimulatedDemoExecutor`, which never writes `contracts` /
`settlements`).

```
LifecycleCoordinator(store, journal, contract_provider, feedback_outbox)   lifecycle.py
  initialize()                    -- idempotent recovery pass (see §6)
  on_execution_result(instr, purchase_result)
        -> must be EXECUTED + DEMO + account_mode_verified + contract_id + attempt_id
        -> ContractMonitor.register(instr, purchase_result)  -> store.register_contract() [OPEN]
        -> FeedbackEvent("EXECUTION_CONFIRMED") + optional EXECUTED lifecycle enqueue
  poll_contracts()                -- the monitoring loop body
        -> ContractMonitor.poll_open()  -> for each OPEN contract: check(contract_id)
                check(): requires verified-DEMO journal proof
                         -> provider.get_open_contract(cid)            (authoritative status)
                         -> validate_contract_status(row, data)        (family-aware, fail closed)
                         -> if settled: SettlementProcessor.resolve(row, data)
                                -> store.save_settlement()  [single transaction: INSERT settlement + UPDATE contracts SET status='SETTLED']
                                -> journal "contract_settled"
                         -> else: store.update_contract_snapshot(cid, "OPEN", data)
                exceptions -> "MONITORING_ERROR" result + snapshot.monitoring_error + journal "contract_monitoring_error"
        -> for SETTLED results: FeedbackOutbox.enqueue(FeedbackEvent("CONTRACT_SETTLED"))
```

**Monitoring state persistence:** `contracts.status` (`OPEN` → `SETTLED`),
`contracts.snapshot_json` (last provider payload), `contracts.metadata_json`
(purchase confirmation + instruction + canonical family identity),
`journal` entries (`contract_registered`, `contract_settled`,
`contract_monitoring_error`).

**Settlement state persistence:** `settlements` table (PK `contract_id`),
written together with `contracts.status='SETTLED'` inside one
`store.session()` (SQLite `with db:` transaction, `synchronous=FULL`).

---

## 2. Current settlement lifecycle (traced)

`SettlementProcessor.resolve(contract_row, data)` (settlement.py):
1. Requires `is_sold is True` or status in {won,lost,sold,settled}.
2. Requires `contract_id` match.
3. `validate_contract_status(row, data, expected_contract_id)` — family-aware
   identity check (symbol / contract_type-family / direction / target_digit /
   selected_tick / stake / currency / duration when present); fail closed on
   contradiction, legacy-tolerant on absence.
4. Parses `buy_price` + `profit` (or `payout`), requires finite, positive buy,
   payout ≥ 0, and `|profit - (payout - buy)| ≤ 0.01`.
5. outcome = WIN/LOSS/TIE; attaches canonical family identity to the persisted
   raw payload.
6. `store.save_settlement(...)`:
   - if a settlement row already exists for `contract_id` → compares
     instruction_id/outcome/buy/payout/profit → **identical: idempotent return;
     conflicting: raises** `Conflicting settlement data...`.
   - else requires a registered contract with matching `instruction_id`,
     inserts settlement + `UPDATE contracts SET status='SETTLED'` in one
     transaction.

---

## 3. Existing interruption handling (traced)

There is **no** monitoring/settlement fault-injection hook today. Existing
"interruption" handling is:

- **Monitoring error** (not interruption): `poll_open()` catches any exception
  from `check()`, records `MONITORING_ERROR` + `snapshot.monitoring_error` +
  journal `contract_monitoring_error`, and keeps the contract OPEN for a later
  poll. This is a *status-provider error* path, not an injected
  interruption at a chosen boundary.
- **Process restart** (execution side): `LifecycleCoordinator.initialize()`
  → `_recover_interrupted_executions()` turns `SUBMITTING_ORDER` /
  `VERIFYING_EXECUTION` rows into `EXECUTION_UNCERTAIN` (never retried);
  `_recover_confirmed_executions()` re-registers confirmed executions from the
  journal proof; `contract_monitor.recover()`; `settlement._load_settled_contracts()`;
  `feedback_outbox.recover()`.
- **Recovery orchestration** (recovery_orchestrator.py): `RecoveryOrchestrator.run()`
  sequences `lifecycle.initialize()` + journal/store reconciliation under a
  cross-process lock and reports COMPLETE/DEGRADED/FAILED.
- **Feedback delivery failure:** `deliver_pending()` retries with backoff
  (PENDING→RETRY→DEAD), idempotent by `event_key`.

---

## 4. Existing durable checkpoints

| Checkpoint | Durable artefact |
|---|---|
| Contract registered | `contracts` row (OPEN) + journal `contract_registered` |
| Monitoring observation | `contracts.snapshot_json` + journal `contract_monitoring_error` on error |
| Settlement completed | `settlements` row + `contracts.status='SETTLED'` (single transaction) + journal `contract_settled` |
| Feedback enqueued | `feedback_outbox` row (unique `event_key`) |
| Feedback delivered | `feedback_outbox.status='DELIVERED'` + `delivered_at` |

---

## 5. Existing retry and idempotency behaviour

- **Proposal/instruction dedup:** `add_step2_instruction` refuses
  duplicate instruction_id / preparation_id / idempotency_key / cross-source
  collision (fail closed).
- **Contract identity:** `register_contract` — one contract per instruction,
  one instruction per contract; conflicting re-register raises.
- **Settlement:** `save_settlement` idempotent on identical data, raises on
  conflicting; `contracts.status` cannot be reverted once SETTLED
  (`update_contract_snapshot` skips SETTLED rows).
- **Feedback:** `enqueue_feedback` `INSERT OR IGNORE` on unique `event_key`
  (event_id = sha256(event_type:instruction_id:contract_id)), so a
  repeated `CONTRACT_SETTLED` enqueue is a no-op / returns the same row.
- **UNCERTAIN:** `EXECUTION_UNCERTAIN` is never retried by auto_execution.

---

## 6. Existing recovery behaviour after restart

`LifecycleCoordinator.recover_after_restart()` / `initialize()` (idempotent):
- `_recover_confirmed_executions()` (journal-proof based re-registration),
- `_recover_interrupted_executions()` (submission-window rows → EXECUTION_UNCERTAIN),
- `contract_monitor.recover()` (counts OPEN rows with journal proof),
- `settlement._load_settled_contracts()` (reloads settled set from DB),
- `feedback_outbox.recover()` (counts pending).

`poll_contracts()` calls `initialize()` first, then `poll_open()`. For an
already-SETTLED contract `check()` returns the stored settlement without
re-resolving (`if row.status == "SETTLED": return get_settlement(cid)`).

**Verified by a read-only probe:** a fresh `LifecycleCoordinator` constructed
after a simulated restart against the same DB/journal re-reads durable state
and can continue poll → settle → feedback exactly once.

---

## 7. Exact missing test hooks (what is NOT present today)

1. **A deterministic way to interrupt monitoring between checkpoints.** The
   only interruption-like path is a raised provider exception (recorded as
   `MONITORING_ERROR`, contract stays OPEN). There is no hook to abort a
   monitoring pass at a chosen boundary (before the snapshot write, or after)
   while leaving durable state consistent.
2. **A deterministic way to interrupt settlement** *before* the durable
   settlement write (i.e. after the provider reported settled but before
   `save_settlement`) or *after* the durable settlement write but before the
   `CONTRACT_SETTLED` feedback enqueue.
3. **No simulator integration into the durable tables.** `step5_harness` /
   `SimulatedDemoExecutor` never write `contracts`/`settlements`, so the
   Phase 4 evidence does not exercise `ContractMonitor` / `SettlementProcessor`
   / `LifecycleCoordinator` at all.
4. **No "duplicate monitoring worker" test** against the real scheduler
   (`LifecycleScheduler.start()` is already idempotent; not asserted in a
   STEP 5 context).

---

## 8. Risks of introducing simulated failures

| Risk | Mitigation |
|---|---|
| Fault injection reaching production execution | Keep it **strictly test-only**: a small injectable callable passed into test instances only (default `None` → zero behaviour change); never read from env/config; never inside `execution`/`auto_execution`/`server.py`. |
| Changing production execution semantics | Do NOT edit production modules. Add a **new** thin test-support module (e.g. `super_ai_trader/step5_interruption_support.py`) that composes the existing classes and raises at a chosen boundary via a test-provided provider/callback; or use a test-only provider object implementing `get_open_contract` with a failure point. |
| Forging journal proof (`auto_execution_started` etc.) looks like fabricating live DEMO evidence | The journal-proof writer would create four journal events with `live_dom_api` evidence — this is the **same proof shape** the existing `test_lifecycle.py` fixtures create for tests. It MUST live only in test code with a clear `simulated`/test marker, and never be produced by the simulator/harness in production. It cannot authorize a purchase (no execution path is invoked). **Alternative (safer):** test the durable lifecycle through `LifecycleCoordinator` with a **test-only provider** and a test journal whose proof is explicitly labelled test. |
| Duplicate settlement/feedback from a second worker | Use the existing PK/unique constraints; assert exactly one settlement row + one feedback row after recovery. |
| Incorrect terminal state / premature SETTLED | Assert `contracts.status` remains OPEN and no `settlements` row exists after a before-write interruption; assert SETTLED only after the durable write. |
| Treating interrupted settlement as failed | The simulator has no settlement-failure state; the interruption must leave the contract OPEN/unsettled (not WIN/LOSS/TIE). |
| Concurrent workers | Use `LifecycleScheduler` (single thread, idempotent `start()`) and assert second `start()` does not spawn a second thread. |

---

## 9. Minimal implementation required (assessment)

**No production file needs to change.** The existing durable machinery
(`LifecycleCoordinator`, `ContractMonitor`, `SettlementProcessor`, `Store`,
`FeedbackOutbox`, `ExecutionJournal`) already behaves correctly on restart and
already enforces idempotency. What is missing is **test-only**:

1. A **test-only interruption seam**. The cleanest option that changes no
   production code: a test provider wrapper whose `get_open_contract(cid)`:
   - raises a test-defined `InterruptionError` at a chosen point, or
   - returns the "settled" payload and a **test-only hook on the store**
     (e.g. a subclass of `Store` that raises inside `save_settlement` BEFORE
     the transaction commits, or AFTER, simulating a crash at the transaction
     boundary).
   Using a `Store` **subclass only in tests** (override `save_settlement` to
   raise before/after `super().save_settlement`) is the most deterministic and
   does not touch production code at all. A crash *inside* SQLite's
   transaction (`with db:`) rolls back cleanly if the exception is raised
   before commit; raising after `super()` simulates "persisted then crashed
   before feedback".
2. A **test fixture** that writes the verified-DEMO journal proof (four
   ordered events) for a DEMO instruction and restarts via a fresh
   `LifecycleCoordinator` (same DB + journal path) — exactly the shape the
   existing `test_lifecycle.py` uses, clearly labelled test/simulated.
3. **New tests** (all under `tests/`, additive):
   - monitoring interruption before/after a checkpoint; restart; recovery;
     duplicate worker prevention; identity preservation; correct feedback.
   - settlement interruption before and after the durable settlement write;
     restart; reconciliation; exactly-once settlement; no duplicate feedback;
     no premature SETTLED; identity preservation.
   - cross-family (UP_DOWN, DIGITS, HIGH_LOW).

**Verdict of Phase A:** The existing architecture **can** safely support the
proposed tests **without changing production execution semantics**. The
minimal implementation is test-only (new test-support + new test files).
Nothing in `execution` / `auto_execution` / `server.py` / `src/market_data/**`
is touched. The only judgement call is the journal-proof fixture: it must be
clearly test-only and must not be reachable from production code paths.

---

## 10. Recommended scope for Phase B/C (summary)

- New file: `tests/step5_interruption_support.py` (test helpers only:
  test-only journal proof writer, `InterruptingStore(Store)` subclass with
  injectable fail points, test `ContractStatusProvider`, restart helper).
- New tests: `tests/test_step5_monitoring_interruption.py`,
  `tests/test_step5_settlement_interruption.py`.
- No production module edits.
- Preservation manifest / Git before-state already captured.
