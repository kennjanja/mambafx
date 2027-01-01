# STEP 6 — STAGE 1
# ARCHITECTURE, DEPENDENCY AND READINESS AUDIT
## MAMBAFX + SUPER AI TRADER — UNIFIED APPLICATION

**Stage:** STEP 6, Stage 1 — strictly read-only architecture, dependency and readiness audit
**Date:** 2026-12-22
**Scope:** read-only. No source/config/test/schema modified; no dependency installed;
no browser automation or live Deriv connection; no proposal/purchase/execution; no
authentication/authorization issuance; no git staging/commit/push/merge/rebase; no
`reset/clean/checkout/restore/stash`. All existing user changes preserved.
**Classification legend:** VERIFIED · PARTIALLY VERIFIED · NOT VERIFIED · BLOCKED

---

## 1. Executive verdict

**Stage 1 audit: COMPLETE. Genuine authenticated DEMO readiness: BLOCKED.**

The unified MambaFX + Super AI Trader (SAT) application is architecturally sound, durable
and fail-closed across the simulated scope accepted in STEP 1–5. It is **NOT yet capable
of genuine authenticated DEMO trading**. The blockers are four concentrated gaps:

1. **No unified server-owned browser authority.** The browser that can perform real DEMO
   observations/purchases is SAT's Playwright `DerivBrowser`, owned only by the SAT
   desktop/GUI. The SAT HTTP server spawned by the MambaFX SAT supervisor
   (`python -m super_ai_trader.server`) never starts a browser and never instantiates
   `AutoExecutionWorker`. → **BLOCKED** (Stage 2).
2. **No independently verifiable server-side Deriv account identity.** The existing
   DOM+API evidence path reads a browser SameSite fetch to
   `api-core.deriv.com/cfd/v1/options/accounts` with `credentials:'include'` and takes the
   active login from browser `localStorage`. A read-only unauthenticated probe returns
   **HTTP 401** on both `api-core.deriv.com/cfd/v1/options/accounts` and
   `api.derivws.com/trading/v1/options/accounts`; `api.deriv.com/trading/v1/options/accounts`
   returns the public web shell (200 HTML), not a JSON account record. → **BLOCKED** (Stage 3).
3. **Production readiness verifier deliberately UNAVAILABLE.** MambaFX
   `resolveProductionReadinessVerifier()` in production mode returns an `unavailable`
   placeholder; only an authentic `genuine-readiness-verifier-v1` capability (private
   Symbol brand) is trusted and no capability issuer is exported. → **BLOCKED** (Stage 4).
4. **Execution capability gated off for MambaFX's emitted families.** Only
   `HIGH_LOW / HIGH_LOW_TICKS` (5-tick) is a `VERIFIED` adapter. `UP_DOWN/RISE_FALL`
   (what the MambaFX source adapter emits) and `DIGITS/DIGIT_MATCH` are
   `IMPLEMENTED_MOCKS_ONLY` (never executable). `MAMBAFX_EXECUTION_ENABLED = False`. →
   **BLOCKED** (Stages 5/7).

**ALL existing safety invariants intact:** SAT is sole execution authority; MambaFX
legacy purchase routes retired (410); Cloudflare Worker `/ws/otp` retired (410);
SAT `MAMBAFX_EXECUTION_ENABLED = False`; `src/market_data/**` read-only single public WS;
REAL disabled; production readiness stays UNAVAILABLE without authoritative evidence.

**Realistic expectation:** genuine DEMO is not achievable in Stage 1 and is gated behind
Stages 2–7 (independent audit per stage; Stage 7 requires separate explicit authorization).
REAL remains disabled and subject to a separate Stage 9 assessment + separate authorization.

---

## 2. Actual Git baselines and preservation evidence

### 2.1 Reference vs actual

| Repo | Expected branch | Actual branch | Expected HEAD | Actual HEAD | Match |
|---|---|---|---|---|---|
| MambaFX | `step2-mambafx-orchestrator-integration` | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | `50a700b014e96a36346b319676c1262824340c06` | VERIFIED |
| SAT | `step3-sat-contract-compatibility` | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | VERIFIED |

Both baselines match exactly. No branch or HEAD was forced or altered.

### 2.2 Working-tree state (preservation evidence)

| Repo | Tracked-modified | Untracked |
|---|---|---|
| SAT | 4 — `super_ai_trader/lifecycle.py`, `step2_contract.py`, `store.py`, `tests/test_step2_preparation_contract.py` | 37 |
| MambaFX | 36 (incl. `server.js`, `src/integration/*`, `src/preparation/*`, many tests) | 52 |

All pre-existing modifications/untracked files preserved. No forbidden git commands were
run. No staging/commit/push/merge/rebase. The only new file added in Stage 1 is this report
(plus its identical copy in the other repository).

### 2.3 SHA-256 template (read-only snapshot of authorities)

| Repo | SHA-256 | File |
|---|---|---|
| SAT | `EB8CD6395FD4E9AA317A049CAB06A8E1AF487DE12A581283F8D4BA247D0C9BBF` | `super_ai_trader/server.py` |
| SAT | `FEDB66B5CC76207B9BCC4899522223D817AA077625552D6D9D87574FE1757878` | `super_ai_trader/execution.py` |
| SAT | `8559EBFE04F1C54F8B080E9DE7C40D934C9562E4CF69ED798640E153A51CEA09` | `super_ai_trader/account_evidence.py` |
| SAT | `EAD195A623E54E7E291ED422755F1773BF3D8D47690E38894DA6D0623569827E` | `super_ai_trader/demo_account_verification.py` |
| SAT | `B61046DD538589A2CCF2E675779F3085FBA0B73141E48ACCFB7C374BF3879814` | `super_ai_trader/readiness_engine.py` |
| SAT | `33D52729E4354EB6A9A95E880657F4B9612F167D29AC76288D1C4DA4CD8E9AAC` | `super_ai_trader/authorization.py` |
| SAT | `7BB01107093F74E9FF831E28027AF02DD90A37F62750C6B61780BBC3BF15BC2E` | `super_ai_trader/auto_execution.py` |
| SAT | `2878D6BBEF7EBEC687D816B397ED86DDFC717B6291BC6447AAA3CA309A12E07D` | `super_ai_trader/browser.py` |
| SAT | `B5477AB7B195337111DACD083404615E7818C2788FF39B7B0A1FC214204EFA3A` | `super_ai_trader/contracts/registry.py` |
| SAT | `ABC78297AB636A8B021AD238CEE137BA6BFC7B60C82A7CDA9F72E69D2DF59CB0` | `super_ai_trader/lifecycle.py` |
| MFX | `826567AFE7095B593970EF2D9DE1D7F613BBCA5E5417EDDD3E2A78EED587A8BF` | `server.js` |
| MFX | `E7A84CFF9BC36D13ED669C8544AE0CE8194714374501E9D75C76386570EEEB4F` | `src/integration/satSupervisor.mjs` |
| MFX | `72DB8D739FA431653A6D9DAB3CFB8F69A736509F855D5953461DB486CB13808C` | `src/integration/preparationOrchestrator.mjs` |
| MFX | `9381C9D8B9DB57FC6DAE4826FCDA2A2E1CF204C900FB411D5B3589ACEB6DEB82` | `src/preparation/readiness/productionReadinessGuard.mjs` |
| MFX | `ED8FE67011F5ED91F14EFE4E03526087C76B94408B591BA0765E5719F22DE084` | `src/preparation/readiness/readinessVerifier.mjs` |
| MFX | `3BF90452BD3557750D8E32E309EAA5C4A4201A7C8193CC678506439F7E78445E` | `src/market_data/derivMarketDataService.mjs` |
| MFX | `BB55FA530B370D5625B415D5571B0E3839A583DA4382403AACEBBB8083E87A24` | `src/index.js` |
| MFX | `ED8A54B27B5E0E6203F623DE4AB3E83A6958BDC3869794F26D7A6D55E4560ACA` | `src/preparation/manager/preparationManager.mjs` |
| MFX | `2CF3CB61DF2CFB37D37BAEA21020B6C392624479B5C0445CEDBB5A91BF67D96A` | `src/integration/feedbackReceiver.mjs` |
| MFX | `210B0EEDE5A5D3812D6A3AFBD3C0D3651C35B4C458553D4670B55C4A16967133` | `src/execution/lifecycle/serverStartup.mjs` |

---

## 3. Existing architecture and lifecycle trace

### 3.1 Authoritative responsibilities (as implemented)

- **MambaFX — intelligence/strategy authority:** prediction pipeline (`src/ldpe/**`,
  `src/analysis/**`, `src/bazu/**`, `src/trading/**`), single shared Deriv market-data
  WebSocket (`src/market_data/derivMarketDataService.mjs`), preparation subsystem
  (`src/preparation/**`), preparation orchestrator (`src/integration/preparationOrchestrator.mjs`),
  SAT supervisor (`src/integration/satSupervisor.mjs`), HMAC feedback receiver
  (`src/integration/feedbackReceiver.mjs`), execution-safety infrastructure
  (`src/execution/**`, DISARMED).
- **SAT — sole execution authority:** instruction ingestion HTTP server
  (`super_ai_trader/server.py`), source adapters (`sources/**`), contract registry/adapters
  (`contracts/**`), store/journal/monitor/settlement/lifecycle/recovery (`store.py`,
  `journal.py`, `contract_monitor.py`, `settlement.py`, `lifecycle.py`, `recovery*.py`),
  authorization policy (`authorization.py`), auto-execution worker (`auto_execution.py`),
  browser (`browser.py`), account evidence (`account_evidence.py`), readiness engine
  (`readiness_engine.py`), feedback signing (`feedback.py`, `feedback_signing.py`).

### 3.2 Lifecycle trace: `PREDICTION → PREPARE → READY → VALIDATE → PROPOSAL → EXECUTE → VERIFY → MONITOR → SETTLE → REPORT → FEEDBACK`

| Step | Implementation | Status | Classification |
|---|---|---|---|
| PREDICTION | Strategies emit predictions; adapter normalizes via `contractRegistry`/`contractNormalizer` | Present | VERIFIED (schema) |
| PREPARE | `PreparationManager.requestPreparation` → durable SQLite prep repo (idempotency, generation/lease) | Present | VERIFIED (simulated) |
| READY | Preparation state READY only if readiness verifier returns ready; restart invalidates READY→STALE | Present, but verifier UNAVAILABLE in production → never READY | BLOCKED (Stage 4) |
| VALIDATE | `preparationOrchestrator.prepareAndSubmit` submits READY prep to SAT `/v1/sources/MAMBAFX/instructions`; SAT validates + records `NOT_EXECUTED` | Present | VERIFIED (record-only) |
| PROPOSAL | SAT proposal spec/validation (`proposal_spec.py`, `proposal_validation.py`); no live proposal sent | Present (pure) | PARTIALLY VERIFIED |
| EXECUTE | SAT `AutoExecutionWorker.execute_purchase` (single click, single-use capability, no retry) — **not instantiated in `server.py`** | Present in desktop only | BLOCKED (Stage 6/7) |
| VERIFY | `verification.py` + `execution._live_account_mode_evidence` (DOM+API) — requires authenticated browser context | Present in desktop only | PARTIALLY VERIFIED |
| MONITOR | `contract_monitor.py` + `lifecycle_scheduler.py` polling (journal-proof gate) | Present (simulated) | VERIFIED (simulated) |
| SETTLE | `settlement.py` + `LifecycleCoordinator` (D1/E1 corrected) | Present (simulated) | VERIFIED (simulated) |
| REPORT | Journal entries + status records | Present | VERIFIED (simulated) |
| FEEDBACK | SAT `FeedbackOutbox` HMAC-SHA256 → MambaFX `/api/sat/feedback` (`feedbackReceiver.mjs`: timestamp window, replay store) | Present | VERIFIED (simulated) |

**Lifecycle verdict:** the **simulated** lifecycle is complete and durable. The
**genuine** transition points that are missing/blocked:
- READY cannot be produced genuinely (verifier UNAVAILABLE).
- EXECUTE/VERIFY are only reachable from SAT desktop, not from the unified server.
- PROPOSAL/EXECUTE for MambaFX-emitted families blocked by adapter status.

### 3.3 Startup / shutdown (`server.js`) — VERIFIED

- Bootstrap: data-dir + Windows ACL, auth DB, preparation DB (restart invalidation
  before requests), production readiness guard (`mode:'production'` → verifier UNAVAILABLE),
  orchestrator, execution subsystem (`bootstrapExecutionSubsystem`, DISARMED), optional
  SAT supervisor spawn, then listen `127.0.0.1`.
- Shutdown: HTTP close → preparation scheduler/repo close → execution shutdown →
  `sat_supervisor_stop` → child kill. Bounded and fail-closed (startup failures call
  `__mfxStartupCleanup`).

### 3.4 SAT supervisor (`satSupervisor.mjs`) — VERIFIED

- Opt-in, loopback-only, one child `python -m super_ai_trader.server`; health loop; bounded
  SIGTERM→SIGKILL stop; never arms execution. Spawns the **ingestion server only** (no
  browser, no `AutoExecutionWorker`; `server.py` has no browser import — verified by grep).

---

## 4. Authoritative Deriv identity findings

### 4.1 What the existing architecture can prove

| Property | Finding | Classification |
|---|---|---|
| Authenticated login ID | Only browser `localStorage.active_loginid` (browser-supplied) + SameSite API record for that login | NOT VERIFIED server-side |
| `is_virtual === true` | `api_account_mode` reads `is_virtual`/`account_type`/`account_category` from SameSite API record | NOT VERIFIED server-side |
| Account currency | `api_account_currency` from API record / DOM balance line | NOT VERIFIED server-side |
| Intended execution-account match | `login_id_matches` (DOM+API same login) | NOT VERIFIED server-side |
| Active browser-session identity | `browser.fingerprint` / cookie presence; `.data/deriv-browser-profile` has live `ory_session_*` cookies (valid to 2026-12-29) and `options_account_id` (len 11) | PARTIALLY VERIFIED |
| Two stable observations | `demo_account_verification.require_stable_demo` (two fresh, same login/currency, no switch) | VERIFIED (logic); no verified obs source |
| Freshness | `age_seconds`, `max_age_seconds` (default 30s) | VERIFIED (logic) |
| Provenance | raw evidence shape (`source: live_dom_api`) | PARTIALLY VERIFIED |
| Cryptographic integrity | none | NOT VERIFIED |
| Replay/forgery/substitution/cross-session resistance | none | NOT VERIFIED |
| Server-side verification independent of frontend claims | none | NOT VERIFIED |

### 4.2 Live unauthenticated probes (read-only; no browser, no account)

- `GET https://api-core.deriv.com/cfd/v1/options/accounts` → **401 Unauthorized**.
- `GET https://api.derivws.com/trading/v1/options/accounts` → **401 Unauthorized**.
- `GET https://api.deriv.com/trading/v1/options/accounts` → **200** HTML (public Next.js
  web shell), not a JSON account record.

→ There is **no server-to-server authoritative account identity source configured or
available without an authenticated user context**. The same-origin browser fetch
(`credentials:'include'`) works only inside an authenticated Deriv browser session; it is
NOT an independent server-side proof.

### 4.3 Cloudflare Worker `/ws/otp` — exactly what it provides

Read-only inspection of `mambafx/src/index.js`:

- `POST /ws/otp` → **`wsOtp()` returns HTTP 410 `legacy_execution_retired`**,
  `delegate_to: 'super_ai_trader'`. It **no longer issues an OTP or trade-authorized
  WebSocket URL** (STEP 4 retirement). → **NOT AVAILABLE.**
- The Worker still holds `OAuth2 (PKCE)` sessions: access token in KV (`sess:<sid>`),
  `scope = "trade"` (`SCOPE = "trade"`), `trade_authorized = grantedScope.includes("trade")`.
- `GET /me/accounts` (authenticated by MambaFX OAuth session) calls
  `https://api.derivws.com/trading/v1/options/accounts` with `Authorization: Bearer <access_token>`
  and `Deriv-App-ID: CLIENT_ID`, and maps to `{account_id, loginid, account_type,
  is_virtual: a.account_type === "demo", currency, balance}`.
- `GET /me/session` returns `{logged_in, trade_authorized}`.

**Conclusion (critical):** even the historical `/ws/otp` design was a trade-scoped
authorization mechanism — an OTP/WS URL does **NOT** prove authenticated account identity.
The authoritative record is `GET /me/accounts` via the Worker's OAuth access token (a
server-to-server call to `api.derivws.com`). That Worker endpoint **exists** but is
**not wired to SAT** today and its least-privilege scope (`trade`) requires Stage 3
review. Until then identity is **BLOCKED**.

---

## 5. Production readiness verifier findings

- MambaFX `resolveProductionReadinessVerifier({mode:'production'})`:
  - mock verifier or `{mock:true}` / `MOCK_READINESS_ONLY` banner → **REFUSED**
    (`mock_refused`).
  - no verifier → `unavailable` placeholder, never `ready=true`.
  - supplied verifier in production is trusted **only** if it is an authentic
    `GenuineReadinessVerifierCapability` (private Symbol brand) or the module's own
    `unavailable` placeholder. **No exported capability issuer exists** (by design,
    Phase 4.9.4).
- `PreparationManager` in production mode discards any result with `hasMockEvidence`
  (`mock_readiness_evidence_rejected`). → **UNAVAILABLE** in production today. VERIFIED fail-closed.
- SAT side defaults: `NoEvidenceDemoAccountVerifier` → `UNAVAILABLE`;
  `evaluate_demo_evidence`/`require_stable_demo`/`mint_test_session_authorization` exist
  (bounded, expiring, revocable **predicate**, never execution authority). VERIFIED (logic).
- Exact requirements to implement a production-only trusted verifier are listed in §7/§8.
- **Finding:** production readiness verifier is **BLOCKED / UNAVAILABLE** (correct fail-closed).

---

## 6. Browser ownership findings

- **SAT `browser.py`:** Playwright persistent context (`.data/deriv-browser-profile`),
  owner thread via `_call`, browser engine selectable (`DERIV_BROWSER=firefox` in `.env`;
  profile contains mixed Chromium/Firefox artifacts). `open_smarttrader()` navigates
  Trader's Hub → Options → SmartTrader (`dtrader.deriv.com` / `dsmarttrader.deriv.com`).
- **Ownership gap:** the only code paths that start a browser are SAT desktop (`desktop.py`)
  and SAT GUI services/RECOVERY (`gui/services.py`, `recovery.py`). The unified MambaFX
  app and the SAT `server.py` never create or own a browser (verified: `server.py` has no
  browser reference). → **NOT VERIFIED** for unified server ownership → BLOCKED (Stage 2).
- **Read-only observation vs purchase:** SAT `browser_engine.BrowserEngine` is read-only /
  non-purchasing (never clicks Buy). `inspection.py` / `browser_state.py` / `form_preparation.py`
  are read-only DOM probes. Purchase is only `execution.execute_purchase` (SAT desktop).
  Separation exists but is **not** mediated by a server-owned `BrowserOwner`.
- **Market-data connection:** MambaFX `src/market_data/**` is one shared public read-only
  WS (app_id 1089, `READONLY_REQUEST_TYPES`, no token). VERIFIED preserved and read-only.
- **Finding:** no single server-owned BrowserOwner; no observation/purchase capability
  boundary enforced by a unified authority. BLOCKED (Stage 2).

---

## 7. Dependency inventory (no install/upgrade/remove performed)

| Dependency | Purpose | Current status / version | Compatibility | Risk | Recommendation | Class |
|---|---|---|---|---|---|---|
| Node.js | MFX server/runtime | installed **v24.17.0** | OK (`node:crypto`, `node:net`, ESM) | keep current | Required (present) |
| Python | SAT runtime | installed **3.14.6** | OK | keep current | Required (present) |
| Playwright (py) | browser automation | declared `playwright>=1.50,<2`; installed **1.65.3** | OK | profile holds live session cookies (secret) | Required (present) |
| Playwright browsers | chromium/firefox | `ms-playwright`: chromium-1248/1255, firefox-1572 | OK | profile lock/crash | Required (present) |
| pytest | SAT tests | installed **8.4.2** | OK | — | Required (test) |
| requests | SAT HTTP | installed **2.34.2** | OK | — | Optional |
| websocket-client / websockets | WS helpers | installed 1.9.2 / 15.0.1 | OK | — | Optional |
| cryptography (py) | HMAC/crypto | not declared; stdlib `hmac`/`hashlib` sufficient | OK | — | Optional (stdlib preferred) |
| sqlite3 | durable store | stdlib | OK | needs ACL hardening | Required (present) |
| Windows ACL (`icacls` / `windowsAcl.mjs`) | secret & DB protection | present (MFX auth) | OK | key must be outside browser & DB | Required (present) |
| DPAPI (Windows) | protect evidence HMAC key | **not yet used** | available | — | Recommended for Stage 3 key storage | Recommended (missing) |
| Cloudflare Worker (`src/index.js`) | OAuth/session/accounts | present; `/ws/otp` retired 410; `/me/accounts` behind OAuth | compatible date 2026-06-20 | OAuth token in KV; scope `trade` | Investigate least-privilege for Stage 3 | Optional (present) |
| Service auth (SAT token / MAMBAFX_API_TOKEN) | service-to-service | present (Bearer, `secrets.compare_digest`) | OK | shared bearer, loopback | keep; evaluate binding in Stage 3 | Required (present) |
| `node:test` | MFX tests | builtin | OK | — | Required (test) |
| Observability/logging | MFX console + SAT log | present; no unstructured secret echo | OK | ensure no secrets in logs | Required (present) |

**Missing dependencies for Stage 3–4:** a protected secret store for the evidence HMAC
key (Windows DPAPI or DFS ACL on a file outside browser/DB) — recommended, not required to
install a package. **No new package is required at this stage.** Any installation must be
separately proposed and authorized.

---

## 8. Security and safety gap analysis

### 8.1 Safety invariants (all VERIFIED preserved)

| Invariant | Finding | Class |
|---|---|---|
| SAT sole execution authority | Only SAT `execute_purchase`; no MambaFX purchase path | VERIFIED |
| MambaFX market-data preserved | `src/market_data/**` read-only single WS | VERIFIED |
| No second market-data connection | Market data public WS only; SAT session separate | VERIFIED |
| Legacy purchase fences | MFX `/ws/*`, `/api/legacy/*` → 410; Worker `/ws/otp` → 410; `index.html` gate | VERIFIED |
| REAL disabled | `EXECUTION_ENABLED=False`, `allow_demo_execution`, DEMO-only evidence checks | VERIFIED |
| UNCERTAIN never retried | `dedup.py` dispatch capability; `auto_execution` no retry after click/uncertain | VERIFIED |
| Production readiness fail-closed | verifier UNAVAILABLE in production; mock refused | VERIFIED |
| Mock verifiers test-only | `createTestMockVerifierInjection` | VERIFIED |

### 8.2 Gaps (blocking genuine DEMO)

| ID | Gap | Severity | Class | Stage |
|---|---|---|---|---|
| G1 | No single server-owned `BrowserOwner` in unified app | CRITICAL | BLOCKED | 2 |
| G2 | No server-side authoritative Deriv identity (login id, `is_virtual`, currency) | CRITICAL | BLOCKED | 3 |
| G3 | No HMAC-signed evidence channel / provenance / replay proof | HIGH | NOT VERIFIED | 3 |
| G4 | No durable revocation for evidence/capability (predicate in-memory only) | HIGH | NOT VERIFIED | 3 |
| G5 | Production readiness verifier UNAVAILABLE (no genuine capability issuer) | CRITICAL | BLOCKED | 4 |
| G6 | `UP_DOWN/RISE_FALL` + `DIGITS/DIGIT_MATCH` adapters `IMPLEMENTED_MOCKS_ONLY` | CRITICAL | BLOCKED | 5/7 |
| G7 | `AutoExecutionWorker` not instantiated in unified SAT `server.py` | CRITICAL | BLOCKED | 6/7 |
| G8 | `AuthorizationPolicy` not wired to unified runtime with trusted session evidence | HIGH | BLOCKED | 6 |
| G9 | No genuine authenticated DEMO browser session validated | CRITICAL | BLOCKED | 6 |
| G10 | Account-switch/currency-change fail-closed at unified layer not wired live | HIGH | PARTIALLY VERIFIED | 3/6 |
| G11 | Digit Match low-latency tick-driven purchase path for unified app not executable | HIGH | BLOCKED | 5/7 |

### 8.3 Race / restart / disconnect / expiry analysis (from code review)

- **Restart:** preparation READY→STALE on restart (VERIFIED); `AuthorizationPolicy.load()`
  always DISARMED (VERIFIED); orphan recovery (VERIFIED). **Gap:** evidence/capability
  durability across restart not yet implemented (Stage 3/4).
- **Browser disconnect:** SAT `browser.py` owns thread/lifecycle; `_require_browser` fails
  closed when disconnected (VERIFIED in SAT). **Gap:** no unified `BrowserOwner` to
  detect/report disconnect (Stage 2).
- **Account switch:** `account_evidence.verified_demo_evidence` invalidates on
  missing/mismatched login (tests exist). **Gap:** two-stable-observation live enforcement
  in unified server (Stage 3/4).
- **Authorization expiry:** `AuthorizationPolicy` grant TTL + instruction expiry
  (VERIFIED); session-level expiry not yet linked to evidence (Stage 3/4).
- **UNCERTAIN:** `dedup.py` blocks retry; `auto_execution` marks `EXECUTION_UNCERTAIN`.
  **Gap:** no genuine-path reconciliation run (Stage 7/8).
- **Low-latency Digit Match:** 1-tick, tick-driven design + single-use capability +
  submission lock present in SAT; adapter MOCK-ONLY → **BLOCKED**.

---

## 9. Three-family compatibility assessment

| Family | MambaFX normalization | SAT adapter status | Executable | Classification |
|---|---|---|---|---|
| `UP_DOWN / RISE_FALL` | `contractRegistry` UP_DOWN:RISE_FALL; direction RISE/FALL; MambaFX source adapter emits CALL/PUT→RISE/FALL | `RiseAdapter`/`FallAdapter` = `IMPLEMENTED_MOCKS_ONLY` | **No** | PARTIALLY VERIFIED (schema/normalization); BLOCKED (execution) |
| `DIGITS / DIGIT_MATCH` | DIGITS:DIGIT_MATCH; `parameters.target_digit` 0–9; no direction; 1 tick | `DigitMatchAdapter` = `IMPLEMENTED_MOCKS_ONLY` | **No** | PARTIALLY VERIFIED (schema/digits/one-tick); BLOCKED (execution) |
| `HIGH_LOW / HIGH_LOW_TICKS` | HIGH_LOW:HIGH_LOW_TICKS; direction HIGH/LOW; `selected_tick` 1–5 | `HighLowTicksAdapter` = `VERIFIED` (5-tick) | **Yes (SAT desktop only)** | VERIFIED (adapter); unified server not wired (BLOCKED Stage 6/7) |

- MambaFX source adapter `MAMBAFX_EXECUTION_ENABLED = False`; source registration keeps
  MAMBAFX instructions non-executable (`instruction_only`).
- All three families survive normalization/fingerprinting (`configurationFingerprint`,
  `instructionSchema`, `contractNormalizer`, `contractRegistry`).
- Fingerprint parity DIGIT_MATCH target_digit canonicalization implemented
  (`preparationOrchestrator.canonicalConfiguration`).
- **Finding:** only HIGH_LOW_TICKS is executable at the SAT registry level; that is
  insufficient for the mandate (all three families must be individually validated in
  genuine DEMO). → BLOCKED.

---

## 10. Exact blockers to genuine DEMO readiness

1. **B1 — Browser authority (Stage 2):** no server-owned `BrowserOwner`; no
   duplicate-owner prevention; no crash/disconnect/account-change fail-closed at unified
   layer; no read-only/purchase capability separation owned by the server.
2. **B2 — Authoritative identity (Stage 3):** no independent server-side proof of
   login id / `is_virtual` / currency (`api-core.deriv.com` & `api.derivws.com` → 401
   without authenticated context). Must derive from the authenticated Worker session
   (`/me/accounts`) or a trusted single-browser observation channel, with least-privilege
   review; otherwise retain UNAVAILABLE and stop.
3. **B3 — Evidence channel (Stage 3):** no HMAC-signed evidence, provenance, sequence/
   generation, freshness binding, replay/forgery resistance, durable revocation, key
   outside browser & DB.
4. **B4 — Production verifier (Stage 4):** no genuine `genuine-readiness-verifier-v1`
   capability minted; production intentionally UNAVAILABLE.
5. **B5 — Executable families (Stage 5/7):** RISE_FALL and DIGIT_MATCH adapters are
   mock-only; `MAMBAFX_EXECUTION_ENABLED=False`; unified server has no execution path.
6. **B6 — Execution engine wiring (Stage 6/7):** `AutoExecutionWorker` only in SAT
   desktop; `server.py` ingests/records only (`execution_status: NOT_EXECUTED`).
7. **B7 — Authorization wiring (Stage 6):** `AuthorizationPolicy` not wired to unified
   runtime against trustworthy session evidence.
8. **B8 — Genuine DEMO session (Stage 6):** requires an actual authenticated DEMO account
   observation with independent identity (`is_virtual === true`, currency, login, ownership,
   two stable observations, live revocation/expiry). No such evidence exists yet.

---

## 11. Recommended implementation stages and dependencies

| Stage | Objective | Depends on | Key acceptance criteria |
|---|---|---|---|
| **2** Browser ownership & observation | One server-side `BrowserOwner`; read-only observation; crash/disconnect/account-change detection; no purchase capability; fail-closed | — | single-owner, duplicate-start, crash, disconnect, account change, shutdown, recovery, read-only, no-purchase tests |
| **3** Secure Deriv identity & evidence channel | Independently verifiable evidence (login id, is_virtual, currency, session id, ts, seq/gen, freshness, HMAC, provenance); two stable obs; switch/currency/stale/replay/forgery/session-switch/revocation/restart | Stage 2 | listed security tests; keys outside browser & DB; Worker `/me/accounts` least-privilege review |
| **4** Production readiness verifier | Production-only trusted verifier; reject mock; validate identity/virtual/currency/ownership/2-obs/freshness/HMAC/provenance; prevent capability forgery/replay; bind to preparation identity+fingerprint; revoke on change/expiry | Stage 3 | listed verifier tests; never manufacture evidence |
| **5** Preparation & execution identity binding | Deterministic canonical fingerprints; family-aware; stake/account/session/generation/attempt/proposal/purchase binding; durable idempotency; no UNCERTAIN retry | Stage 4 | listed matrix tests; 3 families; all digits; one-tick DM; selected ticks; invalid direction/duration; stake; mismatch; expiry; duplicate; proposal conflict; purchase mismatch; uncertain |
| **6** Genuine authenticated DEMO session preparation | Real authenticated DEMO account; independent identity; `is_virtual===true`; currency; ownership; stability; production verifier; no REAL; no mock; revocation/expiry | Stages 2–5 | evidence + audit results; stop if authoritative evidence missing |
| **7** Controlled genuine DEMO execution (separate explicit authorization) | SAT sole purchaser; MambaFX predictions; DEMO only; all families individually; proposal/purchase/contract binding; monitor/settle; HMAC feedback; journal; recovery; no dup; no UNCERTAIN retry; switch/currency fail-closed | Stage 6 | auditable evidence per test; independent acceptance |
| **8** Autonomous DEMO + hardening | continuous ingestion, auto-prepare, session auth, scheduling, verification, monitoring, settlement, feedback, restart/disconnect/account-switch/expiry/DB recovery/feedback failure/dup/UNCERTAIN/long-run/observability | Stage 7 | independent final DEMO audit |
| **9** REAL readiness assessment | assessment only; REAL disabled; explicit blockers + criteria | Stage 8 | separate explicit authorization before REAL |

**Recommended sequence:** Stage 2 (browser authority) → Stage 3 (identity evidence) →
Stage 4 (verifier) → Stage 5 (binding) → Stage 6 (genuine DEMO session prep) → Stage 7
(controlled genuine DEMO execution, separate authorization) → Stage 8 → Stage 9.
Each stage: read-only audit → plan → STOP for review → controlled implementation →
focused/regression/safety tests → preservation verification → implementation report →
independent acceptance audit; no advance on a B/C verdict.

---

## 12. Tests and evidence inspected

### 12.1 Code and configuration inspected (read-only)

- MambaFX: `server.js`, `src/index.js` (Cloudflare Worker), `src/integration/satSupervisor.mjs`,
  `src/integration/preparationOrchestrator.mjs`, `src/integration/preparationInstructionAdapter.mjs`,
  `src/integration/satProxy.js`, `src/integration/feedbackReceiver.mjs`,
  `src/preparation/readiness/productionReadinessGuard.mjs`,
  `src/preparation/readiness/readinessVerifier.mjs`,
  `src/preparation/manager/preparationManager.mjs`,
  `src/preparation/lifecycle/preparationLifecycle.mjs`,
  `src/preparation/contracts/contractRegistry.mjs`,
  `src/preparation/fingerprint/configurationFingerprint.mjs`,
  `src/market_data/derivMarketDataService.mjs`, `src/market_data/derivMarketDataBrowser.js`,
  `src/execution/lifecycle/serverStartup.mjs`, `src/execution/lifecycle/executionStartup.mjs`,
  `src/execution/lifecycle/singleInstance.mjs`, `src/execution/recovery/journalProof.mjs`,
  `src/execution/**` file inventory, `wrangler.jsonc`, `.env` keys (names only).
- SAT: `server.py`, `execution.py` (incl. `_LIVE_ACCOUNT_API_JS`,
  `_live_account_mode_evidence`, `execute_purchase`), `account_evidence.py`,
  `demo_account_verification.py`, `readiness_engine.py`, `readiness.py`,
  `authorization.py`, `auto_execution.py`, `browser.py`, `browser_engine.py`,
  `contracts/registry.py`, `sources/mambafx.py`, `sources/registry.py`, `lifecycle.py`,
  `verification.py`, `deriv_contract_provider.py`, `feedback.py`, `feedback_signing.py`,
  `store.py`, `.env` keys (names only), `requirements.txt`.
- STEP 5 acceptance audit (`docs/STEP5_PHASE5_POST_CORRECTIVE_FINAL_ACCEPTANCE_AUDIT.md`):
  simulated-scope acceptance, D1/E1 correction, genuine DEMO BLOCKED.
- Existing tests exist for the identity/safety logic (not run in Stage 1 — read-only
  inspection only): SAT `test_account_evidence_api.py`, `test_b54_live_account_mode.py`,
  `test_step5_demo_account_verification.py`, `test_authorization*.py`,
  `test_auto_execution.py`, `test_contract_adapters.py`, `test_stage2b_wp1_digit_match_adapter.py`,
  `test_stage2c_*.py`, `test_stage2d_*.py`, `test_step5_family_matrix.py`,
  `test_step1_browser_consolidation.py`, `test_verification_thread_ownership.py`, etc.
  MambaFX `phase49MockVerifierSafety.test.mjs`, `step4UnifiedApplication.test.mjs`,
  `step4UnifiedLifecycle.test.mjs`, `step5LegacyIsolation.test.mjs`,
  `step5LifecycleE2eSimulated.test.mjs`, `stage2fMambaFxFamilies.test.mjs`, etc.

### 12.2 Read-only probes performed

- Unauthenticated HTTP GET to `api-core.deriv.com/cfd/v1/options/accounts` (401),
  `api.derivws.com/trading/v1/options/accounts` (401),
  `api.deriv.com/trading/v1/options/accounts` (200 HTML).
- Read-only SQLite read of `.data/deriv-browser-profile` cookie files (host/name/length/
  expiry only; no cookie values read) — observed `ory_session_*` (expiry 2026-12-29),
  `options_account_id` (len 11), and mixed Chromium/Firefox profile artifacts.
- `git rev-parse`/`status`/`diff --name-only`/`Get-FileHash` for baseline + SHA-256.

**No tests were executed in Stage 1** (strictly read-only; no browser, no live Deriv, no
execution). Test evidence is from code inspection and STEP 5 acceptance only.

---

## 13. Explicit limitations and unresolved questions

- **U1 — Authoritative identity source:** Can the Worker `/me/accounts` (MambaFX OAuth
  session, `scope=trade`) serve as the authoritative server-side identity source for SAT,
  with least-privilege review, or is a trusted single-browser observation channel (Stage 2)
  the only acceptable proof? Must be resolved in Stage 3.
- **U2 — Worker scope:** `SCOPE = "trade"` grants trading scope; Stage 3 must review
  whether a narrower identity-only scope is possible without weakening the OAuth
  integration, and whether SAT may call `/me/accounts` with a scoped service token.
- **U3 — Browser profile engine:** `.env` sets `DERIV_BROWSER=firefox` yet the profile
  directory contains Chromium `Default/Network/Cookies`; Stage 2 must pick one engine and
  verify profile integrity/locking.
- **U4 — Session freshness:** live `ory_session_*` cookies exist (expiry 2026-12-29), but
  the account login id / `is_virtual` / currency are not independently verified server-side.
- **U5 — Adapter DEMO verification:** RISE_FALL and DIGIT_MATCH require genuine DEMO
  verification before they can become `VERIFIED`; this is Stage 5/7 work under separate
  authorization.
- **U6 — Execution wiring:** whether `AutoExecutionWorker` should be embedded in SAT
  `server.py` or invoked via a SAT-owned sub-component, and how MambaFX's unified origin
  triggers it, is an architecture decision for Stage 6/7.
- **U7 — Digit Match latency:** the low-latency 1-tick tick-driven path must retain
  transaction identity safety (no overlapping/uncertain purchase) — to be proven in Stage 5/7.
- **Limitation:** Stage 1 did not run tests or touch a browser/Deriv account; all
  capability claims are from read-only code/configuration inspection and unauthenticated
  HTTP probes.

---

## 14. Final Stage 1 recommendation

**Recommendation: ACCEPT Stage 1 audit as complete; DO NOT advance to genuine DEMO.**

- Proceed to **Stage 2 (Browser ownership & observation architecture)** only after this
  report is reviewed and explicitly authorized.
- Keep **REAL disabled**; keep **production readiness UNAVAILABLE** until authoritative
  evidence is independently established in Stages 3–4.
- Preserve all existing changes and invariants; do not introduce a second market-data
  connection; do not enable any legacy purchase path; do not retry UNCERTAIN.

### STOP — Stage 1 complete. Awaiting independent review and explicit authorization for Stage 2.
