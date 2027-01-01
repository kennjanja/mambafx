# STEP 6 STAGE 4B — ASSUMED-ACCOUNT-CONSISTENCY-V1
## INDEPENDENT FINAL IMPLEMENTATION ACCEPTANCE AUDIT
### STRICTLY READ-ONLY — INDEPENDENT AUDITOR

**Date:** 2026-12-31
**Auditor role:** independent, read-only verifier of the DEMO-scoped
`ASSUMED-ACCOUNT-CONSISTENCY-V1` implementation.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**No source, test, configuration, flag or existing report was modified by this
audit.** The only file created is this report.

---

## 1. Executive verdict

## **B — CONDITIONALLY ACCEPTED**

Core DEMO isolation is sound and no REAL bypass exists. The policy identity,
strict validation, fail-closed semantics, capability separation and REAL
protection are demonstrated by source inspection. Two **precisely documented
defects** require corrective work and a re-audit:

- **D1 (material, not a safety breach):** the worker's preparation-binding
  helper reads `getattr(parsed, "account_id", None)` from the `Instruction`
  model, which has **no `account_id` field** — the policy therefore **never
  matches in production** and fails closed on every attempt. It is safe but
  functionally inert: the DEMO alternative cannot actually run.
- **D2 (material, verification gap):** the 59 focused tests exercise only the
  policy helpers; **no test** exercises the `AutoExecutionWorker` integration,
  the Stage 1/Stage 2 call path in `auto_execution.py`, or `desktop.py`
  wiring. The reported two-stage integration is therefore **not
  test-verified**, only source-verified.

Neither is a critical dispatch defect and neither permits cross-account
dispatch or REAL authorization. Per the acceptance rules, B applies (limited,
precisely documented, correctable defects; re-audit gates specified in §14).

**No cross-account dispatch path and no REAL bypass were found.**
**TOCTOU is reduced, not eliminated** — documented in §8.

---

## 2. Audit scope and methodology

- Strictly read-only: source inspection, targeted runtime import/probe
  commands, and test reruns. No mutation of any repository artefact except this
  report.
- Independent verification of the implementation report's claims against actual
  source (the report was **not** trusted as proof).
- Every claim below is backed by a file/line reference or a command result.
- Observable limitations: no live browser, no Deriv connection, no execution
  flag activation, no account switch, no purchase. Those were not performed.

---

## 3. Baseline and repository preservation

Verified at audit start (2026-12-31):

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | 109 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 106 |

Authoritative document hashes verified byte-identical in both repositories:

| Document | SHA-256 | Bytes |
| --- | --- | --- |
| `STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md` | `5C558E9DC1394587170090A7AEB312A475538C64612A9C58E9FBA9D3E37529DC` | 16,660 |
| `ADR-STEP6-4B-ALT-001_ASSUMED_ACCOUNT_CONSISTENCY_V1.md` | `237E901833E25D9BB7CABE382818120765F28B6985D54A17D20DBE1EEFB48EEA` | 11,210 |
| `STEP6_STAGE4B_DEMO_RESIDUAL_RISK_ACCEPTANCE_PACKAGE.md` | `FA4DAD6A8237E879010F576057DF43E189F0173A30362E0915286A6A81E666A4` | 14,159 |
| `STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_ARCHITECTURE_SECURITY_AUDIT.md` | `6B76D076DCB8E410ACB572654D0583F1DBF4FF6F9C37B5B00DEEB2256131B65D` | 19,712 |
| `STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md` | `537064EA475897CCF7E7CC3BFD71A1F00C735D9D4D3CC41F18CD9A645E3893EA` | 21,167 |
| `STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md` | `0CA6F741BDEBD8E0C98F4D5FA016A2BC58286A9F97FBCD52D42BFB7B524A0747` | 28,105 |
| `STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md` | `F9F0EBA27BE00B3EAF3C5EBACA7BC3B0B3231BF4B82B660899E97C1C79A1FD71` | 8,636 |

**Preservation checks:**
- All pre-existing modified/untracked files present; none deleted or
  overwritten.
- `src/market_data/**` (MambaFX): tracked diff = 0; the untracked directory
  contains only files timestamped 2026-12-16/17 (predating this
  implementation) — verified by `git status --porcelain src/market_data` and
  file timestamps, not inferred from an absent tracked diff.
- SAT/ MambaFX source changes match the implementation scope: SAT adds
  `assumed_account_consistency.py`, modifies `auto_execution.py` and
  `desktop.py`, adds the test file; MambaFX adds **only** the Stage 4B docs —
  **no new or modified MambaFX source from this implementation**.
- No MambaFX alternative execution authority introduced.
- No execution flag activated: `EXECUTION_ENABLED = False` verified.

---

## 4. Source-code paths and call-chain evidence

**New SAT module:** `super_ai_trader/assumed_account_consistency.py`
(714 lines; fully read).

Key symbols: `POLICY_ID`, `ESTABLISHES`, `DOES_NOT_ESTABLISH`,
`EXECUTION_SCOPE`, `ACCOUNT_BINDING_OPEN_EXTERNAL`, `_strict_str`,
`_strict_int`, `_strict_account_type`, `_envelope`, `build_observation_pair`,
`capture_fresh_observations`, `check_consistency`,
`AssumedAccountConsistencyGate` (`record_at_preparation`,
`recheck_before_purchase`, `invalidate`, `reset`),
`build_gate_inputs_from_services`, `evaluate_from_services`,
`fresh_gate_inputs`, `policy_status`.

**Worker integration:** `super_ai_trader/auto_execution.py`
- `AssumedAccountConsistencyGate` import (`:31–35` area); `_assumed_consistency_inputs`
  module helper; `assumed_consistency_gate` constructor parameter
  (`AutoExecutionWorker.__init__`, verified by `inspect.signature`).
- Stage 1 call at `:637` (`self._record_assumed_consistency(parsed, instruction_id)`).
- Stage 2 call at `:814–820` inside the `submission_gate` tuple.
- Helpers at `:359–454` (`_assumed_consistency_prepared`,
  `_assumed_consistency_stage1`, `_record_assumed_consistency`,
  `_assumed_consistency_dispatch_allowed`).

**Desktop wiring:** `super_ai_trader/desktop.py` —
`from .assumed_account_consistency import AssumedAccountConsistencyGate` and
`AutoExecutionWorker(..., assumed_consistency_gate=AssumedAccountConsistencyGate())`.

**Browser submission gate:** `super_ai_trader/browser.py`
- `_BrowserCommand.start()` (`:296–316`) re-evaluates `_allowed()` at the owner
  thread dispatch boundary under `gate_lock`.
- `DerivBrowser._call` (`:405–470`) enqueues under `gate_lock` and checks
  `allowed()` at enqueue (`:448–453`).
- `_call_with_submission_gate` (`:472–478`); `_call_account_select` (`:480–495`)
  — account navigation uses the **same** `_call` machinery.

---

## 5. Capability isolation findings

Verified from `assumed_account_consistency.py`:

1. Policy identity is exactly `"ASSUMED-ACCOUNT-CONSISTENCY-V1"` (`:61`).
2. Separate from `genuine-readiness-verifier-v1`: no such identifier, no
   capability class, no brand check, no export of any issuer.
3. No function mints, clones or satisfies a genuine readiness capability; the
   module exports `check_consistency`, the gate, service helpers and
   `policy_status` only.
4. No generic capability issuer added (`grep` of `__all__` `:707–714`).
5. No authorization path requires authoritative identity from this module: it is
   never referenced by `authorization.py` (verified by grep: no match).
6. Cannot authorize REAL: `_strict_account_type` accepts only `"demo"`/`"DEMO"`
   (`:115–126`); every REAL literal is rejected.
7. Explicitly DEMO-scoped: `EXECUTION_SCOPE = "DEMO"`, carried in `_envelope`
   (`:158`).
8. Output is advisory and fail-closed: `execution_authorized: False`,
   `purchase_capability: False`, `advisory: True` in `_envelope` (`:159–164`);
   the worker only vetoes (`if result ... is not True: return`).
9. No field claims authoritative Deriv identity:
   `deriv_account_identity = DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`;
   `does_not_establish = "authoritative_deriv_identity"`.

**Capability/type-confusion checks:** all matching is `==` on primitives or
`is not False`/`is True` boolean identity checks on semantic fields
(`comparison_is_identity_verification is not False`,
`target_is_verified_identity is not False`, `execution_authorized is not False`,
`purchase_capability is not False`). A record claiming verified identity is
rejected (e.g. `comparison_semantics_malformed`).

**Serialization weakness:** none found — records are plain dicts whose semantics
are re-validated on every evaluation; no object is trusted across a boundary.

---

## 6. Account validation findings

Verified independently in `check_consistency` (`:221–450`):

- **Exact matching** — `target_id != target_account_id` (`:292`),
  `target_type != prepared_type` (`:296`), `target_cur != target_currency`
  (`:298`), comparison target/observed fields (`:315–326`), raw observation
  fields (`:354–359`). No substring, no fuzzy, no fallback.
- **No coercion** — `_strict_str` requires `type(value) is str` with no leading/
  trailing whitespace and non-empty (`:92–105`); `_strict_int` requires
  `type(value) is int` (bool rejected) (`:108–112`).
- **No unsafe case normalization** — the account type is matched only against
  the exact literals `"demo"`/`"DEMO"`; `"Demo"` is rejected (tested).
- **Malformed rejected** — arrays/objects/wrappers/`None` fail `_strict_str`.

**Stage 4A F-1 preservation:** strict primitive strings for identity fields and
exact `int` for session-generation fields are enforced in the observations
(`:368–372`), comparison (`:315–326`) and the raw pairs (`:350–378`). The F-1
corrective in MambaFX (`accountIdentityVerifier.mjs`) was not touched (verified:
no Stage 4B MambaFX source change).

---

## 7. Stage 1 and Stage 2 authorization findings

**Stage 1 ordering — verified:**
`_process_next` → `verify_instruction` final preflight (`:611`, guarded by
`_verified_demo_report`) → expiry check (`:618`) → operator enabled/stop gate
(`:625`) → **Stage 1** (`:637`) → `_mint_grant` (`:663`). The ordering is
correct: the consistency recording occurs **after** the existing DEMO
preflight and operator gate and **before** authorization.

**Stage 1 failure path — verified:** claim released
(`self.store.release_claim(...)` with `assumed_consistency_not_matched:<reason>`),
retry-after backoff set, durable journal event
`assumed_consistency_not_matched` (state `VALIDATED`,
`execution_status: NOT_ATTEMPTED`, `establishes`, `does_not_establish`,
`policy_id`), `return` — no grant, no capability, no purchase. Not interpreted
as success/readiness.

**Stage 1 reuse — verified:** `record_at_preparation` clears
`_recording`/`_bound`/`_consumed` at the start (`:523–526`) and is re-called on
every attempt; a previous `MATCHED` is never reused as authority.

**Stage 2 — verified in the submission gate:** the `submission_gate` tuple is
`(self._submission_lock, lambda: self._dispatch_allowed(grant) and
self._assumed_consistency_dispatch_allowed(parsed, instruction_id))`
(`:814–820`). `_dispatch_allowed(grant)` remains first and unmodified.

**Freshness of Stage 2:** `_assumed_consistency_dispatch_allowed` →
`_assumed_consistency_inputs` → `fresh_gate_inputs()` →
`capture_fresh_observations()` takes **two fresh** BrowserOwner observations
(`observe_account_identity()` ×2 with the accepted stable interval), plus a
fresh nested comparison `evaluate()` and a fresh selection status. Not cached.

**Bound fields verified against the Stage 1 recording** (`:590–607`):
preparation id, preparation fingerprint, contract family, account id, account
type, currency, execution-attempt id, target event id, owner id,
session generation — every difference rejects and invalidates the gate.

**Rejection coverage verified:** account change (target/observed mismatch),
in-flight selection (`selection_in_flight`), stale evidence
(`observations_not_fresh`), disconnect (observation `session_status UNAVAILABLE`
→ validation failure), owner/generation change, interrupted operation
(`interrupted_operation_present`), and preparation/attempt change
(`*_mismatch`) all reject.

---

## 8. Detailed TOCTOU / concurrency analysis

**Trace of the execution sequence (verified against source):**

1. `_process_next` claims the instruction and runs the existing DEMO preflight
   and expiry/operator gates (worker thread).
2. Stage 1 recording (`record_at_preparation`) takes fresh observations.
3. `_mint_grant` mints a single-use, generation-bound, expiry-bounded grant.
4. `execute_purchase` → `browser._call_with_submission_gate(_do_purchase,
   _submission_lock, allowed, timeout=60)`.
5. `_call` acquires `_submission_lock` (`gate_lock`) at enqueue and evaluates
   `allowed()` — i.e. **both** `_dispatch_allowed(grant)` **and** the Stage 2
   recheck — before `self._cmd_q.put(command)` (`browser.py:448–453`).
6. The owner thread runs `_do_purchase`; `_BrowserCommand.start()` re-evaluates
   `allowed()` under `gate_lock` at the real dispatch boundary (`:304–316`).
7. `_do_purchase` performs its own pre-click re-verification and the single
   click (`execution.py:1044–1109`).

**Is the final check genuinely click-adjacent?** Partially. The Stage 2 recheck
runs under `_submission_lock` immediately before the purchase command is
enqueued, and again at `start()` when the owner thread picks the command. But the
**click itself** occurs later inside `_do_purchase` — after the browser's own
pre-click re-verification and button selection. Between `start()` returning True
and the click there is an inherent interval (the command's own work).

**Can another account-selection action occur between verification and click?**
**Yes — this is the residual TOCTOU gap.** Account navigation
(`browser_owner.request_account_selection` → `browser.select_dtrader_account` →
`browser._call_account_select`) gates on **`BrowserOwner._lock`**
(`browser_owner.py:683`), **not** on the worker's `_submission_lock`. The two
gates are distinct objects. A selection operation that acquires
`BrowserOwner._lock` can therefore be issued while the purchase command is
queued/starting on the browser thread. It would be enqueued on the same
`_cmd_q` (the browser's single owner thread serializes execution), so it cannot
run *concurrently* with the click, but it **can be queued ahead of or after
the purchase command** — and nothing in the purchase's gate prevents a
selection from being accepted during the pre-click window once the purchase
command's `start()` has passed.

**Cross-process serialization:** `_submission_lock` is an in-process
`threading.RLock` (`auto_execution.py:89`). `BrowserOwner` uses an OS-level
mutex for ownership of the browser, but the *selection-vs-purchase* gate
serialization is in-process only. Cross-process CANNOT run the worker and a
selection in two processes against the same browser — the BrowserOwner mutex
prevents two owners — so this is bounded by ownership, but it is not a
documented lock-ordering argument in the code.

**Maximum possible time between final observation and purchase action:**
- Stage 2 observation (`capture_fresh_observations`) → enqueue: the two
  observations' stable interval (`stable_interval_ms`, default ~1 s) plus
  comparison evaluation, then `_submission_lock` acquisition.
- Enqueue → `start()`: queue-drain latency on the owner thread.
- `start()` → click: `_do_purchase`'s own expiry re-check, `_live_account_mode_evidence`
  (two page evaluations + a DOM read), `_final_contract_state_evidence`, the
  selection/expiry re-checks, and button selection.

This interval is **not formally bounded** by the policy beyond the
`DEFAULT_RECORD_MAX_AGE_MS = 60 s` backstop (`record_stale_or_skewed`), and that
backstop is measured from the **Stage 1** recording's `checked_at_ms`, not from
the Stage 2 observation. Stage 2's fresh observations are not themselves
age-bound against the click.

**Conclusion:** the implementation **reduces** the TOCTOU window but **does not
eliminate it**. The "click-adjacent" description is accurate for the *recheck
position* but should not be read as proving atomicity with the click. This
matches the accepted residual risk **R11**; the implementation report correctly
stated "the TOCTOU window is not claimed eliminated."

**Is the final DEMO dispatch safe?** Under the accepted DEMO risk model: yes,
with the residual above. The Stage 2 recheck plus the existing click-adjacent
DEMO mode verification (`execution.py:1044–1079`) plus the single-flight
selection guard together mean a wrong-account DEMO click requires the observed
account to change *and* the existing DEMO re-verification to still pass. The
residual is the accepted R1/R8/R9/R11 assumption.

---

## 9. Invalidation, recovery and uncertain-purchase findings

- **Account change invalidates:** `invalidate(reason)` clears recording/bound
  and blocks recheck; the bound-field comparison rejects on any change and
  sets `_invalidated`. Verified.
- **Disconnect:** observation validation fails (`session_status != ACTIVE`);
  `browser_owner._degrade` revokes identity evidence. Verified by test + source.
- **Generation change:** `session_generation` bound in both observations and
  the comparison; mismatch rejects. Verified.
- **Stale/unstable:** `freshness_status == FRESH`, `stability_result == STABLE`,
  `stable_observation_count >= 2`; recording age bound. Verified.
- **Revocation / replay:** inherited from the accepted
  `account_identity_evidence` carrier and the accepted comparison/selection
  machinery (unchanged). The new policy consumes their results.
- **Supersession:** `selection_status.state == SUCCESS_STATE` and
  `current_target.event_id` must match the target; `in_flight` rejected.
  Verified.
- **Interrupted operations:** `interrupted_operation_count != 0` rejects;
  restarts cannot restore a consistency authorization (the gate recording is
  in-memory only, and the worker's authorization generation is bumped on
  arm/disarm). Verified.
- **UNCERTAIN:** no automatic retry — `execution.py` and `auto_execution.py`
  unchanged in this respect; the new code never retries.
- **Overlapping purchases:** the existing claim/dedup/single-flight machinery is
  unchanged; the new code adds no retry or overlap.

---

## 10. DEMO/REAL isolation findings

- New policy accepts only DEMO (`_strict_account_type` → `"DEMO"` only).
- REAL observations are rejected (`account_mode` must be DEMO literal;
  `validate_observation` plus `_strict_account_type`).
- `authorization.py` refusals (`not_demo`, `account_mode_not_demo`) unchanged;
  no REAL branch added; no reference to the new policy in `authorization.py`.
- `step2_contract.py` DEMO-only rule unchanged (`demo_only`).
- `execution.py` `EXECUTION_ENABLED = False`; REAL never supported; DEMO
  click-adjacent re-verification unchanged.
- No environment/configuration fallback converts DEMO to REAL: the policy has
  one env var (`ASSUMED_CONSISTENCY_RECORD_MAX_AGE_MS`) affecting only the age
  backstop; it cannot widen scope.
- No genuine readiness capability issued by the alternative.

**Verdict on this boundary:** **DEMO/REAL isolation is sound. No REAL bypass
found.**

---

## 11. MambaFX integration findings

- No new or modified MambaFX source from this implementation (verified via
  `git status --porcelain src`: all entries are pre-existing Stage 2–4A work;
  only docs are new for Stage 4B).
- `productionReadinessGuard.mjs`, `accountIdentityVerifier.mjs` — untouched by
  this implementation.
- `src/market_data/**` — tracked diff 0; untracked files predate this work.
- Legacy purchase route remains fenced (`src/index.js:209–212`, HTTP 410
  `legacy_execution_retired`).
- SAT remains sole execution authority; MambaFX does not purchase directly.
- Existing OAuth/account and HMAC feedback/lifecycle integration unchanged.

---

## 12. Test evidence and exact commands

**Independently rerun (read-only, no cache writes to tracked files):**

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_stage4b_assumed_account_consistency.py -q` | **59 passed** |
| `python -m pytest tests/test_authorization.py tests/test_authorization_integration.py tests/test_authorization_race.py tests/test_auto_execution.py tests/test_phase17_operator_execution.py -q` | **102 passed** |
| `python -m pytest tests/test_step6_stage2_browser_owner.py tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_stage3_stage_b_account_selection_comparison.py tests/test_step6_stage3_stage_c_account_selection.py tests/test_step6_stage3_stage_d_recovery_hardening.py tests/test_step6_stage4_account_sync_orchestration.py tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | **252 passed** |
| `node --test tests/integration/step6*.test.mjs` (MambaFX) | **73 passed** |

The full SAT suite (2,503 passed) was **not** independently rerun in this audit
— it is the implementer's reported figure. It is consistent with the
independently rerun subsets above.

**Coverage depth assessment (material):**

The 59 focused tests exercise `check_consistency` and
`AssumedAccountConsistencyGate` in isolation (verified: no import or call of
`AutoExecutionWorker`, no `auto_execution` reference, no `desktop` reference).
They cover: identity/semantics, exact comparison negatives, strict types,
freshness/stability/skew, owner/generation/sequence, preparation/attempt
binding, selection/interruption, two-stage gate (including account switch
between stages, consumed-once, invalidate, disconnect, attempt/preparation
change).

**Not covered by tests (verified by grep):** cross-process concurrency;
`AutoExecutionWorker` Stage 1/Stage 2 integration; `desktop.py` wiring;
`_assumed_consistency_prepared` reading the `Instruction` model; the actual
`submission_gate` composition; a racing account-selection command; worker
restart/interrupted-restart end-to-end. **This is defect D2.**

**High test count is not sufficient evidence** — the policy unit layer is well
tested; the integration layer is source-verified only.

---

## 13. Residual risk reassessment

| Risk | Reduced by implementation? | Evidence | Remaining exposure | Accepted risk remains as documented? |
| --- | --- | --- | --- | --- |
| **R1** matching IDs without ownership proof | No | Policy cannot prove ownership; `_strict` equality only | Unchanged, high | Yes |
| **R2** stale observations | Slightly | Fresh pair + TTL/skew + FRESH/STABLE + recording age | Residual window to click | Yes |
| **R3** switch between comparison and purchase | Partially | Stage 2 fresh recheck + bound-field comparison | Window not zero; selection not serialized by `_submission_lock` | Yes |
| **R6** selection race | Partially | `in_flight` rejected, event/state bound | Selection queue interleave possible (§8) | Yes |
| **R8** ownership ambiguity | No | Not addressable by code | Unchanged, high | Yes |
| **R9** browser under unintended account | No | Browser login remains the only source | Unchanged, high | Yes |
| **R11** TOCTOU | Reduced only | Stage 2 + existing click-adjacent DEMO re-verify | Explicit gap documented (§8) | Yes |
| **R12** assumption mislabelled as identity | Reduced | Explicit semantics fields; tests assert no identity claim | Must be maintained | Yes |
| **R10** wrong REAL account | Unchanged | REAL prohibited; REAL gates untouched | Still critical-if-REAL; **remains prohibited** | Yes |

`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` — **not** resolved by this
implementation. R10 remains prohibited and outside DEMO acceptance.

---

## 14. Defects and corrective actions

**D1 — Production-binding defect: policy can never match in production
(material, safety-neutral).**
- *Evidence:* `auto_execution.py:_assumed_consistency_prepared` reads
  `getattr(parsed, "account_id", None)`; the `Instruction` dataclass
  (`super_ai_trader/models.py`) has **no** `account_id` field (verified by
  `dataclasses.fields(Instruction)`). So `prepared["account_id"]` is `None`,
  `_strict_str(None)` fails, and `check_consistency` rejects with
  `prepared_account_id_malformed` on every attempt. Verified by direct probe.
- *Impact:* fail-closed; no unsafe dispatch; but the DEMO alternative is
  functionally inert — it will never authorize a purchase through this policy.
- *Corrective requirement:* derive the DEMO target account ID from an
  authoritative in-architecture source that exists in the instruction/preparation
  contract (e.g. the accepted target's `account_id` from the Stage A intent store
  or the preparation's own account field), **not** from a non-existent
  `Instruction` attribute. The correction must remain fail-closed and must not
  weaken strict validation.
- *Re-audit criterion:* production path produces a real, validated
  `account_id` and `currency` for a genuine DEMO instruction; negative tests
  still reject malformed/mismatched values.

**D2 — Integration test gap (material).**
- *Evidence:* the 59 focused tests never import/call `AutoExecutionWorker` or
  `desktop.py` (`grep` verified). The Stage 1/Stage 2 ordering, the
  `submission_gate` composition, the `_assumed_consistency_prepared` binding and
  the worker restart behaviour are source-verified only.
- *Corrective requirement:* add tests exercising the worker integration:
  a real DEMO instruction reaching Stage 1 (matched and non-matched), the
  `submission_gate` lambda ordering (`_dispatch_allowed` then consistency
  recheck), an account switch between Stage 1 and Stage 2, and the
  `_assumed_consistency_prepared` binding to the actual instruction contract.
- *Re-audit criterion:* integrated tests pass and demonstrably fail closed on
  each negative.

**Non-defect observations (recorded for completeness):**
- TOCTOU: reduced, not eliminated; documented in §8 and consistent with the
  accepted risk R11. Not a critical defect under the accepted DEMO model.
- The `DEFAULT_RECORD_MAX_AGE_MS = 60 s` backstop is measured from the Stage 1
  recording; Stage 2 observations are freshness-bounded by the comparison's
  own TTL/skew, not by a separate age bound. Acceptable under accepted R2/R11.
- `_strict_account_type` accepts both `"demo"` and `"DEMO"` (canonical upper
  case). This is deliberate and documented; `"Demo"` is rejected.

---

## 15. Final verdict

## **B — CONDITIONALLY ACCEPTED**

- Core DEMO isolation is sound.
- **No REAL authorization bypass exists.**
- Capability separation is proven; no genuine readiness capability is
  impersonated or weakened.
- The defects are limited, precisely documented (D1, D2) and correctable.
- No cross-account dispatch path was identified; the TOCTOU gap is the accepted
  residual (R11), documented, not a newly introduced critical defect.
- Evidence for the integration layer is insufficient to grant A (D1 means the
  policy currently never matches in production; D2 means the integration is not
  test-verified).

**Re-audit gate:** corrective work for D1 and D2, followed by a fresh,
strictly read-only independent audit. Do not grant A until both are corrected
and independently re-verified.

**No corrections implemented by this audit. This verdict does not authorize
genuine DEMO trading or REAL execution; those remain separate controlled
authorization gates.** `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `execution_authorized = false`;
`purchase_capability = false`; SAT DISARMED; REAL disabled.

---

## 16. Exact implementation and audit report hashes

Implementation report (verified in both repositories, unchanged):
- `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_IMPLEMENTATION_REPORT.md`
  — SHA-256 `5C558E9DC1394587170090A7AEB312A475538C64612A9C58E9FBA9D3E37529DC`, 16,660 bytes.

This audit report exists byte-identically in both repositories:
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_INDEPENDENT_FINAL_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_DEMO_INDEPENDENT_FINAL_ACCEPTANCE_AUDIT.md`

Byte-identity verified after writing with `Get-FileHash -Algorithm SHA256` and
file `Length`. The digest is recorded in the audit transcript and intentionally
not embedded here so the two copies remain byte-identical.