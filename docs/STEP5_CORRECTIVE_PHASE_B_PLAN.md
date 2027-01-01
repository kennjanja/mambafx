# STEP 5 — CORRECTIVE STAGE 1 — PHASE B
# IMPLEMENTATION PLAN: MONITORING AND SETTLEMENT INTERRUPTION RECOVERY (SIMULATED SCOPE)

Built on `docs/STEP5_CORRECTIVE_PHASE_A_AUDIT.md`. **All changes are test-only and
additive.** No production module (`execution.py`, `auto_execution.py`, `server.py`,
`contract_monitor.py`, `settlement.py`, `lifecycle.py`, `store.py`, `feedback.py`,
`src/market_data/**`, any MFX source) is modified.

---

## B0. Boundary and scope

- **In scope:** deterministic, test-only simulated interruption + recovery evidence
  for the **existing durable** lifecycle (`LifecycleCoordinator` → `ContractMonitor`
  → `SettlementProcessor` → `FeedbackOutbox`), across the three accepted families.
- **Out of scope:** genuine DEMO, REAL, Playwright, production readiness verifier,
  new execution authority, new Deriv connection, new purchase pathway, global risk
  limits, automatic retry of UNCERTAIN.
- **No production semantics change:** fault injection is a test-local seam only;
  default behaviour of all production classes is untouched.

---

## B1. Test-only seam design (two seams, both test-local)

### Seam 1 — monitoring interruption: a test provider
A test-local provider object implementing `get_open_contract(contract_id)`:
- default: returns an authoritative "open" payload (`is_sold: false`).
- configurable: raises a test `InterruptionError` (a `RuntimeError` subclass)
  at a chosen call, or transitions to a "settled" payload.

`ContractMonitor.poll_open()` already catches any exception from `check()` and
durably records `MONITORING_ERROR` + `snapshot.monitoring_error` + journal
`contract_monitoring_error`, keeping the contract `OPEN`. So an interruption
raised by the provider is recorded as a monitoring error (distinguishable from
contract failure and settlement: contract stays OPEN, no settlement row,
no `contract_settled` journal entry), and recovery is simply the next
`poll_contracts()` / fresh `LifecycleCoordinator` on the same DB+journal.

### Seam 2 — settlement interruption at the transaction boundary: a test `Store` subclass
A test-local `InterruptingStore(Store)` overriding `save_settlement`:
- **fail-before**: raise *before* calling `super().save_settlement` →
  simulates a crash after the provider reported settled but before the durable
  settlement write. Durable state must remain: contract OPEN, no settlement row,
  no `CONTRACT_SETTLED` feedback.
- **fail-after**: call `super().save_settlement` (durable), then raise →
  simulates a crash after the durable settlement write but before the
  `CONTRACT_SETTLED` feedback enqueue in `poll_contracts()`.
- **disabled** (default): plain behaviour.

Because `save_settlement` runs inside one `store.session()` (SQLite
`with db:` transaction), a fail-before raise rolls back cleanly; a fail-after
raise leaves the durable settlement committed and the feedback not enqueued.

### Shared test fixture (`tests/step5_interruption_support.py`)
- `write_verified_demo_journal_proof(journal, instruction_id, attempt_id, contract_id)`
  — writes the four ordered journal events (`auto_execution_started`,
  `account_mode_reverified`, `purchase_clicked`, `execution_confirmed`) with the
  same `live_dom` evidence shape the existing `tests/test_lifecycle.py` uses.
  **Explicitly test-only** (docstring + `TEST_ONLY` marker); never imported by
  production modules.
- `make_instruction(family, ...)` — canonical DEMO instruction for the three
  families (UP_DOWN RISE, DIGITS digit, HIGH_LOW tick).
- `register_contract(...)` — uses the real `ContractMonitor.register` with the
  test proof → durable `contracts` row (OPEN).
- `restart(store_path, journal_dir)` — returns a **fresh** `LifecycleCoordinator`
  (and fresh `Store`, fresh `ExecutionJournal` on the same paths) to simulate a
  process restart.
- `SettledProvider` — returns the authoritative settled payload validating
  against the stored identity (buy_price/profit/payout/currency + identity echo).

---

## B2. Monitoring interruption test plan (`tests/test_step5_monitoring_interruption.py`)

Deterministic scenario (per family in a matrix):
1. Store + journal in a temp dir; ingest a canonical DEMO instruction
   (`add_step2_instruction`, `VALIDATED`) and write the verified-DEMO journal
   proof; `ContractMonitor.register` → durable contract (OPEN, `contract_id`).
2. `LifecycleCoordinator(store, journal, contract_provider=test_provider)`.
3. First `poll_contracts()` with the provider returning "open" → contract stays
   OPEN, snapshot recorded (durable monitoring checkpoint).
4. Inject a monitoring interruption: provider raises `InterruptionError`
   on the next call → `poll_contracts()` returns a `MONITORING_ERROR` result;
   assert: contract status still OPEN, `snapshot.monitoring_error` set, journal
   `contract_monitoring_error` present, **no** settlement row, **no**
   `CONTRACT_SETTLED` feedback (interruption is distinguishable from failure
   and settlement).
5. Restart: build a **fresh** `LifecycleCoordinator` on the same DB+journal.
   `recover_after_restart()` → `active_contracts ≥ 1`, unresolved recorded.
6. Resume: provider now returns the settled payload; `poll_contracts()` →
   contract SETTLED, one settlement row, one `CONTRACT_SETTLED` feedback.
7. Assert: same contract_id / instruction_id / prediction_id preserved; exactly
   one contract row; exactly one settlement row; exactly one `CONTRACT_SETTLED`
   feedback row; a second poll creates no duplicates.
8. Duplicate worker prevention: `LifecycleScheduler.start()` twice spawns only
   one thread (idempotent), and calling `start()`/`stop()`. Also a second
   fresh coordinator polling after settlement does not re-settle.

Variants:
- Interruption **before** any snapshot (provider raises on the very first call).
- Interruption **after** a durable OPEN snapshot (provider raises on the second call).

Feedback behaviour: assert the `CONTRACT_SETTLED` event body carries
`contract_id`, `instruction_id`, `outcome`, and that it is enqueued exactly once
(unique `event_key`). HMAC signing is covered by the existing
`test_step5_failure_recovery.py` signing test; here we re-verify the event
payload shape/sign-ability via `build_signed_feedback_request` (no delivery).

---

## B3. Settlement interruption test plan (`tests/test_step5_settlement_interruption.py`)

Deterministic scenario (per family):
1. Register the verified contract as in B2; one "open" poll to establish the
   monitoring checkpoint.
2. Provider returns the settled payload.
3. **Interrupt before the durable settlement write** (`InterruptingStore`
   fail-before on `save_settlement`):
   - `poll_contracts()` records `MONITORING_ERROR`;
   - assert contract **still OPEN**, `get_settlement(cid)` empty (incomplete
     settlement **not** recorded as complete), no `CONTRACT_SETTLED` feedback.
4. **Interrupt after the durable settlement write** (fresh, fail-after):
   - `save_settlement` commits (settlement row present, contract SETTLED);
     the exception aborts before the feedback enqueue;
   - assert settlement exists exactly once, contract SETTLED, **no**
     `CONTRACT_SETTLED` feedback yet.
5. **Restart** (fresh `LifecycleCoordinator` on same DB+journal).
6. **Recovery / reconciliation**: `recover_after_restart()` then
   `poll_contracts()`. Since `check()` returns the stored settlement for a
   SETTLED contract without re-resolving, exactly one settlement remains;
   `poll_contracts()` enqueues `CONTRACT_SETTLED` once (unique event_key).
   (For the fail-before case the fresh coordinator re-polls the provider and
   settles exactly once.)
7. Assert: exactly **one** settlement row, exactly **one** `CONTRACT_SETTLED`
   feedback, contract SETTLED only after the durable write, no premature
   terminal state, contract/purchase/proposal identity preserved, replay-safe
   (a further poll creates no duplicates).

Also: conflicting second settlement data (different outcome) raises
`Conflicting settlement data...` — proving duplicate settlement is prevented.

---

## B4. Cross-cutting coverage

- All three families (UP_DOWN/RISE_FALL RISE, DIGITS/DIGIT_MATCH digit, HIGH_LOW/HIGH_LOW_TICKS tick).
- Existing proposal/purchase binding: the register step uses the real
  `ContractMonitor.register` with the verified proof (same binding rule).
- Existing HMAC: assert the `CONTRACT_SETTLED` payload signs cleanly and
  verifies via `verify_signed_feedback_request` (no network).
- Replay protection: unchanged receiver covered by existing suites.
- Durable DB recovery: fresh `Store` on same path reads persisted rows.
- UNCERTAIN: untouched; existing `test_step5_failure_recovery.py` remains.
- No unsafe execution after uncertain result: no execution path invoked.

---

## B5. Files to add (all additive, no overwrite)

| File | Kind | Purpose |
|---|---|---|
| `tests/step5_interruption_support.py` | test helper | Test-only proof writer, providers, `InterruptingStore`, restart helper |
| `tests/test_step5_monitoring_interruption.py` | new tests | Monitoring interruption + recovery (B2) |
| `tests/test_step5_settlement_interruption.py` | new tests | Settlement interruption + recovery (B3) |

No production files changed; no MFX files changed; `src/market_data/**` untouched.

---

## B6. Preservation & verification

- SHA-256 manifest (pre-change) and Git before-state already captured outside
  the repositories (`%TEMP%\step5_corrective_preservation_manifest.json`,
  `%TEMP%\step5_corrective_git_before.txt`).
- After implementation: run new tests + SAT focused + full SAT pytest; run MFX
  focused suites; verify safety invariants; capture after-state Git status and
  new-file SHA-256.

---

## B7. Rollback

All additions are new files under `tests/`. Rollback = removing the three new
test files (no production code to revert). No existing file is modified.

---

## B8. Risks (recap)

- The journal-proof fixture is test-only and cannot authorize a purchase (no
  execution path is invoked; it only satisfies the monitor's proof gate, exactly
  like existing `test_lifecycle.py`).
- Fault injection lives only in the test provider / test `Store` subclass;
  production default behaviour is unchanged and cannot reach a genuine purchase
  endpoint.
