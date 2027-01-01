# STEP 6 — STAGE 2 — PKG-C — PRODUCTION PREPARATION-BINDING ENFORCEMENT IMPLEMENTATION REPORT

**Package:** PKG-C (fixes D-3 MEDIUM — preparation binding had no production caller)
**Date:** 2026-12-31
**Scope:** MFX `src/preparation/manager/preparationManager.mjs` only.

---

## 1. Defect (confirmed)

- `checkPreparationBinding()` (accountIdentityVerifier.mjs 307–385) was only invoked by `verify()` (line 504) and tests.
- The production preparation pipeline (`preparationManager.mjs`) uses the **readiness** verifier, not the identity verifier; the preparation decision point (`const target = result && result.ready ? READY : NOT_READY`, line ~767) accepted readiness **without any account-identity binding**.
- The readiness-verifier path is the real production preparation boundary.

## 2. Change

File: `C:\Users\Administrator\mambafx\src\preparation\manager\preparationManager.mjs`

- **Before:** 49894 B. **After:** 54922 B.
- SHA-256 after: `cae05a3d106eab69fef869623e68eae00150bc19de3b9a732482a518392fae17`

Implementation:

1. Constructor accepts optional `identityBindingProvider`.
2. New module-scope `_evaluateIdentityBinding(provider, normalized, managerOwnerId)` — strict, fail-closed:
   - missing provider → `identity_binding_unavailable`
   - missing/!object evidence → `identity_binding_missing_evidence`
   - missing binding → `identity_binding_missing_binding`
   - required string keys (`target_account_id`, `target_account_type`, `target_currency`, `owner_id`) must be non-empty strings → else `identity_binding_missing:<k>` / malformed
   - `session_generation` must be an integer
   - exact comparisons: target_account_id↔login_id, target_account_type↔account_mode, target_currency↔currency, owner_id, session_generation (all trim+upper)
   - DEMO-only: `account_mode === DEMO && is_virtual === true` → else `preparation_account_mode_not_demo` (REAL prohibited)
   - revoked evidence → `preparation_evidence_revoked`
   - normalized instruction `account_mode`/`currency` must agree with evidence
3. Decision boundary: when `_production_mode === true || identityBindingProvider !== null`, a ready result is only published if `_evaluateIdentityBinding(...).ok`; otherwise target becomes `NOT_READY` and `failure_reason` carries the safe reason code.
4. **Binding success is NEVER execution authorization**: the result's `execution_authorized` remains governed by SAT; `READY` is not `EXECUTE`.

Compatibility: if **no provider** is supplied and not in production mode, behaviour is unchanged (optional-by-omission preserved only where genuinely safe). In production mode a missing provider fails closed.

## 3. Test evidence (isolated temp SQLite DB per case; mock readiness verifier; no production DB)

| Command | Exit | Result |
| --- | --- | --- |
| `node .data/stage2_impl/pkg_c_test.mjs` | 0 | **15/15 pass** |
| `node --test tests/preparation/phase48Preparation.test.mjs` (existing) | 0 | **23/23 pass** (no regression) |

PKG-C negative/positive cases (all pass):
P1 no provider (non-prod baseline) → READY; P2 provider→null → NOT_READY; P3 missing evidence; P4 missing binding; P5 wrong account; P6 wrong mode; P7 wrong currency; P8 wrong owner; P9 wrong generation; P10 malformed binding; P11 revoked evidence; P12 REAL prohibited; P13 valid binding → READY and **execution_authorized !== true**; P14 no-provider baseline unchanged.

## 4. Changed-file manifest

| File | Before | After |
|---|---|---|
| `C:\Users\Administrator\mambafx\src\preparation\manager\preparationManager.mjs` | 49894 B | 54922 B / `cae05a3d106eab69fef869623e68eae00150bc19de3b9a732482a518392fae17` |

## 5. Known limitations

- The instruction schema (closed field list) has **no** `account_id` / BrowserOwner owner_id / session_generation fields; the binding arrives via the injected provider (the account-observation context), not from the instruction. This preserves the closed schema and avoids a second identity system.
- Provider wiring in the running process is a deployment concern; the manager fails closed in production when it is absent.
- PKG-C does not address PKG-D/E.

## 6. Security analysis

- Fail-closed everywhere: any missing/malformed/mismatched input → NOT_READY with a constant reason (never exception text).
- REAL prohibited at the binding boundary.
- No execution authority introduced (READY ≠ EXECUTE).
- No secret exposure; provider is injected, not a config file.

## 7. Recommendation

Independent PKG-C acceptance review. Baseline interop note: when a caller is updated to use preparation as idle memory, it implements the provider contract.
