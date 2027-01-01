# STEP 6 — STAGE 4B
## ALTERNATIVE ARCHITECTURE AND SECURITY IMPACT AUDIT
### Policy: `ASSUMED-ACCOUNT-CONSISTENCY-V1`

**Date:** 2026-12-31
**Type:** strictly read-only audit. No source code, test, configuration,
execution flag or existing report was modified. No capability issuer was added or
removed. No execution, proposal, purchase or account switch was performed. No
external communication was sent.

---

## 1. Executive summary

The proposed alternative `ASSUMED-ACCOUNT-CONSISTENCY-V1` would let the
application rely on **matching account observations** from two independent
authentication contexts — MambaFX's existing OAuth-selected account and SAT
BrowserOwner's observed DTrader account — for execution authorization, for **both
DEMO and REAL**.

Findings:

1. **The policy does not establish authoritative Deriv identity.** It establishes
   only that two independently obtained *observations* agree on three fields. It
   is an assumption, not an attestation, and must never be represented as genuine
   Deriv identity.
2. **Technically it can be implemented without disturbing existing safeguards.**
   Exact comparison, strict validation, freshness/stability, generation binding,
   revocation, replay protection and preparation binding required by the §4
   sequence are already implemented and verified (Stage 4A/3A–3D).
3. **The residual risk is not a code gap.** A match can be produced for the wrong
   account (or for an account that changes between observation and click), and no
   internal code removes that without authoritative identity. The policy must
   therefore be accepted as an explicit *risked assumption*.
4. **DEMO and REAL classify differently.**
   - **DEMO: B — technically feasible with material residual risk requiring
     explicit safeguards/acceptance.**
   - **REAL: C — technically possible but unsuitable.** The architecture is
     DEMO-only by design (`step2_contract.py:314–316`; `authorization.py:412–440,
     531–563`; `execution.py:50,914–928,1044–1079`). Enabling REAL would require
     dismantling several independent mandatory gates while the assumption provides
     no compensating control for wrong-REAL-account execution.
5. **The existing module-private genuine readiness capability must NOT represent
   assumed consistency.** A separate, explicitly named **policy capability**
   would be required; none may be created during this audit.
6. **Recommendation:** record the policy as a documented assumption (ADR) keeping
   `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL; do not authorize REAL; do not
   authorize implementation in this audit; any future DEMO-scoped authorization
   must carry the §10 safeguards.

---

## 2. Pre-flight repository baseline

Read-only at audit start (2026-12-31 ~17:53 local):

| Repo | Root | Branch | HEAD | Staged | Modified tracked | Untracked |
| --- | --- | --- | --- |
| SAT | `C:\Users\Administrator\super-ai-trader` | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 8 | 103 |
| MambaFX | `C:\Users\Administrator\mambafx` | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 102 |

Existing reports confirmed present and unchanged in both repos:
- `STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md` — 43,363 B
- `STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md` — 42,448 B
- `STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md` — 28,155 B
- Stage 4A final acceptance (incl. F-1); Stage 3A–3D acceptance evidence.

All pre-existing dirty/untracked files preserved; no destructive Git operation issued.

---

## 3. Current architecture (inspected)

**MambaFX:** OAuth account enumeration (`src/index.js:173–204`,
`GET https://api.derivws.com/trading/v1/options/accounts`);
`preparationManager.mjs:142` production readiness-verifier resolution, `:762`
mock-evidence rejection; `configurationFingerprint.mjs`;
`productionReadinessGuard.mjs` — module-private
`GenuineReadinessVerifierCapability`, no exported generic issuer, production
refuses mocks/clones/proxies, `createUnavailableReadinessVerifier` → `ready: false`.

**SAT (sole execution authority):** `step2_contract.py:314–316` DEMO-only;
`authorization.py` `_refusal_reason` :531–563 (ARMED required; declared mode
must be DEMO; live `account_mode_checker()` must be DEMO),
`_operator_refusal_reason` :412–440, `permits_submission` inside submission lock
:442–469, `consume` :471–498 rejects fingerprint mismatch; grants single-use,
generation-bound, expiry-bounded;
`execution.py` `EXECUTION_ENABLED = False`; `execute_purchase` requires
`account_mode_verified is True` :922–928; `_do_purchase` re-verifies DEMO twice
immediately before click :1044–1079, contract state :1036–1043/:1081–1087,
expiry :1021/:1092; `REAL` never supported :50;
`desktop.py:115–133` wires `account_mode_checker=lambda: _verified_account_mode(...)`;
`desktop.py:136–149` `_verified_account_mode` is **URL-based**
(`"account_type=demo" in url or "/demo" in url` → DEMO; `account_type=real` → REAL); a
known weak checker by design;
`account_evidence.py:119–196` DOM+API classifier;
`account_identity_evidence.py` carrier (HMAC, TTL/skew, revocation, replay, anchor, two-stable);
`browser_owner.py` owner/generation/observations/degrade-revoke;
`account_selection*.py` intent / navigation / comparison / recovery / sync status.

---

## 4. Proposed policy assessment (A–H)

| Step | Proposed | Assessment |
| --- | --- | --- |
| A | MambaFX obtains target from existing OAuth account-selection | Available: enumeration returns `account_id`, `account_type`, `currency`. A *selection* is a request/intent, not identity proof. |
| B | BrowserOwner obtains its current DTrader account observation | Available: `observe_account_identity()` returns owner_id, session_generation, observation_seq, login_id, account_mode, is_virtual, currency, `session_status=ACTIVE` only when connected/RUNNING/verified/same-login. |
| C | Strict, non-coercive normalization | Implementable and partly implemented (F-1: `typeof === 'string'`, `Number.isInteger`), upper-case login/currency, closed schema. |
| D | Exact ID, type, currency comparison | Implemented: `checkPreparationBinding` exact comparisons, Stage 3B comparison, `account_evidence` mode agreement; no fuzzy/prefix matching. |
| E | Match + fresh + stable → `ASSUMED_ACCOUNT_CONSISTENCY = MATCHED` | Implementable with existing two-stable/TTL/skew/anchor. Must be recorded as assumption with `DERIV_AUTH_ACCOUNT_BINDING: OPEN — EXTERNAL` beside it. |
| F | Any difference/missing/malformed/stale/revoked/unstable → reject | Already the default fail-closed behaviour. |
| G | Invalidate on selection change, session replacement, generation change, disconnect, owner replacement, expiry, revocation, instability | Already implemented (durable revocations, anchor reset, `_degrade()` revoke, generation mismatch, TTL). |
| H | Bind to preparation and execution attempt | Implementable via preparation-scope binding (`preparation_id`, `preparation_fingerprint`, `contract_family`, `execution_attempt_id`) + generation binding. |

**Establishes:** the two observations currently agree on ID/type/currency, fresh,
stable. **Does not establish:** common ownership across the two authentication
contexts; that the account cannot change between comparison and click.
`MATCHED` must never be rendered as "verified identity".

---

## 5. Security threat assessment

| # | Risk | Scenario | Existing controls | Residual risk | Possible mitigation | Reducible without authoritative identity? |
| --- | --- | --- | --- |
| 1 | Matching IDs across independent contexts | Both report same login, but browser session belongs to a different credential | Exact ID+type+currency equality, same-login DOM↔API, two-stable | **Material** | Record as assumption; operator-visible warning; DEMO only | **No** |
| 2 | Stale browser observation | Observation captured before a switch | TTL 30 s, skew 5 s, staleness, monotonic seq | Low–medium | Enforce max age at comparison and final gate | Partially |
| 3 | Switch between comparison and purchase | Switch after match, before click | Generation bump, anchor reset, revocation, pre-click re-verification (:1044–1079) | **Material** | Click-adjacent re-verify exact id/type/currency; attempt binding; fail closed | Partially |
| 4 | Browser-session replacement | Restart/new browser → new generation, stale in-memory evidence | Generation anchoring, mismatch rejection, `_degrade` revoke | Low | none | — |
| 5 | Type/currency mismatch | Changed account/mismatched UI | Exact type+currency equality, REAL decisive, DEMO verification | Low–medium (rejected) | Strict validation | — |
| 6 | Selection race | Rapid consecutive selections mid-flight | Atomic intent, single-flight, supersede, cooldown | Low–medium | Require two fresh stable observations after latest intent | Partially |
| 7 | Replayed/revoked evidence | Reuse old evidence / revoked session | Durable revocations, replay detection, anchor monotonicity, TTL | Low | none | — |
| 8 | Ownership ambiguity | Two credentials own accounts whose IDs coincide | None from the policy | **Material** | Explicit acceptance only | **No** |
| 9 | Browser under unintended account | Browser logged into a different account before the flow | DOM↔API same-login, `session_status=ACTIVE`, generation | **Material** | Operator confirmation / re-auth; not a proof | **No** |
| 10 | Wrong REAL account | REAL account switched; match holds for another REAL account | Architecture refuses REAL entirely | **Critical if REAL enabled** | Do not enable REAL | **No** |
| 11 | TOCTOU | Account changes between last validation and single click | Double pre-click re-verify, expiry re-check, winner selection | **Material** | Keep click-adjacent re-check; attempt binding; accept residual for DEMO | Partially |
| 12 | Assumption treated as identity proof | `MATCHED` reused as attestation | `readiness_capability`/`execution_authorized`/`purchase_capability` remain false; separate capability required | **High if mislabelled** | Separate policy capability; never reuse genuine capability; explicit fields | **No** |

Residual identity risk is **not** eliminated because the three fields match.

---

## 6. Production readiness capability impact

- The genuine `GenuineReadinessVerifierCapability` is module-private/branded with
  no exported issuer; production refuses mocks/clones/proxies. It **must not** be
  used to represent assumed consistency as genuine identity: its semantics mean
  "trusted genuine readiness verifier".
- A **separate explicitly named policy capability** (e.g.
  `AssumedAccountConsistencyCapabilityV1`) would be required, self-describing:
  `policy: "ASSUMED-ACCOUNT-CONSISTENCY-V1"`,
  `establishes: "observation_match"`,
  `does_not_establish: "authoritative_deriv_identity"`,
  `deriv_auth_account_binding: "OPEN — EXTERNAL"`.
- The existing readiness path stays fail-closed (`READINESS_VERIFIER_UNAVAILABLE`).
- No capability issuer was created or modified during this audit.

---

## 7. Execution authorization impact

| Control | Current | Needed for DEMO / REAL |
| --- | --- | --- |
| `step2_contract.py:314–316` | DEMO only | unchanged DEMO; REAL change **not safe** |
| `authorization.py:412–440,531–563` | declared DEMO + live checker DEMO | DEMO: checker could accept consistency match; REAL: change of `not_demo` **not safe** |
| `desktop.py:136–149` `_verified_account_mode` | URL-based (weak) | not reliance for REAL; DEMO one signal only |
| `execution.py:922–928` | `account_mode_verified is True` | DEMO: could accept consistency match; REAL new branch **not safe** |
| `execution.py:1044–1079` | DEMO re-verify twice pre-click | must remain mandatory |
| `execution.py:50,914–928` | REAL never supported | REAL path would have to be built — **not safe** |
| MambaFX readiness capability | no issuer, UNAVAILABLE | separate policy capability only |

**Must remain mandatory:** exact ID/type/currency with strict validation;
two-stable freshness + TTL/skew; generation/owner binding; revocation on change;
replay protection; single-use generation-bound expiry-bounded grants;
click-adjacent re-verification and expiry re-check; preparation-scope binding;
DEMO-only contract/authorization gates; `EXECUTION_ENABLED = False` and disarmed
default.

**Purchase-time consistency:** the account can change after preparation but
before purchase; the only mitigation is click-adjacent re-verification, which is
itself observation-based and cannot close TOCTOU.

---

## 8. Classification

| Environment | Classification | Rationale |
| --- | --- | --- |
| **DEMO** | **B** — technically feasible; material residual risk requiring explicit safeguards/acceptance | Comparison, freshness, binding, revocation, preparation binding exist; residual risk is an assumption, not proof. Acceptable only with §10 safeguards and a recorded assumption; never labelled verified identity. |
| **REAL** | **C** — technically possible but unsuitable for REAL execution | DEMO-only architecture; REAL would dismantle mandatory gates with no compensating control for wrong-REAL-account execution. REAL refusal must remain. |

`DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**.

---

## 9. Architectural decision record (proposed)

**ADR-STEP6-4B-ALT-001 — `ASSUMED-ACCOUNT-CONSISTENCY-V1` (proposed, not accepted)**

- **Original architecture:** authoritative Deriv identity binding
  (`DERIV-AUTH-ACCOUNT-BINDING-001`) — Deriv-authenticated attestation that the
  OAuth-selected account equals the BrowserOwner DTrader session account, with
  exact ID/type/currency, freshness, replay, revocation and session-generation
  binding.
- **Why externally blocked:** the officially documented Deriv surface (OAuth
  enumeration, OTP/options WebSocket, nickname, balance/portfolio, legacy
  authorize) has no session-identity or cross-session attestation mechanism; the
  published OpenAPI 3.1.0 contains zero occurrences of
  session/browser/challenge/attestation/selected-account
  (`STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md`); the Deriv support
  inquiry is drafted but not sent.
- **User-proposed `ASSUMED-ACCOUNT-CONSISTENCY-V1`:** rely on matching
  observations with exact ID/type/currency, strict validation, freshness/stability,
  invalidation on change, and binding to preparation and attempt.
- **Establishes:** the two observations currently agree on the three fields,
  fresh and stable, bound to preparation/attempt.
- **Does not establish:** authoritative Deriv identity; common ownership across
  contexts; that the click target cannot change.
- **Security consequences:** §5; DEMO B, REAL C.
- **DEMO impact:** possible with safeguards, only as an explicitly named assumption.
- **REAL impact:** unsuitable; DEMO-only gates remain.
- **Required controls:** separate policy capability; explicit assumption record;
  genuine readiness capability stays unimplemented; DEMO-only gates intact.
- **Required future implementation/testing (if separately authorized):**
  unit/negative tests for exact match/freshness/stability/invalidation; attempt
  binding; pre-click re-verification; capability branding/serialization;
  assertions that "assumed consistency ≠ authoritative identity".
- **Explicit outstanding risks:** wrong-account match, stale observation, switch
  between comparison and purchase, TOCTOU, mislabelling — §5.
- **Historical conclusions preserved:** Stage 4B audit verdict B and the
  external-blocker closure remain in force; not deleted or rewritten.

---

## 10. Required safeguards (if ever authorized)

1. Separate, explicitly named policy capability; never reuse the genuine one.
2. Every record carries `policy`, `establishes = observation_match`,
   `does_not_establish = authoritative_deriv_identity`,
   `deriv_auth_account_binding = OPEN — EXTERNAL`, `execution_authorized = false`
   until the separate policy gate.
3. DEMO-only; REAL disabled and its gates untouched.
4. Exact match on ID/type/currency after strict non-coercive validation.
5. TTL/skew/staleness + two independent stable observations.
6. Invalidation on selection change, session replacement, generation change,
   disconnect, owner replacement, expiry, revocation, instability.
7. Binding to preparation fingerprint and execution attempt.
8. Click-adjacent re-verification mandatory in `_do_purchase`.
9. No identity promotion in logs/UI/APIs/documents.
10. Tests: positive + negative for each safeguard, confusable cross-account
    cases, and a test asserting the record is never labelled identity.

---

## 11. Residual risk register

| ID | Risk | Severity | Status |
| --- | --- | --- | --- |
| R1 | Matching IDs across independent contexts without ownership proof | High | Accepted assumption; not code-mitigated |
| R2 | Stale observation | Medium | Reduced, not eliminated |
| R3 | Switch between comparison and purchase | High | Reduced at click; window not zero |
| R4 | Session replacement | Low | Mitigated structurally |
| R5 | Type/currency mismatch | Medium | Rejected |
| R6 | Selection race | Medium | Mitigated at intent level |
| R7 | Replay/revoked evidence | Low | Mitigated |
| R8 | Ownership ambiguity | High | Accepted; not mitigated |
| R9 | Browser under unintended account | High | Accepted; not mitigated |
| R10 | Wrong REAL account | Critical | **Not mitigated — REAL must remain disabled** |
| R11 | TOCTOU | High | Reduced only |
| R12 | Assumption mislabelled as identity | High | Prevent via separate capability and fields |

---

## 12. Architectural recommendation

1. Record `ASSUMED-ACCOUNT-CONSISTENCY-V1` as a **policy assumption**, not a
   resolution of `DERIV-AUTH-ACCOUNT-BINDING-001`.
2. Keep `DERIV-AUTH-ACCOUNT-BINDING-001` **OPEN — EXTERNAL**.
3. Do **not** authorize REAL execution (classification C).
4. Do **not** authorize DEMO execution in this audit; DEMO B may be considered
   only under separate authorization with §10 safeguards and explicit risk
   acceptance.
5. Do not create/expose a capability issuer now; genuine readiness stays
   unimplemented and fail-closed.
6. Keep all existing safeguards; no production check weakened.

---

## 13. Conditions for a subsequent implementation authorization

Only when **all**:
1. User explicitly accepts §5/§11 residual risks for DEMO.
2. The §9 decision record is accepted with historical conclusions preserved.
3. A separate explicitly named policy-capability design is reviewed/approved.
4. §10 safeguards are specified as testable requirements.
5. A separate authorization limits scope to DEMO and keeps REAL disabled.
6. `DERIV-AUTH-ACCOUNT-BINDING-001` remains documented OPEN — EXTERNAL.

No implementation is authorized by this audit.

---

## 14. Sources

- `docs/STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md`
- `docs/STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`
- `docs/STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md`
- `docs/STEP6_STAGE4A_SAFE_PRODUCTION_READINESS_INFRASTRUCTURE_FINAL_ACCEPTANCE_AUDIT.md`
- Stage 3A–3D acceptance evidence
- SAT: `super_ai_trader/authorization.py:281–563`; `execution.py:50,880–1094`;
  `step2_contract.py:314–316`; `desktop.py:115–149`;
  `account_evidence.py:119–196`; `account_identity_evidence.py`;
  `browser_owner.py`; `account_selection*.py`
- MambaFX: `src/index.js:173–204`;
  `src/preparation/manager/preparationManager.mjs:142,762`;
  `src/preparation/readiness/productionReadinessGuard.mjs`;
  `src/integration/accountIdentityVerifier.mjs`