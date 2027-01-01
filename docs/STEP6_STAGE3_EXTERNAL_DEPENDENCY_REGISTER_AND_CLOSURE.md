# STEP 6 — STAGE 3
## EXTERNAL DEPENDENCY REGISTER AND CLOSURE
### `DERIV-AUTH-ACCOUNT-BINDING-001`
### MAMBAFX + SUPER AI TRADER — DOCUMENTATION-ONLY CLOSURE REGISTER

**Date:** 2026-12-22
**Type:** documentation-only closure and external dependency registration. No source,
test, configuration, schema, credential, profile, database or dependency was modified.
**Repos:** `C:\Users\Administrator\mambafx`, `C:\Users\Administrator\super-ai-trader`
**Governing investigations (read-only, unchanged):**
- `docs\STEP6_STAGE3_CORRECTIVE_OAUTH_BROWSER_IDENTITY_BINDING_AUDIT.md`
- `docs\STEP6_STAGE3_CORRECTIVE_IDENTITY_SOURCE_AUDIT.md`
- `docs\STEP6_STAGE3_CORRECTIVE_USER_AUTHORIZED_IDENTITY_BINDING_ARCHITECTURE_AUDIT.md`

---

## 1. Executive decision

**Stage 3 is CLOSED as B — CONDITIONALLY ACCEPTED — AUTHORITATIVE DERIV ACCOUNT-BINDING DEPENDENCY UNRESOLVED.**

The required binding of the authenticated Deriv account identity to the exact account
active in the BrowserOwner session **does not exist in this environment** and cannot be
established from the documented Deriv capabilities or the current OAuth/Worker/BrowserOwner
architecture. Stage 3 is **not** represented as fully accepted. The unresolved dependency is
registered below as **`DERIV-AUTH-ACCOUNT-BINDING-001`**, which must be resolved externally
before Stage 3 can be reopened.

Preserved invariants: `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; SAT **DISARMED**; REAL
**disabled**; no genuine DEMO purchases; no production readiness; no mock/UI assertion
promoted to identity evidence; SAT remains the sole execution authority; BrowserOwner remains
the single server-owned browser owner; `src/market_data/**` untouched; **Stage 4 has NOT
started**.

---

## 2. Dependency ID and description

**Dependency ID:** `DERIV-AUTH-ACCOUNT-BINDING-001`

**Description:**

A Deriv-supported, independently verifiable mechanism must cryptographically bind the
authenticated Deriv account identity to the exact account active in the existing BrowserOwner
session, without requiring a second Deriv connection.

**Scope of the dependency:** external to this repository pair (Deriv product/API capability
and/or an approved least-privilege identity credential + trusted channel). It is **not** a
missing code change, library, or configuration value inside MambaFX/SAT.

**Status:** OPEN — EXTERNAL.

---

## 3. Registered blockers (evidence supporting the blocker)

All blockers were verified in the prior strictly read-only investigations against the actual
implementation; no new runtime or credential access was performed for this closure record.

| # | Blocker | Evidence (verified source) |
| --- | --- | --- |
| 1 | **Worker OAuth account enumeration does not identify the browser-selected account.** | `mambafx/src/index.js`: `GET /me/accounts` → `api.derivws.com/trading/v1/options/accounts` returns an **enumeration** (`account_id`, `account_type`, `currency`, `balance`). The KV session record `sess:<sid>` = `{access_token, created, trade_authorized}` has **no** selected-account field, **no** id_token/sub/email claim, **no** identity-binding identifier. `GET /me/session` returns only `{logged_in, trade_authorized}`. No "current/selected account" operation is documented. |
| 2 | **BrowserOwner observations are not independently bound to the Worker OAuth identity.** | `super_ai_trader/execution.py` `_LIVE_ACCOUNT_API_JS` + `account_evidence.py`: BrowserOwner reads `localStorage('active_loginid')` (UI selection) and a **same-origin browser-cookie** `fetch('api-core.deriv.com/cfd/v1/options/accounts')`. The Worker uses a **different host** (`api.derivws.com`) and a **different credential class** (OAuth bearer token). Different host, different credential, different session — no binding. |
| 3 | **No documented mutual authentication or challenge-response mechanism currently establishes the required relationship.** | The Worker is a public Cloudflare endpoint (`wrangler.jsonc`: `REDIRECT_URI=https://mambafx-backend.kenkin1122.workers.dev/auth/callback`, `ALLOWED_ORIGIN=https://kennjanja.github.io`) with CORS limited to the SPA origin; it exposes **no** service token, **no** signed-attestation route, **no** challenge route. SAT has **zero** references to the Worker (`mambafx-backend`, `workers.dev`, `auth.deriv.com`, `/me/accounts`, `mfx_session` outside mirror/scratch copies). No browser↔Worker shared session, shared secret or mutual TLS. |
| 4 | **SAT has no independent Deriv identity credential.** | SAT `.env` keys: `SUPER_AI_TRADER_TOKEN`, `SUPER_AI_TRADER_HOST`, `SUPER_AI_TRADER_PORT`, `DERIV_URL`, `DERIV_BROWSER`, `MAMBAFX_API_TOKEN`, `MAMBAFX_INSTRUCTION_INGEST_ENABLED` — no PAT, no OAuth token, no identity-only scope. The only OAuth token lives in the Worker KV (`scope=trade`, browser-facing). No documented read-only identity scope exists (published scopes: `trade`, `account_manage`, `application_read`, `payment`). |
| 5 | **The existing Stage 3 evidence channel cannot establish an identity relationship absent from its source evidence.** | `super_ai_trader/account_identity_evidence.py` + `server.py` `GET /v1/browser/identity-evidence` (loopback, bearer `SUPER_AI_TRADER_TOKEN`) signs `issuer.issue(owner.observe_account_identity())`; `mambafx/src/integration/accountIdentityVerifier.mjs` + `accountIdentityBroker.mjs` independently verify integrity/freshness/replay/revocation/stability. HMAC proves "SAT observed this in the browser", **not** "Deriv independently attests this account is the OAuth-authenticated account". The channel verifies **authority of the record**, and the record's identity is **browser-derived**. |
| 6 | **`DERIV_IDENTITY_EVIDENCE_SECRET` is not configured; the signer/verifier must remain fail-closed.** | `account_identity_evidence.py` `SECRET_ENV = "DERIV_IDENTITY_EVIDENCE_SECRET"`, `MIN_SECRET_LENGTH = 32`; absent → records signed with `"0"*64` and `UNAVAILABLE`; `accountIdentityVerifier.mjs` returns `UNAVAILABLE` `verification_key_unavailable` when the secret is missing. The key is **absent from both `.env` key lists**, so the Stage 3 signer/verifier currently fail closed by design. It must **not** be provisioned to mask the unresolved binding. |
| 7 | **Existing trading-channel OTP must not be repurposed as a read-only identity mechanism.** | `mambafx/src/index.js` `POST /ws/otp` is **retired `410`** (`legacy_execution_retired`). Documented `/trading/v1/options/accounts/{accountId}/otp` issues an account-scoped **trading** WebSocket (`ws/demo`, `ws/real`) with the **account id caller-supplied**; it does not prove browser selection and would add a **second Deriv connection**. Prohibited. |

**Documented Deriv evidence supporting these blockers** ([Easy OAuth setup](https://developers.deriv.com/docs/authentication), [How to use OAuth](https://developers.deriv.com/docs/oauth), [Get All Accounts](https://developers.deriv.com/docs/options/get-accounts/), [API Overview](https://developers.deriv.com/docs/intro/api-overview/)):

- OAuth returns per-account session tokens (`acctN/tokenN/curN`) and `authorize` returns an `account_list`; there is **no OIDC `id_token`/`sub`/`email`** and **no "selected/active account" claim**.
- `GET /trading/v1/options/accounts` returns **every** account owned by the credential and documents **no** account-binding or user-confirmation mechanism.
- OTPS/account-scoped WS are trading channels, caller-supplied account id, not a browser-selection query.
- No documented endpoint returns the account selected in a separate browser session; no documented mechanism cryptographically binds the selection to the OAuth credential.

---

## 4. Affected architecture components

| Component | Location | Impact of unresolved dependency |
| --- | --- | --- |
| Deriv OAuth / Worker | `mambafx/src/index.js`, `wrangler.jsonc` | Holds OAuth token + account enumeration only; no selected-account concept; no SAT-reachable channel. |
| BrowserOwner | `super_ai_trader/browser_owner.py` | Observes browser-selected account (UI-derived, in-session only); not independently authoritative; not bound to Worker. |
| Live account evidence | `super_ai_trader/execution.py` (`_LIVE_ACCOUNT_API_JS`, `_live_account_mode_evidence`), `super_ai_trader/account_evidence.py` | Same-origin cookie fetch; different host/credential from Worker. |
| Identity evidence channel | `super_ai_trader/account_identity_evidence.py`, `super_ai_trader/server.py` (`/v1/browser/identity-evidence`) | HMAC integrity/stability/replay/revocation present; source identity is browser-derived; key not configured → fail closed. |
| Independent verifier / broker | `mambafx/src/integration/accountIdentityVerifier.mjs`, `accountIdentityBroker.mjs` | Verifies record integrity/authority-of-record; cannot verify authority-of-identity. |
| Market data | `mambafx/src/market_data/**` | Untouched, read-only; must remain so (no second connection). |
| Readiness / execution authority | `super_ai_trader/readiness*.py`, execution paths | Must remain fail-closed without trusted identity evidence; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. |

---

## 5. Security and operational implications

- **No execution authority is granted.** SAT remains **DISARMED**; REAL is disabled; no genuine DEMO purchase; no production readiness. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved.
- **Substitution risk is the core reason for closure.** Because enumeration membership (B) cannot prove selection (C/D), a different owned account (e.g. REAL instead of DEMO) could be substituted while an assertion still verifies. The Stage 3 evidence channel therefore cannot be promoted to authoritative identity evidence.
- **Fail-closed posture is intentional.** The missing `DERIV_IDENTITY_EVIDENCE_SECRET` and the absent Deriv identity credential keep identity evidence `UNAVAILABLE`; provisioning them alone would **not** resolve `DERIV-AUTH-ACCOUNT-BINDING-001` and must not be used to mask the binding gap.
- **No second Deriv connection.** Any resolution must preserve the existing single Deriv market-data connection; trading-channel OTP / account-scoped WS must not be repurposed as a read-only identity mechanism.
- **Operational stability.** No runtime behavior is changed by this closure; the dependency is recorded for ownership and tracking outside these repositories.

---

## 6. Exact reopening criteria

Stage 3 may only be reopened when an **authoritative mechanism is available** and its
security properties can be **independently demonstrated**. Required proof (all of):

1. **Deriv-authenticated account identity** — an authoritative account identity obtained from a Deriv-authenticated response.
2. **Exact account binding to BrowserOwner's active session** — proof that the exact account observed in the active BrowserOwner session equals the Deriv-authenticated account.
3. **Independently verified DEMO/REAL classification.**
4. **Currency verification.**
5. **Cryptographic authenticity and integrity.**
6. **Replay and substitution protection.**
7. **Two stable observations.**
8. **Account-switch and session-disconnect detection.**
9. **Expiry and revocation.**
10. **SAT-side independent verification** (without trusting a browser- or user-supplied assertion).
11. **No second Deriv market-data or account WebSocket connection.**

**Insufficient on their own:** account enumeration, UI observations, and user confirmation.

Reopening additionally requires: identification of the Deriv-supported capability or approved
least-privilege identity credential + trusted channel that supplies item (2), plus evidence
that items (1)–(11) hold under independent verification.

---

## 7. Current project status

| Item | Status |
| --- | --- |
| Stage 3 verdict | **B — CONDITIONALLY ACCEPTED — AUTHORITATIVE DERIV ACCOUNT-BINDING DEPENDENCY UNRESOLVED** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| SAT | **DISARMED** |
| REAL | **disabled** |
| Genuine DEMO purchase | **none / not authorized** |
| Production readiness | **not issued** |
| Stage 4 | **NOT STARTED** |

---

## 8. Explicit statements

- **Stage 3 remains B — CONDITIONALLY ACCEPTED — AUTHORITATIVE DERIV ACCOUNT-BINDING DEPENDENCY UNRESOLVED.** It is **not** fully accepted.
- **Stage 4 has NOT started.** No Stage 4 implementation, readiness activation, or execution authorization is implied by this register.

---

## 9. Scope and preservation statement (this closure record)

- **Documentation-only.** No source, test, configuration, schema, credential, browser profile,
  database or dependency was modified; no dependency installed/upgraded; no staging/commit/
  push/merge/rebase; no `reset/clean/checkout/restore/stash`; no secret or token value read or
  exposed. No live Deriv operation, OTP or WebSocket.
- **Baseline (verified unchanged):** SAT `step3-sat-contract-compatibility` @
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`; MambaFX
  `step2-mambafx-orchestrator-integration` @
  `50a700b014e96a36346b319676c1262824340c06`; staged = 0 in both; all pre-existing
  modifications and untracked files preserved; `src/market_data/**` diff empty.
- **Only addition:** this report, written **identically** to both repos:
  - `docs\STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md`
  - Earlier Stage 3 reports were **not** overwritten.
- **Equality:** both copies verified byte-for-byte identical (SHA-256 matched).
- **Dependency registration outcome:** `DERIV-AUTH-ACCOUNT-BINDING-001` registered as **OPEN — EXTERNAL**; Stage 3 closed at verdict **B**.
- **FINAL:** STOP — awaiting resolution of `DERIV-AUTH-ACCOUNT-BINDING-001` and explicit review/authorization. No implementation; no Stage 4.
