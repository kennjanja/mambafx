# STEP 6 — EXTERNAL DERIV IDENTITY-BINDING INVESTIGATION
## Investigation Package 1: Official Deriv Authentication and Account-Binding Capabilities

**Date:** 2026-12-31
**Type:** investigation report only. No source code, test, configuration, execution
flag or existing report was modified. No implementation was performed. No trade,
proposal, purchase or live account switching was performed. The Deriv support
inquiry in §9 is a **draft for review** and was **not sent**.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`; MambaFX
`C:\Users\Administrator\mambafx`.

---

## 1. Executive summary

The official Deriv developer documentation and the published production OpenAPI
specification (v3.1.0) were reviewed for every currently documented mechanism that
could establish:

1. the account selected through MambaFX's existing OAuth integration; and
2. the account authenticated in SAT's BrowserOwner-controlled DTrader session

are the **same authoritative Deriv account** — with exact account ID, account
type (DEMO/REAL), currency, authentication context and session continuity.

**Result: no officially documented Deriv mechanism establishes this cross-session
identity relationship.** The documented surface consists of:

- an **account enumeration** (`GET /trading/v1/options/accounts`) that lists every
  options account the OAuth/PAT credential owns — it has no "selected/active
  account" concept;
- an **OTP issuance** endpoint (`POST /trading/v1/options/accounts/{accountId}/otp`)
  that authenticates a **new** WebSocket connection for an account ID the caller
  supplies — it authenticates the caller's credential against the account, it does
  **not** interrogate or prove anything about an independent DTrader browser session;
- account-level WebSocket endpoints (`balance`, `portfolio`, `profit_table`,
  `statement`, `transaction`) that operate within a **single** authenticated
  WebSocket session — none returns a cross-session attestation;
- an **Identity** REST endpoint (`GET /account/v1/nickname`) that returns a
  user-level nickname only — no account ID, no account type, no currency, no
  session binding, and it requires `account_manage` scope;
- OAuth 2.0 (Authorization Code + PKCE) issuing an access token with
  `trade`/`account_manage`/`application_read`/`payment` scopes — **no OIDC
  `id_token`, no `sub`, no selected-account claim** is documented.

The published OpenAPI document contains **zero** occurrences of "session",
"browser", "challenge", "attestation", "selected account", "current account",
"active account" or "id_token". There is no documented challenge-response,
binding, or cross-session attestation facility.

**Conclusion: `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL.** No
documented mechanism satisfies category A (directly satisfies the requirement) or
category B (potentially satisfies, needs Deriv confirmation). The strongest
candidate is the OTP endpoint, and it is category **C** (authenticates an account
but does not prove cross-session identity), not a solution.

---

## 2. Official Deriv documentation reviewed

Retrieved 2026-12-31 (all links below):

| # | Source | Key content |
| --- | --- | --- |
| 1 | [Authentication and app types](https://developers.deriv.com/docs/intro/authentication/) | OAuth 2.0 vs PAT; bearer tokens; scopes |
| 2 | [OAuth 2.0 login and sign-up](https://developers.deriv.com/docs/intro/oauth/) | Authorization Code + PKCE; scopes `trade`, `account_manage`, `application_read`, `payment`; `expires_in`; **no refresh token**; no id_token/sub claim documented |
| 3 | [Options REST API overview](https://developers.deriv.com/docs/options/) | endpoint table, OAuth2 scope per endpoint; link to OpenAPI spec |
| 4 | [WebSockets — Options API](https://developers.deriv.com/docs/options/websocket/) | `POST /trading/v1/options/accounts/{accountId}/otp`; OTP 120s, single-use; demo/real/public WS endpoints |
| 5 | [Production OpenAPI 3.1.0 spec](https://developers.deriv.com/data/production-openapi.json) | full path/schema inventory (see §3) |
| 6 | [Account Management](https://developers.deriv.com/docs/account/) | nickname, balance, portfolio, profit_table, statement, transaction |
| 7 | [Account Nickname](https://developers.deriv.com/docs/account/account-nickname/) | `GET /account/v1/nickname`, `account_manage` scope; nickname only |
| 8 | [Balance](https://developers.deriv.com/docs/account/balance/) | account's balance on the authenticated WebSocket |
| 9 | [Portfolio](https://developers.deriv.com/docs/account/portfolio/) | open positions for the authorized account |
| 10 | [Complete Workflows](https://developers.deriv.com/docs/workflows/) | REST OTP → WebSocket; OAuth and PAT workflows; WebSocket endpoints |
| 11 | [Best practices](https://developers.deriv.com/docs/best-practices/) | single reused WebSocket; OTP per reconnect; token hygiene; no refresh token |
| 12 | [Limits](https://developers.deriv.com/docs/limits/) | rate limits |
| 13 | [API overview](https://developers.deriv.com/docs/intro/api-overview/) | REST base `https://api.derivws.com`; WS endpoints; schemas published |
| 14 | [Get All Accounts](https://developers.deriv.com/docs/options/get-accounts/) | `GET /trading/v1/options/accounts`, `trade` scope, returns all accounts owned |
| 15 | [Easy OAuth setup (search extract)](https://developers.deriv.com/docs/authentication) | legacy redirect returns `acctN/tokenN/curN`; `authorize` → `account_list` |
| 16 | [How to use OAuth authorization (search extract)](https://developers.deriv.com/docs/oauth) | legacy redirect `acct1..acctN/token1..tokenN/cur1..curN` |

Note: the pages numbered 1–2 and 3–14 are the current documentation; the legacy
pages (15–16) remain indexed by search but are superseded by the current OAuth +
PKCE documentation. Both confirm: the OAuth layer discloses an **enumeration** of
accounts and per-account tokens — never a "selected account" or session binding.

**Local implementation cross-check (read-only):**
- MambaFX `src/index.js:6` `API_BASE = "https://api.derivws.com"`; `:173–204`
  `meAccounts()` calls `GET /trading/v1/options/accounts` with the OAuth bearer;
  `:153` session stores `trade_authorized`; `:242` route table includes `/ws/otp`
  and `:257` handler (legacy, retired fence per Stage 3 evidence); `:254`
  `GET /me/session` returns only `{logged_in, trade_authorized}` — **no selected
  account field**.
- SAT `execution.py:170–195` `_LIVE_ACCOUNT_API_JS`: reads
  `localStorage('active_loginid')` and fetches
  `https://api-core.deriv.com/cfd/v1/options/accounts` with browser cookies
  (`credentials: 'include'`), matching the browser's active login to an API
  record. This is a **different host and different credential class** from the
  Worker's `api.derivws.com` + OAuth bearer. `api-core.deriv.com/cfd/...` does
  **not** appear in the official developers.deriv.com documentation reviewed; it
  is the frontend browser's internal endpoint, not a documented third-party
  identity-attestation API.

---

## 3. API endpoint inventory

From the production OpenAPI 3.1.0 spec (retrieved 2026-12-31). Security scheme
`oauth2`; PAT additionally requires `Deriv-App-ID`.

| Method | Endpoint | Auth | Scope | Request fields | Response fields | Authoritative account identity? | Current authenticated account vs caller-supplied ID? | Binds a browser session? | Challenge-response? |
| --- | --- | --- | --- |
| GET | `/trading/v1/options/accounts` | Bearer | `trade` | — (Deriv-App-ID header) | `data[]`: `account_id`, `balance`, `currency`, `group`, `status`, `account_type` | **Yes** — authoritative enumeration of owned accounts | Returns **all** owned accounts; no "currently selected" | No | No |
| POST | `/trading/v1/options/accounts` | Bearer | `account_manage` | `currency` (`USD`), `group` (`row`), `account_type` (`demo`/`real`) | `OptionsAccount` | Yes (creation) | Caller supplies | No | No |
| POST | `/trading/v1/options/accounts/{accountId}/otp` | Bearer | `trade` | path `accountId` | `data.url` (ready WebSocket URL with OTP) | **Yes for the caller-supplied account** (Deriv authorizes the credential for that account) | **Caller-supplied ID**; server authenticates credential against it | No (issues a NEW WS session) | No |
| GET | `/trading/v1/options/ws/demo` | OTP query | (OTP) | `otp` | WebSocket upgrade 101 | Session scoped to the OTP's account | OTP-issued | No (new session) | No |
| GET | `/trading/v1/options/ws/real` | OTP query | (OTP) | `otp` | WebSocket upgrade 101 | Session scoped to the OTP's account | OTP-issued | No (new session) | No |
| GET | `/trading/v1/options/ws/public` | none | — | — | public data | No | No | No | No |
| POST | `/trading/v1/options/contracts/bulk-purchase/real` | PAT per account in body | `trade` | `contract_parameters`, `accounts[] {token, account_id}` | `transactions[]` | Ownership checked | Caller pair | No | No |
| POST | `/trading/v1/options/contracts/bulk-purchase/demo` | PAT | `trade` | same | `transactions[]` | Ownership checked | Caller pair | No | No |
| GET | `/account/v1/nickname` | Bearer | `account_manage` | — (gateway `X-Brand`, `X-Client-ID`) | nickname data (`reference_id`, `nickname`) | User-level only, **no account ID/type/currency** | Authenticated user | No | No |
| GET | `/wallet/v1/wallets` | Bearer | `payment` | query `conversion_currency`, time window | wallet balances | Wallet-level | Authenticated user | No | No |
| GET/POST | `/wallet/v1/transfers`, `/transfers/exchange`, `/transfers/platforms`, `/transfers/validate`, `/wallet/v1/exchange-rate` | Bearer | `payment` | transfer fields | transfer state | Wallet-level | Caller-supplied accounts/platforms | No | No |
| GET/POST | `/payment-agents/v1/*` | Bearer | `payment` | — | agent/clients | Payment context | — | No | No |
| GET | `/trading/v1/options/legacy/statement`, `/legacy/accounts`, `/legacy/migration-status` | Bearer | — | — | legacy data | Reads legacy data only | Deprecated | No | No |
| GET | `/applications/v1/markup-statistics`, `/partners/analytics/v1/overview`, `/partners/client-tags/check`, `/v1/health` | Bearer or none | various | — | reporting | No | — | No | No |
| WS | `balance`, `portfolio`, `profit_table`, `statement`, `transaction` | authenticated session | — | — | account data | Yes, for **that session's** account | Session's authenticated account | No | No |
| WS | `authorize` (legacy) | session token | — | `authorize: <token>` | `account_list[]` | Enumeration after authorize | Token-selected | No | No |

OpenAPI keyword audit (whole document): `session` 0, `browser` 0, `challenge` 0,
`attestation` 0, `id_token` 0, `selected account` 0, `active account` 0,
`current account` 0; `switch` only appears in "Switching Protocols".
**There is no documented session-identity or attestation endpoint.**

---

## 4. OAuth and OTP assessment

### 4.1 OAuth 2.0

- Authorization Code + PKCE; token endpoint `https://auth.deriv.com/oauth2/token`;
  access token only, `expires_in` provided; **no refresh token**; to renew, repeat
  the flow.
- Scopes: `trade`, `account_manage`, `application_read`, `payment`. No
  identity-only scope, no read-only identity scope.
- No OIDC `id_token`, `sub`, `email` or selected-account claim is documented.
  The OAuth layer therefore identifies the **user**, not the active account, and
  does not carry an account-selection assertion.
- Consequence: an OAuth access token proves "this credential can access accounts
  X, Y, Z"; it does not say which one is "current" anywhere.

### 4.2 OTP (`POST /trading/v1/options/accounts/{accountId}/otp`)

Questions from the investigation package:

1. **Does it independently authenticate the supplied account ID against the OAuth
   credential?** Yes — Deriv checks that the credential can access that account
   and returns a WebSocket URL scoped to it. A wrong/non-owned account fails.
2. **Does the response contain an independently verifiable account ID, type and
   currency?** **No.** The response contains only `data.url` (the ready WebSocket
   URL with an OTP query parameter). No account ID, type or currency is returned.
3. **Does the authenticated WebSocket return an account identity response usable
   as authoritative evidence?** Not a dedicated authenticated-account identity
   attestation. `balance` returns a balance; `portfolio`/`statement` operate on the
   account the session authenticated to. The account identity is implicit in the
   session's OTP scope, not an independently verifiable identity document with an
   account-type/currency claim.
4. **Is identity tied to the OAuth credential, the account ID, or both?** Both:
   the OTP is issued for a (credential, account) pair; the resulting session is
   authorized for that pair.
5. **Does it prove anything about the account currently selected in an
   independently authenticated DTrader browser session?** **No.** It opens a new
   WebSocket session for the account the caller asked about. It says nothing about
   what another browser session has selected.
6. **Can a challenge be generated by one session and verified by the other?**
   **No.** The OTP is single-use, 120 s, and is consumed by the WebSocket that
   connects. There is no "validate this challenge in the other context" operation
   and no cross-session verification endpoint.
7. **Can it be used without opening another Deriv WebSocket connection?** No —
   the only consumer of the OTP is a WebSocket upgrade.
8. **Would using it create a second authenticated trading connection?** Yes — it
   creates a distinct authenticated options trading connection.
9. **Could it be integrated into an existing authorized connection without
   duplicating market-data infrastructure?** Not without changing the current
   architecture (BrowserOwner holds the DTrader browser session; SAT holds no
   second authenticated trading connection). This would be an **architectural
   alternative**, not an approved implementation.
10. **Does Deriv officially support this architecture?** No documented support for
    using an OTP for cross-session identity attestation. The OTP is documented for
    establishing a trading WebSocket session only.

**Explicit distinction (must not be collapsed):**

| Claim | Meaning | Established by OTP? |
| --- | --- | --- |
| **A** | The OAuth credential can access account A. | Yes |
| **B** | A WebSocket authenticated using that credential is authorized for account A. | Yes |
| **C** | BrowserOwner's DTrader session is authenticated to account A. | **No** |
| **D** | Both sessions are independently proven to represent the same Deriv account identity. | **No** |

Only **D** satisfies the current identity-binding requirement. The OTP endpoint
establishes **B**, not **D**.

---

## 5. Account identity response assessment

| Mechanism | Account ID | Account type | Currency | Authenticated identity | Session identifier | Authentication context | Ownership proof | Relationship to another authenticated session |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OAuth account enumeration (`GET /trading/v1/options/accounts`) | Yes | Yes | Yes | Enumeration of owned accounts | No | OAuth access token | Yes (ownership) | **No** |
| `GET /account/v1/nickname` | **No** | No | No | User-level identity only | No | OAuth bearer + gateway headers | User-level | **No** |
| OTP + options WebSocket (`/ws/demo`, `/ws/real`) | Implicit in OTP scope | Implicit (demo/real channel) | Not returned | Authorized account session | OTP (single-use) | OAuth bearer → OTP | Yes | **No** (new session) |
| Options WebSocket account calls (`balance`, `portfolio`, `statement`) | Session's account (implicit) | Implicit in channel | Not a dedicated field | Session-authenticated | No | Same session only | — | **No** |
| Legacy `authorize` → `account_list` | Yes | Yes | Yes | Enumeration after authorize | Token-selected | Legacy session | Yes | **No** |
| Legacy OAuth redirect `acctN/tokenN/curN` | Yes | Derived from acct prefix | Yes | Enumeration + per-account tokens | No | Legacy OAuth redirect | Yes | **No** |
| Wallet transfers & bulk purchase | Caller-supplied account IDs | Caller-supplied | — | Ownership checked | — | Bearer | Ownership | **No** |

A balance response or a matching account ID is **not** cross-session identity
attestation: it is an enumeration and a matching string, not an assertion from
Deriv that the two separate authentication contexts represent the same identity.

---

## 6. Cross-session challenge-response assessment

**No documented Deriv mechanism** allows:

1. generating a fresh challenge in the MambaFX OAuth context,
2. associating it with an exact account identity,
3. validating it in the BrowserOwner DTrader authentication context,
4. obtaining a Deriv-authoritative response proving both contexts represent the
   same account, and
5. binding the result to session generation, freshness and revocation.

What exists: OTP (single-use, single-context WebSocket authorization), OAuth
(access token for user-level authorization), account enumeration (owned accounts).
What does not exist in the published documentation: a cross-session challenge or
attestation endpoint, a session-identity document signed by Deriv, a
"selected-account" claim, or OIDC-style subject binding.

If no documented mechanism exists, what Deriv would need to provide (minimum):

- a supported endpoint/session facility that, given a verified credential in one
  context, returns a **Deriv-authenticated identity assertion** naming the exact
  active account ID, account type and currency;
- with a binding/claim that can be checked in the other context (or a signed
  attestation verifiable by third parties);
- with freshness, replay protection and revocation;
- obtainable without a second OAuth integration or second Deriv market-data
  connection;
- documented as an officially supported integration pattern.

---

## 7. Architectural compatibility matrix

| Mechanism | Reuse existing OAuth | No second OAuth | No second market-data connection | MambaFX user-facing | SAT sole execution authority | BrowserOwner server-owned | No direct MambaFX purchase authority | No DOM/localStorage-only identity | No HMAC promotion | No public capability issuer | No UNCERTAIN retry | No execution activation | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OAuth enumeration (current) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Compatible, but **enumeration only** (category C) |
| OTP + options WebSocket | Yes | Yes | **No** (new authenticated WS) | Yes | Yes | Would change | Yes | Yes | Yes | Yes | Yes | Yes | **Category D** — incompatible (second connection) / category C if repurposed incorrectly |
| `GET /account/v1/nickname` | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Compatible but **no account identity** (category C/E for the requirement) |
| Legacy `authorize` | Yes | Yes | Requires WS | — | — | — | — | — | — | — | — | — | **Legacy/D** |
| Balance/portfolio | Yes | Yes | Requires WS | — | — | — | — | — | — | — | — | — | Category C, same-session only |
| Cross-session challenge | **Not documented** | — | — | — | — | — | — | — | — | — | — | — | Category E |

Constraint notes:
- No mechanism eliminates DOM/localStorage dependence for the BrowserOwner
  session: the DTrader page's active login is what the browser owns; Deriv exposes
  no third-party API to read a browser session's selected account.
- No candidate provides a generic production capability issuer or an execution
  activation path. All candidates were evaluated without assuming execution
  authorization.

---

## 8. Candidate mechanisms and limitations

| Candidate | Category | What it proves | Exact remaining dependency |
| --- | --- | --- | --- |
| OAuth enumeration (`GET /trading/v1/options/accounts`) | **C** | Which accounts the OAuth credential owns | Cannot prove which one is active in the BrowserOwner session |
| OTP + options WebSocket | **C → D** for our architecture | Credential can open a trading session for a caller-named account | Adds a second authenticated trading connection; does not prove BrowserOwner's selected account |
| `GET /account/v1/nickname` | **C / E** | User-level nickname | No account ID, type, currency, session or cross-session binding |
| Balance / portfolio / statement | **C** | Data for the session's own account | Same-session only; no cross-session attestation |
| Legacy `authorize` / redirect `acctN/tokenN/curN` | **C / E** | Enumeration after authorize | Legacy; no selected-account claim; no cross-session proof |
| Cross-session challenge-response | **E** | Nothing documented exists | Would require a new Deriv product/API capability (see §6) |

No candidate meets **D** (both sessions independently proven to represent the same
Deriv account identity). No candidate is category **A** or **B**.

---

## 9. Deriv support inquiry draft (NOT SENT)

**To:** api-support@deriv.com (official contact listed on the Deriv developer
documentation, `developers.deriv.com/docs/account/` footer and `docs/limits/`).

**Subject:** Developer inquiry — supported mechanism to prove an OAuth-selected
account and an authenticated DTrader browser session represent the same account

Body draft:

> Hello Deriv API/Developer Support,
>
> We are integrating a third-party application (OAuth 2.0 Authorization Code +
> PKCE, single registered OAuth client) with a server-owned browser session that
> the user authenticates to DTrader on their own Deriv account. We need to prove,
> using only officially supported Deriv mechanisms, that:
>
> 1. the Deriv account selected through our existing OAuth integration; and
> 2. the Deriv account authenticated in the DTrader browser session
>
> are the same authoritative Deriv account, including exact account ID, account
> type (DEMO or REAL) and currency.
>
> Questions:
> 1. Does Deriv provide a supported way to prove that a third-party
>    OAuth-selected account and an existing authenticated DTrader browser session
>    refer to the same account?
> 2. Is there a supported cross-session identity challenge or attestation
>    mechanism?
> 3. Can that mechanism return the authoritative account ID, account type and
>    currency?
> 4. Can it operate without a second OAuth integration?
> 5. Can it operate without opening a second Deriv market-data (WebSocket)
>    connection?
> 6. Is there an officially supported integration pattern for server-owned
>    browser automation combined with OAuth-backed account selection?
> 7. If such a mechanism does not currently exist, is there a recommended
>    supported architecture (including any documented constraint about using
>    OTP-issued WebSocket sessions, the `/account/v1/nickname` endpoint, or an
>    identity-claim field in the OAuth token) that would satisfy this requirement
>    without a second Deriv connection?
>
> We note the published OpenAPI 3.1.0 specification (README version 1.1.0) does
> not document a session-identity or cross-session attestation endpoint; we would
> appreciate confirmation of whether this capability exists, is planned, or
> requires a partner/enterprise arrangement.
>
> Thank you.

Status: **draft only** — do not send without explicit user authorization.

---

## 10. Feasibility classification

| Class | Meaning | Mechanisms |
| --- | --- | --- |
| **A** — DIRECTLY SATISFIES THE REQUIREMENT | — | none found |
| **B** — POTENTIALLY SATISFIES, REQUIRES DERIV CONFIRMATION | — | none found (no candidate warrants a B classification; no documented mechanism has the needed properties) |
| **C** — AUTHENTICATES AN ACCOUNT BUT DOES NOT PROVE CROSS-SESSION IDENTITY | OAuth enumeration; OTP+options WebSocket (account authorization); balance/portfolio/statement; legacy authorize; account nickname (user-level only) | yes |
| **D** — INCOMPATIBLE WITH CURRENT ARCHITECTURE | OTP+options WebSocket as a second authenticated trading connection; any second OAuth connection; legacy authorize WS | yes |
| **E** — UNSUPPORTED OR UNDOCUMENTED | Cross-session challenge-response / identity attestation; session-identity document; `api-core.deriv.com` as a documented third-party API | yes |

Per-candidate proof-chain statement: for any **A** or **B** candidate there would
need to be an explicit Deriv-authenticated assertion from one context that is
verifiable in the other, plus the ownership, type, currency, freshness, replay,
revocation and session-generation binding. **No such documented candidate
exists.** Therefore there is no A/B proof chain to present, and no C/D/E
candidate is promoted to a solution.

---

## 11. Recommended next action

1. **Keep `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL.** Do not reclassify.
2. **Send the Deriv support inquiry (§9) only after explicit user authorization.**
   Await Deriv's written answer (and any documented API reference) before any
   architectural change.
3. **Do not implement an OTP-based cross-session workaround**: it would add a
   second authenticated trading connection (category D) and would not prove
   BrowserOwner's selected account (category C).
4. **Do not implement a browser-session identity workaround**: DOM/localStorage
   values, observations, HMAC and stable-session evidence are not independent
   Deriv identity attestation and must not be promoted (Stage 4B closure,
   §6 there).
5. **Production readiness remains UNAVAILABLE**; SAT disarmed; DEMO and REAL
   execution disabled; no activation.
6. If Deriv confirms a supported mechanism, perform an updated read-only
   architecture audit against the mandatory constraints in §7 before proposing
   any change.

---

## 12. Source links and retrieval dates

All retrieved **2026-12-31**:
- https://developers.deriv.com/docs/intro/authentication/
- https://developers.deriv.com/docs/intro/oauth/
- https://developers.deriv.com/docs/options/
- https://developers.deriv.com/docs/options/websocket/
- https://developers.deriv.com/docs/options/get-accounts/
- https://developers.deriv.com/data/production-openapi.json
- https://developers.deriv.com/docs/account/
- https://developers.deriv.com/docs/account/account-nickname/
- https://developers.deriv.com/docs/account/balance/
- https://developers.deriv.com/docs/account/portfolio/
- https://developers.deriv.com/docs/workflows/
- https://developers.deriv.com/docs/best-practices/
- https://developers.deriv.com/docs/limits/
- https://developers.deriv.com/docs/intro/api-overview/
- https://developers.deriv.com/docs/authentication (legacy/search extract)
- https://developers.deriv.com/docs/oauth (legacy/search extract)
- https://developers.deriv.com/docs/account-apis (legacy API list, search extract)

Local sources inspected read-only:
- MambaFX: `src/index.js:6, 84, 146, 153, 173–204, 242, 254, 257`
- SAT: `super_ai_trader/execution.py:168–249` (live account API probe);
  `super_ai_trader/account_evidence.py:119–196`
- Prior dependency record: `docs/STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md`
- Stage 4B closure: `docs/STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`

---

## 13. Explicit statement on the dependency

**`DERIV-AUTH-ACCOUNT-BINDING-001` remains `OPEN — EXTERNAL`.**

No officially documented Deriv mechanism establishes that the account selected
through MambaFX's existing OAuth integration is the same authoritative account as
the one authenticated in SAT's BrowserOwner-controlled DTrader session, with
independently verified account ID, account type, currency, authentication context
and session continuity. No implementation was performed; no source, tests,
configuration, execution flags or existing reports were modified; no trade,
proposal, purchase or live account switching occurred. Stage 6.5 was not started.

This file is an investigation report only. It should be reviewed together with the
Deriv support inquiry draft (§9) before any further action.