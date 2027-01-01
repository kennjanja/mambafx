# STEP 6 STAGE 4B — ASSUMED-ACCOUNT-CONSISTENCY-V1

## CONTROLLED DEMO IMPLEMENTATION REPORT

**Date:** 2026-12-31
**Status:** implementation complete; **NOT independently accepted**.
**Scope:** DEMO only. Explicitly authorized under the accepted DEMO
residual-risk acceptance package.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> This report is authored by the implementer. It deliberately contains **no
> acceptance verdict**. Independent acceptance is a separate, strictly
> read-only audit.

---

## 1. Authorization and governing documents

| Document | SHA-256 (verified this session) |
| --- | --- |
| `docs/ADR-STEP6-4B-ALT-001_ASSUMED_ACCOUNT_CONSISTENCY_V1.md` | `237E901833E25D9BB7CABE382818120765F28B6985D54A17D20DBE1EEFB48EEA` |
| `docs/STEP6_STAGE4B_DEMO_RESIDUAL_RISK_ACCEPTANCE_PACKAGE.md` | `FA4DAD6A8237E879010F576057DF43E189F0173A30362E0915286A6A81E666A4` |
| `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_ARCHITECTURE_SECURITY_AUDIT.md` | `6B76D076DCB8E410ACB572654D0583F1DBF4FF6F9C37B5B00DEEB2256131B65D` |
| `docs/STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md` | `537064EA475897CCF7E7CC3BFD71A1F00C735D9D4D3CC41F18CD9A645E3893EA` |
| `docs/STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md` | `0CA6F741BDEBD8E0C98F4D5FA016A2BC58286A9F97FBCD52D42BFB7B524A0747` |
| `docs/STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md` | `F9F0EBA27BE00B3EAF3C5EBACA7BC3B0B3231BF4B82B660899E97C1C79A1FD71` |

All six verified byte-identical in both repositories at the start of
implementation. The user's acceptance applies only to the DEMO residual risks in
the package above; the accepted scope was not expanded.

---

## 2. Architecture and implementation summary

`ASSUMED-ACCOUNT-CONSISTENCY-V1` is implemented as a **separate, explicitly
assumption-based, DEMO-only, advisory** policy in SAT. It does **not** resolve
`DERIV-AUTH-ACCOUNT-BINDING-001` and does **not** claim authoritative Deriv
identity.

Shape of the change (smallest additive set):

1. **New SAT module** `super_ai_trader/assumed_account_consistency.py` —
   the policy identity, its evidence semantics, the pure consistency check, and
   the two-stage gate.
2. **SAT worker** `super_ai_trader/auto_execution.py` — Stage 1 recording
   immediately before authorization, Stage 2 click-adjacent recheck inside the
   existing submission lock.
3. **SAT desktop wiring** `super_ai_trader/desktop.py` — constructs the gate and
   passes it to the existing `AutoExecutionWorker` (no new authority).
4. **SAT tests** `tests/test_step6_stage4b_assumed_account_consistency.py` —
   59 focused tests.
5. **This report** in both repositories.

MambaFX source was **not modified**: the policy is a SAT-side advisory check,
and MambaFX retrains its existing OAuth/account infrastructure unchanged.

---

## 3. New policy capability identity and exact scope

| Field | Value |
| --- | --- |
| `policy_id` | `ASSUMED-ACCOUNT-CONSISTENCY-V1` |
| `schema_version` | `mfx.deriv.assumed_account_consistency.v1` |
| `establishes` | `observation_match` |
| `does_not_establish` | `authoritative_deriv_identity` |
| `deriv_auth_account_binding` | `OPEN — EXTERNAL` (re-used verbatim from the accepted constant) |
| `execution_scope` | `DEMO` |
| `deriv_account_identity` | `UNAVAILABLE` |
| `execution_authorized` | `False` (always) |
| `purchase_capability` | `False` (always) |
| `advisory` | `True` |

Separation from the genuine capability:

- No capability object is minted; the module exposes no issuer, no global bypass
  and no path that satisfies `genuine-readiness-verifier-v1`.
- `productionReadinessGuard.mjs` and `accountIdentityVerifier.mjs` are
  **untouched** (verified: MambaFX working tree has no new or modified files
  from this work).
- The policy can only **veto**; it never grants. Every record still carries
  `execution_authorized = False` and `purchase_capability = False`.

---

## 4. Modified and added files

### Super AI Trader (SAT)

| File | Change | Purpose |
| --- | --- | --- |
| `super_ai_trader/assumed_account_consistency.py` | **new** | Policy identity, strict validation helpers, `check_consistency`, `AssumedAccountConsistencyGate`, `fresh_gate_inputs`, `policy_status` |
| `super_ai_trader/auto_execution.py` | modified | Import + `assumed_consistency_gate` parameter; Stage 1 recording before authorization; Stage 2 click-adjacent recheck inside the submission gate; module-level `_assumed_consistency_inputs` |
| `super_ai_trader/desktop.py` | modified | Constructs `AssumedAccountConsistencyGate()` and passes it to `AutoExecutionWorker` |
| `tests/test_step6_stage4b_assumed_account_consistency.py` | **new** | 59 focused tests |
| `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md` | **new** | this report |

### MambaFX

| File | Change |
| --- | --- |
| `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md` | **new** (this report only) |

No other source, test, configuration or flag file was changed.

---

## 5. Authorization-boundary integration details

The policy is consumed at exactly two SAT points, both additive:

**Stage 1 — immediately before authorization** (`_process_next`, after the
existing DEMO final-preflight re-verification and the operator enabled/stop
gate, before `_mint_grant`):

- Build the preparation-bound DEMO target from the persisted STEP 2 provenance
  (`preparation_id`, `configuration_fingerprint`) plus the instruction's own
  `contract_family`, `account_id`, `account_mode`, `currency`.
- Call `gate.record_at_preparation(...)` with fresh inputs.
- If not matched: release the claim, journal `assumed_consistency_not_matched`,
  retry-after backoff, return — no purchase attempted, no capability granted.

**Stage 2 — click-adjacent, inside the existing submission lock**
(`submission_gate` lambda passed to `execute_purchase`):

```python
submission_gate=(
    self._submission_lock,
    lambda: self._dispatch_allowed(grant)
    and self._assumed_consistency_dispatch_allowed(parsed, instruction_id),
),
```

- Both conditions must hold; the existing `_dispatch_allowed(grant)` (policy
  `permits_submission` **and** the operator enabled/stop gate) remains first and
  unmodified.
- If the recheck rejects, the journal records
  `assumed_consistency_recheck_rejected` and the click is **not** dispatched.

**No other authorization logic was changed:** `authorization.py`
(`_refusal_reason`, `_operator_refusal_reason`, `permits_submission`,
`consume`, `mark_dispatched`) is untouched; `step2_contract.py` DEMO-only rule
is untouched; `execution.py` DEMO re-verification and single-click logic are
untouched; `EXECUTION_ENABLED = False` remains.

**When no gate is supplied** the worker keeps its historical DEMO behaviour
(the existing DEMO checks remain the authority). Production (`desktop.py`)
always supplies the gate.

---

## 6. Final account-consistency verification behaviour

`check_consistency(...)` is a pure, fail-closed evaluation of observed state. It
requires, in order:

1. **Strict preparation/attempt binding** — `preparation_id`,
   `preparation_fingerprint`, `contract_family`, `account_id`, DEMO
   `account_type`, `currency`; optional attempt binding must agree exactly.
2. **Accepted target** (MambaFX OAuth-selected account) — exact equality with the
   preparation-bound target; DEMO literal only.
3. **Stage B comparison record** — `comparison_result == MATCHED`,
   `comparison_is_identity_verification is False`, `deriv_account_identity ==
   "UNAVAILABLE"`, `target_is_verified_identity is False`, exact target/observed
   ID/type/currency, `stable_observation_count >= 2`, `STABLE`, `FRESH`.
4. **Both raw BrowserOwner observations** — re-validated with the accepted
   `validate_observation`, exact ID/type/currency, same `owner_id`, same
   `session_generation`, strictly increasing `observation_seq`.
5. **Stage C selection status** — not `in_flight`, state is the success state,
   `current_target.event_id` matches the target, observability
   `observation_fresh` and `selection_current_valid` true,
   `interrupted_operation_count == 0`, identity/execution semantics not
   malformed.
6. **Recording-age backstop** — `now - recorded_at` within
   `record_max_age_ms` (default 60 s, `ASSUMED_CONSISTENCY_RECORD_MAX_AGE_MS`).

Bounded verification-to-purchase interval: the Stage 1 recording is taken
immediately before authorization; the Stage 2 recheck runs inside the submission
lock microseconds before the command is queued; the recording-age bound is a
backstop for a delayed dispatch. **The TOCTOU window is not claimed eliminated** —
it is reduced; the residual risk (R11) remains as accepted.

A previously recorded `MATCHED` value is never independently authoritative: the
gate is re-recorded on every attempt and the Stage 2 check consumes exactly one
attempt.

---

## 7. Invalidation and recovery behaviour

Reuses, without rebuilding, the accepted Stage 3A–D / 4A machinery:

- Durable session/account/evidence revocation, replay protection, TTL/skew,
  two-stable observations, owner/generation binding (unchanged).
- Account change, disconnect, instability, stale evidence, supersession,
  owner/generation change, in-flight selection and interrupted operations all
  make the consistency check reject (fail closed).
- `AssumedAccountConsistencyGate.invalidate(reason)` clears the recording and
  blocks recheck; `reset()` restores the initial state.
- An earlier successful comparison cannot survive a later invalidation: Stage 2
  compares every bound field (preparation, fingerprint, contract family, account
  id/type/currency, attempt id, target event id, owner, generation) against the
  fresh result and rejects on any difference.
- Stage 3D durable recovery/reconciliation is unchanged; interrupted operations
  are never promoted; restarts cannot restore a consistency authorization
  (recording is in-memory only, and the existing authorization generation is
  bumped on arm/disarm).
- `UNCERTAIN` purchases are never auto-retried (existing behaviour untouched).

---

## 8. Focused test results

`tests/test_step6_stage4b_assumed_account_consistency.py` — **59 passed**.

Coverage:

| Area | Cases |
| --- | --- |
| Policy identity/semantics | `policy_id`, `establishes`, `does_not_establish`, `execution_scope`, `deriv_auth_account_binding`, `UNAVAILABLE`, never verified/attested, authority false |
| Correct DEMO match + happy path | exact ID/type/currency, binding fields |
| Exact comparison negatives | account-id mismatch, type REAL, type mixed-case, currency mismatch, target currency mismatch, event mismatch, observed id mismatch |
| Strict primitive types | numeric-string generation, float generation, bool generation, `str` wrapper, list, dict, null, missing preparation id, malformed fingerprint, malformed contract family, non-dict prepared, non-int stable count, malformed attempt id |
| Freshness/stability/expiry/skew | not matched, unstable, stale, count < 2, missing/non-dict pair, observation error, recording age bound |
| Owner/generation/sequence | owner mismatch, generation mismatch, sequence not increasing, comparison owner mismatch |
| Preparation/attempt binding | attempt preparation mismatch, attempt account mismatch, preparation id malformed |
| Selection/interruption | in-flight, not current, missing observability, not fresh, not current valid, interrupted, identity semantics, execution semantics, unavailable, malformed |
| Two-stage gate | stage1→stage2 match, stage2 without stage1, account switch between stages, consumed-once, invalidate, attempt change, preparation change, reset, disconnect, selection in-flight |

Negative and confusable inputs are included throughout (mixed-case types,
whitespace, wrapper subclasses, non-primitive containers).

---

## 9. Regression test results

| Suite | Result |
| --- | --- |
| SAT focused Stage 4B tests | **59 passed** |
| SAT authorization/execution (`test_authorization`, `test_authorization_integration`, `test_authorization_race`, `test_auto_execution`, `test_phase17_operator_execution`) | **102 passed** |
| SAT Stage 2–4 (`stage2_browser_owner`, `stage3_stage_a`, `stage3_stage_b`, `stage3_stage_c`, `stage3_stage_d`, `stage4_account_sync`, `stage3_identity_evidence`, `stage3_identity_http`) | **252 passed** |
| SAT full suite (`pytest tests -q`) | **2,503 passed in 272 s**, 0 failed |
| MambaFX Step 6 integration suite (`node --test tests/integration/step6*.test.mjs`) | **73 passed**, 0 failed |

No pre-existing failures were relabelled or hidden; none were observed in this
run. No skipped tests were reported by the runner output captured.

---

## 10. REAL safety-gate preservation evidence

- `super_ai_trader/execution.py:50` — `EXECUTION_ENABLED = False` (unchanged,
  verified this session).
- `step2_contract.py:314–316` — DEMO-only contract rule unchanged.
- `authorization.py` — `not_demo` / `account_mode_not_demo` refusals unchanged;
  no REAL branch added.
- `execution.py` — REAL never supported; the DEMO click-adjacent re-verification
  is unchanged and still mandatory.
- The new policy **rejects** any non-DEMO account type
  (`prepared_account_type_not_demo`, `target_account_type_not_demo`) and rejects
  REAL observations. It cannot issue a REAL capability (it issues none at all).
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`, `EXECUTION_AUTHORIZED = False`,
  `PURCHASE_CAPABILITY = False` in `account_selection.py` (unchanged).
- No REAL configuration, authorization or execution gate was modified or
  enabled. REAL remains prohibited.

---

## 11. Repository preservation evidence

| Repo | Branch | HEAD (unchanged) | Staged | Modified | Untracked (before → after) |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 (pre-existing 8 + `desktop.py` newly modified; `auto_execution.py` also modified) | 106 at start → 109 after (+1 module, +1 test, +1 report; pre-existing untracked preserved) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 (unchanged) | 105 (unchanged) + 1 new report |

- No destructive Git operation was issued (`reset`, `clean`, `checkout`,
  `restore`, `stash` were not used).
- Nothing was staged, committed, pushed, merged or rebased.
- All pre-existing modified and untracked files were preserved.
- Temporary probe files created during implementation were removed.
- `src/market_data/**` (MambaFX) remains untouched: tracked diff = 0; the
  pre-existing untracked directory is unchanged.

---

## 12. Known limitations and remaining residual risks

1. **Authoritative Deriv identity is NOT established.**
   `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
   `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. The policy establishes only
   `observation_match`.
2. `MATCHED` is never `VERIFIED` / `ATTESTED`; HMAC proves integrity, not Deriv
   identity; two stable observations prove consistency, not identity.
3. Residual risks R1, R8, R9, R11 remain materially high and are **accepted
   assumptions** for DEMO only; R1/R8/R9 are not mitigated by code.
4. The click-adjacent check reduces but does not eliminate the TOCTOU window.
5. **REAL remains prohibited** (audit Verdict C). The user's earlier preference
   to bypass attestation for REAL is not implemented; this authorization is
   limited to DEMO.
6. The gate is advisory: it never grants authority and never replaces the
   existing DEMO mode verification.
7. Production readiness remains UNAVAILABLE; the genuine readiness capability is
   still unimplemented and fail-closed.
8. No live Deriv connection, account switch, proposal or purchase was performed;
   no execution flag was activated.

---

## 13. SHA-256 and file size

This report is authored in both repositories, byte-identical:

- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md`

Identity of the two copies was verified after writing with
`Get-FileHash -Algorithm SHA256` and file `Length`: identical digest and byte
size. The digest is recorded in the audit transcript and is intentionally not
embedded in this file so the two copies remain byte-identical.

---

## 14. Expected next step

**Not accepted.** Independent, strictly read-only acceptance audit is required
and must issue its own formal A/B/C verdict. This implementation report does not
constitute acceptance.
