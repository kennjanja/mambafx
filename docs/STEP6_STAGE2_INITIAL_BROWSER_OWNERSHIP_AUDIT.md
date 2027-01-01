# STEP 6 — STAGE 2
# INITIAL BROWSER OWNERSHIP AND OBSERVATION ARCHITECTURE AUDIT
## MAMBAFX + SUPER AI TRADER — UNIFIED APPLICATION

**Stage:** STEP 6, Stage 2 — initial read-only audit, dependency review and implementation plan
**Date:** 2026-12-22
**Status:** READ-ONLY AUDIT COMPLETE — IMPLEMENTATION NOT YET AUTHORIZED

**Scope:** strictly read-only. No source/test/config/schema modification; no dependency
install/upgrade; no git staging/commit/push/merge/rebase; no `reset/clean/checkout/restore/stash`;
no browser profile deleted/migrated/overwritten; no authenticated Deriv browser launched;
no live Deriv account connection; no proposal or purchase. All pre-existing tracked and
untracked changes preserved. No cookie values, OAuth tokens or secrets were printed.

**Classification legend:** VERIFIED · PARTIALLY VERIFIED · NOT VERIFIED · BLOCKED

---

## 1. Executive verdict

**Stage 2 initial audit: COMPLETE. BrowserOwner implementation: NOT AUTHORIZED yet.**

Today the unified MambaFX + SAT application has **no single server-owned browser
authority**. Browser lifecycle is owned by SAT's desktop/GUI process only:
- `super_ai_trader/browser.py` defines one module-level singleton `DerivBrowser`
  (`_browser_singleton = DerivBrowser(); get_browser()`), thread-affinity enforced by a
  dedicated owner thread + command queue (`_worker` / `_call`), one Playwright persistent
  context.
- Entry points that actually start/own the browser are **SAT desktop** (`desktop.py`) and
  **SAT GUI services** (`gui/services.py`, `gui/app.py`), plus recovery helpers
  (`recovery.py`). They run in the SAT GUI process.
- The **unified MambaFX application** (`server.js`) and the **SAT HTTP server**
  (`python -m super_ai_trader.server`, spawned by `satSupervisor.mjs`) **never start a
  browser and never instantiate `AutoExecutionWorker`** (server.py contains no `browser`
  import; it is an ingestion/record server only).

**Conclusion:** the mechanism (owner-thread singleton, thread-affine `_call`, profile-lock
diagnosis/cleanup, submission-gate hoisted to the owner thread, fail-closed evidence read)
is well-built and reusable. What is missing is a **server-owned, single-instance
BrowserOwner** with explicit lifecycle states, a durable ownership identity, a live health
monitor, crash/disconnect/account-change detection, and a hard **read-only observation vs
purchase capability** boundary. Stage 2 proposes that design **without any purchase
capability**.

**Verdict: Stage 2 audit COMPLETE — implementation plan ready — NOT AUTHORIZED TO IMPLEMENT.**

---

## 2. Verified repository baselines and preservation

| Repo | Branch | HEAD | Tracked-modified | Untracked | Staged |
|---|---|---|---|---|---|
| SAT `C:\Users\Administrator\super-ai-trader` | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 5 (`lifecycle.py`, `step2_contract.py`, `store.py`, `tests/test_step2_preparation_contract.py`, + Stage 1 report) | 38 | 0 |
| MambaFX `C:\Users\Administrator\mambafx` | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 36 | 53 | 0 |

Both match the accepted Stage 1 baselines; HEAD/branch unchanged. No forbidden git
commands were run. No files were modified in Stage 2. The Stage 1 report
(`docs/STEP6_STAGE1_ARCHITECTURE_DEPENDENCY_READINESS_AUDIT.md`, SHA-256
`CA1C3BE89FC8DDE4B8E7F2C2F924237E9D6599192C0474E3D702E08BD571C201`) is present in both.

---

## 3. Complete existing browser ownership map

### 3.1 The only browser object (SAT `browser.py`)

- Module global: `_browser_singleton = DerivBrowser()`; `def get_browser() -> DerivBrowser`.
- `DerivBrowser` implementation (VERIFIED from source):
  - `start(url=None, headless=False)` → `_load_engine()`, `diagnose_profile()`,
    `cleanup_stale_profile_locks()`, `_launch_impl(target, headless, engine)`.
  - `close()` → tears down context/Playwright, sets state `_IDLE`.
  - `_call(fn, *args, timeout, _allow_closing, _submission_gate, **kwargs)` — **owner-thread
    dispatch**: re-entrancy refused on owner thread; enqueues a command; waits on an event;
    times out with `in_progress` semantics; refuses new work while `_CLOSING`.
  - `_call_with_submission_gate(fn, gate_lock, allowed, ...)` — the gate `(lock, allowed)`
    travels with the command and is **re-evaluated on the owner thread at dispatch**
    (`command.start()`), so disarm-vs-purchase races fail closed.
  - `_worker()` — owner thread loop draining `_cmd_q` (one command at a time).
  - `connected` property, `_state` (`_IDLE/_STARTING/_RUNNING/_CLOSING`).
  - `read_live_account_evidence(timeout=30.0)` — read-only DOM+API account evidence.
  - Other public read-only/observation methods (e.g. `current_url`, `fingerprint`,
    navigation, page-state reads); `execute_purchase` is **not** a method here — it lives
    in `execution.py` and reaches the page only through `browser._call*`.

### 3.2 Ownership entry points (who starts/owns the browser)

| Path | Starts browser? | Owns worker? | Notes |
|---|---|---|---|
| SAT `desktop.py` | **YES** (SAT desktop GUI) | SAT desktop process | Calls `AutoExecutionWorker(...)` and browser APIs; the SAT GUI app. |
| SAT `gui/services.py` | **YES** (SAT GUI services) | SAT GUI process | `_ensure_browser`/`browser.start()`/`close()`. |
| SAT `gui/app.py` | indirectly via `gui/services.py` | SAT GUI process | UI layer. |
| SAT `recovery.py` | recovery helpers reference browser | SAT GUI/desktop | Recovery uses `get_browser()` for re-open/observe. |
| SAT `server.py` | **NO** | **NO** | No `browser` import; ingestion/record only. |
| MambaFX `server.js` | **NO** | **NO** | Node app; no Playwright. |
| MambaFX `satSupervisor.mjs` | **NO** | **NO** | Spawns `python -m super_ai_trader.server` only. |

**Key finding (VERIFIED):** the unified server does not own a browser. A second browser
owner would be created only by a SAT desktop/GUI instance running the same profile — which
is exactly the competing-owner risk Stage 2 must prevent via a server-owned BrowserOwner.

### 3.3 Thread-affinity mechanism (existing — VERIFIED)

- One dedicated owner thread; all Playwright calls marshalled through `_call` → `_cmd_q`.
- Re-entrancy guard: calling `_call` from the owner thread raises `BrowserError`
  (prevents silent self-deadlock / `UNCERTAIN`).
- `_CLOSING` refuses new work (`_allow_closing` exception for shutdown path).
- `_submission_gate` re-checked on owner thread at `command.start()`.

---

## 4. Browser startup and shutdown path analysis

### 4.1 Startup (SAT `browser.py`)
1. `start()` acquires `_lock`; if already `_RUNNING`+`connected` → optional navigate.
2. If `_STARTING`/`_CLOSING` → returns False (duplicate/concurrent startup refused).
3. `diagnose_profile()` → checks profile lock holders (singletons).
4. If `stale_singletons`: `cleanup_stale_profile_locks()`; if any `blocked` → sets
   `_last_error`, state `_IDLE`, returns False (no lock files deleted).
5. `engine = _load_engine()` (from `DERIV_BROWSER`).
6. `_call(self._launch_impl, target, headless, engine, timeout=120)`.
7. On success: `_connected=True`, `_state=_RUNNING`; failure → `_IDLE`.

### 4.2 Shutdown
- `close()` (called by GUI/desktop shutdown, or `close_browser()` helper): sets `_CLOSING`
  (no new work accepted), drains/closes context, sets `_IDLE`, clears connection.
- The unified MambaFX shutdown path closes HTTP → scheduler → execution → SAT supervisor
  child kill; it does **not** touch a browser (no browser there).

### 4.3 Reconnect/recovery
- `start()` again after `_IDLE` (reconnect). Stale-lock diagnosis/cleanup guards reuse.
- **Gap:** there is no unified health monitor that *proactively* detects a crashed/
  disconnected page/session and flips state to a fail-closed `DEGRADED` with an event;
  detection is currently lazy (call-time `connected`/exception).

---

## 5. Browser-engine/profile compatibility investigation

### 5.1 Engine selection
- `.env` sets `DERIV_BROWSER=firefox` (VERIFIED: `DERIV_BROWSER=firefox`). `_load_engine()`
  reads this. Playwright launch uses the selected engine's persistent context.

### 5.2 Profile directory contents (READ-ONLY, names/timestamps only; no cookie values read)
Profile: `C:\Users\Administrator\super-ai-trader\.data\deriv-browser-profile`
- **Firefox primary** artifacts present: `compatibility.ini`, `prefs.js`, `cookies.sqlite`
  (Firefox schema), `parent.lock` semantics.
- **Chromium residual** artifacts also present: `Default/` (incl. `Default/Network/Cookies`),
  `Local State`.
- A prior read-only probe noted live `ory_session_*` cookies (expiry 2026-12-29) and
  `options_account_id` (len 11) in the Firefox-schema `cookies.sqlite` — session markers
  exist but are **not independently verifiable server-side** (Stage 1 finding).

### 5.3 Compatibility finding (PARTIALLY VERIFIED)
- The **active engine is Firefox** (per `.env`), and the Firefox profile appears to be the
  live one. The Chromium `Default/` subtree is **residual** from a different engine/config;
  it is **not** used by the Firefox launch and does not conflict while Firefox holds the
  profile lock.
- **Risk:** a path that picks Chromium (code default or misconfig) would open the same
  directory with Chromium and could corrupt/conflict with the Firefox profile. Therefore:
  - Stage 2 must **not** change the engine or migrate the profile.
  - Stage 2 must **preserve** the profile and always isolate any future test profile
    (e.g. `MAMBAFX_BROWSER_PROFILE_DIR` pointing elsewhere) — never run tests against the
    real profile.
  - Lock acquisition must be engine-aware (Firefox `parent.lock`; Chromium
    `SingletonLock`/`SingletonCookie`/`SingletonSocket`).
- **Concurrent profile access:** not possible against a held lock; `diagnose_profile` +
  `cleanup_stale_profile_locks` already model lock holders by PID/alive check and refuse
  when ownership is unknown. **Enforcement** is partly OS-level (browser lock files) plus
  in-process singleton; a server-owned BrowserOwner will add an **OS-level single-instance
  mutex** (named pipe/lock file with PID + ownership record) so a second owner cannot start.

### 5.4 Engine decision
- **Do not switch engine** in Stage 2. Keep `DERIV_BROWSER=firefox` as-is.
- Document that Chromium residual artifacts are inert while Firefox is launched; future
  cleanup is out of scope and requires explicit authorization.

### 5.5 Crash/disconnect/stale-session detection (existing capability)
- `connected`, `_page.is_closed` checks, `_call` exceptions, profile-lock diagnosis. These
  exist but are reactive. Stage 2 adds a **health monitor** (periodic `is_connected` +
  page liveness + optional `about:blank` ping on the owner thread) and a `SESSION_EXPIRED`
  detection when account evidence reports no active login.

---

## 6. BrowserOwner architecture proposal (Stage 2 design — no purchase capability)

### 6.1 Components (new modules, proposed)

A single server-owned component in the SAT Python package (imported by the SAT server), and
a thin MambaFX-side supervisor/bridge that **never** talks to Playwright directly.

#### A. `super_ai_trader/browser_owner.py` — the sole owner

- **Ownership identity:** `owner_id = random uuid`, `generation` (monotonic int), `pid`,
  `started_at`, `engine`, `profile_dir` (absolute, resolved once).
- **Single-instance (OS-level):** named inter-process mutex/lock (Windows:
  `ctypes` `CreateMutexW` with a deterministic name derived from the profile path +
  an owner-record file `browser_owner.lock` containing `{pid, owner_id, generation,
  started_at, engine}`). A second `start()` sees an existing live owner → refuses
  `OWNER_ALREADY_ACTIVE`. Stale record (PID dead / lock not held) → refused unless
  diagnostics prove it stale **and** policy allows takeover (default: refuse; operator
  recovery only).
- **Explicit lifecycle states:**
  `STOPPED → STARTING → RUNNING → DEGRADED → CLOSING → STOPPED`
  (plus `FAILED` terminal). All transitions are synchronous and audited.
- **Dedicated owner thread** (reuse `DerivBrowser` owner thread / `_call`); all browser
  access goes through the owner.
- **Observation request API (thread-safe, read-only only):**
  - `observe_health()` → `{state, connected, page_open, url_host, engine, generation,
    owner_id, observed_at}`.
  - `observe_account_display()` → read-only DOM/account display snapshot (no credentials).
  - `observe_account_evidence()` → wraps existing `read_live_account_evidence()` (read-only).
  - `observe_dtrader_config()` → read-only DTrader configuration observation.
  - `observe_session()` → `{session_present, login_present, login_id_masked}` (masked;
    no cookie/token values ever returned or logged).
  - `snapshot()` → strictly read-only evidence bundle for future verifier.
- **NO purchase method.** No `buy`, `purchase`, `propose`, `execute`, `click_buy`, `submit`;
  the owner module does not import `execution.execute_purchase`. Any attempt to call an
  unknown action → `CAPABILITY_NOT_SUPPORTED`.
- **Health monitor:** periodic check on the owner thread (e.g. every 2s):
  - page closed / context lost → state `DEGRADED`, event `browser_disconnected`.
  - process crash / `_call` `TargetClosed` → `DEGRADED`, event `browser_crashed`.
  - session/account change (evidence login id or currency differs from last) →
    `DEGRADED` + event `account_changed` / `currency_changed` (fail closed).
  - `SESSION_EXPIRED` when account evidence reports no active login.
- **Safe restart/recovery:** `restart()` only from `DEGRADED`/`STOPPED`; bounded
  (`start`→`stop`→`start`), never auto-retries UNCERTAIN; on failure → `FAILED` (fail closed).
- **Shutdown:** `stop(reason)` → `CLOSING` (no new observation accepted) → close context →
  `STOPPED`; releases the OS mutex and removes the owner record only if it still owns it.
- **Events:** an in-process event bus (listeners) for `started`, `stopped`, `crashed`,
  `disconnected`, `account_changed`, `currency_changed`, `session_expired`, `degraded`;
  **events carry no credentials**, only masked identifiers and timestamps.

#### B. MambaFX side — supervisor/bridge (no Playwright)

- `src/browser/browserOwnerClient.mjs` (proposed): talks to the SAT-owned BrowserOwner over
  the **existing loopback SAT HTTP channel** (or an internal-only loopback endpoint), with
  service authentication (see §11). It can only call the **read-only** observation endpoints.
- `src/browser/browserOwnerSupervisor.mjs` (proposed): ensures at most one owner on the
  unified startup path, observes health, surfaces status to MambaFX UI, and stops the owner
  on unified shutdown. **It never imports Playwright and never grants execution authority.**
- Frontend: read-only status display endpoints (health/state) only. No frontend input can
  start/stop/privilege the browser or grant execution.

### 6.2 Ownership invariants (design)

1. Exactly one `BrowserOwner` process/instance per profile, enforced by OS mutex + PID record.
2. MambaFX strategies cannot access Playwright (they cannot import `super_ai_trader.browser`
   or `browser_owner`; strategies run in Node, no Playwright).
3. Frontend cannot grant browser or execution authority (status-only endpoints).
4. SAT remains sole execution authority; BrowserOwner exposes no purchase capability.
5. All failures fail closed (fail-closed states + no operation while `CLOSING`/`FAILED`).

---

## 7. Observation / purchase capability separation

**Read-only observation (Stage 2 — IN SCOPE):**
- DOM inspection (read-only page state).
- Account display observation (DOM + read-only account evidence).
- Browser/session health (connected, page_open, url host, generation).
- DTrader configuration observation.
- Evidence collection for future independent verification (bundle/snapshot).

**Purchase/execution (OUT OF SCOPE for Stage 2):**
- Not part of BrowserOwner; **no purchase method or capability exposed**.
- No proposal or purchase automation.
- No execution authorization.
- The existing `execution.execute_purchase` remains a **separate** SAT capability, unchanged,
  still gated by `AuthorizationPolicy` + single-use capability + `_submission_gate`
  (which is re-checked on the owner thread). Stage 2 must not import it into BrowserOwner.

**Hard boundary:** BrowserOwner's public API returns only data; it never clicks, fills a
form, or submits. Any interface intended for observation must reject non-read actions.

---

## 8. Thread/process ownership and locking design

- **Owner thread:** keep the existing single owner-thread + `_cmd_q` model (proven). Health
  monitor runs on the owner thread via a timer command or a scheduled tick to avoid
  concurrent Playwright use.
- **Cross-process single-instance:** Windows named mutex `Global\MFX_BrowserOwner_<hash(profile)>`
  (or `Local\...` for current session) via `ctypes.windll.kernel32.CreateMutexW/OpenMutexW`
  (stdlib `ctypes`, no new dependency). Owner record JSON at
  `<profile_parent>/browser_owner.lock` (outside the profile dir; ACL-restricted) with
  `{pid, owner_id, generation, started_at, engine}`. Released on stop; stale detection by
  PID liveness + lock-not-held.
- **Profile lock (engine-aware):** Firefox `parent.lock` / Chromium singletons — reuse
  existing `diagnose_profile()` / `cleanup_stale_profile_locks()`; never delete live locks.
- **Service auth:** SAT loopback endpoint for observation must require the existing SAT
  token (`Authorization: Bearer` + `secrets.compare_digest`) and bind to loopback only;
  the MambaFX→SAT supervisor bridge uses the established shared token (no new auth scheme).
- **No competing desktop/GUI owner:** startup must refuse when the OS mutex is held by any
  other process (desktop/GUI or server). Desktop/GUI should be made to acquire the same
  mutex or be documented as incompatible while the unified server owns the browser. (Stage 2
  implementation must decide whether desktop/GUI remains; default: server-owned owner is
  exclusive, desktop/GUI launch fails closed with `OWNER_ALREADY_ACTIVE`.)

---

## 9. Failure and recovery matrix

| # | Scenario | Expected behavior | Mechanism |
|---|---|---|---|
| 1 | Duplicate BrowserOwner startup | Refuse: `OWNER_ALREADY_ACTIVE`; existing owner unaffected | OS mutex + PID record |
| 2 | Concurrent startup attempts | One wins; others refuse; no partial second launch | `_lock` + `_STARTING` + mutex |
| 3 | Browser process crash | State `DEGRADED`; event `browser_crashed`; no purchase capability | `_call` exception / TargetClosed; health monitor |
| 4 | Browser disconnect | `DEGRADED`; event `browser_disconnected`; observations return fail-closed | health monitor connected/page check |
| 5 | Browser page closure | `DEGRADED`; observation `page_open=false`; fail closed | `_page.is_closed` / context pages |
| 6 | Browser session expiry | `SESSION_EXPIRED`; evidence `UNVERIFIED`; readiness stays unavailable | account evidence no active login |
| 7 | Account switching | `account_changed`; last-observation invalidated; fail closed | compare login id between observations |
| 8 | Currency change | `currency_changed`; invalidate; fail closed | compare currency between observations |
| 9 | Browser profile lock | Refuse start (`blocked`); never delete locks | `diagnose_profile`/`cleanup_stale_profile_locks` |
| 10 | Server restart | `STOPPED` (no auto-ready); owner record stale detected; explicit start only | persisted state defaults fail-closed |
| 11 | Graceful shutdown | `CLOSING` → stop → mutex released → `STOPPED` | `stop()` |
| 12 | Forced shutdown (kill) | Next start sees stale record; requires explicit recovery; never auto-takeover | PID liveness + lock held check |
| 13 | Failed recovery | `FAILED`; no purchase capability; observations fail closed | restart bounded; no retry loop |
| 14 | Stale observation | Return `{stale:true, observed_at}`; verifier rejects | freshness timestamp |
| 15 | Observation during shutdown | `CLOSING` refuses new work | `_CLOSING` guard |
| 16 | Frontend requests privileged browser action | 403/`CAPABILITY_NOT_SUPPORTED`; no state change | status-only endpoints; no privileged route |
| 17 | Strategy attempts direct browser access | Impossible (no Playwright in Node; no module access); logged | architecture + import boundary |
| 18 | Purchase attempt via observation interface | Rejected (`CAPABILITY_NOT_SUPPORTED`) | observation API exposes no purchase |
| 19 | Reentrant owner-thread call | Refused (`BrowserError`) | existing re-entrancy guard |

All failures fail closed; none grants execution authority.

---

## 10. Dependency assessment

| Dependency | Current | Needed for Stage 2? | Recommendation |
|---|---|---|---|
| Playwright (py) 1.65.3 | installed | Yes (existing) | Use as-is; sufficient |
| Playwright browsers (chromium/firefox) | installed | Yes (firefox active) | Use as-is; no new install |
| `ctypes` (stdlib) | available | Yes — Windows named mutex | Use stdlib; **no new package** |
| `sqlite3` (stdlib) | available | Optional (state) | Use stdlib if needed |
| Node `node:crypto`, `node:net` | builtin | Yes — client/supervisor | Use builtin |
| Existing SAT HTTP token auth | present | Yes — observation endpoint | Reuse; no new scheme |
| Windows ACL (`icacls`) | present | Yes — owner record/secret dir | Reuse |
| pytest 8.4.2 | installed | Yes — tests | Use as-is |
| `node:test` | builtin | Yes — MFX tests | Use as-is |

**Finding (VERIFIED): the existing Playwright installation is sufficient.** No new package,
browser installation, OS permission or configuration change is **required** for Stage 2
if the design uses stdlib `ctypes` for the Windows mutex and the existing SAT token for
service auth. Any new dependency must be separately proposed and authorized. **Nothing was
installed or upgraded.**

---

## 11. Security and safety assessment

Preserved invariants (VERIFIED, must remain):
- SAT sole execution authority; BrowserOwner exposes **no purchase capability**.
- REAL disabled; production readiness UNAVAILABLE; no genuine DEMO execution.
- MambaFX legacy purchase paths retired (410); no second Deriv market-data connection;
  `src/market_data/**` untouched (read-only).
- No automatic retry of UNCERTAIN; no mock evidence presented as genuine.
- No weakening of authentication/CSRF/execution safety; SAT token auth (Bearer,
  `secrets.compare_digest`) + MambaFX Host/Origin fail-closed validation remain.

Stage 2 security design:
- BrowserOwner observation endpoints: loopback-only, SAT-token authenticated, read-only.
- No secrets/cookies/tokens returned by any observation API or written to logs (masked ids).
- Frontend cannot start/stop/privilege the browser or grant execution.
- Strategy code has no path to Playwright/owner (Node side; no module import).
- Profile must be preserved; tests use a separate temp profile dir (never the real profile).
- OS mutex prevents a competing owner; desktop/GUI launching the same profile fails closed.

Risks to manage:
- Engine mismatch (Chromium residual) — do not switch engine; document inert artifacts.
- Desktop/GUI coexistence — must be made exclusive or explicitly documented incompatible
  while the server owns the browser (Stage 2 implementation decision, default fail-closed).
- Health monitor cadence must not contend with owner-thread work; run on owner thread tick.

---

## 12. Exact files proposed for future implementation

**SAT (new):**
- `super_ai_trader/browser_owner.py` — BrowserOwner (states, mutex, record, observation API,
  health monitor, events; **no purchase capability**).
- `super_ai_trader/browser_owner_mutex.py` (or inside `browser_owner.py`) — Windows named
  mutex via stdlib `ctypes` + owner record.
- `super_ai_trader/server.py` — add **read-only** observation endpoints (token-auth,
  loopback): e.g. `GET /v1/browser/health`, `GET /v1/browser/observation`, `GET /v1/browser/snapshot`.
  Start the BrowserOwner on server startup (explicit, optional, disabled by default? —
  decision below); stop on server shutdown.

**SAT (modified, minimal):**
- `super_ai_trader/browser.py` — expose/retain owner-thread + health hooks; add read-only
  `observe_*` helpers if needed (no purchase change).
- `super_ai_trader/recovery.py` / `gui/services.py` / `desktop.py` — acquire the same OS
  mutex or fail closed when the server owns the browser (ownership exclusivity).

**MambaFX (new):**
- `src/browser/browserOwnerClient.mjs` — read-only client (SAT token; observation endpoints).
- `src/browser/browserOwnerSupervisor.mjs` — single unified owner supervision + status.

**MambaFX (modified, minimal):**
- `server.js` — wire supervisor on startup/shutdown; expose **status-only** endpoint for UI;
  no authority to start/privilege browser or execution.
- `src/integration/satSupervisor.mjs` — ensure SAT server (and thus BrowserOwner) ownership
  is exclusive; no second owner.

**Tests (new):** see §13.

**Not touched:** `src/market_data/**`, `execution.py` purchase path, `contracts/**`,
`authorization.py` semantics, `auto_execution.py`, legacy fences.

**Decision needed before implementation:** should the BrowserOwner auto-start with the SAT
server (default off, explicit enable) and should the SAT desktop/GUI be retired or made
mutex-exclusive? Recommended: BrowserOwner is started by the SAT server only when explicitly
enabled and the OS mutex is free; desktop/GUI must acquire the same mutex and fail closed.

---

## 13. Focused tests and regression tests

Focused (new):
- Single-owner enforcement; duplicate start refused (`OWNER_ALREADY_ACTIVE`).
- Concurrent start attempts (two threads/processes) — exactly one wins.
- Browser crash detected (`DEGRADED`, `browser_crashed`).
- Disconnect detected; page closure detected.
- Session expiry detected (`SESSION_EXPIRED`).
- Account change detected (`account_changed`); currency change (`currency_changed`).
- Profile lock refuses start; no lock files deleted.
- Server restart → `STOPPED` (no auto-ready); stale record detected.
- Graceful shutdown; forced shutdown → stale record requires explicit recovery.
- Failed recovery → `FAILED`; no purchase capability.
- Stale observation rejected by freshness; observation during shutdown refused.
- Frontend privileged request rejected (403/`CAPABILITY_NOT_SUPPORTED`).
- Strategy direct browser access impossible (import boundary test).
- Purchase attempt via observation interface rejected.
- Reentrant owner-thread call refused (existing guard).

Regression (must remain green):
- Existing browser/thread-ownership tests (`test_step1_browser_consolidation.py`,
  `test_verification_thread_ownership.py`, account-evidence tests).
- SAT server ingestion/record tests; auth token tests; legacy fence tests.
- MFX step4/step5 unified/lifecycle/legacy-isolation tests.
- Safety tests: no purchase capability on BrowserOwner; observation returns no secrets.

All Stage 2 tests must use an **isolated temporary profile** (never the real profile) and
must **not** connect to a live Deriv account or perform purchases.

---

## 14. Implementation sequence and dependencies

1. **Freeze invariants** (no purchase capability, no market-data change, REAL off).
2. **SAT: `browser_owner_mutex` + `browser_owner.py`** — states, OS mutex, owner record,
   read-only observation API, health monitor, events; **no purchase**.
3. **SAT: `server.py` read-only observation endpoints** (token-auth, loopback) and
   explicit owner start/stop; disable-by-default decision.
4. **SAT: ownership exclusivity** in `desktop.py`/`gui/services.py`/`recovery.py` (acquire
   same mutex or fail closed).
5. **MFX: `browserOwnerClient.mjs` + `browserOwnerSupervisor.mjs`** + `server.js` status-only
   wiring; no authority to privilege/execute.
6. **Focused tests** (§13), then targeted **regression + safety** suites, then
   **preservation verification** (git snapshots + SHA-256) → implementation report →
   independent acceptance audit → STOP.

Dependencies: Stage 2 depends only on existing dependencies (Playwright, stdlib, SAT token,
MambaFX auth). No Stage 3+ (identity evidence) work is started here.

---

## 15. Risks, limitations and unresolved decisions

- **D1 — Engine:** keep Firefox (`DERIV_BROWSER=firefox`); Chromium residual inert; do not
  migrate/switch. (Decision: keep; document.)
- **D2 — Desktop/GUI coexistence:** must be made mutex-exclusive or retired while server
  owns browser. Default: exclusive, desktop/GUI fails closed. (Needs explicit decision.)
- **D3 — Owner auto-start:** auto-start with SAT server vs explicit enable. Recommended:
  explicit enable, mutex-free check; default fail-closed. (Needs decision.)
- **D4 — Health monitor cadence/timeout:** 2s tick / short timeouts; must not block owner
  thread or contend with reads. (Tune in implementation.)
- **D5 — Observation endpoint auth:** reuse SAT token (loopback); confirm no CSRF exposure
  (read-only GET; no state change).
- **L1 — Limitation:** this audit did not run tests or a browser; findings are from source
  inspection and read-only profile metadata.
- **L2 — Limitation:** account-identity independence remains a Stage 3 concern; BrowserOwner
  only *observes* read-only evidence, it does not *verify* it.

---

## 16. Final recommendation

**Recommendation: ACCEPT Stage 2 initial read-only audit as complete; DO NOT implement until
explicit implementation authorization is granted.**

- Approve the BrowserOwner design (§6), observation/purchase separation (§7), locking model
  (§8), failure matrix (§9), and file list (§12), with decisions D1–D5 above.
- On authorization: implement strictly per §12–§14, with an isolated test profile and no
  purchase capability, then run focused + regression + safety tests, verify git preservation
  (before/after snapshots + SHA-256), produce the implementation report, and STOP for
  independent acceptance audit before Stage 3.

**FINAL STATUS: STEP 6 STAGE 2 — INITIAL READ-ONLY AUDIT COMPLETE — IMPLEMENTATION NOT YET AUTHORIZED.**
