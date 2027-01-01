# STEP 6 — STAGE 3 CORRECTIVE
# AUTHORITATIVE DERIV ACCOUNT IDENTITY SOURCE
## STRICTLY READ-ONLY ARCHITECTURE, DEPENDENCY AND IDENTITY-BINDING AUDIT

**Date:** 2026-12-22
**Type:** targeted, strictly read-only corrective investigation (resolve the
Stage 3 authoritative-identity blocker).
**Scope:** read-only. No source/config/schema change; no dependency installed;
no browser launch; no Deriv account API call with real credentials; no OTP;
no WebSocket; no proposal/buy/sell/execute; no staging/commit/push/merge/rebase;
no `reset/clean/checkout/restore/stash`. Every pre-existing modification and
untracked file preserved.

**Accepted baseline (re-verified):**
- SAT `step3-sat-contract-compatibility` @ `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`
- MambaFX `step2-mambafx-orchestrator-integration` @ `50a700b014e96a36346b319676c1262824340c06`
- Staged = 0 in both. Stage 3 verdict: **B — conditionally accepted** (authoritative-source blocker).

---

## 1. New candidate source — Deriv Options accounts API

### 1.1 Endpoint and published schema
Official documentation
([Get All Accounts](https://developers.deriv.com/docs/options/get-accounts/),
[Authentication](https://developers.deriv.com/docs/intro/authentication/),
[WebSocket/OTP](https://developers.deriv.com/docs/options/websocket/)):

```
GET https://api.derivws.com/trading/v1/options/accounts
Authorization: Bearer <PAT or OAuth access token>
Deriv-App-ID: <app/client id>
```

Documented as returning the Options trading accounts associated with the
authentication credentials. The published response envelope is
`{ data: [ { account_id, balance, currency, status, account_type, group, ... } ] }`.
Observed/documented fields relevant to identity:

| Field | Type | Meaning | Authoritative? |
|---|---|---|---|
| `account_id` | string | The Deriv login id of the account | **Yes** (server-issued by Deriv) |
| `currency` | string | Account currency (e.g. `USD`) | **Yes** |
| `status` | string | Account status (e.g. `active`) | **Yes** |
| `account_type` | string | `demo` / `real` | **Yes** (documented value `account_type=demo` is authoritative mode evidence) |
| `balance` | number | Current balance | Not needed for identity |
| `group` | string | Account group | Supplementary |
| `is_virtual` | — | **Not part of the current Options REST schema** | — (legacy WS `authorize` only) |

**Important correction to Stage 3's earlier assumption:** the current Options
REST schema does **not** expose a verbatim `is_virtual` field. Mode is expressed
by the documented `account_type` (`demo`/`real`), and — per the dashboard's own
account record used by the existing code — `is_virtual` is derived as
`account_type === 'demo'`. So "authoritative virtual status" is
`account_type=='demo'` from a Deriv-authenticated response, not a verbatim
`is_virtual` field.

### 1.2 Answers to the ten mandated questions

1. **Supported for the user's account type and region?** Yes for standard
   Deriv Options accounts (the endpoint is the official Options accounts API;
   the MambaFX Worker already consumes it for the OAuth user). Access requires
   a valid PAT/OAuth token with the right scope; unsupported regions/account
   types receive an error status (fail-closed).
2. **Returns both DEMO and REAL Options accounts?** Yes — the endpoint returns
   *all* Options accounts associated with the credentials (both virtual `demo`
   and `real`), distinguished by `account_type`.
3. **Are account IDs authoritative identifiers?** Yes — `account_id` is a
   Deriv-issued login id from a Deriv-authenticated response.
4. **Is `account_type=demo` authoritative account-mode evidence?** Yes, when
   obtained from this authenticated response; it is the documented mode field.
5. **Is the API identity cryptographically authenticated by Deriv?** Yes — the
   response is obtained over TLS from Deriv using a Bearer PAT/OAuth token that
   Deriv validated; 401/403 means the token is invalid/expired.
6. **Can the returned identity be independently associated with the
   authenticated BrowserOwner session?** **NO — not by itself.** See §2.
7. **Can the endpoint identify the currently selected browser account?** **NO.**
   It enumerates accounts *available to the API credential*; it has no concept
   of which account is selected in a separate browser session.
8. **Are currency and status authoritative?** Yes — from the authenticated
   response.
9. **Suitable for recurring read-only identity verification?** Yes as an
   *account-list* authority (read-only GET); it does not establish browser
   selection.
10. **OAuth vs PAT differences?** Both authenticate the same endpoint. The
    **MambaFX Worker** holds the OAuth access token (`scope=trade`) in KV and
    exposes it only behind its own opaque `mfx_session` cookie (browser-facing);
    it does **not** expose a server-to-server service token to SAT. A PAT would be
    a separately-provisioned server-side credential (none is configured here).

---

## 2. Critical identity-binding analysis (the decisive question)

The four identities in the mandate are distinct:

- **A. Deriv API token owner** — the user/credential behind the PAT/OAuth token.
- **B. Account ID from the authenticated account-list** — `account_id` values in
  `GET /trading/v1/options/accounts`.
- **C. Account currently selected in the browser** — what the Deriv SPA shows,
  read today from `localStorage('active_loginid')` + the same-origin account
  record.
- **D. Account authenticated by BrowserOwner's active browser session** — the
  genuine in-session record used by Stage 3.

Stage 3 (now B) already proved **C == D** in-session (the browser's own
cookie-authenticated account record matches the active login). The gap is
**B ↔ C/D**:

> **The authenticated account list does NOT prove which account is currently
> selected in the browser.** A token that owns {REAL, DEMO} accounts can
> enumerate both; nothing in the endpoint ties the list to the browser's
> selected account.

Therefore an account list alone is **insufficient** for an **A** verdict (the
mandate explicitly forbids awarding A solely because the account-list endpoint
works).

### 2.1 Candidate binding mechanisms assessed (not equivalent)

| Mechanism | Can it bind B↔C/D? | Status in this environment |
|---|---|---|
| Deriv OAuth + server-side access token | Only if SAT holds the OAuth token (not just the Worker) and the **same** OAuth user is the browser user | OAuth token lives only in the **Worker KV**, `scope=trade`, behind an opaque browser cookie; **SAT has no server-to-server token** |
| PAT in approved server-side secret store | Yes if the PAT owner == browser user AND the account appears in the list; still needs a selected-account signal | **No PAT is configured** in either `.env` (only `SUPER_AI_TRADER_TOKEN`, `MAMBAFX_API_TOKEN`, `DERIV_URL`, `DERIV_BROWSER`) |
| Account enumeration + account-scoped WS identity observation | Yes — connects to the account-scoped WS and confirms the connected `account_id`/mode | Requires PAT/OAuth token to mint the OTP; **no credential** and **no WS client**; would also add a **second Deriv WS connection** (restricted) |
| BrowserOwner observation vs independently authenticated server identity | Yes — if a server-side authoritative record (list + selection) is compared to D | **Only D exists**; the server-side authoritative record (B) is unreachable to SAT |
| Deriv-supported session binding endpoint | Only if such an endpoint exists and returns the browser session's selected account | No such endpoint is documented; the accounts list does not return selection |

### 2.2 Conclusion on binding
No approved, credential-backed, server-side mechanism is available **in this
environment** to establish **B ↔ C/D**:
- There is **no Deriv API token / PAT** configured in either repo.
- The only OAuth access token is in the MambaFX Worker KV, browser-facing and
  `scope=trade`; it is not a SAT server-to-server credential, and no PAT exists.
- The MambaFX public market-data WS (`app_id=1089`) carries **no** account token
  and must not be used as identity evidence; adding a new account-scoped WS would
  introduce a **second Deriv connection** (disallowed without approval).
- The legacy Worker `/ws/otp` and MambaFX `/ws/otp` are **retired (`410`)** and
  are not identity sources.

---

## 3. Options OTP / WebSocket assessment

- `POST /trading/v1/options/accounts/{accountId}/otp` generates a short-lived,
  single-use OTP and an account-scoped WebSocket URL (DEMO/REAL endpoint chosen
  by account id). It requires the **same** authenticated PAT/OAuth credential.
- A successful OTP/WS connection **alone is not identity evidence**; an
  authenticated WS would still need a strictly allowlisted read-only
  account-identity operation (e.g. `authorize`-style read) to return the
  connected `account_id`/mode.
- **Not implemented / not used:** no credential is available to mint an OTP, and
  a dedicated account-scoped WS would be a **second Deriv connection** (out of
  scope without approval). No proposal/buy/sell/execute is ever performed.

---

## 4. Legacy API assessment

- Legacy WS `authorize` did return `loginid`, `is_virtual`, `currency`,
  `account_type`, `account_category`, `account_list`. It is the only place
  `is_virtual` appeared verbatim.
- It requires an authenticated WS connection (API token), and the legacy
  account-mapping mechanism is historical/temporary. It is **not** used as the
  primary current authority without clear justification; the current Options
  REST accounts endpoint is the documented current authority for the account
  list, but (per §2) it does not bind browser selection.

---

## 5. Dependency and security inventory (minimum components)

| Component | Availability | Needed for authoritative chain? | New dependency? |
|---|---|---|---|
| SAT HTTP client (`urllib`/`http.client`/requests) | present (stdlib) | yes (PAT/list fetch) | **No** |
| MambaFX Node HTTP client (`fetch`) | present | yes | **No** |
| OAuth/PAT authentication support | Worker OAuth exists (browser-facing); **no PAT** | yes — **MISSING server-side credential** | No dep, but **credential blocker** |
| Secure server-side token storage | `.env`/process env (no secret store for PAT) | yes — **MISSING** | No |
| Cryptographic evidence signing | present (Stage 3 HMAC) | yes | No |
| Account identity verification | present (Stage 3 verifier) | yes | No |
| BrowserOwner session binding | present (Stage 3: C==D in-session) | yes | No |
| Durable replay/revocation | present (Stage 3 SQLite) | yes | No |
| Account-scoped WS identity client | **absent** | only if WS binding chosen | would need a WS client; **also a second Deriv connection (disallowed)** |

**No new dependency is required or approved.** The blocker is a **credential /
binding capability**, not a library.

---

## 6. Implementation decision

The required chain
`Deriv-authorized server-side credentials → authenticated account identity →
authoritative account id/mode → currency/status → independently authenticated
selected-account observation → BrowserOwner binding → two stable observations →
signed evidence → Node verification → replay/revocation`
is **broken at two links**:
- **Link: Deriv-authorized server-side credentials → SAT** — none configured
  (no PAT; OAuth token is Worker-only, browser-facing, `scope=trade`).
- **Link: selected-account observation → BrowserOwner binding** — no approved
  server-side selected-account signal reachable to SAT; B (account list) does
  not identify browser selection C/D.

Per the mandate §7: *"If any identity link is missing, do not issue
authoritative evidence. Implement only components that can be safely completed
without asserting identity, and preserve `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`."*

**No corrective implementation is justified in this environment.** The only
safe actions are: (a) **document** the authoritative source and the exact
missing binding capability, and (b) **preserve** the Stage 3 evidence channel
unchanged with `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` when the chain is
incomplete. No code will assert Deriv account identity from the account list
alone.

---

## 7. Confirmed blockers (exact)

- **B-CORR-1 (missing server-side credential):** no Deriv API token / PAT and no
  SAT-reachable OAuth access token. The only OAuth token is in the MambaFX
  Worker KV, browser-facing and `scope=trade`.
- **B-CORR-2 (no selected-account binding):** the authenticated accounts list
  (B) does **not** prove the browser-selected account (C/D). No approved
  server-side mechanism to bind B↔C/D is reachable to SAT; an account-scoped WS
  would require the missing credential and would be a second Deriv connection
  (disallowed).
- **B-CORR-3 (schema nuance):** the current Options REST schema uses
  `account_type` (`demo`/`real`), not a verbatim `is_virtual`; authoritative
  virtual status is `account_type=='demo'` from a Deriv-authenticated response.

---

## 8. Recommendation

Maintain the Stage 3 verdict **B — conditionally accepted**. Do not award **A**.
To clear the blocker an owner-approved, server-side credential and a sanctioned
selected-account binding mechanism are required (e.g. a PAT stored in an
approved server-side secret store whose owner is the browser user, plus a
Deriv-sanctioned way to confirm the browser-selected account matches an entry in
the authenticated list — without a second unapproved Deriv connection). Stage 4
is not begun. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved.
