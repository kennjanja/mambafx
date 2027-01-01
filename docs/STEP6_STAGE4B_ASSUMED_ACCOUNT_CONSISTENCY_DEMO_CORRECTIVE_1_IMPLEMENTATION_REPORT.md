# STEP 6 STAGE 4B — ASSUMED-ACCOUNT-CONSISTENCY-V1
## CORRECTIVE IMPLEMENTATION REPORT — D1 AND D2

**Date:** 2026-12-31
**Scope:** corrective implementation of D1 and D2 only, as authorised from the
independent final acceptance audit (verdict B).
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**Status:** corrective work complete; independent re-audit is a separate next
step. No acceptance verdict is issued here.

---

## 1. Authorisation and governing evidence

| Evidence | SHA-256 | Bytes |
| --- | --- | --- |
| `STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_INDEPENDENT_FINAL_ACCEPTANCE_AUDIT.md` (verdict B) | `FFB1C3119A29B161AEACB9ACAB5027AA5C3E05C9CE4937D3C1FEF96BC5DC8149` | 28,447 |
| `STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md` | `5C558E9DC1394587170090A7AEB312A475538C64612A9C58E9FBA9D3E37529DC` | 16,660 |

Both hashes verified in both repositories at preflight. The original
independent audit report was **not** modified and its historical B verdict
stands.

---

## 2. D1 — root cause and precise correction

**Root cause (confirmed by the independent audit and re-verified):**
`_assumed_consistency_prepared` in `super_ai_trader/auto_execution.py` read

```python
"account_id": getattr(parsed, "account_id", None),
"currency":   getattr(parsed, "currency", None),
```

but the `Instruction` dataclass (`super_ai_trader/models.py`) has **no
`account_id` field** (verified via `dataclasses.fields(Instruction)`). The
prepared account ID was therefore always `None` and `check_consistency` rejected
every attempt with `prepared_account_id_malformed` — fail-closed, but the DEMO
policy could never match.

**Correction:**

1. The intended DEMO target account is now read from the **accepted Stage A
   pending target** — the existing in-architecture source of the
   MambaFX-OAuth-selected account:
   `get_intent_processor().status()["pending_target"]` (fields `event_id`,
   `account_id`, `account_type`, `currency`), re-verified by source inspection
   (`account_selection_intent.py:560–575`, `PendingTargetStore`).
2. The instruction's own declared `account_mode` is carried separately as
   `instruction_account_mode`. `check_consistency` now rejects a disagreement
   between the declared mode and the accepted target's type with
   `prepared_instruction_account_mode_mismatch` — a disagreement fails closed
   rather than resolving by preference.
3. The instruction's own `contract_family` remains bound, as before.
4. No browser observation, display label, URL substring or unrelated field is
   ever used as the target account. If the accepted target is absent, the
   account fields are absent too and the policy fails closed.

**Account-data source and provenance (exact):**

| Field | Source | Provenance |
| --- | --- | --- |
| `account_id` | accepted Stage A pending target (`pending_target.account_id`) | MambaFX OAuth account-selection intent, signed (Stage 3A) |
| `account_type` | accepted Stage A pending target (`pending_target.account_type`) | same, validated to the DEMO literal only |
| `currency` | accepted Stage A pending target (`pending_target.currency`) | same |
| `preparation_id` | persisted STEP 2 provenance (`get_step2_provenance`) | `store.add_step2_instruction` |
| `preparation_fingerprint` | persisted STEP 2 `configuration_fingerprint` | same |
| `contract_family` | the instruction's own `contract_family` | instruction contract |
| `instruction_account_mode` | the instruction's declared `account_mode` | instruction contract |

**Preserved:** exact primitive-string validation (`_strict_str`,
`_strict_int`), exact account ID / account type / currency comparison, rejection
of missing/malformed/ambiguous/inconsistent data, no OAuth or Deriv connection
change, no MambaFX market-data change, no weakening of existing binding,
readiness or authorization checks.

---

## 3. D2 — test architecture and worker paths exercised

New file: `tests/test_step6_stage4b_worker_desktop_integration.py` — **32 tests**,
which exercise the actual `AutoExecutionWorker` integration and the actual
`desktop.py` gate construction, not isolated policy helpers:

| Class | Coverage |
| --- | --- |
| `PreparedBindingTests` | `_assumed_consistency_prepared` reading the accepted target; missing target fails closed; account mismatch fails closed; REAL target rejected; instruction-mode disagreement rejected; valid DEMO reaches the policy; malformed types; preparation/attempt binding mismatch |
| `StageIntegrationTests` | real worker cycle: matching DEMO reaches Stage 1 and `execute_purchase`; non-matching Stage 1 blocks purchase (no call); register/grant minted only after matched Stage 1; **submission-gate AND composition** source-verified; consistency-recheck exception fails closed; unavailable observations fail closed; gate-absent historical behaviour; account change between Stage 1 and Stage 2 rejected; Stage 2 fresh + single-use |
| `DesktopIntegrationTests` | `desktop.py` imports and constructs the real `AssumedAccountConsistencyGate()`; gate is a real instance; `AutoExecutionWorker` accepts and stores the gate; absent dependency is explicit (`default None`) and cannot silently disable the gate |
| `RealIsolationTests` | REAL observation rejected; REAL through the DEMO policy rejected; policy records never authorize (`execution_authorized False`, `purchase_capability False`, `execution_scope DEMO`, `OPEN — EXTERNAL`, `UNAVAILABLE`) |
| `InvalidationTests` | selection in flight; disconnect; generation change; interrupted operation; stale evidence; superseded selection; owner mismatch |

Worker paths exercised: `_record_assumed_consistency` → `_assumed_consistency_prepared`
→ `_assumed_consistency_inputs` → `gate.record_at_preparation`; and
`_assumed_consistency_dispatch_allowed` combined with `_dispatch_allowed(grant)`
inside the submission-gate tuple passed to `execute_purchase`.

All tests use safe fakes/mocks; no real Deriv session, account switching,
proposal or purchase.

---

## 4. Added and modified files

### Super AI Trader (SAT)

| File | Change |
| --- | --- |
| `super_ai_trader/auto_execution.py` | modified — D1: `_assumed_consistency_prepared` now reads the accepted Stage A target account (`pending_target.account_id/account_type/currency`) and carries `instruction_account_mode` |
| `super_ai_trader/assumed_account_consistency.py` | modified — optional `instruction_account_mode` disagreement check (`prepared_instruction_account_mode_mismatch`) |
| `tests/test_step6_stage4b_worker_desktop_integration.py` | new — 32 integrated worker/desktop tests (D2) |
| `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_CORRECTIVE_1_IMPLEMENTATION_REPORT.md` | new — this report |

### MambaFX

| File | Change |
| --- | --- |
| `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_CORRECTIVE_1_IMPLEMENTATION_REPORT.md` | new — this report only |

No MambaFX source change was required or made.

---

## 5. Test commands and results

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_stage4b_assumed_account_consistency.py -q` | 59 passed |
| `python -m pytest tests/test_step6_stage4b_worker_desktop_integration.py -q` | 32 passed |
| `python -m pytest tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | 91 passed |
| `python -m pytest tests/test_authorization.py tests/test_authorization_integration.py tests/test_authorization_race.py tests/test_auto_execution.py tests/test_phase17_operator_execution.py -q` | 102 passed |
| `python -m pytest tests/test_step6_stage2_browser_owner.py tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_stage3_stage_b_account_selection_comparison.py tests/test_step6_stage3_stage_c_account_selection.py tests/test_step6_stage3_stage_d_recovery_hardening.py tests/test_step6_stage4_account_sync_orchestration.py tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | 252 passed |
| `python -m pytest tests -q` (full SAT suite) | **2,535 passed in 228.82 s**, 0 failed |
| `node --test tests/integration/step6*.test.mjs` (MambaFX) | 73 passed |

No failures hidden or relabelled; no skipped tests reported by the runner.

---

## 6. REAL isolation evidence

- `super_ai_trader/execution.py` — `EXECUTION_ENABLED = False` (unchanged).
- `super_ai_trader/account_selection.py` — `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`,
  `TARGET_IS_VERIFIED_IDENTITY = False`, `EXECUTION_AUTHORIZED = False`,
  `PURCHASE_CAPABILITY = False` (unchanged).
- `authorization.py` DEMO-only refusals and `step2_contract.py` DEMO-only rule
  unchanged; no REAL branch added.
- The D1 correction requires the accepted Stage A target type to be the DEMO
  literal; REAL targets are rejected (`prepared_account_type_not_demo`,
  `target_account_type_not_demo`).
- No genuine readiness capability issued; no `genuine-readiness-verifier-v1`
  impersonation; no generic capability issuer.
- No new OAuth integration; no new Deriv connection; `src/market_data/**`
  untouched (MambaFX tracked diff = 0).

---

## 7. TOCTOU residual-risk statement

This corrective work **does not** change synchronization and **does not**
eliminate TOCTOU. The prior independent audit's findings remain accurate:

- the final consistency check runs inside `_submission_lock`;
- browser account navigation gates on `BrowserOwner._lock`, not
  `_submission_lock`, so a selection can be queued around the purchase command;
- cross-process serialization is not established by `_submission_lock`;
- the final observation is not age-bounded against the actual browser click.

This remains **accepted residual risk R11** for the DEMO scope. No new
account-switching mechanism was added and no claim of atomic
identity-to-purchase binding is made.

---

## 8. Repository preservation evidence

| Repo | Branch | HEAD (unchanged) | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 (+`auto_execution.py` and `desktop.py` pre-existing; `assumed_account_consistency.py` was already untracked) | +1 new test, +1 report |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 (unchanged) | +1 report |

- No destructive Git operation; nothing staged/committed/pushed/merged/rebased.
- All pre-existing dirty and untracked files preserved.
- Temporary helper files created during correction were removed.
- The original independent audit report and the implementation report were not
  modified (hashes verified at preflight and unchanged).
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 9. SHA-256 and file size

This report is authored byte-identically in both repositories:
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_CORRECTIVE_1_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_CORRECTIVE_1_IMPLEMENTATION_REPORT.md`

Identity verified after writing with `Get-FileHash -Algorithm SHA256` and
`Length`; the digest is intentionally not embedded so the copies remain
byte-identical.

---

## 10. Next step

Independent, strictly read-only re-audit is required and must issue its own
A/B/C verdict. This report does not self-certify acceptance and does not
authorise genuine DEMO purchase testing or REAL execution.