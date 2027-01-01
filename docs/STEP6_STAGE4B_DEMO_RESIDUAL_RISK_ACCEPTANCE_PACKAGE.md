# STEP 6 STAGE 4B — DEMO RESIDUAL-RISK ACCEPTANCE PACKAGE
## Policy: `ASSUMED-ACCOUNT-CONSISTENCY-V1`
### Documentation only — acceptance pending; nothing is accepted or authorized

**Date:** 2026-12-31
**Paired with:** `docs/ADR-STEP6-4B-ALT-001_ASSUMED_ACCOUNT_CONSISTENCY_V1.md`
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

---

## 1. Purpose and non-claim

This package documents the residual risks of the proposed DEMO-scoped
`ASSUMED-ACCOUNT-CONSISTENCY-V1` policy and provides a decision gate for the user.

It does **not** claim that Deriv identity attestation has been solved. It does
**not** accept any risk on the user's behalf. It does **not** authorize
implementation.

Status remains: `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `execution_authorized = false`;
`purchase_capability = false`; SAT DISARMED; REAL disabled.

---

## 2. Source evidence (hashes verified this session)

| Report | SHA-256 | Bytes |
| --- | --- | --- |
| `STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_ARCHITECTURE_SECURITY_AUDIT.md` | `6B76D076DCB8E410ACB572654D0583F1DBF4FF6F9C37B5B00DEEB2256131B65D` | 19,712 |
| `STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md` | `537064EA475897CCF7E7CC3BFD71A1F00C735D9D4D3CC41F18CD9A645E3893EA` | 21,167 |
| `STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md` | `0CA6F741BDEBD8E0C98F4D5FA016A2BC58286A9F97FBCD52D42BFB7B524A0747` | 28,105 |
| `STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md` | `F9F0EBA27BE00B3EAF3C5EBACA7BC3B0B3231BF4B82B660899E97C1C79A1FD71` | 8,636 |

Both repository copies of each report were verified identical to these hashes.

---

## 3. Residual risk register (R1–R12)

Severity and likelihood are as assessed by the source audit (§5, §11). Where the
audit gave no explicit likelihood, the qualitative assessment is reproduced.

### R1 — Matching account identifiers without ownership proof
- **Description:** the two contexts report the same login string, but the
  browser session may belong to a different credential; equality is not proof of
  common ownership.
- **Severity / likelihood:** High / material (audit: "Material"; not
  code-mitigated).
- **Existing controls:** exact ID+type+currency equality; same-login DOM↔API
  agreement; two-stable observations.
- **Residual exposure:** a matching observation can be produced for a different
  account; not eliminated by code.
- **Proposed DEMO mitigation:** record as an explicit assumption
  (`establishes=observation_match`), operator-visible warning, DEMO-scoped use
  only.
- **Status:** **UNMITIGATED** (accepted assumption model).
- **Verification/test evidence required:** negative tests for cross-account
  confusable cases; assertion that records never carry verified/attested label.
- **Explicit acceptance still required from user:** YES.

### R2 — Stale browser observations
- **Description:** observation captured before an account switch.
- **Severity / likelihood:** Medium / possible.
- **Existing controls:** TTL 30 s, skew 5 s, staleness check, monotonic
  `observation_seq`, anchor.
- **Residual exposure:** a window remains between observation and use if TTL is
  reused across steps.
- **Proposed DEMO mitigation:** enforce max age at comparison and at the final
  gate; refuse old `MATCHED`.
- **Status:** **PARTIALLY REDUCED**.
- **Verification/test evidence required:** tests for expired/stale evidence and
  rejected old `MATCHED`.
- **Explicit acceptance still required from user:** YES.

### R3 — Account switching between comparison and purchase
- **Description:** user/automation switches accounts after the match and before
  the click.
- **Severity / likelihood:** High / material.
- **Existing controls:** generation bump; anchor reset/revocation;
  `account_switched_between_observations`; pre-click re-verification in
  `execution._do_purchase` (:1044–1079).
- **Residual exposure:** the window cannot be reduced to zero; re-verification is
  itself observation-based.
- **Proposed DEMO mitigation:** click-adjacent re-verify exact
  id/type/currency; attempt binding; fail closed.
- **Status:** **PARTIALLY REDUCED**.
- **Verification/test evidence required:** pre-click re-verification tests;
  switch-between-check-and-purchase negative tests.
- **Explicit acceptance still required from user:** YES.

### R4 — Browser-session replacement
- **Description:** BrowserOwner restarts / new browser → new generation while
  in-memory evidence remains.
- **Severity / likelihood:** Low / unlikely.
- **Existing controls:** `session_generation` anchoring, generation mismatch
  rejection, `_degrade` revoke.
- **Residual exposure:** none beyond generation handling.
- **Proposed DEMO mitigation:** none needed.
- **Status:** **MITIGATED (structurally)**.
- **Verification/test evidence required:** existing generation-mismatch tests.
- **Explicit acceptance still required from user:** NO (mitigated), but recorded
  for completeness.

### R5 — Account type or currency mismatch
- **Description:** type or currency differs due to account change or UI
  mismatch.
- **Severity / likelihood:** Medium / possible.
- **Existing controls:** exact type + currency equality; REAL decisive;
  `account_mode_verified` only for DEMO.
- **Residual exposure:** a mismatch is rejected.
- **Proposed DEMO mitigation:** strict validation (no coercion).
- **Status:** **MITIGATED (rejected)**.
- **Verification/test evidence required:** exact match tests incl. type/currency
  mismatch negatives.
- **Explicit acceptance still required from user:** NO.

### R6 — Account-selection race conditions
- **Description:** rapid consecutive selections; intent superseded mid-flight.
- **Severity / likelihood:** Medium / possible.
- **Existing controls:** atomic intent store, single-flight, supersede,
  cooldown.
- **Residual exposure:** the observation may lag the latest intent.
- **Proposed DEMO mitigation:** require two fresh stable observations after the
  latest intent.
- **Status:** **PARTIALLY REDUCED**.
- **Verification/test evidence required:** supersede/race negative tests.
- **Explicit acceptance still required from user:** YES.

### R7 — Replayed or revoked evidence
- **Description:** reuse of old evidence or a revoked session.
- **Severity / likelihood:** Low / unlikely.
- **Existing controls:** durable revocations (session/account/evidence), replay
  detection, anchor monotonicity, TTL.
- **Residual exposure:** none beyond existing controls.
- **Proposed DEMO mitigation:** none needed.
- **Status:** **MITIGATED**.
- **Verification/test evidence required:** existing replay/revocation tests.
- **Explicit acceptance still required from user:** NO.

### R8 — Account ownership ambiguity
- **Description:** two different credentials each own accounts whose IDs happen
  to coincide in a comparison.
- **Severity / likelihood:** High / material.
- **Existing controls:** none from the policy.
- **Residual exposure:** not mitigated.
- **Proposed DEMO mitigation:** explicit acceptance only; DEMO-scoped.
- **Status:** **UNMITIGATED**.
- **Verification/test evidence required:** documented acceptance; no code test
  can prove ownership.
- **Explicit acceptance still required from user:** YES.

### R9 — Browser operating under an unintended account
- **Description:** the browser was logged in to a different account before the
  flow.
- **Severity / likelihood:** High / material.
- **Existing controls:** same-login DOM↔API agreement, `session_status=ACTIVE`,
  generation.
- **Residual exposure:** the browser's own login is the only source.
- **Proposed DEMO mitigation:** operator confirmation / re-authentication step;
  not a proof.
- **Status:** **UNMITIGATED**.
- **Verification/test evidence required:** documented acceptance; tests cannot
  prove the browser login belongs to the OAuth owner.
- **Explicit acceptance still required from user:** YES.

### R10 — Wrong REAL-account execution if the policy is extended to REAL
- **Description:** REAL account chosen/switched; match holds for a different
  REAL account.
- **Severity / likelihood:** Critical / material (only if REAL were enabled).
- **Existing controls:** the current architecture refuses REAL entirely
  (DEMO-only gates).
- **Residual exposure:** critical if REAL were enabled.
- **Proposed DEMO mitigation:** **do not enable REAL**; REAL remains prohibited.
- **Status:** **UNMITIGATED — REAL must remain disabled**.
- **Verification/test evidence required:** assertion that REAL gates remain
  disabled; no REAL capability issued.
- **Explicit acceptance still required from user:** NO for DEMO scope (REAL is
  prohibited; not an accepted DEMO risk).

### R11 — Time-of-check/time-of-use (TOCTOU)
- **Description:** account changes between last validation and the single click.
- **Severity / likelihood:** High / material.
- **Existing controls:** pre-click double re-verification, expiry re-check,
  winner selection.
- **Residual exposure:** the window cannot be closed without authoritative
  identity.
- **Proposed DEMO mitigation:** keep click-adjacent re-check; attempt binding;
  accept residual for DEMO.
- **Status:** **PARTIALLY REDUCED**.
- **Verification/test evidence required:** expiry/re-check tests; documented
  residual acceptance.
- **Explicit acceptance still required from user:** YES.

### R12 — Assumption misrepresented as authoritative identity
- **Description:** `MATCHED` reused or labelled as attestation/verification.
- **Severity / likelihood:** High / material.
- **Existing controls:** `readiness_capability` / `execution_authorized` /
  `purchase_capability` remain false; separate capability required.
- **Residual exposure:** high if mislabelled.
- **Proposed DEMO mitigation:** separate explicitly named policy capability;
  never reuse the genuine capability; explicit `establishes`/
  `does_not_establish`/`deriv_auth_account_binding` fields.
- **Status:** **PARTIALLY REDUCED** (prevented by design if implemented).
- **Verification/test evidence required:** tests asserting records are never
  labelled identity; capability branding/serialization tests.
- **Explicit acceptance still required from user:** YES.

---

## 4. Mandatory DEMO policy boundaries (proposed)

1. Separate policy/capability identity.
2. Never issue or impersonate `genuine-readiness-verifier-v1`.
3. Records distinguish `establishes=observation_match`,
   `does_not_establish=authoritative_deriv_identity`,
   `deriv_auth_account_binding=OPEN — EXTERNAL`.
4. Strict exact account ID, account type and currency comparison.
5. Existing strict primitive-type validation remains.
6. Existing freshness, TTL and clock-skew checks remain.
7. Two stable observations remain mandatory.
8. Owner ID and session-generation binding remain.
9. Revocation and replay protection remain.
10. Preparation ID, preparation fingerprint, contract family and execution-attempt
    binding remain.
11. Any account change, disconnect, instability, stale evidence, supersession or
    owner-generation change invalidates the assumption.
12. A fresh consistency check immediately adjacent to the DEMO purchase
    authorization boundary.
13. No purchase from an old `MATCHED` observation.
14. No automatic retry of `UNCERTAIN`.
15. No overlapping purchase where definitive reconciliation is unavailable.
16. No change to MambaFX market-data infrastructure.
17. MambaFX's existing OAuth/account infrastructure reused; no second OAuth
    integration.
18. SAT remains the sole execution authority.

---

## 5. REAL account boundary

**REAL Verdict C is preserved.** The following are explicitly prohibited:

- Extending this DEMO assumption-based policy to REAL.
- Bypassing mandatory REAL authorization gates.
- Issuing REAL execution capabilities through this alternative.
- Enabling REAL execution flags.
- Representing DEMO acceptance as REAL readiness.

No changes to REAL configuration, authorization or execution gates are permitted.

---

## 6. Acceptance gate

The gate distinguishes five independent states:

| Gate | State | Requires |
| --- | --- | --- |
| **A** | Documentation completion | This package and the ADR exist and are verified |
| **B** | Technical feasibility | Source audit Verdict B (DEMO); Verdict C (REAL) |
| **C** | User acceptance of residual DEMO risks | Explicit user decision in §7 (currently **pending**) |
| **D** | Implementation authorization | Separate explicit authorization after C |
| **E** | Independent implementation acceptance | Separate audit after D |

Creating these documents does **not** constitute user acceptance of residual
risk, implementation authorization, independent implementation acceptance, or
any resolution of `DERIV-AUTH-ACCOUNT-BINDING-001`.

**Current gate state:** A — documentation completion only. B — technical
feasibility documented (DEMO B, REAL C). C, D, E — **not reached**.

---

## 7. User decision / signature section

> **DEMO residual-risk acceptance decision — PENDING (not accepted, not signed).**

Select one:

- [ ] **ACCEPT** the `ASSUMED-ACCOUNT-CONSISTENCY-V1` DEMO residual risks
      (R1–R12, explicitly R1, R2, R3, R6, R8, R9, R11, R12) and the mandatory
      policy boundaries in §4, knowing that this does not establish
      authoritative Deriv identity.
- [ ] **REJECT** the `ASSUMED-ACCOUNT-CONSISTENCY-V1` DEMO residual-risk
      acceptance package; keep `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
      and production readiness unavailable.

Signature: ___________________________________________  Date: ________________

Name / authority: __________________________________________________________

Decision appended by: ______________________________________________________

*This block is left blank. Acceptance is not inferred from the instruction to
create this package.*

---

## 8. Status

**DOCUMENTATION COMPLETE; ACCEPTANCE PENDING; NOT AUTHORIZED TO IMPLEMENT.**

`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
`execution_authorized = false`;
`purchase_capability = false`;
SAT DISARMED; REAL disabled.