# STEP 6 — STAGE 2 — PKG-E CREDENTIAL-INTEGRATION SECURITY FINDINGS

**Phase:** read-only security audit
**Date:** 2026-12-31
**Companion:** `STEP6_STAGE2_PKG_E_CREDENTIAL_INTEGRATION_DESIGN_AUDIT.md`

**FORMAL VERDICT: B — PARTIALLY VERIFIED**

---

## 1. Security findings (with severity)

| ID | Severity | Finding | Evidence | Disposition |
|---|---|---|---|---|
| **CF-1** | **HIGH** | **SAT `GET /v1/browser/identity-evidence` is guarded by the GLOBAL SAT token (`self.authorized()`), which also authorises `/v1/instructions`, `/v1/executions`, `/v1/browser/account-selection-request` and all `/v1/browser/*`.** Any naive provisioning of that token to MFX would give MFX **execution-request capability**, collapsing the MFX/SAT authority boundary. | `server.py` `authorized()`/`do_GET` `_READ_ONLY_BROWSER_ROUTES` + do_POST `/v1/instructions`,`/v1/executions` | **Option A (global token) REJECTED.** Must NOT provision the global token to MFX. |
| **CF-2** | **MEDIUM** | **PE-1 (confirmed):** MFX route reads `SUPER_AI_TRADER_TOKEN` which is **absent** in MFX `.env`; `SUPER_AI_TRADER_URL` absent (default loopback OK). With flag on and no token: `state:UNAVAILABLE, reason:missing_token` (fail-closed). | `server.js` route; broker `fetchEvidence()` L68; `.env` metadata | Blocked; requires a valid credential design (CF-1 aware). |
| **CF-3** | **MEDIUM** | MFX's `MAMBAFX_API_TOKEN` (per-source, 64) is **not accepted** by identity-evidence (401) — scoped to `/v1/sources/MAMBAFX/instructions` only. Reusing it would require a SAT auth change and would broaden its meaning. | live 401 probe; SAT `authorized_source`; `feedback.py` per-source use | Do not reuse without explicit SAT change. |
| **CF-4** | **LOW** | **No secret manager / OS credential store / KMS / DPAPI** in either repo. Credentials are plaintext `.env` + process env only. Rotation/revocation are manual (edit env + restart); no expiry/JWT/kid. | search; no deps | Accepted for localhost dev posture; not enterprise-grade. |
| **CF-5** | **LOW/INFO** | No SAT credential exposed to browser: `satProxy` returns only `publicConfig()` (csrfToken/enabled) and `stripSensitive()` drops token/secret. `index.html` `Bearer` match is a **comment only**. | static scan | OK — no exposure. |
| **CF-6** | **INFO** | Auth failures are distinguishable (401 vs 403 vs 404; broker maps to `unauthorized`/`loopback_only`/`http_<n>`) with no secret detail. | `server.py`; broker L76–78 | OK. |
| **CF-7** | **INFO** | SAT token grants capabilities far beyond reading identity evidence (see CF-1) — the capability model is **two-tier** only (global vs per-source), **no** read-only/capability scope exists today. | `server.py` | New scope is required work (Operator decision). |
| **CF-8** | **INFO** | Identity-evidence returns `login_id_masked` and evidence fields only; PKG-D contract keeps all capability flags false; never `AUTHORITATIVE_IDENTITY_VERIFIED`. | PKG-D code; PKG-A/B tests | OK. |
| **CF-9** | **INFO** | No expiry/rotation automation for either token; token lifetime = until env change + restart. | source | Documented; operational risk low (loopback). |
| **CF-10** | **INFO** | MFX has **no** account-sync-status endpoint/caller today; identity-evidence route's broker call is the first MFX read-only SAT call. | satProxy/server.js grep | Context only. |

No **CRITICAL** finding (no unsafe exposure, no privilege escalation *implemented*, no weakened auth in current state). No unsafe architecture was adopted.

---

## 2. Threat model (condensed)

| Threat | Current mitigation | Comment on proposed C1 |
|---|---|---|
| MFX token stolen from `.env` | `.env` gitignored, local-only, server-side | C1: stolen token is read-only, cannot execute; better than A |
| Browser/JS exfiltrates SAT token | token never sent to browser; route builds header server-side; responses strip sensitive | preserved |
| SSRF via route URL | broker `isLoopbackUrl()` only 127.0.0.1/::1/localhost | preserved |
| Replay of identity evidence | verifier replay table + freshness + anchor | preserved |
| Forged evidence | HMAC with 128-char secret + schema + owner/generation | preserved |
| Evidence treated as authoritative identity | `DERIV_ACCOUNT_IDENTITY=UNAVAILABLE`, `target_is_verified_identity=false` | preserved |
| Token used to execute | **CF-1** — global token could execute; **mitigated only by not provisioning it** | C1 read-only scope closes it |
| Error/stack leak | constant reasons, no exception text | preserved |

---

## 3. Trust-boundary statement

All invariants preserved under recommended C1; **Option A (global token to MFX) violates "SAT remains the sole execution authority" → REJECTED.**
- MFX = user-facing app; SAT = sole execution authority; MFX OAuth/API = user auth; no 2nd Deriv integration; browser never sees SAT credential; identity-evidence responses session-gated; MFX cannot manufacture/upgrade evidence; HMAC ≠ authoritative identity; MATCHED = observation; PREPARE/READY ≠ execute; UNCERTAIN never auto-retried; strategy stake unchanged; no global caps; REAL disabled.

---

## 4. Recommended design + minimum change (summary)

**Option C1 (recommended):** new SAT-side **read-only identity-evidence credential** (dedicated env / new source scope) accepted only by `GET /v1/browser/identity-evidence`, held server-side by MFX; never the global token; never reuse `MAMBAFX_API_TOKEN` without a scoped SAT change.

Minimum change (for separate authorisation, **not done here**):
- SAT `server.py` — add narrow auth branch for identity-evidence (new env e.g. `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`).
- MFX `server.js` PKG-D route — read that credential (env name alignment; loopback default kept).
- `.env` (both) — operator provisions new read-only secret.
- Restart MFX (+SAT for auth change).
- Tests: 401 wrong token; read-only token cannot hit instructions/executions; fail-closed when absent.
- Rollback: remove env, revert SAT branch, flag off, restart.

---

## 5. Required future authorizations

1. Authorise **SAT source change** for a read-only identity-evidence auth scope.
2. Authorise **new secret provisioning** into both `.env` files (operator; must not be printed).
3. Authorise **MFX restart** (and SAT restart for the auth change).
4. Authorise **re-enabling judgment** for `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` after the credential is valid.
5. Authorise any change to `SUPER_AI_TRADER_TOKEN` env name in MFX.

---

## 6. Unresolved questions
- Dedicated env name vs extend `source_tokens` for the read-only scope.
- Rotation policy / expiry for the new credential.
- Whether to also scope the other `_READ_ONLY_BROWSER_ROUTES` (currently global).
- Whether MFX should keep using `MAMBAFX_API_TOKEN` for instructions and the new token for identity-evidence (recommended separation).

---

## 7. Evidence (read-only, no secret exposure)

| Check | Result |
|---|---|
| MFX HEAD / branch | `50a700b0…` / `step2-mambafx-orchestrator-integration` |
| SAT HEAD / branch | `639da7ef…` / `step3-sat-contract-compatibility` |
| MFX pid / SAT pid | 24820 / 30520 (both alive, not restarted) |
| `SUPER_AI_TRADER_TOKEN` in MFX `.env` | **absent** |
| `MAMBAFX_API_TOKEN` len / `SUPER_AI_TRADER_TOKEN` len | 64 / 96, **not equal**; no MFX key equals SAT value |
| SAT identity-evidence w/ MFX token | **401** |
| SAT identity-evidence w/ SAT token | 200 |
| `GET /api/browser/identity` unauth | **401** |
| SAT health | `execution_enabled:false`, `account_mode:DEMO` |
| `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` / `MAMBAFX_ACCOUNT_SELECTION_ENABLED` | both **unset** |
| Identity DB | absent |
| `src/market_data/**` | unchanged |
| Secret values printed | **none** (presence/length only) |
| Tests skipped | none (all checks performed read-only) |

Source hashes inspected:
- `mambafx/server.js` 60823 B `4df1b7e46e33f96e43f07447265515aa802895685c5a4cff066dc2e7f1dddbf8`
- `mambafx/src/integration/accountIdentityBroker.mjs` 6041 B `68fb939c50e81414689175529a8aff2a29c7b060d9b6d9633de9c6457c1eceb8`
- `mambafx/src/integration/satProxy.js` 33701 B `9f01142a8ee2e60c3bc4ce096419620f47dd2db2e3adb5c7b13ad0faa5aaf7eb`
- `super_ai_trader/server.py` 49370 B `b0eb47aa7e35c11a8b49ab6c767ce679ae3d5d647216488038895c6d78994049`
- `super_ai_trader/feedback.py` 14501 B `676f03b3d7b7b27eb2de05127418a6b73e0736615fb946741d23fc8f5c020979`

---

## 8. Final statement

**B — PARTIALLY VERIFIED.** The credential-integration design is substantially understood; a safe direction (Option C1: dedicated read-only SAT credential) exists using an existing supported mechanism shape (per-source token scoping), with no unsafe architecture required. One material implementation question (the exact read-only scope/credential design and its provisioning) remains for operator decision. **No change made; nothing provisioned; nothing enabled; no restart; STOP for operator review.**
`DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**; REAL disabled; no execution/purchase.