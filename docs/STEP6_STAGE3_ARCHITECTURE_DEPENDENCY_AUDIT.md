# STEP 6 — STAGE 3
# SECURE DERIV ACCOUNT IDENTITY AND EVIDENCE CHANNEL
## ARCHITECTURE AND DEPENDENCY AUDIT (STRICTLY READ-ONLY)

**Stage:** STEP 6, Stage 3 — strictly read-only architecture and dependency audit
**Date:** 2026-12-22
**Scope:** read-only. No source/config/test/schema modified during the audit phase; no
dependency installed; no browser launched; no live Deriv connection; no proposal, purchase
or execution; no authentication/authorization issuance; no git staging/commit/push/merge/
rebase; no `reset/clean/checkout/restore/stash`. Every pre-existing modification and
untracked file preserved.

**Classification legend:** VERIFIED · PARTIALLY VERIFIED · NOT VERIFIED · BLOCKED

---

## 1. Initial baseline (re-verified at the start of Stage 3)

| Repo | Branch | HEAD | Tracked modified | Untracked | Staged |
|---|---|---|---|---|---|
| SAT (`C:\Users\Administrator\super-ai-trader`) | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 8 | 44 | 0 |
| MambaFX (`C:\Users\Administrator\mambafx`) | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 36 | 58 | 0 |

Both baselines match the accepted Stage 2 baseline exactly. `src/market_data/**` in MambaFX
shows no git diff (`git diff --name-only -- src/market_data` → empty).

---

## 2. Full account-identity observation path (as implemented)

The trace below follows the mandated path:
`Deriv authenticated browser session → BrowserOwner → browser/account observation → SAT server → authenticated evidence transport → Node-side independent verification → durable evidence record → account/session identity binding`.

### 2.1 Deriv authenticated browser session (SAT)
- `super_ai_trader/browser.py` — `DerivBrowser`: Playwright persistent-context browser with an
  owner thread + command queue (`_call`). Engine from `DERIV_BROWSER` (`firefox` retained).
  `PROFILE_DIR` `.data/deriv-browser-profile`. Default URL `https://home.deriv.com/dashboard/home`.
- `super_ai_trader/execution.py::_LIVE_ACCOUNT_API_JS` + `_live_account_mode_evidence(page)`:
  the existing "authoritative DOM+API" evidence path. On the page's own thread it:
  1. reads `localStorage.getItem('active_loginid')`;
  2. issues a **same-origin cookie-authenticated** `fetch('https://api-core.deriv.com/cfd/v1/options/accounts', {credentials:'include'})`;
  3. finds the account record whose `account_id`/`loginid` matches the active login and synthesises `{loginid, account_type, is_virtual: account_type==='demo'?1:account_type==='real'?0:null, currency}`;
  4. combines with visible-DOM text via `account_evidence.account_mode_evidence(...)`.

  **Provenance finding:** the account record is obtained by the browser's *own* cookie session
  (the Deriv SPA session), and the "active" account is chosen from a **browser-stored
  `localStorage` value**. The `is_virtual` flag is **derived in page JavaScript** from
  `account_type` — it is not read verbatim from a server-authoritative field. The DOM label is
  also attacker-controllable page text. This path was sufficient for the desktop preflight gate
  (it corroborates DOM+API on the same engine), but it is **not** a server-side, independent,
  tamper-resistant identity source: everything it returns is produced inside the browser page.

- `super_ai_trader/account_evidence.py` — pure, fail-closed classifier: `api_account_mode()`
  (uses documented `is_virtual`/`account_type`/`account_category`, never infers from login-id
  prefix), `_active_login_id()`, `api_account_currency()`, `account_mode_evidence()`,
  `verified_demo_evidence()`. REAL always wins; missing/ambiguous predicate → UNVERIFIED.
  **This module is sound as a classifier but operates on data supplied by the browser page.**

- **Deriv API facts (external reference, read-only):**
  - Authoritative `authorize` response exposes per-account `loginid`, `is_virtual` (1=demo,
    0=real), `currency`, `account_type`, `account_category` and `account_list`
    ([Deriv OAuth docs — authorize/account_list shape](https://developers.deriv.com/docs/authentication)).
  - These fields are **server-authoritative only when obtained with an authenticated
    Deriv API credential** (an API token `authorize` over WS, or an OAuth access token).
  - A REST account listing is reachable only with a valid token; unauthenticated probes
    return **HTTP 401** on `api-core.deriv.com/cfd/v1/options/accounts` and
    `api.derivws.com/trading/v1/options/accounts` (confirmed in Stage 1 audit and re-verified
    by the MambaFX Worker code path below).

### 2.2 BrowserOwner (SAT, Stage 2 accepted)
- `super_ai_trader/browser_owner.py`: single server-owned authority, Windows named mutex,
  lifecycle `STOPPED→STARTING→RUNNING→DEGRADED→CLOSING→STOPPED` (+`FAILED`), health monitor,
  read-only observation helpers (`status/health/session/account_display/dtrader_config/snapshot/events`)
  with monotonic `seq`, **masked** login id (`_mask_login`), `read_only:true`,
  `purchase_capability:false`.
- **Gap:** every observation returns only *masked* login id and a coarse `account_mode`;
  there is **no full authoritative login id, no verbatim `is_virtual`, no stable-observation
  counter, no evidence signature, no expiry, no revocation, no browser-session-generation
  binding**. `observe_snapshot()` bundles observations but is unsigned and ephemeral.

### 2.3 browser/account observation → SAT server
- `super_ai_trader/server.py::_browser_observation_payload(kind)` maps the fixed
  `_BROWSER_OBSERVATION_ROUTES` (GET only) to owner methods; fails closed to
  `browser_owner_unavailable` / `browser_observation_failed`.
- Auth: `Authorization: Bearer <SUPER_AI_TRADER_TOKEN>` (`secrets.compare_digest`, ≥32 chars;
  rotated/required at startup). Loopback-only (`_is_loopback_host` on `client_address`).
  No query string accepted; `do_POST/PUT/DELETE/PATCH` → 405.
- CORS is an explicit allowlist (never wildcard); `"null"` origin disabled by default.

### 2.4 Authenticated evidence transport (existing pieces)
- `super_ai_trader/feedback_signing.py` — proven **HMAC-SHA256** scheme already used
  SAT→MambaFX: header `X-MFX-Feedback-Timestamp` (epoch ms), `X-MFX-Feedback-Signature` =
  hex HMAC-SHA256 over `<timestamp>.<raw body>`, secret `MAMBAFX_FEEDBACK_SECRET` (≥32),
  `hmac.compare_digest`; minted fresh timestamp per delivery.
- `mambafx/src/integration/feedbackReceiver.mjs` — the matching receiver: timestamp skew
  window (default 300 s), replay guard (`ReplayStore`, durable JSON), closed-set schema,
  `timingSafeEqualString`. This is the established, accepted authenticated service-to-service
  pattern in this codebase.

### 2.5 Node-side (MambaFX) independent verification
- **Does not exist for account identity today.** `browserOwnerClient.mjs` fetches status via
  SAT bearer token (`observe(kind)`, GET-only, loopback-only, strips sensitive keys, rejects
  responses claiming `purchase_capability`/`execution_authorized`).
- `browserOwnerSupervisor.mjs` projects a status-only view for `/api/browser/*`.
- There is **no Node-side verifier** that independently checks account identity, signature,
  freshness, replay, stability or revocation.
- Existing Node-side precedence for "verify, never trust a caller's assertion":
  `productionReadinessGuard.mjs::resolveProductionReadinessVerifier` (private `Symbol` brand,
  module-private `WeakSet`, no generic "mark genuine" issuer) — the pattern Stage 3 must
  mirror for identity evidence (evidence ≠ readiness).

### 2.6 Durable evidence record
- **Absent.** SAT `store.py` (SQLite, WAL, `synchronous=FULL`, `busy_timeout=30000`,
  versioned `schema_migrations`, additive-column migrations) has no identity-evidence table.
  MambaFX uses Node built-in `node:sqlite` (`DatabaseSync`) across auth/execution/preparation
  stores. **No durable identity-evidence record or revocation store exists in either repo.**

### 2.7 Account/session identity binding
- **Absent at the cross-service layer.** SAT binds `owner_id`, `generation` (set at each
  `BrowserOwner.start()` = browser-session generation), `seq` internally, but nothing binds
  an externally verifiable evidence record to (BrowserOwner session, account login id,
  DEMO/REAL, `is_virtual`, currency) with cryptographic integrity and revocation.

---

## 3. Authoritative Deriv identity-source investigation

| Candidate source | Login id | DEMO/REAL | `is_virtual` (verbatim) | Currency | Active authenticated session | Verdict |
|---|---|---|---|---|---|---|
| Browser `localStorage('active_loginid')` | yes (browser) | no | no | no | no | **NOT authoritative** — browser-writable value; explicitly disallowed as proof |
| Visible DOM label text | no | weak/marker only | no | no | no | **NOT authoritative** — page text, attacker-controllable |
| URL query markers | no | no | no | no | no | **NOT authoritative** — dropped by SPA, spoofable |
| `api-core.deriv.com` fetch **inside the browser page** (`credentials:include`) | yes (matches `localStorage`) | derived in page JS | **derived**, not verbatim | yes | cookie-bound, same-origin | **PARTIALLY authoritative** — server-behind-the-browser; the record is genuine and session-bound, but `is_virtual` is reconstructed client-side and the "active" account is chosen from browser state |
| Deriv WS `authorize` via an API token over a dedicated server-side WS | yes | yes | **verbatim** | yes | token-bound | **Authoritative, but requires a Deriv API token + a second Deriv WS connection** |
| MambaFX Cloudflare Worker `GET /me/accounts` (`src/index.js::meAccounts`) → `api.derivws.com/trading/v1/options/accounts` via `derivHeaders(access_token)` | yes (`account_id`/`loginid`) | `account_type` verbatim | **recomputed** `account_type==='demo'` in the Worker | yes | OAuth access token in KV, `scope=trade` | **Authoritative upstream data, but** (a) reachable only from the Worker's own OAuth session (opaque `mfx_session` cookie → KV), (b) no server-to-server service token for SAT, (c) `scope=trade` is broader than identity, (d) not a local discoverable endpoint in this environment |
| MambaFX Cloudflare Worker `POST /ws/otp` (`src/index.js::wsOtp`) | — | — | — | — | — | **RETIRED — HTTP 410 `legacy_execution_retired`.** It deliberately refuses to issue an OTP and delegates to SAT. It is NOT an identity source. |
| MambaFX `server.js` legacy routes `/ws/otp`, `/ws/buy`, `/ws/proposal` | — | — | — | — | — | **RETIRED — HTTP 410 `legacy_execution_retired`** (STEP 4 fence). Not an identity source. |
| MambaFX public market-data WS (`src/market_data/derivMarketDataService.mjs`, `app_id=1089`) | — | — | — | — | — | **Not an identity source** — public, no account token ever attached. Must NOT be used for identity and must NOT be duplicated. |

### 3.1 Answers to the mandated audit questions

1. **Can the actual authenticated account login id be independently observed?**
   *Partially.* Within the browser, `_LIVE_ACCOUNT_API_JS` returns a genuine login id for the
   active account, but the "active" selection depends on browser `localStorage`. A truly
   server-independent login id requires a Deriv API token (WS `authorize`) or the Worker's
   OAuth access token — neither is exposed to SAT as a service credential today. → **BLOCKED for a fully server-side source; PARTIALLY VERIFIED via the browser session.**
2. **Can DEMO/REAL status be independently established?** *Partially.* `account_type`/`is_virtual`
   from the authenticated Deriv API record is genuine; classification in `account_evidence.py`
   is sound and fail-closed. But it originates inside the browser page. → **PARTIALLY VERIFIED.**
3. **Can `is_virtual` be authoritatively verified?** *Only as a derived value* from
   `account_type` in page JS. A verbatim server-side `is_virtual` needs a Deriv API token
   source. → **PARTIALLY VERIFIED** (derived, not verbatim).
4. **Can currency be independently verified?** *Partially* — `currency` from the authenticated
   API record; fails closed to None when absent.
5. **Can observations be bound to the active BrowserOwner session?** **Yes** — `owner_id` +
   `generation` (bumped on each `start()`) + `seq` already exist; Stage 3 must bind them into
   the signed evidence.
6. **Can two stable observations be obtained?** **Yes** — the owner can produce a sequence of
   independent observations; Stage 3 defines the stable-observation policy (same account,
   mode, currency, owner session, increasing seq, no switch/reset, ≥ configurable interval).
7. **Can a browser or account switch be detected?** **Yes** — by comparing login id, mode,
   `is_virtual`, currency, `owner_id`, `generation`, and `seq` across observations; a change
   invalidates evidence and revokes it durably.
8. **Can stale, replayed, forged or substituted evidence be rejected?** **Yes, if signed
   server-side** with a key never exposed to the browser/frontend (HMAC over canonical
   evidence + timestamp + nonce/evidence_id) and verified Node-side with skew + replay +
   revocation checks. Without a signature → NOT VERIFIED.
9. **Can the verification key be protected from frontend and browser exposure?** **Yes** —
   the HMAC secret lives in SAT process env (server) and Node/MambaFX process env only; it is
   never returned in any HTTP response, never read by page JS, never logged.
10. **Can evidence be revoked after session expiry or account change?** **Yes, if a durable
    revocation record exists** (SQLite in both repos) keyed by evidence_id/session/account.
11. **Can evidence survive restart without becoming reusable across sessions?** **Only if**
    the durable record is bound to `owner_id`+`generation`+expiry, and a restart (new
    `owner_id`/`generation`) makes old evidence non-validatable (fail closed). Evidence
    revalidation after restart must fail closed when the binding cannot be re-established.
12. **Is the existing authentication mechanism suitable for secure service-to-service
    evidence transport?** **Partially.** The SAT bearer token authenticates the HTTP call
    but is a single shared global secret (not scoped per purpose) and does not protect the
    *evidence payload* against replay/substitution on its own. The existing **HMAC
    request-signing scheme** (`feedback_signing.py` / `feedbackReceiver.mjs`) already provides
    the missing integrity, skew and replay protection. Combining loopback + bearer +
    HMAC-signed evidence with per-observation expiry/nonce/evidence_id is sufficient and
    requires **no new dependency**.

---

## 4. Worker `/ws/otp` assessment (explicit)

- **Cloudflare Worker** (`mambafx/src/index.js::wsOtp`): returns **410
  `legacy_execution_retired`**; refuses to mint an OTP; delegates to SAT. **Retired; not usable
  as an identity source.**
- **MambaFX server.js** legacy `/ws/otp`, `/ws/buy`, `/ws/proposal`, `/api/legacy/*`: **410
  `legacy_execution_retired`** (STEP 4 fence). **Retired; not usable.**
- An OTP or a WebSocket URL does **not** prove account identity; even if it were live, it
  would still not be authoritative identity evidence. **Do not rely on it in any way.**

---

## 5. Dependency inventory

### 5.1 SAT (`super_ai_trader`, Python 3.14.6)
| Package / capability | Version | Purpose | Availability | Compatibility | Security implications | Necessary? |
|---|---|---|---|---|---|---|
| Python stdlib (`hmac`, `hashlib`, `secrets`, `json`, `sqlite3`, `time`, `threading`, `ctypes`, `uuid`, `os`, `sys`) | 3.14.6 | HMAC signing, digests, random, SQLite store, named mutex | present | yes | stdlib; no supply-chain add | **Sufficient — no new dependency** |
| `pytest` | 8.4.2 | Test runner | present (dev) | yes | dev-only | already present |
| `playwright` | `>=1.50,<2` | Browser engine (existing, Stage 2) | present | yes | existing; unchanged | unchanged |

### 5.2 MambaFX (Node v24.17.0)
| Package / capability | Version | Purpose | Availability | Compatibility | Security implications | Necessary? |
|---|---|---|---|---|---|---|
| Node built-in `node:crypto` | v24 | HMAC-SHA256 verify, timingSafeEqual, random | present | yes | stdlib | **Sufficient** |
| Node built-in `node:sqlite` (`DatabaseSync`) | v24 | Durable evidence/revocation store | present (already used by auth/execution/preparation) | yes | stdlib; consistent with repo convention | **Sufficient — no new dependency** |
| Node built-in `node:http` / `fetch` / `node:fs` / `node:test` | v24 | HTTP transport, tests | present | yes | stdlib | **Sufficient** |

**Dependency decision:** **No new dependency is required or approved.** The existing
cryptographic/interop primitive (HMAC-SHA256), the existing transport (loopback HTTP bearer),
and the existing persistence (SQLite) fully cover Stage 3. No installation is performed.

---

## 6. Security gaps (before Stage 3)

1. **No signed account-identity evidence.** Observations are unsigned JSON; a caller could
   forge or substitute them.
2. **No authoritative `is_virtual`/login-id binding cross-service.** Only masked login id and
   coarse mode are exposed; nothing binds a full login id + verbatim/derived `is_virtual` +
   currency to a BrowserOwner session with cryptographic integrity.
3. **No stable-observation policy.** A single observation (or a replayed duplicate) could be
   presented; no two-observation independence, no sequence monotonicity, no switch detection.
4. **No freshness/expiry/skew enforcement for identity** (only feedback has it).
5. **No replay protection for identity evidence.**
6. **No durable revocation** on account switch / mode switch / currency change / disconnect /
   crash / expiry / BrowserOwner restart / SAT restart / MambaFX restart.
7. **No fail-closed revalidation after restart** — a stale record could otherwise be reused.
8. **The existing browser DOM+API path derives `is_virtual` in page JS** and selects the active
   account from browser `localStorage`; acceptable as a corroborating in-session signal but
   must not be treated as a standalone server authority.
9. **Bearer token is a single global secret**; acceptable as *transport auth* on loopback but
   must be complemented by signed evidence and must not be the sole integrity control.
10. **No separation between evidence validity and readiness/execution** at the identity layer
    yet (Stage 3 must state "evidence ≠ execution authorization"; Stage 4 builds readiness).

---

## 7. Proposed Stage 3 design (to be implemented in Phase C)

### 7.1 Canonical versioned evidence model (signed, strict schema)
A server-produced, signed **account-identity evidence** object with a closed, versioned schema
(`schema_version = "mfx.deriv.account_identity.evidence.v1"`):

```
{
  schema_version,            # exact constant
  provider,                  # "DERIV"
  evidence_id,               # unique (uuid/hex)
  login_id,                  # authoritative authenticated login id (upper-cased)
  account_mode,              # "DEMO" | "REAL"
  is_virtual,                # boolean, authoritative status (verbatim when available)
  currency,                  # uppercase code (or null when unavailable -> fail closed)
  owner_id,                  # BrowserOwner instance identity
  session_generation,        # BrowserOwner generation (bumped per start)
  observation_seq,           # monotonic per-observation sequence
  observed_at_ms,            # observation timestamp (server clock)
  expires_at_ms,             # evidence expiry
  stable_observation_count,  # count of consecutive independent stable observations
  provenance,                # source identifier (e.g. "browser_live_account_api")
  session_status,            # "ACTIVE" | "REVOKED" | "EXPIRED" | "UNAVAILABLE"
  revocation,                # {revoked, reason, ...} (durable)
  signature                  # HMAC-SHA256 over the canonical payload (no signature field)
}
```

Rules: unknown or conflicting security-critical fields are rejected; a missing security
field is **never inferred** (fail closed to `UNAVAILABLE`); the signature covers the canonical
JSON of all other fields. **No raw credentials, passwords, OTPs, cookies or access tokens are
ever included in evidence.**

### 7.2 Cryptographic + transport design
- **Server-side signing** in SAT (`account_identity_evidence.py`) using HMAC-SHA256 with key
  `DERIV_IDENTITY_EVIDENCE_SECRET` (≥32 chars, env/`.env` only). The key never leaves SAT and
  MambaFX/Node process memory; never returned by any endpoint; never logged; never reachable
  by page JS or frontend.
- **Transport:** a new SAT endpoint `GET /v1/browser/identity-evidence` — loopback-only,
  bearer-authenticated, read-only (GET only, no query string), returning a freshly observed
  and signed evidence record. Existing observation endpoints remain unchanged.
- **Node-side independent verification** (`mambafx/src/integration/accountIdentityVerifier.mjs`):
  recompute/verify the HMAC signature with the shared secret (which Node owns independently),
  enforce schema/version/provider, timestamp skew window, expiry, `observed_at`/`expires_at`
  sanity, monotonic `observation_seq`, replay guard (durable), revocation check (durable),
  stable-observation policy (see 7.3), and account/session consistency.
- **App instance identity:** MambaFX already has `src/auth/appInstance.mjs`
  (`applicationInstanceKey(dataDir)`, `createApplicationInstanceGuard`) — used to bind the
  Node side to a single application instance so evidence cannot be reused across instances /
  restarts (fail closed on restart).

### 7.3 Stable-observation policy
- Two **independent** observations required (`stable_observation_count >= 2`), each from a
  distinct observation call with strictly increasing `observation_seq`.
- Same `login_id`, `account_mode`, `is_virtual`, `currency`, `owner_id`, `session_generation`.
- Valid timestamps (monotonic, within skew), no intervening account/session switch or reset.
- Configurable stability interval `DERIV_IDENTITY_STABLE_INTERVAL_MS` (documented default:
  **1000 ms**; second observation must occur ≥ interval after the first).
- Duplicate/replayed responses never count as independent observations (replay guard +
  evidence_id uniqueness + seq monotonicity enforces this).

### 7.4 Revocation + persistence
- Durable revocation record (SQLite: SAT `store.py` table + MambaFX `node:sqlite` DB) keyed by
  `evidence_id`/`owner_id`/`session_generation`/`login_id`.
- Invalidate on: login id change, mode change, `is_virtual` change, currency change, owner
  session change, browser disconnect, session expiry, staleness, verification failure, browser
  ownership lost. Revocation survives restart; revoked evidence replay is rejected.

### 7.5 Separation (C6)
Evidence validity is **not** execution authorization. Stage 3 does **not** implement or
activate the Stage 4 production readiness verifier, issues **no** readiness capability, grants
**no** execution authorization, does **not** arm SAT/DEMO/REAL, does **not** change
`ExecutionSafety`. `DERIV_ACCOUNT_IDENTITY` is exposed only as an evidence/verification status.

---

## 8. Confirmed blockers and honest stance on "genuine" authoritative identity

- **B-ID-1 — No server-side-only authoritative identity source is reachable for SAT.** The
  only genuine authenticator of a Deriv account (`authorize`/`account_list` with a Deriv API
  token, or the Worker with an OAuth access token) is **not** provided to SAT as a service
  credential. The Worker `/me/accounts` is reachable only from the Worker's own opaque OAuth
  session and uses `scope=trade`; `/ws/otp` is retired (410).
- **B-ID-2 — The existing live account probe runs inside the browser page** and selects the
  active account from browser `localStorage` and derives `is_virtual` in page JS. It is a
  genuine server-behind-the-browser record for the logged-in session, but it is not a
  completely browser-independent server authority.
- **Consequence:** Stage 3 will implement a **real, secure, signed, replay/forgery-resistant,
  revocation-capable evidence channel** built on the best genuine source available in-session
  (the authenticated Deriv account record observed through the authenticated BrowserOwner
  session), with strict Node-side independent verification, stable-observation policy and
  durable revocation. **It will not manufacture an authoritative identity source that does not
  exist, and it will not claim genuine demo verification where the authoritative source is
  unavailable.** When the source is unavailable/incomplete the system preserves
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` and fails closed. Test fixtures validate code behaviour
  only; they do not establish a verified real Deriv account.

---

## 9. Stage 3 recommendation

Proceed to controlled implementation of the signed, durable, independently verified identity
evidence channel and stable-observation/revocation lifecycle described in §7, with **no new
dependency**, **no change to execution authority/safety**, **no Stage 4 readiness**, and
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` preserved whenever the authoritative source is not
present. Keep REAL disabled; do not arm SAT. Stop after Stage 3.
