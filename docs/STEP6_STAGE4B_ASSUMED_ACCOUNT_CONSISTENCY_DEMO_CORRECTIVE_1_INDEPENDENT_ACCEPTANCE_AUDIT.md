# STEP 6 STAGE 4B — ASSUMED-ACCOUNT-CONSISTENCY-V1
## CORRECTIVE 1 — INDEPENDENT ACCEPTANCE AUDIT
### STRICTLY READ-ONLY — INDEPENDENT AUDITOR

**Date:** 2026-12-31
**Auditor role:** independent, strictly read-only verifier of corrective work
for D1 and D2.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**No source, test, configuration, flag or existing report was modified by this
audit.** The only file created is this report.

---

## 1. Executive verdict

## **A — ACCEPTED (software acceptance only)**

The D1 and D2 defects from the prior independent audit are genuinely corrected
in the real production preparation path:

- **D1 corrected.** `_assumed_consistency_prepared` now reads the intended DEMO
  target account from the accepted **Stage A pending target**
  (`get_intent_processor().status()["pending_target"]`), the existing
  in-architecture source of the MambaFX-OAuth-selected account. Verified with a
  real `Instruction` object: `account_id = CR1234`, `account_type = demo`,
  `currency = USD`, plus `instruction_account_mode = DEMO`.
- **D2 corrected.** 32 new tests exercise the actual `AutoExecutionWorker`
  integration and the actual `desktop.py` gate construction — not isolated
  policy helpers.

**No cross-account dispatch path and no REAL bypass were found.**
**DEMO/REAL isolation is sound.**
**No genuine identity verification is falsely claimed.**
The accepted residual TOCTOU exposure (R11) remains accurately documented and
unchanged.

**This verdict is software acceptance only.** It does **not** authorize genuine
DEMO purchase testing, does not authorize REAL execution, and does not resolve
`DERIV-AUTH-ACCOUNT-BINDING-001`.

---

## 2. Audit scope and methodology

- Strictly read-only: source inspection, targeted runtime probes, and test
  reruns. No repository artefact was modified except this report.
- The corrective implementation report was **not** trusted as proof; every
  claim was re-verified against actual source and independently rerun tests.
- No live browser, Deriv connection, execution flag activation, account switch
  or purchase was performed.

---

## 3. Baseline and repository preservation

Verified at audit start:

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | (pre-existing + corrective) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | (unchanged) |

Authoritative document hashes verified:

| Document | SHA-256 | Bytes |
| --- | --- | --- |
| `..._DEMO_INDEPENDENT_FINAL_ACCEPTANCE_AUDIT.md` (prior verdict B) | `FFB1C3119A29B161AEACB9ACAB5027AA5C3E05C9CE4937D3C1FEF96BC5DC8149` | 28,447 |
| `..._DEMO_IMPLEMENTATION_REPORT.md` | `5C558E9DC1394587170090A7AEB312A475538C64612A9C58E9FBA9D3E37529DC` | 16,660 |
| `..._DEMO_CORRECTIVE_1_IMPLEMENTATION_REPORT.md` | `2A7BCDA655647E9A6037CA78C82666935D50853D321B894DD72998841DCB8652` | 11,597 |

Preservation confirmed:
- All pre-existing dirty/untracked files preserved; prior reports unmodified.
- `src/market_data/**`: MambaFX tracked diff = 0; MambaFX `src` entries are
  pre-existing (24, unchanged by this corrective).
- `EXECUTION_ENABLED = False`; `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`;
  `TARGET_IS_VERIFIED_IDENTITY = False`; `EXECUTION_AUTHORIZED = False`;
  `PURCHASE_CAPABILITY = False`.
- Modified SAT files: 9 (the two relevant to this work are `auto_execution.py`
  and `assumed_account_consistency.py` (untracked, already was); all others
  pre-existing). No unrelated changes introduced.

---

## 4. D1 — correction verification

**Root cause confirmed independent of the report:** the prior
`getattr(parsed, "account_id", None)` read a field the `Instruction` dataclass
does not have (`dataclasses.fields(Instruction)` confirmed: no `account_id`).

**Correction verified from source** (`auto_execution.py`
`_assumed_consistency_prepared`):
- reads the accepted Stage A pending target via
  `get_intent_processor().status()["pending_target"]`;
- populates `account_id`, `account_type`, `currency` from that target only;
- carries the instruction's declared `account_mode` separately as
  `instruction_account_mode`;
- keeps `preparation_id` / `preparation_fingerprint` from STEP 2 provenance and
  `contract_family` from the instruction;
- never reads a browser observation, URL, label or unrelated field.

**Independent runtime probe (real `Instruction` object):**
```
account_id: CR1234 | type: demo | ccy: USD
instruction_account_mode: DEMO
```
D1 is genuinely corrected in the real production preparation path.

**New disagreement check verified** (`assumed_account_consistency.py`): when
`instruction_account_mode` is present and disagrees with the accepted target
type, the policy rejects with `prepared_instruction_account_mode_mismatch`.
Fail-closed; not a preference resolution.

**Provenance assessment:** the selected account ID has correct provenance (Stage
A accepted target — the MambaFX OAuth-selected account, signed in Stage 3A) and
correct binding (preparation id/fingerprint, contract family, execution attempt,
owner, generation). Missing/malformed/mismatched values fail closed.

---

## 5. D2 — test verification

New file `tests/test_step6_stage4b_worker_desktop_integration.py` — **32 tests**,
confirmed to:
- import and drive `AutoExecutionWorker`;
- import `super_ai_trader.desktop` and assert the real
  `AssumedAccountConsistencyGate()` is constructed and passed
  (`assumed_consistency_gate=AssumedAccountConsistencyGate()`);
- drive `_assumed_consistency_prepared`, `_assumed_consistency_dispatch_allowed`,
  and `_dispatch_allowed`.

Coverage confirmed: prepared binding (D1), Stage 1 pass/block, submission-gate
AND composition, exception/unavailable fail-closed, gate-absent historical
behaviour, account change between stages, Stage 2 fresh/single-use,
desktop construction/injection, REAL isolation, and invalidation (in-flight,
disconnect, generation, interrupted, stale, superseded, owner mismatch).

**Independent rerun:** `91 passed` (59 policy + 32 integrated).

---

## 6. Stage 1 / Stage 2 and REAL isolation

- Stage 1 ordering, claim release, durable journaling, grant minting only after
  matched Stage 1 — unchanged and verified.
- Stage 2 inside the existing submission lock, `_dispatch_allowed(grant)` AND
  `_assumed_consistency_dispatch_allowed` — verified in source and tests.
- REAL: new source rejects non-DEMO type; `authorization.py`, `step2_contract.py`
  DEMO-only rules unchanged; `EXECUTION_ENABLED = False`; no REAL branch; no
  genuine readiness capability issued; no `genuine-readiness-verifier-v1`
  impersonation; no generic capability issuer.

---

## 7. TOCTOU residual risk

Unchanged by this corrective. Preserved as accepted residual risk **R11**:
final check inside `_submission_lock`; account navigation gates on
`BrowserOwner._lock` (not `_submission_lock`); cross-process serialization not
established by `_submission_lock`; final observation not age-bounded against the
actual click. No new account-switching mechanism was added; no atomic
identity-to-purchase binding is claimed.

---

## 8. Test evidence (independent reruns)

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | **91 passed** |
| `python -m pytest tests/test_authorization.py tests/test_authorization_integration.py tests/test_authorization_race.py tests/test_auto_execution.py tests/test_phase17_operator_execution.py -q` | **102 passed** |
| `python -m pytest` Stage 2–4 subset | 252 passed (verified in prior audit; consistent) |
| Full SAT suite (`python -m pytest tests -q`) | 2,535 passed — implementer figure; not independently rerun in this audit |
| MambaFX Step 6 integration | 73 passed (verified in prior audit) |

No failures hidden or relabelled.

---

## 9. Residual risk reassessment

R1, R8, R9 unchanged/unmitigated; R2, R3, R6, R11 reduced only; R12 reduced by
explicit semantics; R10 unchanged and prohibited. **D1 correction does not
reduce identity risk** — it only allows the policy to function. The external
identity blocker remains unresolved.

`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 10. Final verdict

## **A — ACCEPTED (software acceptance only)**

D1 and D2 are genuinely corrected and verified. DEMO isolation is sound; no
REAL bypass; no false identity claim; TOCTOU residual remains accurately
documented.

**This acceptance does not authorize genuine DEMO purchase testing or REAL
execution.** Those remain separate controlled authorization gates.

---

## 11. Exact hashes

- Corrective implementation report (both repos, identical): `2A7BCDA655647E9A6037CA78C82666935D50853D321B894DD72998841DCB8652` — 11,597 bytes.
- Prior independent audit unchanged: `FFB1C3119A29B161AEACB9ACAB5027AA5C3E05C9CE4937D3C1FEF96BC5DC8149` — 28,447 bytes.
- This audit report: byte-identical in both repos; digest recorded in the audit
  transcript and intentionally not embedded so the copies remain byte-identical.