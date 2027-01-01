# STEP 6 — STAGE 4A CORRECTIVE 1
## INDEPENDENT CORRECTIVE ACCEPTANCE AUDIT — F-1 STRICT PREPARATION-BINDING TYPE VALIDATION

**Mode:** STRICTLY READ-ONLY (no source, test, config or report modified; temporary probes removed)
**Date:** 2026-12-30
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## VERDICT

## **A — F-1 RESOLVED; STAGE 4A COMPLETE AND ACCEPTED**

---

## 1. Baseline verification

| Repo | Branch | HEAD | Match expected | Staged | Dirty |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES | 0 | 107 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | YES | 0 | 134 |

No repository contents altered; staged=0 both repos.

---

## 2. Correction verified (independent source inspection)

`mambafx/src/integration/accountIdentityVerifier.mjs` (SHA-256
`726441D86A436E52DB22BD82187445142684835B1DDB6FBBBC3C586C41EC3343`, 26,477 B):

`checkPreparationBinding(evidence, binding, preparation=null)` now performs strict primitive-type
validation (lines 313–335):
- `isStr = (v) => typeof v === 'string'` applied to `target_account_id`, `target_account_type`,
  `target_currency`, `owner_id`, `preparation_id`, `preparation_fingerprint`, `contract_family`,
  `execution_attempt_id` (for each supplied, non-`undefined` field).
- `Number.isInteger(v)` for `session_generation` (supplied field) — no `Number()/String()`
  coercion on supplied binding values.
- Any malformed supplied value returns `{ ok:false, reason:
  'preparation_binding_malformed:<field>' }`.
- Correctly typed mismatches retain existing outcomes (`preparation_target_account_mismatch`,
  `preparation_target_account_type_mismatch`, `preparation_target_currency_mismatch`,
  `preparation_owner_id_mismatch`, `preparation_session_generation_mismatch`).
- Empty-string supplied identity values → `preparation_binding_malformed:<field>`; empty prep
  values → `preparation_binding_empty:<k>`; preparation record coherence requires primitive
  string `preparation_id`/`preparation_fingerprint`.

Test file `step6Stage4AReadinessHardening.test.mjs` (SHA-256 `8E7353C9211F3357F92F5901413B266CDAF5220614BB1CEBDC301A5AB1B9F052`, 15,104 B).

---

## 3. Independent reproduction of the original vulnerabilities (all fail closed)

Probed directly against the current module (read-only):

| Input | Result |
| --- | --- |
| `['CR1234']` | `ok:false preparation_binding_malformed:target_account_id` ✅ |
| `{toString: () => 'CR1234'}` | `ok:false preparation_binding_malformed:target_account_id` ✅ |
| `new String('CR1234')` | `ok:false preparation_binding_malformed:target_account_id` ✅ |
| `session_generation: '1'` | `ok:false preparation_binding_malformed:session_generation` ✅ |
| `null` id | `preparation_binding_malformed:target_account_id` ✅ |
| `1234` number id | `preparation_binding_malformed:target_account_id` ✅ |
| `true` account type | `preparation_binding_malformed:target_account_type` ✅ |
| `42` preparation_id | `preparation_binding_malformed:preparation_id` ✅ |
| `{}` preparation_fingerprint | `preparation_binding_malformed:preparation_fingerprint` ✅ |
| `false` contract_family | `preparation_binding_malformed:contract_family` ✅ |
| `['a']` execution_attempt_id | `preparation_binding_malformed:execution_attempt_id` ✅ |
| `7` owner_id | `preparation_binding_malformed:owner_id` ✅ |
| `['USD']` currency | `preparation_binding_malformed:target_currency` ✅ |
| `1.5` / `null` session_generation | `preparation_binding_malformed:session_generation` ✅ |
| `undefined` field (not supplied) | treated as not supplied → allowed ✅ |
| valid primitive bindings | `ok:true preparation_binding_ok` ✅ |
| correctly typed mismatch `'CR9999'` | `preparation_target_account_mismatch` ✅ |

---

## 4. Verification ordering and state safety (independent)

`verify()` is unchanged: schema (378) → secret (382) → HMAC (387) → unavailable/identity →
mode agreement → freshness/expiry → revocation → replay → stability → **preparation binding
(477)** → `recordReplay`/`saveAnchor` (487–497) → VERIFIED.

Independent probes confirmed:
- A malformed binding is rejected `preparation_binding_malformed:target_account_id` with
  `store.seenReplay(evidence_id) === false` and `store.getAnchor(owner_id) === null`.
- The same evidence later verified with a correctly bound primitive still works:
  first stable observation → `UNAVAILABLE`; a second distinct observation → `VERIFIED`
  (`execution_authorized:false`, `purchase_capability:false`).
- With an existing anchor from observation 1, a malformed binding on observation 2 is rejected
  and the durable anchor is **unchanged**; observation 2's replay entry is not advanced.

---

## 5. Regression results (independently rerun, exact)

| # | Command | Result | Exit |
| --- | --- | --- | --- |
| 1 | `node --test tests/integration/step6Stage4AReadinessHardening.test.mjs` | **36 passed, 0 failed** | 0 |
| 2 | `node --test tests/integration/phase49MockVerifierSafety.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/step6Stage4AReadinessHardening.test.mjs` | **78 passed, 0 failed** | 0 |
| 3 | `pytest tests/test_step6_stage3_stage_a_*.py tests/test_step6_stage3_stage_b_*.py tests/test_step6_stage3_stage_c_*.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **220 passed** | 0 |
| 4 | `pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | **46 passed** | 0 |
| 5 | `pytest tests/test_phase131_readiness.py tests/test_phase16_demo_readiness.py tests/test_verification_hosts_m8.py tests/test_verification_thread_ownership.py -q` | **73 passed, 4 subtests passed** | 0 |

**ConnectionAbortedError (10053) investigation:** the Stage C HTTP test file was run 5 times in a
row — **14 passed each run, exit 0, 5/5 clean**; earlier the same test passed in isolation and on
suite rerun. The failure observed once previously is a transient Windows TCP reset during the
harness socket teardown (`send_json` on a `ThreadingHTTPServer` connection aborted by the client),
not a reproducible test defect and unrelated to the MambaFX-only corrective (SAT source
unchanged). It is recorded here honestly; it did not reproduce in this audit.

---

## 6. Preservation and safety

- SAT source/tests unchanged by this corrective (SAT `git diff` entries in `super_ai_trader/*.py`
  are pre-existing Stage A–D work present before the authorization; added docs only).
- No dependency installed. No destructive Git; no staging (staged=0), no commits, pushes, merges
  or rebases.
- `src/market_data/**` unchanged (empty diff both repos).
- All previous modifications and untracked files preserved (SAT dirty 107, MambaFX dirty 134).
- No live account switching, trading or purchases.
- Invariants verified at runtime: `EXECUTION_ENABLED=False`, `SUCCESS_STATE=SELECTED_UNVERIFIED`,
  `DERIV_ACCOUNT_IDENTITY=UNAVAILABLE`, `ACCOUNT_BINDING_STATUS=OPEN — EXTERNAL`; SAT DISARMED;
  REAL disabled.

**Report hash discrepancy (recorded faithfully):** the authorization stated the implementation
report SHA-256 `D8A9E43B…34D0A9`, 12,137 bytes. The report that exists in both repos is
`5FF129B7D2454FBB1FD439B81EB440923758D80A5A90812CCB0DAE06DFCC09E8` (10,467 bytes), byte-identical
between `super-ai-trader/docs` and `mambafx/docs`. A full-tree scan of both repositories found
**no file** whose SHA-256 begins `D8A9E43B`. The report artifact exists, is authentic, and is
identical in both repos; the stated expected hash did not match any file. This is a
record-keeping discrepancy only, not an implementation or safety defect.

---

## 7. Decision

**A — F-1 RESOLVED; STAGE 4A COMPLETE AND ACCEPTED.**
All corrective requirements (strict type validation, deterministic
`preparation_binding_malformed:<field>`, preserved mismatch outcomes, preserved ordering,
replay/anchor non-poisoning, later valid verification success, all five regression suites,
preservation and safety invariants) pass independently. No critical, high or remediable-scope
defect remains open.

---

## 8. STOP

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- SAT remains DISARMED; REAL disabled; no genuine DEMO execution; no purchases.
- Stage 4B and Stage 5 are **not** started and must not begin without separate authorization.

Both copies of this audit report are identical; SHA-256 and byte size are recorded in the final
report summary (no hash-in-own-body).
