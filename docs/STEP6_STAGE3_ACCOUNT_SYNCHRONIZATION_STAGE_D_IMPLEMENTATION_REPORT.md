# STEP 6 — STAGE 3D: Account Synchronization Recovery and Operational Hardening
## Implementation Report — MambaFX + Super AI Trader

**Scope:** Stage 3D only (recovery and operational hardening of the accepted
Stage 3A/3B/3C account-synchronization system). Stage 4 has NOT started.

---

## 1. Executive verdict

**IMPLEMENTED — PASS (Stage 3D only).**

Stage 3D hardens the accepted account-synchronization system against SAT and
BrowserOwner crashes/restarts, browser disconnection/reconnection, interrupted
selection operations, stale/superseded targets, duplicate/delayed requests,
session-generation changes, DTrader selector UI changes, and misleading
lifecycle state. It adds:

- an additive, backward-compatible durable **operation-state store** and an
  **idempotent recovery coordinator** (`account_selection_recovery.py`);
- **selector compatibility/versioning** with fail-closed handling
  (`account_selector_compat.py` + a versioned probe + gate);
- **operational observability** (bounded, non-sensitive) in the status view;
- **startup recovery** wired into the server after BrowserOwner start;
- a bounded, read-only `GET /v1/browser/account-selection-recovery-status`.

It does NOT create another execution authority, a second browser, a second
Deriv connection, a new OAuth integration, or expand the accepted Stage 3C
account-selection capability. No new dependency was added (stdlib SQLite +
existing stack).

---

## 2. Pre-implementation architecture and dependency audit

### 2.1 State classification (durable vs in-memory vs reconstructable)
- **Durable (Stage A, accepted):** `pending_account_target` (latest accepted
  target incl. `source_generation`/`event_seq`), `selection_intent_events`
  (replay/conflict), `selection_intent_nonces`. SQLite `PRAGMA synchronous=FULL`,
  atomic `BEGIN IMMEDIATE` check-and-write.
- **In-memory only (Stage C, accepted):** `AccountSelectionService` transient
  state (`_state`, `_current`, `_last_result`, `_history`, `_in_flight`,
  cooldown) and `BrowserOwner` state/generation/events. A Stage C in-progress
  operation left in memory by a crash was **undetectable** across a restart:
  there was no durable record of an in-flight selection, so an interrupted
  operation could not be distinguished from a never-started one, and no
  operation history (completed/failed/superseded/interrupted) existed.
- **Reconstructable:** the latest accepted target (Stage A), current account
  state via **fresh BrowserOwner observations** + Stage B comparison.
- **Must be invalidated after a restart:** any prior "selected" belief and any
  in-flight operation; a generation change already invalidates Stage C's
  success (Stage B requires same session generation).

### 2.2 Recovery model identified
- A previously successful browser selection is **not** proof the same account
  is still selected after a restart → recovery never trusts prior success;
  status `observation_fresh` requires a fresh success observation within the
  Stage B freshness window AND the current owner generation AND a connected
  browser.
- An in-progress operation must be durably detectable and marked explicitly
  **INTERRUPTED** (never success).
- Recovery reconciles through **fresh observations only** (never replays a
  browser navigation) and is **idempotent**.
- Stale/superseded targets are rejected against the durable latest target
  (existing Stage C supersession + ordering guards preserved).

### 2.3 Dependency audit
- Existing stack: Python 3.14.6, Playwright 1.65.3, stdlib `sqlite3`. No new
  dependency added. No architectural blocker (no new external service,
  authentication system, second Deriv connection or additional browser owner
  required).

### 2.4 BrowserOwner / selector
- `BrowserOwner` lifecycle `STOPPED→STARTING→RUNNING→DEGRADED→CLOSING→STOPPED`,
  `FAILED`; `generation` bumps on each `start()`; owner-thread dispatch via
  `DerivBrowser._call`.
- Stage 3C DOM probes `_ACCOUNT_SELECTOR_JS` / `_ACCOUNT_SELECTED_JS` anchored
  on `[data-testid="dt_account_selector_item"]` — previously unversioned.

---

## 3. Recovery architecture and state model

```
                 (process crash / restart)
Stage C in-flight op ──durable IN_PROGRESS record──▶ crash leaves IN_PROGRESS
        │                                                    │
        └─ on next startup: recover_on_startup() ────────────┘
             ├─ mark IN_PROGRESS → INTERRUPTED (never success)
             ├─ record recovery attempt (idempotent)
             └─ reconcile through FRESH observations + Stage B (no navigation)
```

- **Durable op states:** `IN_PROGRESS`, `COMPLETED`, `FAILED`, `SUPERSEDED`,
  `INTERRUPTED`, `ABANDONED`. `COMPLETED` only on a real fresh observation
  match; `INTERRUPTED` is never converted to success without fresh
  verification.
- **Recovery** = `RecoveryCoordinator.recover_on_startup()` (idempotent sweep):
  marks any leftover `IN_PROGRESS` op `INTERRUPTED`; on `INTERRUPTED` it runs
  `reconcile_current()` which re-runs the Stage B comparison and reports an
  **observation match only** (never a restored success, never navigates).
- **Status freshness:** `observability.observation_fresh` and
  `observability.selection_current_valid` are True only when a fresh success
  observation is within the Stage B window, matches the current owner
  generation, and the browser is connected. A restart/generation change/
  disconnect makes them False.

### 3.1 Contradictory-state prevention
- Old target cannot overwrite a new target (Stage C commit guard + ordering;
  regression-tested).
- Disconnected BrowserOwner → `observation_fresh`/`selection_current_valid`
  False; never synchronized.
- Interrupted op → `INTERRUPTED`, never success.
- Stale observation → `observation_fresh` False.
- Prior generation → not current (`selection_current_valid` False);
  observation mismatch → `UNSTABLE_OBSERVATION`.
- Failed selector → `TARGET_UNAVAILABLE` / `FAILED`, never selected.
- Status endpoint never reports success when latest target is mismatched.

Preserved distinctions: intent accepted (Stage A) → selection requested →
navigation attempted → browser selection observed → two-observation comparison
matched (Stage B `MATCHED`) → Deriv identity independently verified
(**UNAVAILABLE**).

---

## 4. Durable state and database changes

**NEW** `super_ai_trader/account_selection_recovery.py` — `OperationStateStore`
(additive tables, backward-compatible; can share the Stage A DB file or use its
own `data/account_selection_recovery.sqlite3`):

- `account_selection_operations` — one row per operation: `op_id`, event
  correlation (`event_id`, `source_generation`, `event_seq`), `account_id_masked`
  (masked login id), `account_type`, `currency`, `owner_id`,
  `session_generation`, `state`, `reason`, `browser_switched`, timestamps.
  Never stores secrets/tokens/cookies/credentials.
- `account_selection_recovery_log` (singleton) — `interrupted_count`,
  `recovery_attempts`, `last_recovery_*`.
- `idx_asec_ops_event` index.
- `PRAGMA synchronous=FULL`; no change to any Stage A table.

`RecoveryCoordinator` — idempotent startup sweep + `reconcile`. `mask_login_id`
masks identifiers. `recent_ops`/history bounded (`MAX_RECENT_OPS = 50`).

---

## 5. BrowserOwner and session recovery

- Generation change (restart) invalidates prior observations (Stage B requires
  same session generation; Stage C maps to `UNSTABLE_OBSERVATION`).
- Interrupted operation durably marked `INTERRUPTED`.
- Old asynchronous completions cannot overwrite newer state (Stage C
  `_commit_terminal` + ordering guards; unchanged and re-tested).
- Reconnection does not assume the target is selected — requires fresh
  two-observation Stage B comparison (`SELECTED_UNVERIFIED` only on `MATCHED`).
- Recovery stays within the BrowserOwner owner-thread boundary (no navigation
  during recovery; reconciliation is read-only observation).
- Single-flight preserved and made **atomic** at the service layer (check-and-set
  under `self._lock`); the BrowserOwner `_selection_in_flight` guard (under lock)
  remains a second layer.
- Shutdown is bounded (existing `BrowserOwner.stop`); failed recovery stays
  visibly failed/unconfirmed (`RECOVERY_ERROR` / `INTERRUPTED_MARKED`).

No second browser or independent browser-control process is created.

---

## 6. Selector compatibility and versioning

**NEW** `super_ai_trader/account_selector_compat.py` — `SUPPORTED_SELECTOR_VERSION
= "dt_account_selector_v1"`, `classify_selector_probe(probe)` returns a
bounded, non-sensitive compatibility payload with statuses: `SUPPORTED`,
`UNSUPPORTED_UNKNOWN_STRUCTURE`, `UNSUPPORTED_CHANGED_VERSION`,
`SELECTOR_MISSING`, `INCOMPLETE_FIELDS`.

- `_ACCOUNT_SELECTOR_JS` now reports a `selector_version` read from an optional
  `data-selector-version` attribute on the selector container (missing version
  tolerated; structural checks still apply).
- `DerivBrowser.select_dtrader_account` runs the compatibility gate before any
  match/click: incompatible structure/version/incomplete fields →
  `TARGET_UNAVAILABLE` (`selector_incompatible:<status>`), **no fallback**, no
  click.
- Compatibility status (non-sensitive) is recorded into the service
  (`record_selector_compatibility`) and surfaced via status observability and
  the recovery-status endpoint.
- No scraping/storage of unnecessary personal data; no broad/arbitrary DOM
  interaction; no incomplete-field selection; incompatible UI cannot produce a
  false selection success.

---

## 7. State consistency and supersession protection

All Stage 3A–3C state transitions reviewed. Stage C's supersession, ordering,
commit guard, and single-flight are preserved; the service single-flight was
hardened to atomic. Observability distinguishes current vs stale/gen-mismatched
selection via `observation_fresh` / `selection_current_valid`.

---

## 8. Manual account-switch handling

Manual account change remains detected via Stage B mismatch (`ACCOUNT_MISMATCH`),
invalidating prior synchronization status; the cooldown prevents infinite
switching loops; single-flight prevents concurrent operations; the system does
not repeatedly act on an unchanged failed selector; fresh observations are
required before an observed-match status can be restored. No new
account-selection mechanism was introduced (uses the existing Stage 3C
capability and latest accepted target).

---

## 9. Operational observability

`AccountSelectionService.status()` adds `observability` (bounded, non-sensitive):

- latest accepted target correlation (via `current_target`/`last_result`),
  `last_success_observed_at_ms`, `last_success_generation`,
  `observation_fresh`, `selection_current_valid`;
- `current_generation`, `browser_owner_health` (state/connected/owner_id/gen);
- `selector_compatibility`;
- `recovery` (status, interrupted_this_sweep, recovery_stats),
  `interrupted_operation_count`;
- `superseded_count`, `mismatch_count`.

`GET /v1/browser/account-selection-recovery-status` returns a bounded recovery/
observability payload (loopback-only, bearer-auth, GET only, no query). No
secrets; masked identifiers only; histories bounded (`MAX_HISTORY = 50`,
`MAX_RECENT_OPS = 50`). Existing authentication and loopback restrictions
preserved. No additional external monitoring service.

---

## 10. Security isolation

Every recovery/status/fallback path preserves:
`deriv_account_identity = "UNAVAILABLE"`,
`comparison_is_identity_verification = false`,
`target_is_verified_identity = false`,
`execution_authorized = false`,
`purchase_capability = false`,
`account_binding_status = "OPEN — EXTERNAL"`.

- SAT remains DISARMED (`authorization.AuthorizationPolicy` default).
- REAL remains disabled (`execution.EXECUTION_ENABLED = False`).
- No TestSessionAuthorization minted; production readiness verifier unchanged
  (no Stage 3D reference in readiness/execution/authorization).
- No genuine DEMO purchase authorized; no purchase/proposal/execution capability
  introduced; no second Deriv connection; no new OAuth integration.
- Account synchronization/navigation is never treated as proof of Deriv
  identity; `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL.

---

## 11. Actual files inspected and changed

### Inspected (read-only)
- SAT: `account_selection_intent.py`, `account_selection_comparison.py`,
  `account_selection.py`, `browser.py`, `browser_owner.py`, `server.py`,
  `account_identity_evidence.py`, `execution.py`, `authorization.py`; Stage
  2/3 test modules.
- MambaFX: `src/integration/accountSelectionIntent.mjs`,
  `browserOwnerClient.mjs`, `browserOwnerSupervisor.mjs` (unchanged; no Stage 3D
  MambaFX changes required).

### Changed / Added (SAT)
- **NEW** `super_ai_trader/account_selection_recovery.py` (operation store +
  RecoveryCoordinator).
- **NEW** `super_ai_trader/account_selector_compat.py` (selector compatibility).
- **MODIFIED** `super_ai_trader/account_selection.py` — durable op record
  start/terminal, startup recovery + reconcile, atomic single-flight,
  observability in `status()`, selector-compat recording, counters.
- **MODIFIED** `super_ai_trader/browser.py` — versioned `_ACCOUNT_SELECTOR_JS`
  (reports `selector_version`); selector-compatibility gate in
  `select_dtrader_account`; compatibility status in selected outcome.
- **MODIFIED** `super_ai_trader/server.py` — recovery-status GET route +
  method guards; startup recovery sweep after BrowserOwner start.
- **NEW TESTS** `tests/test_step6_stage3_stage_d_recovery_hardening.py` (44),
  `tests/test_step6_stage3_stage_d_recovery_http.py` (5).

### Changed (MambaFX)
- **NONE.** `src/market_data/**` diff is empty.

### Note on security-critical files
- Stage A (`account_selection_intent.py`) and Stage B
  (`account_selection_comparison.py`) and `account_identity_evidence.py` are
  **byte-identical** to baseline (unchanged). Stage C files changed only in
  additive, invariant-preserving ways (durable recording, atomic single-flight,
  observability, selector versioning); all accepted Stage 3C invariants remain
  intact (Stage 3C regression suite passes unchanged).

---

## 12. Test commands and exact results

All tests use controlled doubles / temp SQLite. No live Deriv account, no real
browser, no trade.

### 12.1 Stage 3D focused
```
python -m pytest tests/test_step6_stage3_stage_d_recovery_hardening.py \
  tests/test_step6_stage3_stage_d_recovery_http.py -q -p no:cacheprovider
→ 49 passed
```

### 12.2 Stage 3D + Stage 2/3A/3B/3C regression
```
python -m pytest tests/test_step6_stage3_stage_d_recovery_hardening.py \
  tests/test_step6_stage3_stage_d_recovery_http.py \
  tests/test_step6_stage3_stage_c_account_selection.py \
  tests/test_step6_stage3_stage_c_account_selection_http.py \
  tests/test_step6_stage3_stage_c_dtrader_selector.py \
  tests/test_step6_stage2_browser_owner.py \
  tests/test_step6_stage2_observation_endpoints.py \
  tests/test_step6_stage2_observation_http.py \
  tests/test_step6_stage3_stage_a_account_selection_intent.py \
  tests/test_step6_stage3_stage_a_account_selection_intent_http.py \
  tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py \
  tests/test_step6_stage3_stage_b_account_selection_comparison.py -q -p no:cacheprovider
→ 255 passed
```

### 12.3 Complete SAT suite
```
python -m pytest tests/ -q -p no:cacheprovider
→ 2422 passed in 214.18s
```
(2373 Stage 3C baseline + 49 new Stage 3D tests.)

### 12.4 MambaFX relevant suites
```
node --test tests/integration/accountSelectionIntent.test.mjs \
  tests/integration/step6Stage2BrowserOwnerClient.test.mjs
→ 15 pass, 0 fail

node --test tests/integration/derivMarketDataService.test.mjs \
  tests/integration/phase3MarketDataMigration.test.mjs
→ 34 pass, 0 fail
```

---

## 13. Known limitations

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001`
  remains OPEN — EXTERNAL. Account synchronization/navigation is not identity
  verification.
- Selector compatibility is a structural/version check on the
  `dt_account_selector_item` probe; against the live DTrader UI it may need
  re-validation if Deriv changes the DOM (it fails closed, never guesses). No
  live-Deriv connection was used (not authorized in Stage 3D).
- No genuine DEMO testing or purchase performed.
- Feature remains disabled by default (`MAMBAFX_ACCOUNT_SELECTION_ENABLED=1`).
- Recovery reconciliation is read-only observation; it never auto-replays a
  navigation. Restoring an observed-match status requires a fresh explicit
  account-selection request (bounded Stage 3C capability).

---

## 14. Before/after preservation evidence

### SAT
- Branch `step3-sat-contract-compatibility`, HEAD
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` — unchanged before/after.
- Staged: none. Modified tracked: 8 (unchanged set). Untracked: 79 (before,
  incl. Stage 3C files + audit report) → 83 (after; +4 Stage 3D files, +1 this
  report). No pre-existing change removed; no forbidden git operation used.
- Critical-file SHA-256 (after):
  - `account_selection_intent.py` `46665ffa3975467ce233198b7e6a806c0e6fe9979424946675664ac113cbdcb2` (unchanged)
  - `account_selection_comparison.py` `e6df3255511944652710f747c2b2b9682bd81a4468a362abeb07aaed29a42318` (unchanged)
  - `account_identity_evidence.py` `f7d17768aa7824880a57d0be80d606c7758e6d5062381e10c14ebd0f579f5158` (unchanged)
  - `browser_owner.py` `6bc6bb55dd5cdd7d80749096fe522271e4851e6873c95fdb53953dc83e3b37af` (unchanged from 3C)
  - `account_selection.py` `076ea262ca96c8127f822aac295a00448a020c6efa08af0f611d696f6e4de246` (Stage 3D edits)
  - `browser.py` `9422811de9120dc162ed7334ed190707fd8ac5a1facd2cf655436c24422e3c81` (Stage 3D edits)
  - `server.py` `6ff09c004f1008a485295d73e0350f998f63933ca224a9012b42bfda21270657` (Stage 3D edits)
  - `account_selection_recovery.py` (new) `cc501a72862bd6f31914efb79781ce4e18e9c76145f7a79b675f895987a5fad9`
  - `account_selector_compat.py` (new) `958112a5a71ebc7a76ca5fa52858e912f77bf8498cb8c01975fc89764a90a034`
- Execution/readiness safety flags: `execution.EXECUTION_ENABLED = False`;
  `authorization.AuthorizationPolicy` DISARMED by default; readiness verifier
  does not reference Stage 3C/3D.

### MambaFX
- Branch `step2-mambafx-orchestrator-integration`, HEAD
  `50a700b014e96a36346b319676c1262824340c06` — unchanged.
- Modified tracked 36, untracked 81, `src/market_data/**` diff empty.

---

## 15. SHA-256 and byte size of both reports

This report is written byte-identically to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_D_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_D_IMPLEMENTATION_REPORT.md`

The report's own SHA-256 and byte size are recorded in the delivery
confirmation; both copies are byte-identical.

---

## 16. Mandatory final declaration

- Stage 3D implements recovery and operational hardening **only**.
- Stage 3A, 3B and 3C controls remain preserved.
- No independent Deriv identity verification was introduced.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL.
- SAT remains DISARMED.
- REAL trading remains disabled.
- No genuine DEMO purchase is authorized.
- No purchase, proposal or execution capability was introduced.
- Stage 4 has not started.

**STOP.** Await a separate independent Stage 3D final acceptance audit. No
further stage work is authorized until that audit returns verdict A and the user
separately authorizes the next stage.
