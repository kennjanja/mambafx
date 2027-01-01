# STEP 6 — STAGE 3 CORRECTIVE INVESTIGATION 2

# DERIV OAUTH-TO-BROWSEROWNER IDENTITY BINDING

## STRICTLY READ-ONLY ARCHITECTURE, AUTHENTICATION AND DEPENDENCY AUDIT

**Date:** 2026-12-22
**Type:** targeted, strictly read-only investigation (investigation + reporting only).
**Objective:** determine whether Deriv supports a documented, secure, user-authorized
mechanism to independently bind **A = Deriv OAuth identity**, **B = Deriv-
authenticated account identity**, **C = account selected in the browser**, and
**D = account authenticated in the active SAT BrowserOwner session**.
**Scope:** no production source, tests, configuration, credentials, browser
profiles, databases or dependencies modified. No staging/commit/push/merge/rebase;
no `reset/clean/checkout/restore/stash`. No token, secret or value inspected or
exposed. No Deriv trading operation, no OTP, no WebSocket, no browser launch.

**Classification legend:** VERIFIED · PARTIALLY VERIFIED · NOT VERIFIED · UNVERIFIED (documentation insufficient)

---

## 1. Repository baseline (re-verified)

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 8 | 57 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 67 |

Both match the accepted baseline. `src/market_data/**` has no diff. Stage 2 = **A**;
Stage 3 = **B** (secure evidence channel accepted; authority source blocker).
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` preserved. No file changed by this audit
outside the three required reports.

---

## 2. OAuth architecture (existing implementation)

All verified by reading `mambafx/src/index.js` (Cloudflare Worker):

- **Authorization URL:** the Worker uses `https://auth.deriv.com/oauth2/auth`
  (`AUTH_URL`). The published OpenAPI `oauth2` flow documents
  `https://oauth.deriv.com/oauth2/authorize` (authorizationCode) — the Worker
  host differs from the spec's documented host (noted; the accepted Worker flow
  is not changed by this audit).
- **Token URL:** the Worker uses `https://auth.deriv.com/oauth2/token`
  (`TOKEN_URL`); the published spec documents `https://oauth.deriv.com/oauth2/token`.
- **API base:** `https://api.derivws.com` (`API_BASE`).
- **Client identity:** `env.CLIENT_ID` (Worker secret binding, not in repo);
  `env.REDIRECT_URI`; `env.SESSION` = a Cloudflare KV namespace.
- **Flow:** OAuth 2.0 **Authorization Code + PKCE (S256)**. `authStart` mints
  `state` + PKCE `verifier`/`challenge` (`response_type=code`, `code_challenge_method=S256`),
  stores `{verifier, scope, t}` in KV `oauth:<state>` with a TTL, redirects to
  Deriv. `authCallback` consumes the state (single-use, deleted) then POSTs
  `grant_type=authorization_code`, `client_id`, `code`, `code_verifier`,
  `redirect_uri` to `TOKEN_URL`.
- **Scope granted:** the Worker constant `SCOPE = "trade"` (verified). The
  published documented OAuth scopes are `trade` (access to trading operations),
  `account_manage` (write access for account creation/management),
  `application_read` (read-only access to your registered applications) and
  `payment` (payment agent deposit/withdrawal). **None of these is a read-only
  account-identity scope**, and the Worker requests only `trade`.
- **Token custody:** the returned `access_token` is stored **server-side** in
  Worker KV as `sess:<sid>` = `{access_token, created, trade_authorized}` with
  `expirationTtl` (clamped ≤ 86400 s, default `DEFAULT_SESSION_TTL`). The browser
  receives only an opaque `mfx_session` cookie (`sid`) and a one-time
  `login_code` handoff; the access token is **never** returned to the frontend
  or logged.
- **Token consumption:** `derivHeaders` attaches `Authorization: Bearer <access_token>`
  - `Deriv-App-ID` to calls against `api.derivws.com`, e.g.
  `GET /trading/v1/options/accounts` in `meAccounts` (route `GET /me/accounts`).
- **Revocation/expiry:** the KV `expirationTtl` bounds the session; `meLogout`
  deletes the session record. Refresh: the Worker does not appear to implement
  `refresh_token` exchange (the stored record holds only `access_token`,
  `created`, `trade_authorized`); a new login is required at expiry.
- **No identity claim surfaced:** the Worker does not obtain/return an
  OIDC `id_token`, `sub` or `email`; there is no `/userinfo` or `/me/identity`
  route in the Worker. The only OAuth-derived data is the account list from
  `GET /trading/v1/options/accounts`.
- **SAT ↔ OAuth:** **no SAT component references** the Worker, `auth.deriv.com`,
  `/oauth`, `mfx_session` or `access_token` (searched all `super_ai_trader/*.py`
  → zero hits). SAT has **no OAuth integration** and **no server-to-server
  credential** to the Worker or to Deriv.

### 2.1 Answers to the OAuth identity questions (section 3)

1. **Which Deriv identity does OAuth authenticate?** A Deriv **user** (the party
   consenting to the OAuth grant), represented by the access token; the token is
   not bound to a specific account (accounts are enumerated, not fixed).
2. **User, account, or both?** Primarily the **user** (token carries the user's
   grant); the account is selected later from the user's account list.
3. **Can the token securely be used by an approved server-side component?**
   The token is currently held only in the Worker KV; **no approved server-side
   component in SAT** receives it. Moving it to SAT would require a new
   least-privilege credential and a service-to-service channel (not present).
4. **Can SAT independently obtain account identity using that token?** **No** —
   SAT has no token and no client for `auth.deriv.com`/`api.derivws.com`.
5. **Can the token enumerate the user's accounts?** **Yes** —
   `GET /trading/v1/options/accounts` returns the account list for the token.
6. **Can it identify the currently selected browser account?** **No** — there is
   no "selected account" field in the account list; browser selection is
   frontend UI state (`localStorage` in the Deriv SPA / SPA view), not server
   state.
7. **Can it establish mode and currency?** **Yes** — per account via `account_type`
   (`demo`/`real`) and `currency` (see §4 schema).
8. **Does OAuth provide an identity claim/account-binding identifier?**
   **No OIDC-style subject/account binding claim is documented or returned**
   (no `id_token`/`sub`/`email`); the only authoritative data is the account list.
9. **Scopes actually granted?** `trade` (broad; includes trading capability).
10. **Can scopes be restricted to identity/account observation without trading?**
    **No** — the published documented OAuth scopes are `trade`, `account_manage`,
    `application_read`, `payment`; none is a read-only *account-identity* scope
    (the `application_read` scope is for registered *applications*, not trading
    accounts). Restricting to a read-only account-identity scope is **NOT
    VERIFIED** to exist.
11. **Refresh / revocation?** `refresh_token` flow is **not implemented** in the
    Worker; revocation is via KV TTL expiry / logout deletion; Deriv-side
    revocation is not actively detected.
12. **Consequence of moving OAuth to SAT?** Would expose a `trade`-scoped user
    token to SAT, enlarging the trust boundary and trading-capability blast
    radius, and still would **not** identify the browser-selected account
    (see §3). Not justified.

---

## 3. Critical identity-binding question (A = B = C = D)

- **A = B:** the token owner (A) and the enumerated account ids (B) are linked
  by Deriv's authenticated account list (only if the credential exists).
- **C = D:** already proven in-session by Stage 3 (the browser's own
  cookie-authenticated account record matches the active login).
- **B ↔ C/D:** **NOT establishable.** The account list enumerates accounts
  available to *that* token; it does **not** identify which account is
  selected in the browser. Even if SAT held the OAuth token, the account list
  alone cannot prove the browser-selected account equals one of the listed
  accounts for the same user — and there is no documented Deriv endpoint that
  returns the "selected account" of a separate browser session.

**Therefore the relationship A = B = C = D cannot be established with the
currently available, documented, credential-backed mechanisms in this
environment.**

---

## 4. Official Deriv API evidence (from the published OpenAPI spec)

Fetched the published production OpenAPI (`production-openapi.json` Q1 2025
snapshot; all facts quoted from the spec, read-only):

- **`OptionsAccount` schema** (used as items of `GET /trading/v1/options/accounts`
  `200` response `{ data: [ ... ] }`):
  - `account_id` (string) — Deriv login id of the account (**authoritative**).
  - `account_type` (string, enum `demo` / `real`) — **authoritative mode**.
  - `currency` (string) — account currency (**authoritative**).
  - `status` (string, e.g. `active`) — account status (**authoritative**).
  - `group`, `balance` (and related numeric fields) — supplementary.
  - **`is_virtual` is NOT a property of the current Options REST `OptionsAccount`
    schema.** Virtual status is `account_type == 'demo'`.
- **Security:** the endpoint is secured by the `oauth2` security scheme with
  scope **`trade`** (`[{'oauth2': ['trade']}]` from the spec); there is **no**
  PAT/`app_id`-only anonymous mode that returns account identity.
- The documented summary/description states it "Returns every options trading
  account the authenticated user owns, including both real and demo accounts.
  Use this to discover the account IDs needed for placing trades, opening
  WebSocket connections, or resetting demo balances." — i.e. it is an
  **enumeration** of the user's accounts, not a current/selected-account query.
- **No "current/selected account" operation, and no user-identity/subject
  operation (no `/userinfo`, no email/`sub` claim) exists** in the published
  spec; the Identity-tagged operations are account/OTP/legacy-mapping only.
- **OTP:** `POST /trading/v1/options/accounts/{accountId}/otp` (secured by
  `oauth2`/`trade`) issues a **short-lived single-use OTP valid for 120 seconds**
  and returns `{ data: { url }, meta }` — a ready-to-use account-scoped WebSocket
  URL with the OTP attached. The URL targets the demo or real channel based on
  the **caller-supplied** `accountId`; the OTP is short-lived and single-use.
- **Account-scoped WebSocket (`ws/demo`, `ws/real`):** the spec describes both as
  "scoped to a demo / real-money options trading account", upgraded via a valid
  OTP from the OTP endpoint, and explicitly meant to "send trading instructions,
  and receive order and position updates" (real settles against the account's
  real balance). They are **trading channels**, not a read-only identity channel,
  and the account id is caller-supplied (scoped by the OTP for that account).
- Neither is a "select the browser's current account" mechanism; both require
  an OTP minted for an account id supplied by the caller. A successful WS
  connection/OTP **alone does not prove account identity** and does not bind
  to the OAuth user beyond the credential used to mint the OTP.
  - Using an account-scoped WS to verify identity would also **introduce a
    second Deriv connection** (the mandate forbids a second market-data
    connection).
- **Legacy:** `GET /trading/v1/options/legacy/accounts` and
  `GET /trading/v1/options/legacy/migration-status` exist but are documented as
  temporary/legacy mapping; **not** the primary current identity source.
  `POST /account/v1/nickname` returns account nicknames only (not mode/identity).

---

## 5. BrowserOwner identity observations

- Stage 3 `BrowserOwner.observe_account_identity()` returns the genuine
  **in-session** identity: the Deriv SPA's own cookie-authenticated account
  record (login id, currency, `account_type`/mode derived) plus visible DOM
  classifier, with `account_mode_verified` and `login_id_matches` required.
- These observations are **browser-rendered / browser-session-bound** (D),
  corroborated by the same-origin authenticated account record. They are **not**
  independently verifiable by a server-side OAuth authority, because the OAuth
  authority's account list cannot say which account the browser had selected.
- The BrowserOwner never reads/exposes cookies, passwords, OTPs or browser
  access tokens, and does not scrape sensitive storage (confirmed).

---

## 6. Identity-binding candidate analysis

### Option A — OAuth subject/account identity

- **Documentation:** Deriv OAuth 2.0 Authorization Code + PKCE (`auth.deriv.com`).
- **Identity fields:** no OIDC `id_token`/`sub`/`email`; the token is a user
  grant, not an account identity claim.
- **Verdict:** **UNVERIFIED / insufficient** — no documented subject/account
  binding claim to compare against BrowserOwner.

### Option B — Deriv authenticated account information

- **Operation:** `GET https://api.derivws.com/trading/v1/options/accounts`
  (`oauth2`/`trade`).
- **Returns:** `account_id`, `account_type`, `currency`, `status`, `group`,
  `balance` for the credential's accounts.
- **Can it identify a specific account (vs enumerate)?** It **enumerates**; it
  does not return a "current selected" account. `account_id` is authoritative
  for a listed account, but selection is not represented.
- **Verdict:** authoritative for B, **not** for C/D; alone cannot bind.

### Option C — Account-scoped authenticated WebSocket

- **Selection:** caller-supplied `accountId` → OTP (120 s, single-use) →
  `ws/demo` or `ws/real` (both are *trading* channels per the spec).
- **Does the connection independently authenticate that account?** The OTP
  authenticates the credential's authorisation for that account id; the account
  id is caller-supplied, so it does not prove the browser selected it.
- **Read-only identity response:** there is **no** dedicated read-only identity
  operation in these WS channels; they are documented for market data, trading
  instructions and order/position updates (**trading is prohibited — never
  submit any trading operation**).
- **Binding to OAuth identity:** only through the credential that minted the OTP
  — no cryptographic binding to the browser session.
- **Second Deriv connection?** **Yes** — would introduce a second connection.
- **Verdict:** **not usable** for C/D binding; violates the no-second-connection
  constraint.

### Option D — Browser session binding (existing BrowserOwner)

- **Observations:** genuine in-session Deriv account record (D), never reading
  cookies/tokens.
- **Independently verifiable?** **Only partially** — corroborated in-session by
  the same-origin authenticated record; **not** independently confirmed by a
  separate authority.
- **Verdict:** strongest available for D; **insufficient alone** to establish
  A = B = C = D.

### Option E — Explicit user-authorized account confirmation

- **Supported flow?** No documented Deriv mechanism provides a cryptographic
  challenge/provider-backed confirmation that binds the browser-selected
  account to the OAuth identity. A user clicking a button or typing an account
  id is **not** proof by itself (explicitly stated by the mandate).
- **Verdict:** **UNVERIFIED / does not exist** as a documented primitive.

---

## 7. Required decision matrix

| Candidate | Authoritative identity | Browser binding | DEMO/REAL verification | Security | Additional connection | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| A. OAuth subject/account identity | No OIDC `sub`/account claim; user-grant token only | No | No | `trade` scope, broad | No | **Insufficient** |
| B. `GET /trading/v1/options/accounts` (OAuth/PAT) | Yes for `account_id`/`account_type`/`currency`/`status` of listed accounts | **No** (enumerates, not selected) | Yes (`account_type`), no `is_virtual` | Strong transport; `trade` scope; token only in Worker KV (not SAT) | No | **Authoritative B only; insufficient for C/D** |
| C. Account-scoped WS (OTP → `ws/demo`/`ws/real`) | Caller-supplied account id, OTP-bound | No (id caller-supplied, not browser-selected) | Via account-scoped channel only; trading channels (prohibited) | Requires `trade` token to mint OTP; trading WS exists (prohibited) | **Yes (second connection)** | **Reject** |
| D. BrowserOwner in-session observation | Genuine in-session record (D) | **C == D proven in-session** | Yes (`account_type`/model) | Reads no cookies/tokens; read-only | No | **Strongest for D; insufficient alone** |
| E. User-authorized confirmation (cryptographic) | Not documented | Not available | — | N/A | — | **UNVERIFIED / does not exist** |

---

## 8. Security analysis

- **OAuth token custody:** token lives only in Worker KV; `mfx_session` cookie
  is opaque; no token returned to the frontend or logged. Moving it to SAT
  would expand the blast radius (`trade`-scoped) and still not bind to the
  browser selection.
- **Least-privilege scopes:** no identity-only read scope is documented; the
  worker uses `trade`, which is broader than needed for identity. A read-only
  scope is **NOT VERIFIED** to exist for Options.
- **Expiry/revocation:** KV TTL + logout; no `refresh_token`; Deriv-side
  revocation is not actively detected. A revoked token yields 401/403 (fail closed).
- **Service-to-service auth:** SAT has **no** attestation channel to the Worker
  or Deriv. A future implementation would need a new server-side least-privilege
  credential plus a signed evidence path (Stage 3 already provides the signed
  evidence and Node verification; it lacks the authoritative A/B→C/D link).
- **BrowserOwner binding:** strong in-session (C == D), session generation,
  account switching, currency change, session expiry and revocation are already
  detected/durable (Stage 3). What is missing is the external
  server-authoritative confirmation that the browser-selected account equals the
  OAuth-credentialed account.
- **Replay/freshness/integrity/cross-session reuse/restart:** already handled by
  the Stage 3 evidence channel (HMAC, expiry, durable replay, revocation,
  restart fail-closed).
- **Audit logging without secrets:** preserved (no token/secret logged).

---

## 9. Dependency requirements

No dependency resolves the binding gap. Required components and status:

| Component | Status |
| --- | --- |
| SAT HTTP client, MambaFX Node client | present (no new dep) |
| OAuth/PAT credential reachable to SAT | **MISSING** (token only in Worker KV; no PAT) |
| Read-only identity scope | **not documented** (only `trade`) |
| Secure server-side token store for SAT | **MISSING / not justified** |
| Signed evidence + Node verifier + BrowserOwner binding + replay/revocation | present (Stage 3) |
| Second Deriv connection | **disallowed** |

---

## 10. Exact unresolved blockers

- **B-OAUTH-1 — No A = B = C = D binding mechanism.** No documented Deriv
  endpoint or OAuth claim returns the browser-selected account; the account
  list enumerates only. No cryptographic user-confirmation primitive exists.
- **B-OAUTH-2 — No SAT-reachable credential.** The only OAuth token is in the
  MambaFX Worker KV (browser-facing, `trade` scope); SAT has no server-to-server
  credential and no PAT is configured.
- **B-OAUTH-3 — No identity-only scope.** The documented OAuth scopes are
  `trade`, `account_manage`, `application_read`, `payment`; none is a read-only
  account-identity scope. Even a future attempt would require minimising scope.
- **B-OAUTH-4 — `is_virtual` not in current REST schema** (mode via `account_type`).

---

## 11. Direct answers to the final questions

1. **Can the existing OAuth identity securely reach an approved server-side
   verifier?** **No** — the token is Worker-KV only, browser-facing; SAT has no
   server-to-server credential.
2. **Can Deriv independently confirm the authenticated account?** **Yes as an
   account list** (`account_id`/`account_type`/`currency`/`status`), but **not
   which account is selected**.
3. **Can that identity be bound to the actual BrowserOwner session?**
   **No** — no documented mechanism; C == D is in-session only.
4. **Can the system establish account mode and currency?** **Yes** for listed
   accounts (B); **in-session** for D; but not as a single bound identity.
5. **Can it detect account switching and session expiry?** **Yes** in-session
   (Stage 3); not cross-authoritatively.
6. **Can it be achieved without a second Deriv market-data connection?**
   **Yes** — nothing above requires one (and the WS option that might is
   disallowed).
7. **Is a secure implementation currently possible?** **No** — the essential
   A = B = C = D binding link is unavailable.

---

## 12. Recommended next action

Keep **DERIV_ACCOUNT_IDENTITY = UNAVAILABLE** and the Stage 3 verdict **B**.
Do not implement a speculative bridge. To clear the blocker, the owner would
need to provide:

- a Deriv-sanctioned **selected-account binding** primitive (documented endpoint
  or cryptographic user-confirmation that ties the browser-selected account to
  the OAuth identity), **and**
- a **least-privilege server-side credential** (read-only identity scope, or a
  PAT in an approved server-side secret store) that SAT can use for independent
  verification — **without** a second Deriv connection.

Absent those, no implementation is justified. **Stage 4 is not begun.**

---

## 13. Git preservation (this investigation)

- Both repos: branch/HEAD unchanged; **staged = 0**; pre-existing modifications
  preserved (8 SAT / 36 MambaFX); `src/market_data/**` diff empty; safety files
  untouched.
- Only this report was added (identical copies in both repos, SHA-256 matched).
- No token/secret value was read, copied or written into any report.
