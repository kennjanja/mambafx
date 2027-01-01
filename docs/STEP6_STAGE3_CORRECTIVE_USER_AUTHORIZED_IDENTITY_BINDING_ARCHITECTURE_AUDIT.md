# STEP 6 — STAGE 3 CORRECTIVE INVESTIGATION 3
## USER-AUTHORIZED DERIV IDENTITY BINDING ARCHITECTURE
### MAMBAFX + SUPER AI TRADER — STRICTLY READ-ONLY ARCHITECTURE, SECURITY AND DEPENDENCY AUDIT

**Date:** 2026-12-22
**Type:** strictly READ-ONLY investigation (analysis + reporting only).
**Repos:** `C:\Users\Administrator\mambafx`, `C:\Users\Administrator\super-ai-trader`
**Classification legend:** VERIFIED · PARTIALLY VERIFIED · NOT VERIFIED · UNVERIFIED (documentation insufficient)

---

## 1. Executive verdict

**VERDICT: the binding is NOT achievable with the current environment. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved.**

No existing, documented, supported mechanism lets SAT independently prove that the
**exact account observed in the active BrowserOwner session** is the **same account**
authenticated by the trusted Deriv identity source (the MambaFX Worker's OAuth
session). The Worker can prove *which accounts the OAuth user owns* (an enumeration);
BrowserOwner can prove *which account the browser SPA displays* (a UI/session
observation). **Nothing supported links the two.**

The decisive gap is confirmed against the actual implementation:

- The Worker `GET /me/accounts` (`src/index.js` → `api.derivws.com/trading/v1/options/accounts`)
  **enumerates accounts** for the token. It has **no "selected account" concept**, and the
  Worker session record stores only `{access_token, created, trade_authorized}` — **no
  account identity**.
- BrowserOwner observes the account via `localStorage('active_loginid')` (browser UI
  storage) + a same-origin browser fetch to `api-core.deriv.com/cfd/v1/options/accounts`.
  That is a **browser-session observation (C == D, in-session only)**, not an
  independently verified account identity.
- BrowserOwner and the Worker have **no mutual authentication and no shared session**.
  They do not even read the same account host or the same credential: the Worker calls
  `api.derivws.com` with an **OAuth bearer token**; the browser calls `api-core.deriv.com`
  with **browser-session cookies**. There is no browser↔Worker challenge channel to bind
  the two.
- SAT holds **no Deriv credential** (no OAuth token, no PAT). The only OAuth token lives in
  the Worker KV, browser-facing and `scope=trade`.

A user clicking a confirmation button is a user assertion (not independent evidence). A
browser-displayed account ID is UI-derived. Account enumeration is not selection. A
trading-WebSocket/OTP shortcut would add a second Deriv connection and is forbidden.
Therefore the acceptance criterion — *"SAT can independently verify that the exact account
observed in the existing BrowserOwner session is the same account authenticated by the
trusted Deriv identity source"* — is **not met by any candidate**, and the Stage 3 verdict
remains **B (conditionally accepted)** with `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 2. Verified current architecture

### 2.1 Baseline (re-verified, unchanged by this audit)

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 8 | 58 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 68 |

`src/market_data/**` untouched (read-only). All pre-existing modifications/untracked files
preserved. Only this report was added.

### 2.2 Existing OAuth and Worker (`mambafx/src/index.js` — Cloudflare Worker)

VERIFIED by direct read of `src/index.js`:

- **Flow:** OAuth 2.0 Authorization Code + **PKCE S256**. `authStart` mints `state` +
  `verifier`/`challenge` (`response_type=code`, `code_challenge_method=S256`), stores
  `{verifier, scope, t}` in KV `oauth:<state>` with `STATE_TTL=600`, redirects to
  `https://auth.deriv.com/oauth2/auth` with `SCOPE = "trade"`.
- **Callback / token exchange:** `authCallback` consumes the single-use state (deletes
  `oauth:<state>`), POSTs `grant_type=authorization_code` + `code_verifier` to
  `https://auth.deriv.com/oauth2/token`, and stores the access token **server-side in KV**
  at `sess:<sid>` = `{access_token, created, trade_authorized}` with `expirationTtl`
  (clamped ≤ 86400 s). The browser receives only an opaque `mfx_session` cookie (HttpOnly,
  Secure, SameSite=None) and a one-time `hand:<code>` handoff → `POST /auth/exchange`
  returns the opaque `session_token`.
- **Session validation:** `loadSession` reads `sess:<sid>` from KV; `sessionIdFrom` accepts
  the opaque cookie *or* `Authorization: Bearer <sid>` (for browsers that block third-party
  cookies). The access token is **never** returned to the frontend or logged.
- **Routes and auth boundaries (`known` list):** `/auth/start`, `/auth/callback`,
  `/me/session`, `/me/accounts`, `/ws/otp`, `/logout`, `/auth/exchange`.
  - `GET /me/session` → `{logged_in, trade_authorized}` — **no account identity**.
  - `GET /me/accounts` → calls `api.derivws.com/trading/v1/options/accounts` with
    `Bearer <access_token>` + `Deriv-App-ID`, and returns a **mapped list**:
    `account_id, loginid, account_type, is_virtual (= account_type==='demo'), currency, balance`.
    This is an **enumeration** of the user's accounts.
  - `POST /ws/otp` → **retired `410`** (`legacy_execution_retired`); it no longer issues an
    OTP. (Correct: trading-channel OTP is not an identity shortcut.)
- **What the Worker holds about account identity:** only the **enumeration list**. Its
  session record has **no selected-account field**, **no id_token/sub/email claim**, and
  **no identity-binding identifier**. The Worker **cannot distinguish the account selected
  in the actual browser session** from the other accounts in the same enumeration.
- **No server-to-server channel to SAT:** the Worker is a public Cloudflare endpoint
  (`REDIRECT_URI = https://mambafx-backend.kenkin1122.workers.dev/auth/callback`,
  `ALLOWED_ORIGIN = https://kennjanja.github.io`). CORS is restricted to the SPA origin.
  It exposes **no service token** and no signed-attestation endpoint. SAT never calls the
  Worker (searched all of SAT: zero references to `mambafx-backend`, `workers.dev`,
  `auth.deriv.com`, `/me/accounts`, `mfx_session` outside the mirror/scratch copies).

### 2.3 BrowserOwner and browser session (`super_ai_trader/browser_owner.py`, `browser.py`, `execution.py`, `account_evidence.py`)

VERIFIED by direct read:

- **Ownership:** `BrowserOwner` is the single server-owned browser owner; one
  `CrossProcessOwnership` mutex + record `{pid, owner_id, generation, started_at, engine}`
  (never secrets). `owner_id = uuid4().hex`; `generation` increments on each `start()`.
- **Session generation / observation sequence / timestamps:** `observe_*` increment a
  monotonic `_seq`; each observation carries `owner_id`, `generation`, `seq`,
  `observed_at`. `observe_account_identity()` returns `owner_id`, `session_generation`,
  `observation_seq`, `observed_at_ms`.
- **What BrowserOwner actually observes (`execution._live_account_mode_evidence`):**
  - reads visible DOM text (account label) and runs `_LIVE_ACCOUNT_API_JS`, which:
    1. reads `localStorage.getItem('active_loginid')` → the **browser-selected** login id,
    2. does a **same-origin, cookie-authenticated** `fetch('https://api-core.deriv.com/cfd/v1/options/accounts',
       {credentials:'include'})` and finds the entry matching `active_loginid`,
    3. returns `{loginid, account_type, is_virtual (=account_type==='demo'), currency}`.
  - `account_mode_evidence` requires **DOM=DEMO AND API=DEMO AND login_id_matches** → DEMO;
    any REAL → REAL; else UNVERIFIED. `observe_account_identity` sets `session_status`
    `ACTIVE` only when verified+matched+currency present.
- **Authoritative vs UI-derived:** the account ID seen by BrowserOwner is **UI-derived**
  (`localStorage` selection) corroborated by a **browser-session cookie call**; it is a
  genuine in-session record (so **C == D in-session** is proven) but it is **not
  independently authorized by a separate identity source** and **not bound to the Worker's
  OAuth session** (different host, different credential, no mutual auth).
- **Account-switch / disconnect / restart detection:** Stage 3 revokes evidence on
  stop/failure/DEGRADED and on a new generation (`_revoke_identity_evidence`); a
  `session_generation` change or identity change between observations flips the
  anchor/revocation in the issuer/verifier. Browser disconnect → `browser_not_connected`
  → fail closed. Restart → new generation → prior evidence durably revoked.
- **Trusted browser-to-Worker communication:** **NONE.** There is no browser↔Worker
  challenge-response channel, no shared session, no mutual TLS, no shared secret between
  the Deriv SPA browser session and the Worker.

### 2.4 SAT evidence verification (`super_ai_trader/account_identity_evidence.py`, `server.py`, `mambafx/src/integration/accountIdentityVerifier.mjs`, `accountIdentityBroker.mjs`)

VERIFIED:

- **Secure evidence channel (Stage 3):** `GET /v1/browser/identity-evidence`
  (`server.py`) — loopback-only, bearer-auth `SUPER_AI_TRADER_TOKEN`, GET only, no query.
  Returns `issuer.issue(owner.observe_account_identity())` — a freshly observed,
  **HMAC-SHA256 signed** evidence record (closed schema, canonical JSON, `sort_keys`).
- **Signing / key custody:** HMAC secret = `DERIV_IDENTITY_EVIDENCE_SECRET`, resolved only
  from process env (SAT `.env` fallback), **never returned or logged**; min length 32;
  fail-closed when absent (signed UNAVAILABLE record with `"0"*64`). **This secret is absent
  from both `.env` key lists** (SAT keys: `SUPER_AI_TRADER_*`, `DERIV_URL`, `DERIV_BROWSER`,
  `MAMBAFX_API_TOKEN`, `MAMBAFX_INSTRUCTION_INGEST_ENABLED`; MambaFX keys:
  `SUPER_AI_TRADER_BASE_URL`, `MAMBAFX_API_TOKEN`, `MAMBAFX_PROXY_*`, …) — so evidence
  currently fails closed as `signing_secret_unavailable` unless provisioned at runtime.
- **Independent verification (Node):** `AccountIdentityVerifier` recomputes the HMAC with
  its own secret, enforces closed schema, mode/is_virtual agreement, currency, owner_id +
  session_generation, monotonic observation_seq + `stableIntervalMs`, **two stable
  observations**, timestamp skew + expiry, durable revocation, durable replay
  (`identity_replay`), and account/session-switch detection (`identity_stable_anchor`).
  `AccountIdentityBroker` polls the loopback endpoint and returns `VERIFIED` only after two
  independent stable observations; anything else is `UNAVAILABLE`/`REJECTED`. **It never
  returns execution authority** (`execution_authorized:false`, `purchase_capability:false`).
  Rejects any payload claiming capability.
- **Capability issuance / readiness:** `server.py` `_identity_evidence_payload` and the
  verifier/broker return identity evidence only; readiness/capability is a separate
  fail-closed path (`readiness.py`, `readiness_engine.py`) and is **not** driven by identity
  evidence alone. Preparation fingerprint / execution identity binding are separate
  (Stage 2/3) modules; this audit does not modify them.
- **Can SAT independently verify evidence without trusting browser-supplied assertions?**
  **PARTIALLY.** SAT independently verifies the **integrity/freshness/replay/revocation/
  stability** of the evidence (the secure channel is genuine). SAT does **NOT**
  independently verify the **authority** of the account identity, because the identity
  inside the evidence originates from **BrowserOwner's browser observation**, not from an
  independent Deriv identity authority. HMAC proves "SAT observed this in the browser",
  not "Deriv independently attests this account is the OAuth-authenticated account".

### 2.5 The five distinct identity notions (never interchangeable)

| Notion | Source (verified) | What it proves |
| --- | --- | --- |
| **OAuth credential identity** | Worker KV `sess:<sid>` access token (`SCOPE=trade`) | a Deriv **user** consented; token owner (A) |
| **Enumerated Deriv accounts** | Worker `GET /me/accounts` → `api.derivws.com/.../accounts` | account IDs the token **owns** (B) — a list, not a selection |
| **Browser-selected account** | Deriv SPA `localStorage('active_loginid')` (C) | which account the UI currently shows |
| **BrowserOwner-observed account** | `observe_account_identity` = C + same-origin cookie fetch to `api-core.deriv.com` (D) | C == D **in-session** only |
| **Independently verified account identity** | (would require a Deriv-attested binding of A/B to C/D) | **UNAVAILABLE — does not exist in this environment** |

The gap is precisely **B ↔ C/D** (and, equivalently, **A ↔ C/D**): the enumeration (B)
does not identify the browser selection (C/D), and no supported mechanism binds them.

---

## 3. Exact missing identity-binding link

```
Deriv OAuth user (A)  ──[Worker account enumeration]──▶  account list (B)
BrowserOwner session   ──[DOM + same-origin cookie API]──▶  browser account (C==D)   [in-session only]
                                                                       │
                    MISSING LINK:  B (or A)  ◀─── trusted, supported, ▷  C/D
                    SAT-verifiable binding of the SELECTED browser account
                    to the OAuth-authenticated account
```

- The Worker enumeration (B) and the BrowserOwner observation (C/D) are produced by
  **different hosts, different credentials, different sessions**, with **no shared secret
  and no mutual authentication**.
- No Deriv-supported operation reports the "currently selected account" of a separate
  browser session, and no OAuth claim/subject/account-binding identifier exists.
- SAT has **no Deriv credential** to perform any independent check on its own.
- Therefore, **no supported mechanism establishes the binding in this environment.**

---

## 4. Candidate architecture analysis

Each candidate evaluated separately against the mandate.

### Candidate 1 — Worker-issued attestation

*Could the existing Worker issue a signed, short-lived attestation using information it can
independently establish from its authenticated OAuth session?*

- The Worker can independently establish (from its OAuth token) the **account enumeration**
  (`GET /trading/v1/options/accounts`) and `trade_authorized`. That is authoritative for
  **B (enumerated accounts)** and for **A (the user)**.
- The Worker **cannot establish the actual browser-selected account**: its session record
  has no selected-account field; the account list carries no selection; there is no
  "current/selected account" endpoint. The Worker cannot distinguish the account chosen in
  the SPA from the other enumerated accounts.
- It also has **no trusted channel to BrowserOwner** and **no SAT-reachable credential**
  (its attestation would have to be delivered via a new server-to-server mechanism, and it
  would still attest only an *enumeration*, not the selection).
- **Verdict: INSUFFICIENT EVIDENCE.** A Worker attestation over the account list proves B,
  not C/D. It cannot prove the actual browser-selected account.

### Candidate 2 — User-authorized account confirmation

*Could a user explicitly confirm the intended account through an authenticated
Deriv-supported operation, with a challenge bound to the existing BrowserOwner session?*

- A Deriv-supported, authenticated, challenge-bound confirmation primitive: **not
  documented** (no endpoint, scope, or claim for it in the published Options API/OAuth).
- The closest documented behaviour is the **OAuth consent** (user grants `trade`) and the
  **legacy redirect flow returning per-account tokens** (`acctN`/`tokenN`) — neither is a
  cryptographic challenge bound to the *BrowserOwner session*, and neither reports the
  browser-selected account.
- A user clicking a button / typing an account ID / confirming in a SAT UI is a **user
  assertion**, not independently verifiable evidence (the mandate explicitly rejects a
  confirmation button alone). A challenge bound to BrowserOwner would only prove the human
  *typed* an ID into SAT; it would not prove Deriv selected/authenticated that account in
  the browser, nor bind it to the OAuth credential.
- **Verdict: REJECTED** (as independent evidence). It is at best a user assertion, and no
  Deriv-supported challenge-bound variant exists.

### Candidate 3 — BrowserOwner-to-Worker challenge-response

*Could BrowserOwner and the Worker establish a challenge-response binding that proves the
account observed in the browser belongs to the authenticated OAuth session?*

- **No such channel exists today.** BrowserOwner runs in the SAT process (loopback) and
  talks to the Deriv SPA via the browser engine; the Worker is a public Cloudflare endpoint
  that SAT never calls and that exposes no signed-attestation or challenge route. There is
  no shared session, shared secret, or mutual authentication between the browser's Deriv
  cookie session and the Worker's OAuth session. They do not even use the same account host
  (`api-core.deriv.com` vs `api.derivws.com`) or the same credential class (browser cookie vs
  OAuth bearer token).
- To build it would require **a new trust anchor** — e.g. sharing the OAuth token with SAT
  (enlarging the `trade`-scope blast radius, still not identifying selection), or building a
  brand-new Deriv-provided binding primitive. Neither exists/exists-documented.
- **Trust assumptions / attacks if attempted:**
  - *Substitution:* the browser could have any account selected; if the challenge only asks
    the Worker "does this user own account X?", any enumerated DEMO/REAL account would pass
    — an attacker could substitute a different owned account (e.g. a REAL account in place of
    a DEMO one) while the assertion still verifies. Enumeration membership is NOT selection.
  - *Replay:* without a fresh, session-bound, single-use nonce tied to BrowserOwner's
    `owner_id` + `session_generation` + `observation_seq`, a valid challenge could be
    replayed across sessions/restarts.
  - *Session confusion:* the browser's cookie session and the Worker's OAuth session are
    independent logins; nothing forces the same user to be logged into both, so "the OAuth
    user owns X" does not imply "the browser is on X".
  - *Key custody:* a new signing/binding key between Worker and SAT would be required, plus
    a durable replay/revocation store — none exists for a Worker↔BrowserOwner link.
- **Verdict: REJECTED** (not supported; would need an unavailable binding primitive and
  would otherwise reduce to enumeration membership, which is substitution-prone).

### Candidate 4 — Deriv-supported account-binding capability

*Does Deriv officially document any supported mechanism binding (OAuth credential/session,
specific account ID, active browser session, account type demo/real, currency)?*

VERIFIED against the published Deriv API documentation and the existing Stage 3 audits:

- **OAuth:** Authorization Code + PKCE; the documented flow returns **per-account session
  tokens** in the redirect (`acctN/tokenN/curN`) and `authorize` returns an `account_list`.
  There is **no OIDC `id_token`/`sub`/`email`** and **no "selected/active account" claim**
  — the token is a **user grant**, not an account identity claim.
  ([Easy OAuth setup](https://developers.deriv.com/docs/authentication), [How to use OAuth](https://developers.deriv.com/docs/oauth))
- **Options accounts REST:** `GET /trading/v1/options/accounts` (`oauth2`/`trade`) returns
  **every** Options account owned by the credential (`account_id`, `account_type` demo/real,
  `currency`, `status`, `group`, `balance`). It **enumerates**; it is **not** a
  "current/selected account" query, and it documents **no account-binding or
  user-confirmation mechanism**. ([Get All Accounts](https://developers.deriv.com/docs/options/get-accounts/))
- **OTP / account-scoped WebSocket:** `POST /trading/v1/options/accounts/{accountId}/otp`
  issues a short-lived single-use OTP and an account-scoped WS URL (`ws/demo`, `ws/real`),
  with the **account id caller-supplied**. These are **trading channels**; they do not prove
  browser selection and would add a **second Deriv connection**. **Disallowed.**
  ([API Overview](https://developers.deriv.com/docs/intro/api-overview/))
- **No** documented endpoint returns the account selected in a separate browser session;
  **no** documented mechanism cryptographically binds the browser selection to the OAuth
  credential. `account_id`/`account_type`/`currency` are authoritative *for a listed
  account*, not for the selection.
- **Verdict: EXTERNAL DEPENDENCY REQUIRED.** A Deriv-sanctioned selected-account binding
  primitive (or an official product/API capability) does not exist in the current documented
  API.

### Candidate 5 — Explicit external dependency

*What is required, and what is unavailable today?*

- **Unavailable today (verified):**
  1. a Deriv **selected-account binding** capability (a documented endpoint / OAuth claim /
     cryptographic confirmation tying the browser-selected account to the OAuth identity);
  2. a **SAT-reachable, least-privilege Deriv credential** (a read-only identity scope or a
     PAT in an approved server-side secret store) — SAT holds no Deriv credential; the only
     OAuth token is in the Worker KV, `scope=trade`, browser-facing;
  3. a **trusted service-to-service channel** Worker↔SAT / BrowserOwner↔Worker (with key
     custody, replay/revocation) — none exists.
- Possibly required (external): a Deriv API/product change or an additional officially
  supported identity interface; a change to the OAuth/Worker architecture; a user-facing
  authentication flow; or another externally supplied trust mechanism.
- **Verdict: EXTERNAL DEPENDENCY REQUIRED.**

---

## 5. Security threat analysis (per viable candidate)

Columns: 1 Independent authority · 2 Proof of browser-selected account · 3 DEMO/REAL ·
4 Currency · 5 BrowserOwner session binding · 6 Two stable observations · 7 Account-switch
detection · 8 Disconnect/restart · 9 Credential/session expiry · 10 Replay/stale rejection ·
11 Forgery/substitution resistance · 12 Key custody · 13 SAT independent verification ·
14 Revocation · 15 Single Deriv connection · 16 No trading authority created.

| # | C1 Worker attestation | C2 User confirmation | C3 BrowserOwner↔Worker challenge | C4 Deriv binding capability |
| --- | --- | --- | --- | --- |
| 1 Independent authority | Yes for enumeration (B) only; **No for selection** | **No** (user assertion) | Only via enumeration; **No independent selection authority** | Would be **Yes** if existed (none today) |
| 2 Proof of browser-selected account | **No** | **No** | **No** (membership ≠ selection) | **No** (capability unavailable) |
| 3 DEMO/REAL | Yes for listed accounts (`account_type`) | No | Only for listed account | Unavailable |
| 4 Currency | Yes for listed accounts | No | Only for listed account | Unavailable |
| 5 BrowserOwner session binding | **No** | Only "user typed an ID" | Would need new trust anchor (missing) | Unavailable |
| 6 Two stable observations | Yes (SAT verifier) but over unbound identity | No | Would inherit SAT verifier | Unavailable |
| 7 Account-switch detection | In-session (Stage 3) yes; cross-authority **No** | No | In-session only | Unavailable |
| 8 Disconnect/restart | Stage 3 revokes on generation change (in-session) | No | In-session only | Unavailable |
| 9 Credential/session expiry | KV TTL + logout (Worker); SAT evidence TTL (in-session) | No | Missing (no shared session) | Unavailable |
| 10 Replay/stale rejection | SAT durable replay (evidence) — over unbound identity | No | Would need new nonce/replay store (missing) | Unavailable |
| 11 Forgery/substitution resistance | HMAC over enumeration; **substitution of another owned account not detected** | **Trivially forged** (user claim) | **Substitution** (any owned account passes) | Unavailable |
| 12 Key custody | HMAC secret env-only (currently absent → fail-closed); **no Worker↔SAT key** | N/A | Would need new key custody (missing) | Unavailable |
| 13 SAT independent verification | HMAC/freshness/replay: yes; **authority: no** | **No** | Authority: **No** | Unavailable |
| 14 Revocation | Stage 3 durable revocation exists (in-session) | No | Would need Worker/BrowserOwner revocation (missing) | Unavailable |
| 15 Single Deriv connection | Yes (enumeration is REST, not a WS) | Yes | Yes (but requires token sharing) | Yes (no WS needed) |
| 16 No trading authority | Yes (`execution_authorized:false`) | Yes | Yes | Yes |

**Key threats confirmed:** account **substitution** (enumeration membership cannot prove
selection — a REAL account could be substituted for DEMO while the assertion still verifies);
**session confusion** (browser cookie session and Worker OAuth session are independent
logins); **replay** (no fresh session-bound nonce across Worker↔BrowserOwner); **user
assertion forging** (C2). The Stage 3 secure channel already handles integrity/freshness/
replay/revocation for *in-session* evidence, but that evidence carries a **browser-derived**
account identity, not an independently authoritative one.

---

## 6. Decision matrix (mandated format)

| Candidate | Authoritative identity | Browser account binding | SAT independent verification | Second Deriv connection | Security concerns | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **1. Worker-issued attestation** | Enumeration (B) only; not selection | **No** (no selected-account field; no Worker↔BrowserOwner channel) | HMAC/integrity yes; authority **No** | No | Substitution (any owned account), session confusion, token-custody | **INSUFFICIENT EVIDENCE** |
| **2. User-authorized account confirmation** | **No** (user assertion) | Only "user typed an ID"; not Deriv-authenticated | **No** | No | Trivially forgeable; not independent evidence | **REJECTED** |
| **3. BrowserOwner-to-Worker challenge-response** | Unavailable binding primitive; reduces to enumeration | **No** (membership ≠ selection) | Authority **No** | Yes (would require sharing `trade` token / new channel) | Substitution, replay, session confusion, key-custody gap | **REJECTED** |
| **4. Deriv-supported account-binding capability** | Would be authoritative if existed | **No capability documented/exists** | Would be yes if existed | No | None applicable — capability absent | **EXTERNAL DEPENDENCY REQUIRED** |
| **5. Explicit external dependency** | Requires Deriv product/API change + SAT-reachable least-privilege credential | Unavailable today | Unavailable today | Must avoid second connection | — | **EXTERNAL DEPENDENCY REQUIRED** |

No candidate is **ACCEPTABLE IN PRINCIPLE**: a design is not acceptable merely because it
can transmit an account ID.

---

## 7. Dependencies and required external capabilities

| Component | Status | Needed for authoritative chain? |
| --- | --- | --- |
| SAT HTTP client, MambaFX Node client | present | yes |
| HMAC-signed evidence + Node verifier + BrowserOwner binding + replay/revocation | present (Stage 3) | yes (integrity, in-session) |
| **SAT-reachable least-privilege Deriv credential (PAT or identity-only OAuth scope)** | **MISSING** (SAT holds no Deriv credential; Worker token is KV-only, `scope=trade`, browser-facing) | yes |
| **Deriv-sanctioned selected-account binding primitive** | **MISSING / not documented** | yes |
| **Trusted Worker↔SAT / BrowserOwner↔Worker channel + key custody** | **MISSING** | yes |
| Read-only identity OAuth scope | **not documented** (only `trade`, `account_manage`, `application_read`, `payment`) | min-scope goal |
| Second Deriv connection | **disallowed** | no |

**No new dependency is required or approved.** The blocker is a **credential + binding
capability**, not a library. `DERIV_IDENTITY_EVIDENCE_SECRET` is not present in either
`.env` key list, so the Stage 3 signer/verifier currently fail closed.

---

## 8. Is a secure implementation possible with the current environment?

**No.** The chain

```
Deriv-authoritative server-side credential → authenticated account identity (B)
→ supported selected-account binding → browser-selected account (C/D)
→ BrowserOwner binding → two stable observations → signed evidence → SAT independent verification
```

is broken at two links that cannot be completed with what exists today: (A→B is possible
in the Worker but unreachable to SAT) and (B↔C/D is unsupported). No speculative bridge
should be built; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved.

---

## 9. Recommended next action

Maintain the Stage 3 verdict **B — conditionally accepted**, `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`,
SAT **DISARMED**, REAL disabled, no genuine DEMO purchase, **no Stage 4 work**. To clear
the blocker the owner must provide:

1. a **Deriv-sanctioned selected-account binding** primitive (a documented endpoint, OAuth
   claim, or cryptographic user-confirmation that ties the browser-selected account to the
   OAuth identity), **and**
2. a **least-privilege server-side credential** (read-only identity scope, or a PAT in an
   approved server-side secret store) that SAT can use for independent verification,
   **without** a second Deriv connection.

Absent those, no implementation is justified. Preserve `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 10. Mandatory architectural invariants (preserved)

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` unless independently proven — **preserved**
  (cannot be independently proven today).
- SAT remains the sole execution authority — preserved.
- BrowserOwner remains the single server-owned browser owner — preserved.
- Strategies cannot control the browser; frontend cannot grant execution authority — preserved.
- `src/market_data/**` untouched and read-only — verified untouched.
- No second Deriv market-data or account WebSocket connection — preserved (none added).
- No trading-channel OTP as a read-only identity shortcut — preserved (`/ws/otp` retired `410`).
- No fabricated `is_virtual` evidence; no mock/UI-only assertion promoted to production
  identity evidence — preserved (BrowserOwner marks UI-derived, in-session only).
- No readiness capability issued without trusted evidence — preserved.
- SAT remains DISARMED; REAL remains disabled; no genuine DEMO purchase; no Stage 4 work —
  preserved.

---

## 11. Scope and preservation statement (this investigation)

- **Read-only:** no source, test, configuration, schema or dependency modified; no
  dependency installed/upgraded; no staging/commit/push/merge/rebase; no
  `reset/clean/checkout/restore/stash`; no browser-profile/DB/Worker/env change; no secret
  or token value read, printed, copied or exposed (only `.env` **key names** were listed).
  No live Deriv login/trading/proposal/purchase; no OTP; no WebSocket.
- **Baseline unchanged:** SAT `step3-sat-contract-compatibility` @
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` (8 modified, 58 untracked, 0 staged);
  MambaFX `step2-mambafx-orchestrator-integration` @
  `50a700b014e96a36346b319676c1262824340c06` (36 modified, 68 untracked, 0 staged). All
  pre-existing modifications and untracked files preserved.
- **Only addition:** this report, written **identically** to both repos:
  - `docs\STEP6_STAGE3_CORRECTIVE_USER_AUTHORIZED_IDENTITY_BINDING_ARCHITECTURE_AUDIT.md`
  - Earlier Stage 3 reports were **not** overwritten.
- **Equality:** both copies verified byte-for-byte identical (SHA-256 matched).
- **FINAL VERDICT:** binding **NOT achievable** in the current environment; verdict **B**;
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; **STOP** — no implementation, no Stage 4, no
  production readiness, no DEMO/REAL execution authorization. Await review and further
  authorization.
