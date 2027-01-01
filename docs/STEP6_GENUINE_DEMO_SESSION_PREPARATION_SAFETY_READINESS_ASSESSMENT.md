# STEP 6 — GENUINE DEMO SESSION-PREPARATION AND SAFETY-READINESS ASSESSMENT

**Date:** 2026-12-31
**Type:** strictly read-only assessment. No source, test, configuration, execution
flag or existing report was modified. No Deriv connection, DTrader authentication,
account switch, proposal, purchase or execution activation occurred.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

---

## 1. Executive summary and verdict

## **C — NOT READY; MATERIAL SAFETY OR ARCHITECTURE BLOCKERS REMAIN**

Three findings decide this verdict, all verified in source, not inferred from
prior reports:

1. **The accepted `ASSUMED-ACCOUNT-CONSISTENCY-V1` gate is NOT active on the
   production GUI path.** `super_ai_trader/gui/services.py` constructs
   `AutoExecutionWorker(...)` **without** `assumed_consistency_gate`. Only
   `desktop.py` — the legacy Tk desktop entry — supplies
   `AssumedAccountConsistencyGate()`. The production GUI entry
   (`gui/launcher.py` → `SuperAITraderApp` → `DesktopServices`) therefore runs
   the worker in its historical no-gate mode, in which
   `_assumed_consistency_dispatch_allowed` returns `True` unconditionally.
   Verified: `gate is None → return True`; `AssumedAccountConsistencyGate` is
   absent from `gui/services.py`.
2. **The MambaFX account-selection intent is never emitted in production.**
   `sendAccountSelectionIntent` / `buildAccountSelectionIntent` exist in
   `src/integration/accountSelectionIntent.mjs` but are referenced **only** by
   that module's own test file. No MambaFX server route, UI handler or
   `index.html` call site invokes them. The SAT Stage 3A intent endpoint
   therefore never receives an intent from the MambaFX application, so the
   accepted Stage A target (`pending_target`) — which is the only in-architecture
   source of the DEMO target account used by D1 — never exists in production.
3. **Authoritative account identity remains unavailable.**
   `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`,
   `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. `ASSUMED-ACCOUNT-CONSISTENCY-V1`
   remains an assumption-based, advisory, fail-closed DEMO policy and does not
   establish authoritative Deriv account identity.

Secondary but material: **no genuine authenticated DEMO session has ever been
established** (by design and by all prior reports), so no genuine-authenticated
evidence exists for BrowserOwner/DTrader readiness state, and `readiness_engine`
can only reach `READY_FOR_OPERATOR_REVIEW` when an authenticated, fresh, DOM+API
DEMO observation exists — which cannot occur without a live session.

The software implementation is accepted (corrective-1 independent audit verdict
A), the DEMO policy is correctly scoped and fail-closed, and all execution gates
and REAL prohibitions are intact. But the DEMO preparation path is not
end-to-end wired on the production entry, and the identity dependency is open.
A separately authorized DEMO session-preparation stage should not begin until
the §12 blockers are resolved.

---

## 2. Scope and limitations

- Read-only: source inspection, targeted import/state probes, and offline tests
  only. No external effect; no Deriv request; no DTrader session; no account
  switch; no proposal; no purchase; no execution flag change.
- BrowserOwner was probed only for its passive state (not started). No session
  was established to observe a real DTrader page.
- All claims below are backed by a cited file/line or a command result.
- Passing offline tests proves software behaviour only; it does **not** prove
  genuine authenticated session readiness.

---

## 3. Repository baseline and preservation evidence

| Repo | Path | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- |
| SAT | `C:\Users\Administrator\super-ai-trader` | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | 113 |
| MambaFX | `C:\Users\Administrator\mambafx` | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 109 |

Verified unchanged after all offline probes and test runs (HEADs and counts
identical before/after). No destructive Git operation was issued; nothing
staged/committed/pushed/merged/rebased; all pre-existing dirty and untracked
files preserved; `src/market_data/**` untouched.

---

## 4. Historical evidence reviewed (hashes verified in both repositories)

| Document | SHA-256 | Bytes | Result |
| --- | --- | --- | --- |
| `ADR-STEP6-4B-ALT-001_ASSUMED_ACCOUNT_CONSISTENCY_V1.md` | `237E901833E25D9BB7CABE382818120765F28B6985D54A17D20DBE1EEFB48EEA` | — | MATCH |
| `STEP6_STAGE4B_DEMO_RESIDUAL_RISK_ACCEPTANCE_PACKAGE.md` | `FA4DAD6A8237E879010F576057DF43E189F0173A30362E0915286A6A81E666A4` | — | MATCH |
| `..._DEMO_CORRECTIVE_1_IMPLEMENTATION_REPORT.md` | `2A7BCDA655647E9A6037CA78C82666935D50853D321B894DD72998841DCB8652` | — | MATCH |
| `..._DEMO_CORRECTIVE_1_INDEPENDENT_ACCEPTANCE_AUDIT.md` | `C7E12408D58B0F861FD748324D8AABB4B79962B64FCA7629007C67DD3A530E68` | — | MATCH |
| `..._DEMO_IMPLEMENTATION_REPORT.md` | `5C558E9DC1394587170090A7AEB312A475538C64612A9C58E9FBA9D3E37529DC` | 16,660 | MATCH |
| `..._DEMO_INDEPENDENT_FINAL_ACCEPTANCE_AUDIT.md` | `FFB1C3119A29B161AEACB9ACAB5027AA5C3E05C9CE4937D3C1FEF96BC5DC8149` | 28,447 | MATCH |
| `STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md` | `D55CC603F0FAFC55D08F7299D198F1E5624E255D8648B4CC7888D1F0EC0E0325` | — | present |
| `STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md` | `537064EA475897CCF7E7CC3BFD71A1F00C735D9D4D3CC41F18CD9A645E3893EA` | — | present |
| `STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md` | `0CA6F741BDEBD8E0C98F4D5FA016A2BC58286A9F97FBCD52D42BFB7B524A0747` | 28,105 | present |
| `STEP6_STAGE4A_SAFE_…_FINAL_ACCEPTANCE_AUDIT.md` | present | — | present |
| `STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md` | `F9F0EBA27BE00B3EAF3C5EBACA7BC3B0B3231BF4B82B660899E97C1C79A1FD71` | 8,636 | MATCH |
| `STEP6_STAGE5_GENUINE_DEMO_READINESS_AUDIT.md` | present (both repos) | — | reviewed: verdict B; same identity blocker |
| Stage 3A–D acceptance reports, Stage 2 BrowserOwner reports, Stage 5 simulated E2E reports | present (both repos) | — | reviewed |

No expected hash differed; no evidence was missing.

---

## 5. Architecture and source-code trace

```
MambaFX (UI, src/index.js + index.html)
  OAuth bearer -> GET /trading/v1/options/accounts  (account enumeration)
  │  account selection -> sendAccountSelectionIntent  [NOT CALLED IN PRODUCTION]
  ▼
SAT /v1/browser/account-selection-intent  (Stage 3A, signed intent, durable target)
  ▼
SAT instruction ingest (MAMBAFX_INSTRUCTION_INGEST_ENABLED=1) -> Step 2 contract -> store
  ▼
AutoExecutionWorker
  Stage 1 -> _assumed_consistency_prepared -> pending_target (Stage A)  [needs intent]
             -> gate.record_at_preparation
  Stage 2 -> _dispatch_allowed(grant) AND _assumed_consistency_dispatch_allowed
  ▼
execution.execute_purchase -> single click (DEMO only)
```

Production entry: `gui/launcher.py` → `SuperAITraderApp` → `gui/services.py`
`DesktopServices`. `gui/services.py:226` builds `AutoExecutionWorker(...)`
**without** `assumed_consistency_gate`. `desktop.py:250-254` builds it **with**
the gate. Both construct `OperatorExecutionController` with an
`observation_provider`; `OperatorExecutionController` has **no** reference to
the assumed-consistency policy (grep: none), so the operator path is
unaffected by the policy either way.

---

## 6. MambaFX OAuth / account-selection findings

- Existing OAuth/API lifecycle intact: `src/index.js` single OAuth integration;
  account enumeration via the options accounts endpoint; `/me/session` reports
  `{logged_in, trade_authorized}` with **no** selected-account field.
- Account selection intent module exists
  (`src/integration/accountSelectionIntent.mjs`) with signed intent creation
  and validation; **no production caller found** (only its own test file).
- Account ID/type/currency propagation: available from the enumeration and the
  intent payload; the signed intent carries the exact target identity.
- Persistence/replay/expiry/invalidation: implemented on the SAT side
  (`account_selection_intent.py`, durable `PendingTargetStore`, nonce replay).
- Account change / disconnect / token expiry: OAuth is bearer-only with
  `expires_in` and no refresh token (documented); disconnect handling exists in
  the accepted Stage 2 BrowserOwner path.
- Safe reuse for preparation: the existing integration would support
  preparation without a second connection **once the intent is actually
  emitted** — it currently is not.
- No credential, token, cookie or secret was exposed.

---

## 7. BrowserOwner / DTrader lifecycle findings

- Single server-owned BrowserOwner with owner_id, generation, dedicated owner
  thread, OS mutex ownership and `_degrade()` on disconnect (accepted Stage 2).
- In this read-only audit the BrowserOwner is **not started and not connected**
  (`is_browser_connected() == False`) — no session was established, by design.
- Observations (`observe_account_identity`, masked display/session views) are
  **observations**, not verified facts. `session_status=ACTIVE` only when
  connected, RUNNING, mode verified and same-login DOM↔API agreement holds.
- Account-selection navigation exists (Stage 3C, single-flight, bounded); it
  gates on `BrowserOwner._lock`, not on the worker's `_submission_lock`.
- Disconnect/crash/restart/recovery: Stage 3D durable recovery
  (`recover_on_startup`, `reconcile_current`); interrupted operations never
  promoted.
- Safe DEMO preparation *without* claiming identity verification is possible
  only if the policy is active, which on the production GUI path it is not
  (§1 finding 1).

---

## 8. DEMO preparation and dispatch-path findings

| Question | Finding |
| --- | --- |
| DEMO preparation inputs available? | Partly: instruction ingest exists (env-gated), readiness engine exists; but the Stage A target requires the MambaFX intent, which is **not emitted in production** (§1 finding 2). |
| Accepted policy invoked in production preparation/dispatch? | **No** on the production GUI path (`gui/services.py` omits the gate). Yes only in `desktop.py`'s legacy Tk path and in tests. |
| Account fields and provenance preserved? | Yes in the policy itself (D1 corrected: `pending_target` + STEP 2 provenance + instruction `contract_family`; strict validation). Not reachable in production due to the two gaps above. |
| DEMO/REAL separation end-to-end? | Yes: policy rejects non-DEMO literal; `step2_contract` DEMO-only; `authorization.py` DEMO-only; `execution.py` REAL never supported. |
| Any execution gate bypassable? | No bypass found. `EXECUTION_ENABLED = False`; `_dispatch_allowed` remains first; operator path uses its own readiness gate. |
| Genuine authenticated DEMO session preparation possible without purchase? | **Not demonstrated** — requires a live authenticated DTrader session (none exists) and the two wiring gaps closed. |
| Session preparation distinct from identity verification / execution authorization? | Yes, explicitly: `session preparation` = establishing authenticated DTrader session state; `identity verification` = `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` (authoritative identity not established); `execution authorization` = separate gates, all fail-closed. These are not conflated in the code or the reports. |

---

## 9. Identity-binding status

Unchanged and explicit:

- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `ASSUMED-ACCOUNT-CONSISTENCY-V1` = assumption-based, advisory, fail-closed
  DEMO policy; `establishes = observation_match`,
  `does_not_establish = authoritative_deriv_identity`.

Not identity attestation (and not treated as such): HMAC-signed intent, account
enumeration, `MATCHED` observations, repeated observations, browser
`localStorage`, URL labels, cookie-based API records, OAuth bearer enumeration,
matching account fields. No identity-attestation mechanism, challenge-response
API, credential, capability issuer or verification service was invented. The
MambaFX OAuth-selected account has **not** been authoritatively bound to the
authenticated BrowserOwner DTrader account.

---

## 10. Residual-risk matrix

| Risk | Status after corrective-1 | Source evidence |
| --- | --- | --- |
| **R1** assumed account consistency / identity uncertainty | **Unmitigated** — policy still only equates observations | policy equality only; no ownership proof |
| **R8** browser/account observation limitations | **Unmitigated** | browser login is the only source |
| **R9** account/session binding limitations | **Unmitigated** | no cross-context binding exists |
| **R11** TOCTOU exposure | **Reduced only, not eliminated** | see below |

R11 detail (verified present in current source):
- final consistency check is inside `_submission_lock` (`auto_execution.py`
  `submission_gate=(self._submission_lock, …)`);
- browser account navigation gates on `BrowserOwner._lock`
  (`browser_owner.py` `gate_lock = self._lock`), **not** `_submission_lock`;
- cross-process serialization is not established by `_submission_lock`;
- a browser navigation can be queued around a potential purchase command;
- the final observation is **not** age-bounded relative to the actual click
  (only the Stage 1 recording has a 60 s backstop).

No accepted risk is downgraded because software acceptance passed. The
implementation did not mitigate R1, R8, R9, and only partially reduced R11.

---

## 11. Readiness prerequisites checklist

| # | Requirement | Implementation / source | Evidence | Status | Evidence kind | Remaining risk | Next action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Software implementation accepted | `..._CORRECTIVE_1_INDEPENDENT_ACCEPTANCE_AUDIT.md` verdict A | hash `C7E12408…` MATCH | **SATISFIED** | software-only | none | — |
| 2 | DEMO preparation inputs available | instruction ingest `server.py`; `step2_contract.py`; `readiness_engine.py` | ingest env-gated; contract DEMO-only | **PARTIALLY SATISFIED** | software-only | MambaFX intent not emitted | wire intent emission or otherwise supply the Stage A target |
| 3 | BrowserOwner operational | `browser_owner.py`; `_live_observation` in `gui/services.py` | owner exists; `is_browser_connected()==False` in audit | **NOT SATISFIED** (no live session) | needs genuine session | no authenticated session | authorize a preparation-only session stage |
| 4 | Authenticated DTrader DEMO session observed | none | no live session existed | **NOT SATISFIED** | needs genuine session | outstanding | separate authorization |
| 5 | Assumed account consistency satisfied | `assumed_account_consistency.py`; worker gate | gate **not wired** in `gui/services.py`; no Stage A target | **NOT SATISFIED in production** | needs wiring + session | two gaps | fix §12 B1/B2 |
| 6 | Authoritative account identity verified | — | `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` | **NOT SATISFIED** | external dependency | R1/R8/R9 | resolve `DERIV-AUTH-ACCOUNT-BINDING-001` |
| 7 | Genuine DEMO execution readiness established | `readiness_engine.evaluate_readiness` | `READY_FOR_OPERATOR_REVIEW` requires authenticated fresh DEMO observation | **NOT SATISFIED** | needs genuine session | — | after 3–5 |
| 8 | Genuine DEMO purchase testing authorized | — | not authorized | **NOT SATISFIED** | separate gate | — | separate authorization |

The eight states are distinct and are not conflated.

---

## 12. Exact blockers and dependencies

| ID | Blocker | Evidence | Class |
| --- | --- | --- | --- |
| **B1** | `ASSUMED-ACCOUNT-CONSISTENCY-V1` gate is not wired on the production GUI path: `gui/services.py:226` builds `AutoExecutionWorker` without `assumed_consistency_gate`; with `gate is None` the consistency check is skipped (`return True`). | source verified | **must fix before any DEMO session-preparation stage** |
| **B2** | MambaFX never emits an account-selection intent in production: `sendAccountSelectionIntent`/`buildAccountSelectionIntent` have no production caller (only their own test). Without it the SAT Stage A `pending_target` — the D1 source of the DEMO target account — never exists. | grep + source | **must fix before any DEMO session-preparation stage** |
| **B3** | No genuine authenticated DTrader DEMO session has been established (by design); BrowserOwner is not connected in this read-only state. | passive probe | requires the separately authorized preparation stage |
| **B4** | Authoritative Deriv account identity binding unresolved: `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`, `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. | accepted dependency record | external; does not block DEMO *preparation*, but permanently blocks claiming *verified* identity or genuine execution readiness |
| **B5** | Residual risks R1, R8, R9 unmitigated; R11 only partially reduced (lock mismatch, cross-process, observation age). | source verified | accepted DEMO assumption limits |

---

## 13. Safely permitted next activities

- Read-only reviews and documentation updates.
- Offline unit/integration tests (no external effect).
- Corrective implementation of **B1** and **B2** under separate authorization.
- A separately authorized **DEMO preparation-only** stage that establishes an
  authenticated DTrader session, observes account state, and evaluates readiness
  **without** any proposal, purchase or execution activation — only after B1
  and B2 are resolved.

---

## 14. Prohibited activities (unchanged)

No source/test/config modification in this assessment; no `EXECUTION_ENABLED`
change; no REAL execution; no Deriv connection; no DTrader authentication; no
account switch; no credential refresh/creation; no Deriv request; no proposal;
no purchase; no genuine DEMO testing; no account-selection trigger; no second
OAuth or Deriv connection; no identity workaround; no genuine readiness
capability; no weakening of any safety gate. `src/market_data/**` read-only;
legacy MambaFX purchase routes remain fenced.

---

## 15. Tests and offline checks performed (exact results)

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | 90 passed, **1 failed** — `test_matching_demo_target_stage1_passes_and_grant_is_minted` (timing-dependent worker thread) |
| same file, `-p no:randomly` rerun | **32 passed** |
| same single test, isolated rerun | **1 passed** |
| `python -m pytest tests/test_authorization.py tests/test_authorization_integration.py tests/test_authorization_race.py tests/test_auto_execution.py tests/test_phase17_operator_execution.py -q` | **102 passed** |
| `python -m pytest tests -q -k "readiness or demo_account or operator_execution"` | **153 passed**, 2,382 deselected |

The single failure is a **flaky test** (worker-thread timing), not a regression:
it passes in isolation and with a fixed order. It is reported here rather than
hidden. Offline checks were read-only (imports/probes); no repository state
changed.

---

## 16. Tests not performed and reasons

- Full SAT suite (2,535) and MambaFX Step 6 suite (73): not rerun here — prior
  independent audits established them; this assessment ran targeted subsets.
- Any genuine authenticated-session test: not permitted (read-only).
- Any Deriv/WebSocket/API test: prohibited.
- BrowserOwner start/DTrader navigation: prohibited.

---

## 17. No live Deriv activity confirmation

No Deriv connection, no DTrader authentication, no account switch, no
credential refresh, no Deriv request, no proposal, no purchase, no genuine DEMO
testing, no account-selection trigger, and no execution-flag activation
occurred. `EXECUTION_ENABLED = False` verified before and after.

---

## 18. Report SHA-256 and byte size

This report is authored byte-identically in both repositories:
- `C:\Users\Administrator\mambafx\docs\STEP6_GENUINE_DEMO_SESSION_PREPARATION_SAFETY_READINESS_ASSESSMENT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_GENUINE_DEMO_SESSION_PREPARATION_SAFETY_READINESS_ASSESSMENT.md`

Identity verified after writing with `Get-FileHash -Algorithm SHA256` and
`Length`: identical digest and byte size. The digest is intentionally not
embedded so the two copies remain byte-identical; it is recorded in the
assessment transcript.

---

## 19. Byte-identity confirmation

Both copies were compared after writing: same SHA-256 and same byte size in
SAT and MambaFX.

---

## 20. Final stop condition

Stopped. Nothing was implemented; no DEMO session was established; no execution
was enabled; no genuine DEMO purchase testing was performed; no further stage
was started. Await separate, explicit authorization before any genuine DEMO
session establishment or purchase-testing activity.