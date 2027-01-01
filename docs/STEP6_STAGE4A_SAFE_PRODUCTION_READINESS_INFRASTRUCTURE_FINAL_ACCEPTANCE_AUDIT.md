# STEP 6 — STAGE 4A
## SAFE PRODUCTION READINESS INFRASTRUCTURE — INDEPENDENT FINAL ACCEPTANCE AUDIT

**Mode:** STRICTLY READ-ONLY (no source, test, config or report modified; probes removed)
**Date:** 2026-12-30
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## VERDICT

## **B — CONDITIONALLY ACCEPTED**

The Stage 4A infrastructure is sound, fail-closed and correctly scoped: production rejects
mock/test verifiers, there is no generic capability issuer, serialized/forged capabilities are
untrusted, HMAC is never treated as Deriv identity, the preparation binding is enforced after
evidence checks and before durable replay/anchor advancement, and a mismatch does not poison
durable state. All 17 new tests plus 59 MambaFX and 339 SAT regression tests pass, and all
safety invariants hold.

One **remediable, low-severity** defect was found (§6, F-1): `checkPreparationBinding` coerces
binding values with `String(...)` instead of requiring primitive strings. A non-string binding
value (e.g. `['CR1234']` or `{toString:()=> 'CR1234'}`) compares equal to the correct target and
**passes** the binding check. It cannot forge evidence (the HMAC + identity checks are
unaffected) and does not widen trust, but it is a type-strictness gap in the new binding helper.
A small hardening fix and one test would close it. Hence B, not A.

---

## 1. Baseline verification

| Repo | Branch | HEAD | Match expected | Staged | Dirty entries |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES | 0 | 105 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | YES | 0 | 132 |

No staging, commit, push, merge, rebase or destructive Git command. Pre-existing dirty and
untracked files preserved (the SAT `src/market_data` entry is a pre-existing untracked item).
Pre-existing stashes exist on other branches and were not touched.

---

## 2. Implementation verification (independent)

### File hashes (measured)
| File | Bytes | SHA-256 |
| --- | --- | --- |
| `mambafx/src/integration/accountIdentityVerifier.mjs` | 25,276 | `7A9FC34CAFD34876669D121525B4398B467E32EBD99F04E2BD0797A204B6A0` |
| `mambafx/tests/integration/step6Stage4AReadinessHardening.test.mjs` | 9,800 | `926D94FB17BBDBA7F25D123DAD04930F11612655AF440053B60FC5E0A7D7F51B` |
| `mambafx/src/preparation/readiness/productionReadinessGuard.mjs` | 11,119 | `9381C9D8B9DB57FC6DAE4826FCDA2A2E1CF204C900FB411D5B3589ACEB6DEB82` |

### `checkPreparationBinding(evidence, binding, preparation=null)` (line 307)
Confirmed behaviour by source reading and independent probes:
- Fail-closed: `binding=null` → `ok:true no_binding_requested`; `binding` present without
  evidence → `preparation_binding_no_evidence`; missing evidence field →
  `preparation_binding_missing:<k>`; mismatch → `preparation_target_account_mismatch` /
  `..._account_type_mismatch` / `..._currency_mismatch` / `preparation_owner_id_mismatch` /
  `preparation_session_generation_mismatch`; empty prep value → `preparation_binding_empty:<k>`;
  prep-record inconsistency → `preparation_fingerprint_mismatch:<k>`; prep record missing id or
  fingerprint → `preparation_binding_missing:preparation_record`.
- Exact comparison of account id/type/currency (case-normalized `.trim().toUpperCase()`), and
  of `owner_id` (case-sensitive) and `session_generation` (numeric). Probes confirmed
  `owner_id` case mismatch rejected and correct values accepted.
- Preparation-scoped keys `preparation_id`, `preparation_fingerprint`, `contract_family`,
  `execution_attempt_id` validated against a supplied preparation record.
- Optional binding cannot silently bypass: when `preparationBinding` is null the check is a
  no-op, but the evidence checks in `verify()` are unaffected; when supplied, every provided
  field is enforced.
- A fabricated preparation record can only satisfy prep-scoped equality; it cannot satisfy the
  HMAC or the identity checks (`verify()` rejects bad HMAC with `signature_invalid` even with a
  fabricated preparation — probe confirmed).
- **Ordering:** binding is evaluated at line 477, after schema/HMAC/freshness/revocation/replay/
  stability (lines 377–471) and before `recordReplay`/`saveAnchor` (lines 487–497). A mismatch
  returns before any durable write — probe confirmed `seenReplay===false` and `getAnchor===null`
  after a binding mismatch, and a subsequent correctly bound call still worked (not poisoned).
- Evidence schema (`mfx.deriv.account_identity.evidence.v1`) is unchanged (closed schema); no
  Stage A–D contract modified (SAT `git diff` shows no changes attributable to this work).
- `_result` always returns `execution_authorized:false`, `purchase_capability:false`.

---

## 3. Production capability security (independent)

- `productionReadinessGuard.mjs` exports contain **no** issue/mint/create-genuine/mark-genuine
  function (probe enumerated export names). `resolveProductionReadinessVerifier` remaining the
  sole boundary.
- Mock/test verifiers rejected in production (`MOCK_REFUSED`); test injection only via
  `createTestMockVerifierInjection()` + `mode:'test'`.
- Serialized/copied/forged capability objects rejected (`isGenuineReadinessVerifierCapability`
  false; resolution → `UNAVAILABLE`).
- Missing authoritative identity → readiness stays `UNAVAILABLE` (no verifier → UNAVAILABLE;
  unavailable placeholder `ready:false`).
- HMAC-valid evidence remains carrier integrity only; `IDENTITY_STATUS.VERIFIED` carries
  `execution_authorized:false`, `purchase_capability:false`.
- No new HTTP route or caller path added (SAT `server.py` diff is pre-existing Stage work, not
  introduced by 4A; the binding helper is called only from `verify()`).

---

## 4. Safety invariants (independent)

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` (evidence producer + comparison + recovery).
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`.
- `execution_authorized = false`, `purchase_capability = false` on every verifier result.
- `execution.EXECUTION_ENABLED == False` (REAL disabled).
- `account_selection.SUCCESS_STATE == STATE_SELECTED_UNVERIFIED` (observation-only).
- SAT DISARMED (guarded by accepted tests).
- No genuine DEMO purchase/execution; no account-selection navigation introduced by 4A; no
  second OAuth/Deriv connection; `src/market_data/**` unchanged; strategy-owned stake and
  UNCERTAIN handling untouched.

---

## 5. Test verification (rerun independently, exact)

| Command | Result | Exit |
| --- | --- | --- |
| `node --test tests/integration/step6Stage4AReadinessHardening.test.mjs` | **17 passed, 0 failed** | 0 |
| `node --test tests/integration/phase49MockVerifierSafety.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/step6Stage4AReadinessHardening.test.mjs` | **59 passed, 0 failed** | 0 |
| `pytest tests/test_step6_stage3_stage_a_*.py tests/test_step6_stage3_stage_b_*.py tests/test_step6_stage3_stage_c_*.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **220 passed** | 0 |
| `pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | **46 passed** | 0 |
| `pytest tests/test_phase131_readiness.py tests/test_phase16_demo_readiness.py tests/test_verification_hosts_m8.py tests/test_verification_thread_ownership.py -q` | **73 passed, 4 subtests passed** | 0 |

All reported counts reproduced exactly. No failures; no pre-existing failures in these suites.
No code was modified to make tests pass.

---

## 6. Findings

### F-1 — LOW severity — type coercion in `checkPreparationBinding`
**File:** `mambafx/src/integration/accountIdentityVerifier.mjs`, lines 314–336 (and 343–345).

Binding values are coerced with `String(b.target_account_id)` / `Number(b.session_generation)`
rather than being type-checked. Independent probe:
- `{ target_account_id: ['CR1234'] }` → **ok: true** (array coerces to "CR1234")
- `{ target_account_id: { toString: () => 'CR1234' } }` → **ok: true**
- `{ target_account_id: 'CR9999' }` → ok: false (correct)
- `{ target_account_id: ['CR9999'] }` → ok: false

**Impact:** No trust escalation or evidence forgery — HMAC, identity and stability checks are
unaffected, and a caller-supplied binding is an assertion, not a trust source. The defect is
that a malformed (non-string/non-integer) binding is accepted rather than failing closed, which
contradicts the "malformed binding fields must fail closed" requirement.

**Remediation (small, additive):** require primitive types — `typeof b.target_account_id ===
'string'` (and same for account type/currency/owner_id/preparation_* keys), and
`Number.isInteger(b.session_generation)`; any other type → fail closed
(`preparation_binding_malformed:<k>`). Add one test asserting an array/object binding value is
rejected.

### No other findings
All other requirements (fail-closed on missing/mismatched fields, exact id/type/currency
comparison, owner/generation binding, preparation-record validation, ordering before durable
write, non-poisoning, no generic issuer, mock rejection, safety invariants, preservation) were
independently verified.

---

## 7. Repository preservation and report verification

- No destructive Git commands; no staging (staged=0 both repos), no commits, pushes, merges or
  rebases.
- Existing dirty/untracked work preserved; SAT `dirty=105`, MambaFX `dirty=132`.
- No SAT source changed by 4A (the `git diff` entries in `super_ai_trader/*.py` are pre-existing
  Stage A–D work present before this authorization).
- No dependency installed.
- Report SHA-256 verified **exactly** in both repos:
  `5B22D9EBA99F19CCC29471CDD40931BBB54BBC4C1648B64529494FF039DFBF04`, 11,368 bytes,
  byte-identical between `super-ai-trader/docs` and `mambafx/docs`.

---

## 8. Decision and required remediation

**Verdict: B — CONDITIONALLY ACCEPTED.**

Stage 4A safe infrastructure is sound and correctly scoped; the single low-severity type-coercion
gap (F-1) is remediable with a small additive hardening + one test. No critical or high-severity
violation. No corrective implementation was performed in this read-only audit.

Required to reach A: implement the string/integer type-strictness check in
`checkPreparationBinding` (fail-closed `preparation_binding_malformed`), add the malformed-binding
test, rerun the five suites, and update the report.

---

## 9. Preservation / STOP

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- SAT DISARMED; REAL disabled; no genuine DEMO purchase or execution
- No production readiness enabled; no Stage 4B or Stage 5 started

Both copies of this audit report are identical; SHA-256 and byte size are recorded in the final
report summary (no hash-in-own-body).

**STOP.**
