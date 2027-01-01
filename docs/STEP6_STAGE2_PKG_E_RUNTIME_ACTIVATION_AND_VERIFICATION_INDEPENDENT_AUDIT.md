# STEP 6 — STAGE 2 — PKG-E — RUNTIME ACTIVATION AND VERIFICATION — INDEPENDENT READ-ONLY ACCEPTANCE AUDIT

**Date:** 2026-12-31
**Auditor:** independent read-only re-check of the PKG-E runtime activation attempt.

---

## 0. Verdict

**VERDICT: B — PARTIALLY VERIFIED**

Reason: the accepted PKG-E implementation is sound, but the **runtime activation could not be performed** because the procedure the accepted code requires is **incomplete** — the route reads a bearer-token env name (`SUPER_AI_TRADER_TOKEN`) that **does not exist in MFX**, and SAT rejects the token MFX does hold (`MAMBAFX_API_TOKEN`). Completing activation would require **adding a new credential to MFX `.env`** (unauthorised config/secret change). The operator's stop condition ("STOP and report the missing information") was correctly triggered. Nothing was changed and no safety invariant was violated.

---

## 1. Independent verification of the stop decision

| Check | Observed |
|---|---|
| MFX `server.js` route reads `process.env.SUPER_AI_TRADER_TOKEN` | confirmed (line ~518) |
| MFX `.env` contains `SUPER_AI_TRADER_TOKEN` | **no** (keys listed; absent) |
| MFX `.env` token value equals SAT token | **no** (`MAMBAFX_API_TOKEN` len 64 ≠ `SUPER_AI_TRADER_TOKEN` len 96; no key matches the SAT value) |
| SAT `v1/browser/identity-evidence` accepts `MAMBAFX_API_TOKEN` | **401** |
| SAT `v1/browser/identity-evidence` accepts SAT token | 200 (value not present in MFX) |
| Result with flag on (without the credential) | fails closed: broker → `state:UNAVAILABLE, reason:missing_token` |
| Accepted PKG-E report specifies token/URL wiring | **no** (missing information) |

Conclusion: activation cannot demonstrate a working identity-evidence path without an unauthorised credential/config change ⇒ correct to STOP.

## 2. Safety invariants (post-attempt, unchanged since nothing was done)

| Invariant | Status |
|---|---|
| EXECUTION_ENABLED = FALSE | ✓ (SAT health `execution_enabled:false`) |
| REAL_ENABLED = FALSE | ✓ |
| DERIV_ACCOUNT_IDENTITY = UNAVAILABLE | ✓ |
| TARGET_IS_VERIFIED_IDENTITY = FALSE | ✓ |
| EXECUTION_AUTHORIZED = FALSE | ✓ |
| PURCHASE_CAPABILITY = FALSE | ✓ |
| MFX_PURCHASE_CAPABILITY = FALSE | ✓ |
| PREPARE/READY/MATCHED ≠ execution authorization | ✓ |
| HMAC ≠ Deriv identity attestation | ✓ |
| UNCERTAIN never auto-retried | ✓ |
| Strategy-owned stake unchanged; no global stake cap / daily-loss limit | ✓ |
| SAT sole execution authority | ✓ |
| `src/market_data/**` unchanged | ✓ |
| SAT pid 30520 running undisturbed | ✓ |
| MFX pid 24820 running (not restarted) | ✓ |

## 3. Preservation

- Both HEADs unchanged; no Git mutation (no reset/clean/checkout/restore/stash/rebase/stage/commit/push).
- `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` still **unset**; `MAMBAFX_ACCOUNT_SELECTION_ENABLED` still **unset**.
- No identity DB created (`data/mambafx_identity_evidence.sqlite3` absent).
- SAT/BrowserOwner untouched; no account selection/switching; no proposals/purchases; no REAL.
- Secrets never printed (only presence/length).

## 4. Findings

| ID | Severity | Finding |
|---|---|---|
| PE-1 | MEDIUM | **PKG-E activation prerequisite missing from the accepted report:** the route reads `SUPER_AI_TRADER_TOKEN`/`SUPER_AI_TRADER_URL`, which MFX `.env` does not define; SAT rejects MFX's `MAMBAFX_API_TOKEN`. Activation is therefore non-functional and requires a new credential (unauthorised). |
| PE-2 | INFO | With the flag on but the credential absent, the route correctly fails closed (`UNAVAILABLE / missing_token`) — no unsafe behaviour, no leak. |

## 5. Verdict justification

- Implementation accepted earlier (PKG-A–D): A.
- PKG-E runtime: **B — PARTIALLY VERIFIED** — required runtime evidence (a working `VERIFIED_SIGNATURE` over HTTP) could not be obtained without an unauthorised credential change.

**No activation performed. No restart performed. STOP here.**

## 6. Required follow-up (separate authorisation)

Authorise one of:
- (a) provision the SAT bearer token to MFX under `SUPER_AI_TRADER_TOKEN` (credential duplication — requires explicit secret-handling approval), then restart MFX and re-verify PKG-E; or
- (b) change the route/env to the existing MFX token name and align SAT auth (source/config change — requires authorisation); or
- (c) leave PKG-E disabled; identity-evidence remains validated only in isolated PKG-A probes.

**DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL.** REAL remains disabled. No execution/purchase enabled or claimed.