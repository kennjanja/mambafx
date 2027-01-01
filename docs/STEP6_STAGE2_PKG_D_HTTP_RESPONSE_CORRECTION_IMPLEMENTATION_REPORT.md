# STEP 6 — STAGE 2 — PKG-D — HTTP RESPONSE CORRECTION IMPLEMENTATION REPORT

**Package:** PKG-D (fixes F-2 LOW and F-3 LOW)
**Date:** 2026-12-31
**Scope:** MFX `server.js` identity route only. **Route remains disabled.**

---

## 1. Defects
- **F-2:** disabled identity route returned HTTP 200 with no explicit disabled *state*.
- **F-3:** internal verifier exception was indistinguishable from feature-disabled (same body), and there was no safe operational state for it.

## 2. Change (server.js identity route, ~L478–560)

Added an explicit, fail-closed `state` contract. States: `DISABLED`, `UNAVAILABLE`, `INVALID`, `STALE`, `OBSERVATION_MATCHED`, `OBSERVATION_MISMATCHED`, `VERIFIED_SIGNATURE`, `INTERNAL_ERROR`.
- **No `AUTHORITATIVE_IDENTITY_VERIFIED`** (and the literal removed from comments).
- All capability flags hard-false on every state: `execution_authorized:false`, `purchase_capability:false`, `readiness_capability:false`; `target_is_verified_identity:false`; `deriv_account_identity:'UNAVAILABLE'` except `EVIDENCE_VERIFIED`-equivalent is **not** used — state `VERIFIED_SIGNATURE` keeps `ok:true` only for carrier integrity.
- **F-2:** flag off → `state:'DISABLED'`, `reason:'identity_evidence_disabled'`, HTTP **200** (kept for backward compatibility; no client consumes this route) with unambiguous `state`.
- **F-3:** `catch` → `state:'INTERNAL_ERROR'`, `reason:'verification_internal_error'` (constant; never exception text/stack/secret).
- `store.close()` in `finally`.
- Default remains **DISABLED** (`MAMBAFX_IDENTITY_EVIDENCE_ENABLED !== '1'`).

Changed: 55845 → 60823 bytes. SHA-256 after: `4df1b7e46e33f96e43f07447265515aa802895685c5a4cff066dc2e7f1dddbf8`.

## 3. Test evidence (isolated harness; running MFX not restarted)
| Command | Exit | Result |
|---|---|---|
| `node --check server.js` | 0 | syntax valid |
| `node .data/stage2_impl/pkg_d_test.mjs` | 0 | **16/16 pass** |
| live `GET /api/browser/identity` (old process) | — | **401** unauthenticated |

PKG-D test cases: S1 state enum terms; S2 no authoritative state; S3 capability flags hard false; S4 disabled flag default; S5 internal-error constant only; M1–M9 state mapping (VERIFIED→VERIFIED_SIGNATURE; signature→INVALID; expired/replay/revoked→STALE; match/mismatch→OBSERVATION_*; else UNAVAILABLE; never authoritative); A1 unauth 401; A2 disabled explicit state 200 with flags false.

## 4. Known limitations
- The **running** MFX pid 24820 still executes the pre-PKG-D `server.js` (no restart performed). Live behaviour remains 401 unauth. PKG-E evaluates activation and restart requirement.

## 5. Safety analysis
- No execution authority: all capability flags false on every state.
- Fail-closed: unknown outcomes map to `UNAVAILABLE`; exception → `INTERNAL_ERROR` constant.
- No secret/stack exposure.

## 6. Recommendation
Independent PKG-D acceptance review. Proceed to PKG-E only after acceptance.