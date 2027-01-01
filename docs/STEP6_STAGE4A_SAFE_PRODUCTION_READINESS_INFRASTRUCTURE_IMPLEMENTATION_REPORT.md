# STEP 6 — STAGE 4A
## SAFE PRODUCTION READINESS INFRASTRUCTURE — IMPLEMENTATION REPORT

**Date:** 2026-12-30
**Authorization:** IMPLEMENT STAGE 4A ONLY (per the accepted Stage 4 architecture audit,
architectural decision **B — PARTIALLY FEASIBLE**).
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 1. Baseline verification

| Repo | Branch | HEAD | Match expected | Dirty entries |
| --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES | 105 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | YES | 131 |

Both baselines were verified before any change and never forced or reset. No staging, commit,
push, merge or rebase was performed.

---

## 2. Initial readiness architecture (as found)

- **Production trust boundary (MambaFX):** `src/preparation/readiness/productionReadinessGuard.mjs`
  already provides `resolveProductionReadinessVerifier()` (production default), the
  module-private `genuine-readiness-verifier-v1` capability (private Symbol brand +
  private fields, WeakSet for the unavailable placeholder), mock-refusal, and **no exported
  generic capability issuer**. Existing tests: `phase49MockVerifierSafety.test.mjs` (13 pass).
- **Evidence carrier (MambaFX):** `src/integration/accountIdentityVerifier.mjs`
  (`AccountIdentityVerifier`, `IdentityEvidenceStore`, closed schema
  `mfx.deriv.account_identity.evidence.v1`, HMAC-SHA256, durable replay/revocation/stable-anchor
  via `node:sqlite`). Existing tests: `step6Stage3AccountIdentity.test.mjs` (29 pass).
- **SAT side:** `account_identity_evidence.py` (evidence producer), Stage 3A–3D modules and
  `server.py` routes; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`, `DERIV-AUTH-ACCOUNT-BINDING-001 =
  OPEN — EXTERNAL`.

**Gap found (safe, non-authorizing):** the evidence carrier had **no preparation binding** —
a verified evidence record could not be bound to a preparation id / fingerprint / contract
family / execution-attempt identity, nor checked against an expected target account identity.

---

## 3. Exact implementation changes

Only the MambaFX evidence verifier and a new focused test file were changed. The production
trust boundary (guard) was already compliant and was left unchanged.

### `mambafx/src/integration/accountIdentityVerifier.mjs` (modified)
- Added pure, exported helper **`checkPreparationBinding(evidence, binding, preparation=null)`**:
  - Fail-closed and additive: the evidence schema is **unchanged** (closed schema preserved).
  - Enforces expected account identity on the binding against the evidence exactly:
    `target_account_id` → `login_id`, `target_account_type` → `account_mode`,
    `target_currency` → `currency`, `owner_id`, `session_generation`.
    Any mismatch → `preparation_target_account_mismatch` /
    `preparation_target_account_type_mismatch` / `preparation_target_currency_mismatch` /
    `preparation_owner_id_mismatch` / `preparation_session_generation_mismatch`.
  - Validates preparation-scoped assertions (`preparation_id`, `preparation_fingerprint`,
    `contract_family`, `execution_attempt_id`): an empty value → `preparation_binding_empty:<k>`;
    a value inconsistent with a supplied preparation record (id + fingerprint) →
    `preparation_fingerprint_mismatch:<k>`; a preparation record missing id/fingerprint →
    `preparation_binding_missing:preparation_record`.
- Extended `AccountIdentityVerifier.verify(evidence, { nowMs, enforceStable,
  preparationBinding=null, preparation=null })` to enforce the binding **after** the HMAC /
  freshness / revocation / replay / stability checks and **before** the durable
  `recordReplay`/`saveAnchor` advancement — so a binding mismatch fails closed
  (`REJECTED`) without poisoning the durable anchor or replay table.
- No schema change; no promotion of carrier integrity to identity; `_result` continues to
  carry `execution_authorized:false`, `purchase_capability:false`.

### NEW: `mambafx/tests/integration/step6Stage4AReadinessHardening.test.mjs` (17 tests)
Covers production trust boundary (mock refusal, no generic issuer, serialized/copied capability
rejection, no-verifier UNAVAILABLE), preparation binding (match, fingerprint mismatch, empty,
target id/type/currency mismatch, owner/generation mismatch, verify-time enforcement before
anchor advancement), carrier-vs-identity distinction, invalid HMAC, missing secret, and
Stage A–D guard regression. Every test explicitly distinguishes carrier integrity from
authoritative Deriv identity.

Files changed/added:
| File | Status | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `mambafx/src/integration/accountIdentityVerifier.mjs` | modified (additive) | 25,276 | `7A9FC34CAFD34876669D121DD525B4398B467E32EBD99F04E2BD0797A204B6A0` |
| `mambafx/tests/integration/step6Stage4AReadinessHardening.test.mjs` | new | 9,800 | `926D94FB17BBDBA7F25D123DAD04930F11612655AF440053B60FC5E0A7D7F51B` |
| `mambafx/src/preparation/readiness/productionReadinessGuard.mjs` | unchanged (verified compliant) | 11,119 | `9381C9D8B9DB57FC6DAE4826FCDA2A2E1CF204C900FB411D5B3589ACEB6DEB82` |

No SAT source/test/config changed (0 edits). No dependency installed.

---

## 4. Capability-security guarantees (verified)

- Production rejects mock/test verifiers (`MOCK_REFUSED`); test mocks only via explicit
  `createTestMockVerifierInjection()` + `mode:'test'` (never an env var).
- **No exported generic capability issuer** — production accepts only a module-private branded
  capability or its own WeakSet unavailable placeholder.
- Serialized/copied/forged capabilities are not trusted (`isGenuineReadinessVerifierCapability`
  false; `resolveProductionReadinessVerifier` → `UNAVAILABLE`).
- Frontend / strategies / arbitrary callers cannot mint capabilities.
- No substitute verifier treats observation as identity proof.
- Fail-closed when authoritative evidence is unavailable.

---

## 5. Evidence-carrier security

Unchanged and preserved: HMAC-SHA256 independent recomputation (timing-safe), closed-schema
validation, skew/expiry/staleness, durable replay, session/owner-generation binding, provenance,
durable revocation, stable-observation anchoring, restart recovery. **HMAC proves carrier
integrity/provenance between trusted components — NOT Deriv account identity.** Added the
preparation-binding check (section 3) as an additional non-authorizing gate.

---

## 6. Preparation binding

Now supported (additive, verifier-side): bind evidence to expected preparation id / canonical
fingerprint / contract family / execution-attempt identity and to the expected target account
id / type / currency, owner_id and session_generation. Any change in account, session, owner
generation, preparation fingerprint or relevant evidence causes rejection
(`preparation_*_mismatch`). Existing Stage A–D contracts were not changed; invalid data is
never silently repaired.

---

## 7. Revocation and lifecycle

Handled fail-closed by existing mechanisms plus the new binding: browser disconnect / owner
restart / generation change / manual account change / new accepted intent / supersession /
account id-type-currency mismatch / stale observation / evidence expiry / HMAC failure / replay
/ preparation replacement / fingerprint mismatch / uncertain selection result / SAT restart.
Missing or uncertain evidence remains UNAVAILABLE.

---

## 8. Tests and exact results

| Command | Result | Exit |
| --- | --- | --- |
| `node --test tests/integration/step6Stage4AReadinessHardening.test.mjs` (MambaFX) | **17 passed, 0 failed** | 0 |
| `node --test tests/integration/phase49MockVerifierSafety.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/step6Stage4AReadinessHardening.test.mjs` | **59 passed, 0 failed** | 0 |
| `node --test tests/integration/step6Stage3AccountIdentity.test.mjs` (post-patch regression) | **29 passed, 0 failed** | 0 |
| SAT Stage A–D regression: `pytest tests/test_step6_stage3_stage_a_*.py tests/test_step6_stage3_stage_b_*.py tests/test_step6_stage3_stage_c_*.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **220 passed** | 0 |
| SAT identity-evidence regression: `pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | **46 passed** | 0 |
| SAT readiness/verification regression: `pytest tests/test_phase131_readiness.py tests/test_phase16_demo_readiness.py tests/test_verification_hosts_m8.py tests/test_verification_thread_ownership.py -q` | **73 passed, 4 subtests passed** | 0 |

No pre-existing failures were observed in the executed commands. No live browser interaction,
account switching, proposal, purchase or trading was performed. No dependency installed.

---

## 9. Git preservation

- SAT: branch/HEAD unchanged (`639da7ef…`), pre-existing modifications and untracked files
  preserved; no SAT source/test changed by this work.
- MambaFX: branch/HEAD unchanged (`50a700b0…`), pre-existing modifications preserved; the
  verifier is a pre-existing untracked file that was edited additively, plus one new untracked
  test file.
- `src/market_data/**` untouched (its `??` untracked entries are pre-existing and not modified
  by this work).
- No destructive Git commands; no staging, commit, push, merge or rebase. Temporary `.audit_tmp`
  directories removed.

---

## 10. Remaining limitations

- **Authoritative Deriv account identity remains UNAVAILABLE.** The verifier proves carrier
  integrity + observation stability + preparation binding — not that the BrowserOwner account
  is cryptographically bound to the MambaFX OAuth identity.
- Preparation binding is verifier-side and additive; evidence schema is intentionally unchanged
  (closed), so preparation-scoped expectations are asserted via the caller-supplied binding and
  checked against the supplied preparation record, not embedded in the signed payload.
- Structural: shared HMAC secret SAT↔MambaFX authenticates the carrier, not Deriv identity.
- No live account switching / real browser verification performed (correct: not authorized).

---

## 11. Explicit identity-binding blocker

`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL` — the decisive blocker for authoritative
identity-attesting production readiness. No Deriv identity attestation was invented or
simulated.

Preserved invariants:
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- SAT remains DISARMED; REAL disabled; no genuine DEMO purchase authorized
- No `ACCOUNT_SYNCHRONIZED` / `DERIV_ACCOUNT_IDENTITY_VERIFIED` claim

---

## 12. SHA-256 and byte-size verification of both report copies

This report is written byte-identically to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE4A_SAFE_PRODUCTION_READINESS_INFRASTRUCTURE_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE4A_SAFE_PRODUCTION_READINESS_INFRASTRUCTURE_IMPLEMENTATION_REPORT.md`

Both copies verified byte-identical by `Get-FileHash -Algorithm SHA256` and file length; the
SHA-256 and byte size are recorded in the final summary (consistent with prior reports to avoid
a hash-in-own-body circularity).

---

**STOP. Stage 4B and Stage 5 have NOT been started.** Await independent Stage 4A acceptance.
