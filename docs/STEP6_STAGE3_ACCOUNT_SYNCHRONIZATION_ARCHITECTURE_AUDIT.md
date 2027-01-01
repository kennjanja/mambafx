# STEP 6 — STAGE 3
## AUTOMATIC DERIV ACCOUNT SYNCHRONIZATION
### MAMBAFX OAUTH → SAT → DTRADER BROWSER
### ARCHITECTURE, DEPENDENCY AND SECURITY AUDIT — READ-ONLY

**Date:** 2026-12-22
**Type:** strictly READ-ONLY architecture, dependency and security audit + proposed plan.
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`
**Precondition:** `DERIV-AUTH-ACCOUNT-BINDING-001` is OPEN — EXTERNAL; Stage 3 is
**B — CONDITIONALLY ACCEPTED — AUTHORITATIVE DERIV ACCOUNT-BINDING DEPENDENCY UNRESOLVED**.

---

## 1. Executive verdict

**VERDICT: PARTIALLY FEASIBLE — NOT SUFFICIENT TO RESOLVE `DERIV-AUTH-ACCOUNT-BINDING-001`.**

The approved lifecycle can be **built** as a strictly-scoped, fail-closed
*user-intent synchronization* mechanism (MambaFX tells SAT "the OAuth account I intend is
X"; SAT navigates the BrowserOwner-driven DTrader browser to X and verifies the browser
really landed on X with two stable observations). **But** it does **not** supply the missing
authoritative identity evidence, because:

1. **MambaFX itself does not have an authoritative "selected account" concept.** Its SPA
   selection is a **client-side** `ACCTID_KEY`/`localStorage` choice that then opens a
   **trading WebSocket** (`/ws/otp` → account-scoped WS) for the chosen account. The
   account ID MambaFX "intends" is **client-supplied selection**, not a Deriv
   server-attested identity claim; there is no server-side "current account" record.
2. **BrowserOwner navigation is a request, not a proof of identity.** Driving the DTrader
   UI to account X (and observing it land on X) proves *the browser session accepted the
   navigation and displays X*, **not** *that X is the account authenticated by the MambaFX
   OAuth credential*. UI interaction success ≠ identity.
3. **The two sides remain different sessions/credentials.** MambaFX Worker uses an OAuth
   bearer token at `api.derivws.com`; the DTrader browser uses browser-session cookies at
   `api-core.deriv.com`. Nothing cryptographically binds them. A "change signal" from
   MambaFX is a **signed statement of intended target**, not independent Deriv-attested
   identity evidence.
4. **Selection requires the browser to already be authenticated as the same Deriv user.**
   If the DTrader session's authenticated user differs from the MambaFX OAuth user, or the
   target account is not available in that browser session, the switch will fail or select
   another user's same-ID (impossible across users, but the "same user" precondition is
   unprovable by SAT). SAT must fail closed.
5. **Synchronization must never arm SAT, authorize purchases, or issue readiness.** It is a
   browser-navigation/reconciliation capability only.

Therefore: the sync mechanism is **a legitimate, safe, useful feature** (it keeps the
browser aligned with the user's chosen OAuth account and gives SAT a deterministic
two-observation confirmation), **but it does not resolve the Stage 3 identity-binding
blocker**. `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved.

---

## 2. Current architecture and exact implementation references

### 2.1 Baseline (verified unchanged by this audit)

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 8 | 60 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 70 |

`src/market_data/**` untouched. All pre-existing modifications/untracked files preserved.

### 2.2 MambaFX OAuth (Cloudflare Worker — `mambafx/src/index.js`, `wrangler.jsonc`)

- **OAuth 2.0 Authorization Code + PKCE S256**; `SCOPE="trade"`; token exchanged and stored
  server-side in KV `sess:<sid>` = `{access_token, created, trade_authorized}` with
  `expirationTtl` (≤ 86400 s). Browser gets an opaque `mfx_session` cookie only.
- **Account enumeration:** `GET /me/accounts` → `api.derivws.com/trading/v1/options/accounts`
  with `Bearer <access_token>` → mapped list `{account_id, loginid, account_type,
  is_virtual(=demo), currency, balance}`. `GET /me/session` → `{logged_in, trade_authorized}`.
- **Session record holds no account identity / no selected account.** No "current account"
  field, no id_token/sub/email, no account-binding identifier.
- **OTP/trading WS:** `POST /ws/otp` is **retired `410`** (`legacy_execution_retired`) — it no
  longer issues an OTP. (The documented `/accounts/{accountId}/otp` is a trading channel and
  is not used.)
- **No server-to-server channel to SAT.** Worker is a public Cloudflare endpoint
  (`REDIRECT_URI=https://mambafx-backend.kenkin1122.workers.dev/auth/callback`,
  `ALLOWED_ORIGIN=https://kennjanja.github.io`); no service token, no signed-attestation or
  challenge route. SAT has zero references to the Worker.

### 2.3 MambaFX SPA account selection (`mambafx/index.html`)

- The SPA keeps the chosen account in **`ACCTID_KEY` (localStorage)** — a **client-side
  selection**. Selecting an account updates that key and, where applicable, opens an
  **account-scoped trading WebSocket** via the Worker's OTP exchange.
- The selection is therefore **client-supplied intent**; it is **not** a Deriv server-side
  "selected account" claim, and there is **no authorized account-change event stream**.
- **No account-change signal is emitted to SAT** anywhere in the SPA or Worker.

### 2.4 SAT BrowserOwner (`super_ai_trader/browser_owner.py`)

- **Single server-owned browser authority.** `CrossProcessOwnership` mutex + record
  `{pid, owner_id, generation, started_at, engine}` (never secrets); `owner_id=uuid4().hex`;
  `generation` increments on `start()`. Module-level singleton at end of file.
- **Observation-only public API:** `state/owner_id/generation/enabled/engine`, `events()`,
  `start/stop/restart`, `observe_health`, `observe_session`, `observe_account_display`,
  `observe_account_identity`, `observe_dtrader_config`, `observe_snapshot`, `status`.
  Every observation returns `purchase_capability: False`, `execution_authorized: False`.
- **No purchase/proposal/click/submit capability.** Explicit module invariant: "never
  submits proposals, never buys/cancels/sells, never grants execution authorization, never
  arms SAT, never enables REAL execution."
- **Account identity observation (`observe_account_identity`, line 515):** returns
  `login_id`, `account_mode` (DEMO/REAL), `is_virtual`, `currency`, `provenance`
  (`browser_live_account_api`), `owner_id`, `session_generation`, `observation_seq`,
  `observed_at_ms`, `session_status`; fails closed (`identity_not_verified` /
  `browser_not_connected` / `currency_unavailable`) unless mode verified **and**
  `login_id_matches` **and** DOM/API mode agree.
- **Revocation:** `_revoke_identity_evidence(reason)` on stop/failure/DEGRADE/generation
  change; `_degrade` on health-monitor failure; disconnect → fail closed.
- **DTrader config observation:** `observe_dtrader_config` reads `url_host`, `trade_type`,
  `dom_present` via `read_trade_state` (no clicks/submits) — read-only.

### 2.5 SAT browser engine / navigation (`super_ai_trader/browser.py`, `browser_engine.py`)

- Playwright-driven page on a dedicated thread (`_call`); `read_page_state` (URL + visible
  text, `PAGE_STATE_JS`), `read_trade_state` (URL + text + `TRADE_STATE_JS` DOM snapshot);
  `open_smarttrader`/navigation click helpers for entering the trade terminal via the
  Deriv dashboard; `DERIV_URL` / `DERIV_BROWSER` env; authenticated profile (user-data-dir).
- **Read-only by design today:** all account interactions in the browser are
  *observations* (`active_loginid` via `localStorage`, same-origin cookie
  `fetch('api-core.deriv.com/cfd/v1/options/accounts')` in
  `execution._LIVE_ACCOUNT_API_JS`). There is **no dedicated account-navigation/selection
  API** and no click/submit for account switching.

### 2.6 SAT identity evidence channel (`super_ai_trader/account_identity_evidence.py`, `server.py`; `mambafx/src/integration/accountIdentityVerifier.mjs`, `accountIdentityBroker.mjs`)

- `GET /v1/browser/identity-evidence` (loopback, bearer `SUPER_AI_TRADER_TOKEN`, GET only) →
  `issuer.issue(owner.observe_account_identity())` — **HMAC-SHA256** signed, closed schema,
  canonical JSON.
- **Key custody:** `DERIV_IDENTITY_EVIDENCE_SECRET` env-only, min length 32, never logged;
  **absent from both `.env` key lists → currently fail-closed** (`verification_key_unavailable`).
- **Node verifier/broker:** recomputes HMAC; enforces owner_id + session_generation,
  monotonic `observation_seq`, `stableIntervalMs`, **two stable observations**, skew+expiry,
  durable revocation + durable replay (`identity_replay`), account/session-switch anchor
  (`identity_stable_anchor`); never returns execution authority; rejects any payload
  claiming capability.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` fail-closed behaviour is preserved.

### 2.7 SAT server routes (`super_ai_trader/server.py`)

- `_BROWSER_OBSERVATION_ROUTES`: `/v1/browser/{status,health,session,account-display,dtrader-config,snapshot,events}`;
  `_IDENTITY_EVIDENCE_ROUTE = "/v1/browser/identity-evidence"`; plus `/v1/capabilities`,
  `/v1/sources`, `/v1/executions`, `/v1/sources/{id}/instructions`, `/v1/selection`,
  `/v1/instructions`, and the MambaFX instruction-ingest path (`MAMBAFX_INSTRUCTION_INGEST_ENABLED`).
- **No account-change / account-sync route exists.** No pending-target state, no
  account-navigation command, no latest-authoritative-target policy.

---

## 3. MambaFX OAuth account-selection behaviour (findings)

1. **Enumeration is not selection.** `GET /me/accounts` lists all owned accounts
   (`account_id`, `account_type`, `currency`, `balance`). There is no "currently selected"
   or "active" account returned.
2. **Selection is client-side.** The SPA's `ACCTID_KEY` (localStorage) is the only "selected
   account" notion; it is set by user click / restore logic and drives the account-scoped
   trading WebSocket. It is not a server-attested fact.
3. **No account-change event.** Neither the SPA nor the Worker emits a signed/authenticated
   account-change signal, and there is no Worker→SAT channel.
4. **Can the selected account be changed/selected through the existing integration?**
   *In the SPA* yes (user-driven, localStorage + OTP→trading WS). *Server-side* there is no
   "select account" operation; enumeration only. The Worker cannot force a "current account".
5. **"Exact account ID + account_type + currency"** are available (authoritatively) only
   **per enumerated account**, not as a selected-account claim.

---

## 4. SAT BrowserOwner capabilities and limitations (findings)

- **Capable of:** owning/lifting the single browser; observing health/session/account
  display/account identity/DTrader config/snapshot; detecting disconnect/DEGRADE/generation
  change; durably revoking identity evidence.
- **Not capable of (by design):** navigating/switching accounts, clicking submit/buttons,
  proposals, purchases, arming SAT, granting readiness, REAL execution. No account-selection
  method exists; no click/submit anywhere in BrowserOwner.
- **What changes would be needed to permit safe account navigation/selection:**
  - A new **dedicated, bounded** BrowserOwner method (e.g. `request_account_selection(target)`)
    that: (a) is single-flight (rejects concurrent switch commands), (b) drives only the
    *supported* DTrader account-switch UI/route for the target account id, (c) **never**
    submits proposals/purchases, (d) returns an *observation outcome*, not an identity
    assertion, (e) is fenced by `owner_id`+`session_generation`, (f) fails closed on
    mismatch/disconnect/unavailable, (g) bumps generation/revokes evidence on any
    ambiguous state, (h) never infers success from a button click — only from a subsequent
    DOM+API two-observation verification.
  - **Preserve separation:** BrowserOwner keeps `purchase_capability=False`,
    `execution_authorized=False`; navigation is *observation-adjacent*, not trading.

---

## 5. Proposed account-change protocol (design, NOT implemented)

**Lifecycle:** `MAMBAFX OAUTH ACCOUNT CHANGE → AUTHENTICATED ACCOUNT-CHANGE SIGNAL →
SAT SIGNAL VALIDATION → EXACT ACCOUNT SELECTION IN DTRADER → BROWSEROWNER OBSERVATION →
ACCOUNT IDENTITY COMPARISON → TWO STABLE OBSERVATIONS → ACCOUNT SYNCHRONIZED`.

**MambaFX responsibilities (new, minimal):**
1. Reuse existing OAuth identity (no new OAuth app/system).
2. Determine intended account `{account_id, account_type, currency}` from the SPA selection
   and the existing `/me/accounts` enumeration.
3. Detect every selection/change (including DEMO→DEMO, REAL→REAL).
4. Emit a **signed** change signal with: `event_id` (durable/unique), `account_id`,
   `account_type`, `currency`, `session_generation`, `issued_at`, `nonce`.
5. Never send access tokens or OAuth secrets to SAT.

**Signal authentication options (choose in implementation):**
- **A. SAT signature (recommended, no new trust anchor in Worker):** MambaFX signs the
  signal with a key SAT verifies → SAT knows "MambaFX (the OAuth fronting party) requested
  target X". This is only *intent authentication*, not identity authority.
- **B. SAT-issued challenge:** SAT issues a nonce; MambaFX signs `{nonce, target}` → replay
  protection. (Needs a SAT-reachable MambaFX endpoint or a shared loopback, not the public
  Worker.)
- Both require a new **durable `event_id` + nonce replay store** and **key custody**.

**SAT responsibilities:**
1. Authenticate/validate the signal (signature, schema, `event_id` uniqueness, freshness).
2. Reject stale/replayed/malformed/conflicting signals.
3. Maintain **one authoritative pending target** with **latest-authoritative-target policy**
   (monotonic `event_seq`/`issued_at`; an older signal can never overwrite a newer one).
4. Automatically request exact-account synchronization via the new BrowserOwner capability.
5. Navigate the existing DTrader browser using *supported* account-selection functionality.
6. Verify the actual selected `account_id` (not just DEMO/REAL).
7. Verify DEMO/REAL classification and currency.
8. Require **two stable observations** (existing Stage 3 verifier).
9. Detect manual switch and re-synchronize when the target still matches the latest intent;
   otherwise treat as drift and fail closed.
10. Fail closed if target cannot be selected/verified.

**BrowserOwner responsibilities:** remain single owner/sole controller; keep observation
separate from execution; expose **no** purchase/proposal/execution methods; reject concurrent
switch commands; verify resulting account; report navigation failure/disconnect/mismatch;
never infer success from a button click.

---

## 6. Browser account-switching feasibility

- **Feasibility: CONDITIONALLY FEASIBLE (UI/URL-driven), with significant constraints.**
- The DTrader/Deriv dashboard UI supports choosing among the user's accounts. Driving that
  through Playwright (click the account selector → choose account, or use a supported
  account query parameter if one exists) is technically possible **but**:
  - Deriv does **not** publicly document a stable programmatic "select account by id" API
    for the **browser** session; any UI selector is **brittle** and must be validated per
    UI version.
  - The switch **only works if the DTrader browser session is already authenticated as the
    same Deriv user** that owns the target account. If the browser user ≠ MambaFX OAuth
    user, or the target account is absent from that browser session, selection cannot
    succeed. **SAT cannot prove same-user** (this is the unresolved binding) → **fail
    closed**.
  - **Selecting an account requests navigation, not identity.** Landing on X proves the
    browser accepted the navigation; it does not prove X is the account authenticated by the
    MambaFX OAuth credential.
  - The success criterion must be **two stable BrowserOwner observations equal to the target
    `account_id` + type + currency**, never a click.

---

## 7. Exact account identity-binding analysis

**Question:** does `MAMBAFX OAUTH ACCOUNT ID ↔ EXACT ACTIVE DTRADER ACCOUNT ID` get resolved?

| # | Sub-question | Answer (verified) |
| --- | --- | --- |
| 1 | MambaFX OAuth independently establishes the intended account ID + type? | **Partially** — it establishes the *enumeration* and the *client-side selected* account (localStorage). The selection itself is **not** Deriv server-attested. |
| 2 | SAT receives trustworthy signed evidence from the existing OAuth integration? | **No** — there is no existing signed OAuth→SAT channel; a new signal is **intent**, not identity. |
| 3 | SAT can select that exact account in the existing DTrader session? | **Conditionally** — only if the browser session is already authenticated as the same Deriv user; UI/URL-driven; fail closed otherwise. |
| 4 | DTrader confirms the exact account ID after selection? | **Observable** (BrowserOwner DOM+API `login_id_matches`), but this is a *browser-session* confirmation, not a *Deriv OAuth* confirmation. |
| 5 | The selected account is independently observed through BrowserOwner? | **Yes** (in-session: DOM + same-origin cookie API), **not** independently authoritative. |
| 6 | Evidence bound to same browser session + generation? | **Yes** (owner_id + session_generation + observation_seq; existing Stage 3 verifier). |
| 7 | Account changes, disconnects, stale signals handled safely? | **Yes, by design** — latest-authoritative-target policy, revocation on generation change/disconnect, two stable observations, replay store. |

**Conclusion:** selecting an account ID through DTrader **proves navigation, not identity**.
The DTrader session **must already be authenticated as the same Deriv user** for selection
to succeed, and SAT **cannot prove that** — so SAT must not treat "successfully switched"
as authoritative identity. The browser account is confirmed *in session*, but the link
`OAuth account identity (A/B) ↔ browser account (C/D)` remains **unproven**.

---

## 8. Account switching scenarios

| Initial account | New target | Expected result |
| --- | --- | --- |
| DEMO A | DEMO B | Automatically switch to DEMO B (verify by 2 stable observations of `account_id`) |
| REAL A | REAL B | Automatically switch to REAL B; classification REAL (REAL execution still disabled) |
| DEMO A | REAL B | Switch and classify REAL (SAT remains DISARMED; no purchase) |
| REAL A | DEMO B | Switch and classify DEMO |
| DEMO A | DEMO A | No unnecessary switch (target == current → no-op, no generation bump) |
| REAL A | REAL A | No unnecessary switch |

**Edge cases / failure & recovery:**

| Case | Handling (policy) |
| --- | --- |
| Rapid consecutive changes | **Latest-authoritative-target policy**: monotonic `event_seq`/`issued_at`; only the newest target is applied; older queued signals dropped, never overwrite newer. |
| Out-of-order signals | Rejected by `event_seq`/`issued_at` ordering. |
| Duplicate signals | Deduped by `event_id`; replay store rejects duplicates. |
| Browser manually switched by user | Detected via observation anchor; if it equals latest target → treat as synchronized; else drift → fail closed / re-sync only if it matches latest intent. |
| Browser session expires | `browser_not_connected` / auth-lost → fail closed; cannot select; require re-auth. |
| Target account unavailable in browser session | Fail closed (`identity_not_verified` / mismatch); never substitute another account. |
| Currency changes | Target currency compared in the two-observation check; mismatch → fail closed. |
| Worker session expires | No new signal from MambaFX; existing pending target expires; SAT falls back to UNAVAILABLE. |
| SAT restarts during switching | Pending target persisted durably (or discarded); evidence revoked on generation change; re-observe from scratch. |
| BrowserOwner crashes | `_fail`/DEGRADE → `_revoke_identity_evidence`; fail closed; restart yields new generation. |
| DTrader reports a different account than requested | Mismatch → fail closed; never accept. |

---

## 9. Security and dependency assessment

**Reusable components:** Worker OAuth + PKCE + KV; `/me/accounts` enumeration;
BrowserOwner single-owner mutex + generation; `observe_account_identity`;
`observe_dtrader_config`; identity evidence HMAC channel + Node verifier/broker (two stable
observations, replay/revocation); SAT loopback bearer-auth server; `_live_account_mode_evidence`.

**Required new interfaces (if authorized):**
- MambaFX: account-change emitter + signed signal (`event_id`, `account_id`, `account_type`,
  `currency`, `session_generation`, `issued_at`, `nonce`).
- SAT: account-sync signal ingress (authenticated, replay-protected), pending-target store
  (latest-authoritative), sync state machine, 2-observation verifier integration.
- BrowserOwner: bounded `request_account_selection(target)` (single-flight, navigation-only,
  no purchase/proposal/execution), with outcome reporting (success/failure/mismatch/disconnect).

**Required dependencies:** none new (existing Playwright + stdlib + Node). No installation.

**Service-to-service auth:** MambaFX signal must be signed (HMAC/asymmetric) and verified by
SAT with a **new key** in env/key-custody; SAT never receives OAuth tokens.

**Durable event IDs / replay:** required (new persistent replay store for signal `event_id`).

**Browser ownership & fencing:** existing `owner_id`+`session_generation` fence; new
selection request fenced the same way; single-flight; reject concurrent switches.

**Account-switch revocation:** bump generation / revoke evidence on ambiguous switch;
re-anchor on manual switch.

**Failure recovery & observability:** events for signal received/validated/rejected,
selection requested/result, observation matched/mismatched, revocation; never log tokens.

---

## 10. Proposed implementation stages (NOT started; pending authorization)

- **Stage A (design-only, safe):** MambaFX signed account-change signal contract + SAT
  pending-target state machine + latest-authoritative policy + durable replay store
  (pure logic, no browser action).
- **Stage B (observation-only):** BrowserOwner `observe_account_identity` hardening for
  arbitrary target account id comparison (already largely present); wire SAT to compare
  signal target vs 2 stable observations; **no navigation yet** (dry-run mismatch reporting).
- **Stage C (navigation):** add bounded BrowserOwner `request_account_selection(target)`
  (single-flight, navigation-only), gated behind a feature flag, DISARMED, REAL disabled, no
  purchase; verify by 2 stable observations; fail closed.
- **Stage D (hardening):** crash/restart/perp recovery, UI-selector versioning, observability.
- **Gate:** each stage requires explicit review; **none arms SAT, enables readiness, or
  authorizes purchases**; `DERIV_ACCOUNT_IDENTITY` stays `UNAVAILABLE` until the external
  binding is resolved.

---

## 11. Test plan (when authorized)

- Unit: signal signature verify, schema, `event_id` dedupe, ordering, latest-authoritative
  policy, malformed/stale/replayed/conflicting rejection.
- Unit: pending-target store persistence across SAT restart; expiry on Worker session loss.
- Unit: BrowserOwner single-flight selection (concurrent command rejection), generation
  fencing, revocation on crash/disconnect.
- Integration (mock browser): DEMO A→DEMO B, REAL A→REAL B, DEMO→REAL, REAL→DEMO (classification
  only), no-op same-account, manual switch, target unavailable, currency mismatch, DTrader
  reports different account → fail closed.
- Security: substitution (REAL↔DEMO), session confusion, replay, stale, out-of-order,
  duplicate, user-assertion rejection.
- Invariant: no purchase/proposal/execution; SAT DISARMED; REAL disabled; no second Deriv
  connection; `DERIV_ACCOUNT_IDENTITY` unchanged; no readiness issued.
- Evidence: two stable observations, owner_id+generation binding, replay store.

---

## 12. Does this architecture resolve `DERIV-AUTH-ACCOUNT-BINDING-001`?

**No.** It is a **safe, bounded synchronization/reconciliation capability**, but it does not
supply: (a) Deriv server-attested *selected-account* identity (MambaFX selection is
client-side), (b) a cryptographic binding of the OAuth credential to the browser session,
or (c) an independent Deriv identity credential for SAT. Therefore
`DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL** and
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved. Synchronization may be implemented
(stage-gated) as a **user-intent/navigation** feature, not as authoritative identity proof.

---

## 13. Remaining external blockers

1. No Deriv-supported, server-attested "selected/active account" identity claim or binding
   primitive tying the OAuth credential to the active browser session.
2. No SAT-reachable least-privilege Deriv identity credential (read-only identity scope/PAT).
3. No documented mutual-auth / challenge-response mechanism between the browser session and
   the OAuth/Worker identity.
4. DTrader account switching is UI-driven, versioned, and requires the browser session to
   already be authenticated as the same Deriv user (unprovable by SAT).
5. `DERIV_IDENTITY_EVIDENCE_SECRET` is not configured (signer/verifier must stay fail-closed).
6. Trading-channel OTP / account-scoped WS must not be repurposed as a read-only identity
   mechanism.

---

## 14. Explicit preservation and safety report

- **Read-only audit.** No source, test, configuration, schema, credential, profile, database
  or dependency modified; no install; no staging/commit/push/merge/rebase; no destructive
  Git; no secret/token value read or exposed; no live account switching, proposals,
  purchases or trading; no REAL activation; no genuine DEMO purchase; no Stage 4 work.
- **Invariants preserved:** SAT is the sole purchase authority; MambaFX strategies stay
  responsible for strategy/stake; BrowserOwner has **no** purchase capability; no second
  Deriv market-data connection; no global stake caps/daily loss limits; no automatic retry
  of UNCERTAIN trades; no identity inferred solely from a DEMO/REAL title; no production
  readiness from successful browser navigation; REAL disabled; SAT DISARMED; account
  synchronization **does not arm SAT or authorize purchases**.
- **Baseline (verified):** SAT `step3-sat-contract-compatibility` @
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`; MambaFX
  `step2-mambafx-orchestrator-integration` @
  `50a700b014e96a36346b319676c1262824340c06`; staged 0; all modifications/untracked files
  preserved; `src/market_data/**` untouched.
- **Only addition:** this report, written **identically** to both repos:
  `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_ARCHITECTURE_AUDIT.md`. Earlier reports not
  overwritten. Both copies byte-for-byte identical (SHA-256 matched).
- **FINAL:** architecture is conditionally feasible as a fail-closed synchronization feature
  but **cannot resolve `DERIV-AUTH-ACCOUNT-BINDING-001`**; `DERIV_ACCOUNT_IDENTITY =
  UNAVAILABLE`; Stage 3 remains **B**; **STOP** — awaiting explicit implementation
  authorization. No Stage 4, no readiness, no DEMO/REAL execution authorization.
