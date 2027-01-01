# STEP 5 — PHASE 4: END-TO-END DEMO TESTING REPORT
## Unified MambaFX + Super AI Trader — simulated end-to-end validation
### Genuine DEMO execution: BLOCKED (not attempted, not bypassed)

**Phase 3: COMPLETE AND ACCEPTED.** This report covers Phase 4 only. Phase 5 has not started.

---

## 1. Executive verdict

**SIMULATED SCOPE: PASS.** The complete unified lifecycle was exercised
end-to-end across all three accepted contract families (UP_DOWN/RISE_FALL,
DIGITS/DIGIT_MATCH, HIGH_LOW/HIGH_LOW_TICKS) through the **real** MambaFX
preparation orchestration, the **real** SAT HTTP ingestion/validation, the real
durable proposal-ID registry and immutable trade binding, the **simulated**
purchase/contract/monitoring/settlement boundary, and the **real** SAT HMAC
feedback signing → MambaFX receiver (signature, replay, tamper) →
`FeedbackCorrelator` state. Failure/recovery scenarios, legacy isolation and
the regression suites pass.

**GENUINE DEMO SCOPE: NOT ACHIEVED — BLOCKED.** No genuine Deriv DEMO purchase
was attempted. Authoritative live DEMO account evidence is unavailable, so
`NoEvidenceDemoAccountVerifier` returns `UNAVAILABLE`, no
`TestSessionAuthorization` is minted, and `genuine_demo_purchase` stays
`BLOCKED`. All evidence produced is `evidence_kind = "simulated"` and
`genuine_demo = false`.

---

## 2. Pre-test safety verification (actual results)

| Requirement | Result |
|---|---|
| `NoEvidenceDemoAccountVerifier` → `UNAVAILABLE` | **YES** — `account_mode: UNAVAILABLE`, `verified: false` |
| No `TestSessionAuthorization` minted | **YES** — `mint_test_session_authorization(...) → null` |
| `genuine_demo_purchase` remains `BLOCKED` | **YES** |
| Production readiness verifier unavailable | **YES** — `productionReadinessGuard`: in production the mock verifier is refused (`readinessVerifierOutcome: "not_provided"`) and no READY is published; default `readinessVerifier` is `null` |
| REAL execution disabled | **YES** — no code path enables it; `contract_runtime.CAPABILITIES` REAL is disabled |
| SAT sole execution authority | **YES** — unified status `execution_authority: super_ai_trader` |
| MambaFX direct purchase paths fenced | **YES** — legacy isolation suite (88 pass), see §9 |
| No second Deriv market-data connection | **YES** — `src/market_data/**` untouched |
| `src/market_data/**` unchanged | **YES** — no Phase 3/4 diff under that path |

Mock readiness is explicitly **test-only** (`createMockReadinessVerifier` in the
L4 test) and is never represented as production readiness.

---

## 3. End-to-end architecture exercised

```
MambaFX prediction (finalized, source=MAMBAFX)
  -> PreparationOrchestrator.prepareAndSubmit  (real PreparationManager + temp SQLite
                                                + TEST-ONLY mock readiness verifier)
  -> canonical SAT instruction + fingerprint + idempotency key
  -> SatInstructionClient HTTP submit  ->  REAL SAT server ingestion
       (validate_step2_payload + Store.add_step2_instruction, temp DB)
  -> persisted row state = VALIDATED, report.execution_status = NOT_EXECUTED
  -> SIMULATED lifecycle (step5_harness / SimulatedDemoExecutor):
       real proposal_validation
       durable proposal-ID registry (Store reserve_proposal_id)
       immutable trade_binding (build/bind_request/bind_response/bind_contract)
       SIMULATED purchase / contract / monitoring / settlement
       evidence_kind="simulated", genuine_demo=false
  -> REAL FeedbackOutbox.emit_lifecycle  (closed production wire event)
  -> HMAC-SHA256 sign of the exact raw JSON body (x-mfx-feedback-timestamp/-signature)
  -> REAL MambaFX FeedbackReceiver (enabled) + ReplayStore:
       valid -> 200 accepted; replay -> 409 replay_detected; tampered -> 401 invalid_signature
  -> REAL FeedbackCorrelator: stateFor(instruction_id) = CONTRACT_SETTLED
  -> evidence record (Step5EvidenceSink)
```

---

## 4. UP_DOWN / RISE_FALL results

| Case | Result |
|---|---|
| RISE | PASS — prepared, ingested `VALIDATED`/`NOT_EXECUTED`, simulated lifecycle, settlement, signed feedback, replay rejected, tampered rejected, correlated `CONTRACT_SETTLED` |
| FALL | PASS (same chain) |
| CALL/PUT normalization | PASS — `test_step5_family_matrix.py`: `CALL→RISE_FALL/RISE`, `PUT→RISE_FALL/FALL`; `CALL` with `FALL` direction refused (fail-closed) |
| Canonical instruction / fingerprint / idempotency key | PASS |
| Proposal identity / durable binding / contract identity / monitoring / settlement / feedback | PASS |

Capability status: `IMPLEMENTED_MOCKS_ONLY` (see §13) — simulated only.

## 5. DIGITS / DIGIT_MATCH results

| Case | Result |
|---|---|
| All target digits 0–9 | PASS — 10 simulated lifecycles (SAT matrix + evidence run) |
| Exactly one tick | PASS — `duration=2` rejected |
| Canonical `parameters.target_digit` | PASS |
| Digit-sensitive fingerprint | PASS — 10 distinct fingerprints |
| Strict rejection of malformed target digit | PASS — `-1`, `10` rejected |
| No duplicate instruction / purchase | PASS — proposal-ID registry + duplicate instruction refusal |
| Proposal / contract identity / monitoring / settlement / feedback | PASS |

Capability status: `IMPLEMENTED_MOCKS_ONLY` — simulated only.

## 6. HIGH_LOW / HIGH_LOW_TICKS results

| Case | Result |
|---|---|
| HIGH and LOW | PASS |
| Selected ticks 1–5 (both directions = 10 combinations) | PASS — 10 simulated lifecycles |
| Exactly five ticks | PASS — `duration=3` rejected |
| Strict validation (`selected_tick` 0 and 6 rejected) | PASS |
| Proposal / purchase binding / contract identity / monitoring / settlement / feedback | PASS |

Capability status: `LEGACY_BROWSER_PATH`, `verified: true`,
`execution_authorized: false` (still not authorized to purchase).

---

## 7. Lifecycle results (23-stage evidence)

The evidence run (`step5_phase4_evidence_run.py`, output
`%TEMP%\step5_phase4_evidence.json`) produced **25 simulated records: 25 PASS,
0 FAIL, 0 genuine DEMO**. Per stage, established by the underlying records:

1–4. Prediction + provenance + canonical instruction + fingerprint —
established by the L4 test through the real orchestrator/adapter and
`compute_fingerprint`.
5–7. PREPARE → READY (test-only mock readiness verifier) → SAT submission —
established by `orchestrator.prepareAndSubmit` (HTTP 202).
8–9. SAT ingestion + durable `VALIDATED` — established by the persisted Store row.
10–12. Proposal validation, durable proposal-ID reservation, immutable purchase
binding — established by the lifecycle transitions `PROPOSAL_VALIDATED`,
`PROPOSAL_ID_RESERVED`, `PURCHASE_REQUEST_BOUND`, `PURCHASE_RESPONSE_BOUND`.
13–16. Simulated purchase, contract-ID binding, monitoring, settlement —
transitions `CONTRACT_ID_BOUND`, `MONITORING`, `SETTLED`; settlement record
`status: SETTLED`, `evidence_kind: simulated`, `genuine_demo: false`.
17–18. Feedback outbox + HMAC signing — `feedback_enqueued` + signed body.
19–21. MambaFX receiver verification, replay protection, correlation — 200 /
409 `replay_detected` / 401 `invalid_signature`; `stateFor = CONTRACT_SETTLED`.
22–23. Final lifecycle state + durable record reconciliation — correlator state
+ persisted store rows.

Sample evidence (one per family):

| Test ID | Family | Instruction ID | Proposal ID | Purchase ID | Contract ID | Result |
|---|---|---|---|---|---|---|
| S5-L4-RF-01 | UP_DOWN | `mfxp-000…` | `sim-prop-…a` | `sim-preq-…` | `sim-contract-…` | PASS |
| S5-L4-DM-01 | DIGITS | `mfxp-d00…` | `sim-prop-…d0` | `sim-preq-…` | `sim-contract-…` | PASS |
| S5-L4-HL-01 | HIGH_LOW | `mfxp-hh…01` | `sim-prop-…h1` | `sim-preq-…` | `sim-contract-…` | PASS |

(Exact IDs, idempotency keys, fingerprints and full lifecycle arrays are in
`%TEMP%\step5_phase4_evidence.json`.)

---

## 8. Failure and recovery results

| Scenario | Where verified | Result |
|---|---|---|
| Missing account evidence | `test_step5_failure_recovery.py` | PASS — `UNAVAILABLE`, mint refused |
| Invalid account evidence | same | PASS |
| REAL account evidence | same | PASS — REAL wins, refused |
| Account switching | same | PASS — `account_switch_detected` / `login_id_mismatch` |
| Currency mismatch | same | PASS |
| Stale evidence | same | PASS — `stale_evidence` |
| No test-session authorization | same | PASS — never minted from unverified |
| Fingerprint mismatch | `test_step2_preparation_contract.py` (STEP 2 contract) | PASS (pre-existing STEP 2 coverage) |
| Duplicate instruction | `step5_recovery_support` + SAT suite | PASS |
| Conflicting proposal identity | same | PASS — `proposal_id_bound_to_other_instruction` |
| Purchase timeout → UNCERTAIN | same | PASS — non-retryable; held for operator |
| UNCERTAIN outcome | same + evidence run | PASS — non-retryable, no new purchase |
| Contract ID mismatch | same | PASS — mismatch detected |
| Missing contract ID | evidence run | PASS — `CONTRACT_ID_MISSING_NO_SETTLEMENT` |
| Monitoring / settlement interruption | simulated lifecycle (uncertain paths) | PARTIAL — uncertain paths covered; no separate "monitor interrupted" hook exists in the simulator (documented limitation) |
| Invalid HMAC signature | L4 + failure suite | PASS — rejected (401) |
| Feedback replay | L4 + failure suite | PASS — 409 `replay_detected` |
| SAT restart | `reopen_after_restart_then_replay` | PASS — durable registry survives; replay rejected |
| Application restart | same (store re-open) | PASS |
| Database recovery | store re-open (SQLite) | PASS — persisted rows intact |

**UNCERTAIN invariants verified:** no automatic retry, no assumption the
purchase failed (held `UNCERTAIN_HELD_FOR_OPERATOR`), reconciliation is
read-only, another instruction cannot take over the proposal id, and
same-instruction re-reservation is idempotent (no new purchase binding).

Simulated scenarios cannot call genuine purchase endpoints: the simulator
never opens a browser or the Deriv API, and the legacy fences remain 410.

---

## 9. Legacy isolation results

| Suite | Result |
|---|---|
| `tests/integration/step5LegacyIsolation.test.mjs` | PASS — 410 `legacy_execution_retired` (delegate SAT) for `/ws/otp|buy|proposal`, `/api/legacy/*`; no local buy/proposal endpoint (404); unified status DISARMED; client purchase gate blocks purchase frames |
| `purchaseGate.test.mjs` | PASS |
| `step4UnifiedApplication.test.mjs`, `step4UnifiedLifecycle.test.mjs` | PASS |
| Execution boundary (`phase4Authorization`, `phase44C2AuthorizationBoundary`, `phase441C2SelfAuthorization`, `phase451AttackBoundary`, `tradeSignalExecutionFence`) | PASS |
| Combined run | **88 passed, 0 failed, exit 0** |

Server-side fences (not just frontend visibility) were verified by booting the
real unified shell and asserting HTTP 410/404 at the server boundary.

---

## 10. Feedback and replay results

- Valid signed feedback → **200**, `acknowledged: true`, correct `instruction_id`.
- Replay of the same body → **409 `replay_detected`**.
- Tampered body (`contract_id` changed) → **401 `invalid_signature`**.
- Signature computed over the exact `feedback_signed.body` bytes (no
  re-serialization).
- Correlation: `FeedbackCorrelator.apply(...)` → `applied: true`;
  `stateFor(instruction_id) === 'CONTRACT_SETTLED'` (member of `LIFECYCLE_STATES`).

---

## 11. Regression commands and exact totals

| Suite | Command | Total | Pass | Fail | Skip | Exit | Duration |
|---|---|---|---|---|---|---|---|
| SAT STEP 2 + STEP 5 focused | `pytest tests/test_step2_preparation_contract.py tests/test_step5_demo_account_verification.py tests/test_step5_simulated_lifecycle.py tests/test_step5_audit_records.py tests/test_step5_family_matrix.py tests/test_step5_failure_recovery.py tests/test_step5_harness_driver.py -q` | 171 | 171 | 0 | 0 | 0 | — |
| SAT STEP 5 suite (verbose) | `pytest tests/test_step5_*.py tests/test_step5_audit_records.py … -v` | 42 | 42 | 0 | 0 | 0 | — |
| **SAT full suite** | `python -m pytest tests -q -p no:cacheprovider` | **2098** | **2098** | **0** | 0 | **0** | 177.01 s |
| MFX L4 e2e | `node --test tests/integration/step5LifecycleE2eSimulated.test.mjs` | 1 | 1 | 0 | 0 | 0 | ~2.8 s |
| MFX isolation + boundary | `node --test step5LegacyIsolation, purchaseGate, step4UnifiedApplication, step4UnifiedLifecycle, 5 execution-boundary` | 88 | 88 | 0 | 0 | 0 | 22.98 s |
| MFX preparation/execution/auth | `node --test tests/preparation/*.test.mjs tests/execution/*.test.mjs tests/auth/*.test.mjs` | 511 | 511 | 0 | 0 | 0 | 13.91 s |
| MFX integration + trading | `node --test tests/integration/*.test.mjs tests/trading/*.test.mjs` | 392 | 391 | **1** | 0 | 0 | 24.06 s |

**Pre-existing unrelated failure (tracked separately, not concealed):**
`tests/trading/riseFallDashboard.test.mjs` → *"opening loads the dashboard
once; leaving unloads its live feed"* fails because the working tree's
`index.html::showPage` (accepted STEP 4 unified UI) calls
`document.getElementById("pageNavigation").classList.remove(...)` while the old
test's mock `document` does not define that element. This file was **not
modified by STEP 5**; the failure is a pre-existing test-vs-UI mismatch, not a
STEP 5 regression. Per Phase 4 instructions it was **not** hidden or
silently fixed.

No STEP 5 test was weakened or skipped. No Phase 4 test failed.

---

## 12. Genuine versus simulated evidence

| Evidence kind | Count | Notes |
|---|---|---|
| `simulated` | 25 records | all `genuine_demo = false`; every family; includes uncertain/missing-contract-id |
| `genuine_demo` | **0** | none — genuine DEMO blocked |

Explicitly labelled: every simulated record carries `evidence_kind = "simulated"`
and `genuine_demo = false`. No simulated record is labelled genuine DEMO.

---

## 13. Genuine DEMO blockers (exact dependencies)

1. **Missing authoritative live DEMO account evidence.**
   `account_evidence.verified_demo_evidence` accepts **only**
   `source ∈ {live_dom, live_dom_api}` from the live-browser evidence producer
   `execution._live_account_mode_evidence`. No such live session exists in the
   unified application; `NoEvidenceDemoAccountVerifier` therefore returns
   `UNAVAILABLE` and `mint_test_session_authorization` refuses.
   *Dependency:* an authenticated live Deriv session with DOM+API DEMO
   confirmation.
2. **Unavailable production readiness verifier.**
   `src/preparation/readiness/productionReadinessGuard.mjs`: in production a
   mock verifier is refused (`readinessVerifierOutcome: "not_provided"`), the
   default `readinessVerifier` is `null`, and no READY is published. The L4
   test's `createMockReadinessVerifier` is test-only.
   *Dependency:* a genuine production readiness verifier bound to verified
   DEMO evidence.
3. **Missing authenticated Deriv DEMO session.**
   No live WebSocket/OTP session to a verified DEMO account exists or is
   authorized.
4. **Missing unified-shell execution driver.**
   The unified shell does not host the SAT execution driver; instructions stay
   `NOT_EXECUTED`. The simulator is not wired into `execution`/`auto_execution`.
5. **Capability-registry limitations.**
   `contract_runtime.CAPABILITIES`: `UP_DOWN/RISE_FALL` and
   `DIGITS/DIGIT_MATCH` are `IMPLEMENTED_MOCKS_ONLY` (never auto-executable);
   `HIGH_LOW/HIGH_LOW_TICKS` is `LEGACY_BROWSER_PATH` (`verified: true`,
   `execution_authorized: false`). REAL is disabled for all.

**Not done to work around blockers:** no forged account evidence, no reuse of
mock readiness in production, no relaxing of production verifier checks, no
manual DEMO flags, no REAL enablement, no SAT bypass, no invented purchase
parameters.

**Future authorization required to unblock:** a separate, explicitly
authorized STEP (with authoritative live DEMO evidence + production readiness
verifier + execution driver + approved stake/count parameters) verified and
signed off by the operator.

---

## 14. Git preservation

- Branches/HEADs unchanged: SAT `step3-sat-contract-compatibility`, MFX
  `step2-mambafx-orchestrator-integration`.
- Phase 3/4 changes are **additive untracked files only**; the 38 modified
  working-tree files (pre-existing STEP 2–4 state) are byte-identical to the
  pre-Phase-3 before-state (0 new modifications, 0 removals).
- Evidence: `%TEMP%\step5_phase3_git_before.txt`,
  `%TEMP%\step5_phase4_git_state.txt`, `%TEMP%\step5_phase4_evidence.json`.
- No `git reset/clean/checkout/restore/stash`; no staging/commit/push/merge/rebase.

---

## 15. Phase 4 gate assessment

| Gate condition | Status |
|---|---|
| All required simulated lifecycle tests pass | PASS |
| Three-family coverage demonstrated | PASS (UP_DOWN, DIGITS 0–9, HIGH_LOW ticks 1–5) |
| Failure and recovery tests pass | PASS (UNCERTAIN non-retryable verified) |
| Legacy purchase isolation verified | PASS (server-side 410/404) |
| Feedback authentication + replay protection | PASS |
| Regression suites complete | PASS (SAT 2098; MFX 991 pass + 1 pre-existing unrelated fail) |
| Evidence produced and correctly classified | PASS (25 simulated, 0 genuine DEMO) |
| Genuine DEMO limitations explicitly reported | PASS (this report §13) |
| Repository preservation verified | PASS |

**PHASE 4 GATE: PASSED FOR SIMULATED SCOPE ONLY. Genuine DEMO end-to-end: NOT
ACHIEVED — BLOCKED.** Phase 5 was **not** started.
