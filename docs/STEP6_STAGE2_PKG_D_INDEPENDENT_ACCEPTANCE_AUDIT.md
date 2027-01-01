# STEP 6 — STAGE 2 — PKG-D — INDEPENDENT ACCEPTANCE AUDIT

**Date:** 2026-12-31

## 1. Claim under audit
PKG-D corrects F-2 (disabled route response) and F-3 (verifier exception indistinguishable from flag-off) with an explicit `state` contract, keeping the route disabled and all capability flags false.

## 2. Independent source inspection (`server.js`, current)
- L491–497 `baseIdentity()` — `deriv_account_identity:'UNAVAILABLE'`, `target_is_verified_identity:false`, `status:'UNAVAILABLE'`, `execution_authorized:false`, `purchase_capability:false`, `readiness_capability:false`.
- L503 `state:'DISABLED'` for flag-off (200 kept for compatibility).
- L527–533 state mapping → `VERIFIED_SIGNATURE` / `INVALID` / `STALE` / `OBSERVATION_*` / `UNAVAILABLE`.
- L552 `state:'INTERNAL_ERROR'`, `reason:'verification_internal_error'` (constant; no exception text/stack).
- L493, L496, L552 all use `baseIdentity()` → flags hard-false on every state.
- No `AUTHORITATIVE_IDENTITY_VERIFIED` literal anywhere.

## 3. Independent re-run (fresh)
| Command | Exit | Result |
|---|---|---|
| `node --check server.js` | 0 | syntax valid |
| `node .data/stage2_impl/pkg_d_test.mjs` | 0 | **16/16 pass** |
| live `GET /api/browser/identity` (old process) | — | **401** unauthenticated (unchanged) |

## 4. Safety invariant check
- Route stays **disabled by default**; no flag changed.
- Every response keeps `execution_authorized:false`, `purchase_capability:false`, `readiness_capability:false`, `target_is_verified_identity:false`.
- F-3: exception → safe constant `INTERNAL_ERROR`; no secret/stack exposure.
- No route activation performed (that is PKG-E).

## 5. Findings
No new defects. Note: the running MFX process (pid 24820) still runs pre-PKG-D code because PKG-D did not restart services; live behaviour is unchanged (401 unauth). Any activation must be accompanied by a restart authorisation (PKG-E).

## 6. Verdict
**A — ACCEPTED (PKG-D).** F-2 and F-3 corrected and independently verified. Proceed to PKG-E. Not the final Stage 2 acceptance.