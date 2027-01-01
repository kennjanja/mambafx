# STEP 6 — STAGE 4A CORRECTIVE 1
## F-1: STRICT PREPARATION-BINDING TYPE VALIDATION — IMPLEMENTATION REPORT

**Date:** 2026-12-30
**Authorization:** IMPLEMENT F-1 ONLY (closes the LOW-severity finding from the independent
Stage 4A acceptance audit, verdict B — CONDITIONALLY ACCEPTED).
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 1. Baseline verification

| Repo | Branch | HEAD | Match expected | Staged | Dirty (before) |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES | 0 | 106* |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | YES | 0 | 132 |

*SAT count includes the Stage 4A final acceptance audit doc created by the prior (read-only)
audit; SAT source/test/config was **not** modified by this corrective. No forcing, resetting or
discarding. Pre-existing dirty/untracked files preserved. No destructive Git; no staging,
commit, push, merge or rebase.

---

## 2. F-1 reproduction BEFORE correction

Independently reproduced against `mambafx/src/integration/accountIdentityVerifier.mjs`
(pre-fix SHA-256 `7A9FC34C…204B6A0`):

| Binding supplied (with evidence `login_id=CR1234, account_mode=DEMO, currency=USD, owner_id=owner-1, session_generation=1`) | Before |
| --- | --- |
| `{ target_account_id: ['CR1234'] }` | **ok: true** (array coerced by `String()` → "CR1234") |
| `{ target_account_id: { toString: () => 'CR1234' } }` | **ok: true** |
| `{ target_account_id: new String('CR1234') }` | **ok: true** |
| `{ session_generation: '1' }` (numeric string) | **ok: true** (`Number()` coerced) |
| `{ target_account_id: 1234 }` | ok: false (coerced "1234" ≠ "CR1234" — accidental) |

Root cause: the helper compared using `String(b[...])` / `Number(b[...])`, so non-string
binding values (arrays, custom-`toString` objects, `String` wrappers, numeric strings) could
compare equal to the real target and pass. No trust escalation (HMAC/identity unaffected) but
malformed bindings did not fail closed.

---

## 3. Exact code changes

**File:** `mambafx/src/integration/accountIdentityVerifier.mjs` — only
`checkPreparationBinding(evidence, binding, preparation=null)` was rewritten. `verify()` was
**not** modified (its call at line ~477 is unchanged: `checkPreparationBinding(evidence,
preparationBinding, preparation)`).

Strict type validation added at the top of the helper:
```js
const isStr = (v) => typeof v === 'string';
const isInt = (v) => Number.isInteger(v);
const malformed = (field) => ({ ok: false, reason: `preparation_binding_malformed:${field}` });
for (const field of ['target_account_id','target_account_type','target_currency','owner_id',
                     'preparation_id','preparation_fingerprint','contract_family',
                     'execution_attempt_id']) {
  if (field in b && b[field] !== undefined) { if (!isStr(b[field])) return malformed(field); }
}
if ('session_generation' in b && b.session_generation !== undefined) {
  if (!isInt(b.session_generation)) return malformed('session_generation');
}
```
Then the existing (unchanged semantics) exact comparisons run on the now-type-checked values.
An empty string for a supplied identity/prep field returns `preparation_binding_malformed:<field>`
for target id/type/currency/owner_id. The preparation-record coherence check now also requires
`typeof prep.preparation_id === 'string'` and `typeof prep.preparation_fingerprint === 'string'`.

**Removed coercive acceptance:** no `String(b[...])` / `Number(b[...])` on any *supplied* binding
value is used to accept it; coercion is only applied to the *evidence* fields being compared.

### Strict type rules (final)
| Field | Required type | Malformed outcome |
| --- | --- | --- |
| target_account_id | `typeof === 'string'` | `preparation_binding_malformed:target_account_id` |
| target_account_type | string | `preparation_binding_malformed:target_account_type` |
| target_currency | string | `preparation_binding_malformed:target_currency` |
| owner_id | string | `preparation_binding_malformed:owner_id` |
| preparation_id | string | `preparation_binding_malformed:preparation_id` |
| preparation_fingerprint | string | `preparation_binding_malformed:preparation_fingerprint` |
| contract_family | string | `preparation_binding_malformed:contract_family` |
| execution_attempt_id | string | `preparation_binding_malformed:execution_attempt_id` |
| session_generation | `Number.isInteger` | `preparation_binding_malformed:session_generation` |

Rejected: arrays, objects with custom `toString()`, `Number`, `Boolean`, `new String(...)`, and
`null` supplied for a string field. Correctly typed but unequal values keep existing outcomes
(`preparation_target_account_mismatch`, `..._account_type_mismatch`, `..._currency_mismatch`,
`preparation_owner_id_mismatch`, `preparation_session_generation_mismatch`).

### File hashes (after)
| File | Bytes | SHA-256 |
| --- | --- | --- |
| `mambafx/src/integration/accountIdentityVerifier.mjs` | 26,477 | `726441D86A436E52DB22BD82187445142684835B1DDB6FBBBC3C586C41EC3343` |
| `mambafx/tests/integration/step6Stage4AReadinessHardening.test.mjs` | 15,104 | `8E7353C9211F3357F92F5901413B266CDAF5220614BB1CEBDC301A5AB1B9F052` |

---

## 4. New tests (appended to `step6Stage4AReadinessHardening.test.mjs`)

19 new tests (17 pre-existing → 36 total), covering every required case:
1. array account ID · 2. object account ID with custom `toString()` · 3. number account ID ·
4. String-wrapper object · 5. non-string account type · 6. non-string currency ·
7. non-string owner ID · 8. non-integer session generation (1.5) · 9. numeric-string session
generation (`'1'`) · 10. malformed preparation ID · 11. malformed preparation fingerprint ·
12. malformed contract family · 13. malformed execution-attempt ID · 14. valid string/integer
bindings still succeed · 15. correctly typed mismatches keep existing outcomes · 16. malformed
binding does not advance replay/anchor · 17. a later correctly bound verification succeeds
after a malformed attempt; plus:
- audit reproduction test (array + custom-`toString` now fail closed with
  `preparation_binding_malformed:target_account_id`),
- null supplied account id fails closed.

Each malformed-type test asserts `ok === false` and `reason ===
preparation_binding_malformed:<field>`.

---

## 5. Verification ordering (preserved, unchanged)

`verify()` is unmodified. Order remains: schema → secret → HMAC → unavailable/identity → mode
agreement → freshness/expiry → revocation → replay → stability → **preparation binding** →
`recordReplay`/`saveAnchor` → VERIFIED. Binding still runs after all evidence checks and before
durable replay/anchor advancement.

---

## 6. Replay/anchor non-poisoning evidence

New test "malformed binding does not advance replay or anchor state" and "later correctly bound
verification still succeeds" prove: after a malformed binding rejection,
`store.seenReplay(evidence_id) === false` and `store.getAnchor(owner_id) === null`; a subsequent
correctly-bound verification of the same evidence proceeds (first observation → UNAVAILABLE,
second distinct observation → VERIFIED). Non-coercion does not change this ordering.

---

## 7. Regression suites (all five, exact)

| # | Command | Result | Exit |
| --- | --- | --- | --- |
| 1 | `node --test tests/integration/step6Stage4AReadinessHardening.test.mjs` | **36 passed, 0 failed** | 0 |
| 2 | `node --test tests/integration/phase49MockVerifierSafety.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/step6Stage4AReadinessHardening.test.mjs` | **78 passed, 0 failed** | 0 |
| 3 | `pytest tests/test_step6_stage3_stage_a_*.py tests/test_step6_stage3_stage_b_*.py tests/test_step6_stage3_stage_c_*.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **220 passed** | 0 |
| 4 | `pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | **46 passed** | 0 |
| 5 | `pytest tests/test_phase131_readiness.py tests/test_phase16_demo_readiness.py tests/test_verification_hosts_m8.py tests/test_verification_thread_ownership.py -q` | **73 passed, 4 subtests passed** | 0 |

Note: on the first run of suite 3 one HTTP test (`test_status_route_rejects_post`) raised the
already-documented Windows `ConnectionAbortedError (10053)` socket artifact; the same test
passes in isolation and suite 3 reran **220 passed, 0 failed**. This artifact is unrelated to the
MambaFX-only change (SAT source untouched) and is pre-existing/environmental.

---

## 8. Safety and compatibility preserved

- Evidence schema `mfx.deriv.account_identity.evidence.v1` unchanged (closed).
- HMAC-SHA256 verification timing-safe, unchanged.
- Replay, revocation, stability, freshness unchanged.
- Production mock/test verifier rejection and capability branding/forgery protections unchanged
  (suite 2: 78 pass).
- Stage A–D contracts and behavior unchanged (suite 3: 220 pass).
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
  `execution_authorized=false`; `purchase_capability=false`; SAT DISARMED; REAL disabled.
- No account navigation, browser switching, proposal, purchase or execution.
- No second OAuth / Deriv connection. `src/market_data/**` unchanged (empty diff).

---

## 9. Git preservation

| | Before | After |
| --- | --- | --- |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef…` | unchanged |
| SAT staged | 0 | 0 |
| SAT dirty | 106 | 107 (+1: this report) |
| MambaFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b0…` | unchanged |
| MambaFX staged | 0 | 0 |
| MambaFX dirty | 132 | 133 (+1: this report) |

Only two MambaFX files were modified/added by this corrective (verifier edited; test file
extended). Temporary `.audit_tmp` probes removed. No SAT source/test/config changed. No
dependency installed. No destructive Git commands; nothing staged or committed.

---

## 10. SHA-256 and byte-size equality of both report copies

Both copies verified byte-identical by `Get-FileHash -Algorithm SHA256` and file length; the
SHA-256 and byte size are recorded in the final summary (no hash-in-own-body).

---

**STOP. Stage 4B and Stage 5 NOT started.** Stage 4A remains conditionally accepted until F-1 is
independently verified and formally closed.
