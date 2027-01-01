# STEP 6 — STAGE 2
# BROWSEROWNER IMPLEMENTATION REPORT
## MAMBAFX + SUPER AI TRADER — BROWSER OWNERSHIP AND OBSERVATION ARCHITECTURE

**Stage:** STEP 6, Stage 2 — implementation, testing and preservation
**Date:** 2026-12-22
**Status:** IMPLEMENTATION COMPLETE — pending independent acceptance audit
**Authorization:** Stage 2 only. No Stage 3+ work performed.

**Approved decisions (as implemented):**
1. Firefox engine + existing Firefox profile retained (no engine switch, no migration).
2. Cross-process ownership via Windows named mutex (stdlib ctypes), fail-closed.
3. Desktop/GUI browser services mutually exclusive with the server owner (same mutex).
4. Browser startup requires explicit enablement (`MAMBAFX_BROWSER_OWNER_ENABLED=1`); never auto-launched.
5. Existing SAT bearer-token authentication for loopback-only, read-only observation endpoints.
6. Conservative, configurable health-monitoring cadence (`MAMBAFX_BROWSER_HEALTH_INTERVAL_SECONDS`, default 2.0s, clamped 0.5–30s).
7. Isolated temporary profiles for automated tests (`DERIV_BROWSER_PROFILE_DIR`).

---

## 1. Files created and modified

### SAT (`C:\Users\Administrator\super-ai-trader`)
| File | Change | Role |
|---|---|---|
| `super_ai_trader/browser_owner.py` | **NEW** | Sole server-owned BrowserOwner; lifecycle, OS mutex, read-only observation, health monitor, events. No purchase capability. |
| `super_ai_trader/server.py` | modified | Added loopback-only, bearer-auth, GET-only read-only observation endpoints; rejects POST/PUT/DELETE/PATCH; optional explicit BrowserOwner start/stop in `run_server`. |
| `super_ai_trader/browser.py` | modified (1 line) | `PROFILE_DIR` honours `DERIV_BROWSER_PROFILE_DIR` env (backward-compatible default `.data/deriv-browser-profile`) for test isolation. No behaviour change otherwise. |
| `super_ai_trader/desktop.py` | modified | Acquires cross-process mutex before starting the browser (fail closed `owner_already_active`); releases on close. |
| `super_ai_trader/gui/services.py` | modified | `DesktopServices.start()` acquires the same mutex (fail closed `ServiceStateError("browser_owner_already_active")`); `shutdown()` releases it. |

### MambaFX (`C:\Users\Administrator\mambafx`)
| File | Change | Role |
|---|---|---|
| `src/integration/browserOwnerClient.mjs` | **NEW** | Read-only observation client (loopback-only, SAT bearer token, GET only, strips sensitive keys, rejects capability claims). |
| `src/integration/browserOwnerSupervisor.mjs` | **NEW** | Status-only supervisor (GET status/observe; disabled by default via `MAMBAFX_BROWSER_STATUS_ENABLED=1`). Never owns/controls browser. |
| `server.js` | modified | Session-auth gate now includes `/api/browser/`; new status-only `GET /api/browser/status` and `/api/browser/health` returning read-only status with `execution_authorized:false`, `purchase_capability:false`. |

### Tests created
| Repo | File | Tests |
|---|---|---|
| SAT | `tests/test_step6_stage2_browser_owner.py` | 18 |
| SAT | `tests/test_step6_stage2_observation_endpoints.py` | 6 |
| SAT | `tests/test_step6_stage2_observation_http.py` | 6 (HTTP-level) |
| MambaFX | `tests/integration/step6Stage2BrowserOwnerClient.test.mjs` | 8 |

---

## 2. BrowserOwner architecture

`super_ai_trader/browser_owner.py` wraps the existing `DerivBrowser` (owner thread +
`_call` command queue + `_call_with_submission_gate`) — **reused, not replaced**.

- **States:** `STOPPED → STARTING → RUNNING → DEGRADED → CLOSING → STOPPED`; `FAILED` for
  unrecoverable init/ownership failure.
- **Explicit enablement:** `BrowserOwner(enabled=...)` defaults from
  `MAMBAFX_BROWSER_OWNER_ENABLED=1`. When disabled, `start()` returns
  `browser_owner_disabled` and never launches a browser.
- **Dedicated owner thread / serialization:** all browser work goes through the existing
  `DerivBrowser` owner thread and `_cmd_q` (unchanged).
- **Ownership identity:** `owner_id` (uuid), monotonic `generation`, `seq`.
- **Events:** in-memory (max 200) `state` and `degraded` events; `events()` returns them.
- **Health monitor:** dedicated daemon thread (`browser-owner-health`) on a conservative
  cadence; on `not connected` → `DEGRADED` + `degraded` event (fail closed). Runs only
  while `RUNNING`.
- **Masking:** `_mask_login()` (keeps first 2 + last 2, stars the middle) used in session /
  account observation; raw login id never returned by observation APIs.
- **No browser engine switch / no profile migration:** `engine` read from `DERIV_BROWSER`
  (Firefox retained); drives the existing profile directory.

---

## 3. Mutex implementation (cross-process ownership)

`CrossProcessOwnership` (stdlib `ctypes` only, no new dependency):
- Name: `MFX_BrowserOwner_<sha256(abs(profile_dir))[:24]>` — unique/stable per profile.
- **Atomic acquisition:** `kernel32.CreateMutexW(None, False, name)`; success requires
  `ctypes.get_last_error() != ERROR_ALREADY_EXISTS (183)`. If already held → returns
  `False` (fail closed) and the owner does **not** start a browser.
- **Owner record** (`<profile_parent>/mfx_browser_owner.lock`) with
  `{owner_id, generation, pid, started_at, engine}` — **never secrets**. A stale record
  does NOT authorise takeover: the OS mutex is the authority; while held, no second owner
  starts. Record removed on release only when `owner_id` matches ours.
- **Release:** `CloseHandle` on stop/FAILED; `acquired` flag reflects state.
- **Existing profile-lock protections preserved:** `diagnose_profile` /
  `cleanup_stale_profile_locks` unchanged; the mutex supplements (never weakens) them.
- **Desktop/GUI exclusivity:** `desktop._on_open` and `DesktopServices.start()` acquire
  the same mutex via `acquire_external_owner_guard()`; held while owning; released on close.
- **Non-Windows:** fails closed (`cross_process_mutex_unsupported_platform`).

---

## 4. Lifecycle and ownership behaviour

- `start()`: disabled→refuse; mutex held→`owner_already_active` (no launch); else
  `STARTING` → `browser.start()` → `RUNNING` (or `FAILED` on failure and ownership released).
- `stop(timeout)`: `CLOSING` → `browser.close()` → release mutex → `STOPPED` (or `FAILED` if close fails). Repeated `stop()` is safe.
- `restart()`: bounded; only from `DEGRADED/FAILED/STOPPED`; `stop()` then `start()`.
- `observe_health()` reports `connected`, `page_open`, `url_host`, `state`, `seq`, `generation`.
- `observe_account_display()` / `observe_session()` read masked account evidence.
- `observe_dtrader_config()` reads `read_trade_state` (no clicks/submits).
- `observe_snapshot()` read-only bundle with `read_only:true`, `purchase_capability:false`.
- `status()` includes `read_only:true`, `purchase_capability:false`.

---

## 5. Authentication and observation endpoints (SAT)

Added `_BROWSER_OBSERVATION_ROUTES` (GET only):
`/v1/browser/status`, `/v1/browser/health`, `/v1/browser/session`,
`/v1/browser/account-display`, `/v1/browser/dtrader-config`, `/v1/browser/snapshot`,
`/v1/browser/events`.

Enforcement in `do_GET`:
- `self.authorized()` (existing `secrets.compare_digest` bearer token) → 401 if missing.
- `_is_loopback_host(client_address)` → 403 if not loopback.
- Query string rejected (`400 unexpected_query`) → no command injection.
- Returns strictly read-only payload; `_browser_observation_payload` fails closed to
  `{"error": "browser_owner_unavailable"}` / `"browser_observation_failed"`.

Method restriction: `do_POST` → `405 method_not_allowed`; `do_PUT`/`do_DELETE`/`do_PATCH`
→ `405 method_not_allowed` for these paths. No purchase/proposal endpoint exists.
No arbitrary browser command can be sent: only the fixed read-only observation kinds are
mapped; unknown `/v1/browser/*` → 404.

`run_server` integration: BrowserOwner is started **only** when
`MAMBAFX_BROWSER_OWNER_ENABLED=1` and the bind host is loopback; stopped on shutdown.
Default: not started (no auto-launch).

---

## 6. MambaFX integration (read-only)

- `browserOwnerClient.mjs`: GET-only; `isLoopbackUrl()` rejects non-loopback targets;
  rejects unknown kinds; maps 401/403; rejects malformed responses and any response
  claiming `purchase_capability:true` / `execution_authorized:true`; strips sensitive keys.
- `browserOwnerSupervisor.mjs`: `status()`/`observe()` return status-only projections with
  `execution_authorized:false`; disabled unless `MAMBAFX_BROWSER_STATUS_ENABLED=1`
  (or `forceEnabled` for tests).
- `server.js`: `/api/browser/` added to the session-auth gate; status-only routes return
  `status_only:true`, `execution_authorized:false`, `purchase_capability:false`. No route
  grants browser or execution authority. MambaFX never imports Playwright.

---

## 7. Capability separation

- `browser_owner.py` contains **no** `execute_purchase` import, no `.execution` import, and
  exposes **no** methods named buy/purchase/propose/execute/submit (asserted by tests).
- Observation payloads carry `purchase_capability:false`; no execution-authorization field.
- SAT remains sole execution authority; `execution.py`, `auto_execution.py`,
  `authorization.py` were **not modified**.
- No legacy purchase path re-enabled; no second Deriv market-data connection; no
  `src/market_data/**` change.

---

## 8. Test commands and results

### SAT (from `C:\Users\Administrator\super-ai-trader`)
| Command | Result |
|---|---|
| `python -m pytest tests/test_step6_stage2_browser_owner.py tests/test_step6_stage2_observation_endpoints.py -q` | **24 passed** (exit 0) |
| `python -m pytest tests/test_step6_stage2_observation_http.py -q` | **6 passed** (exit 0) |
| `python -m pytest tests/test_server_cors.py tests/test_step1_browser_consolidation.py tests/test_verification_thread_ownership.py tests/test_account_evidence_api.py -q` | **58 passed** (exit 0) |
| Regression subset (browser/desktop/gui/lifecycle/authoriz/safety/execution/server/stage2/identity/contract/step5/recovery/monitor/settlement/feedback) | **1218 passed** (exit 0) |
| Full suite `python -m pytest tests -q -p no:cacheprovider` | **2150 passed in 201.26s** (exit 0) |

### MambaFX (from `C:\Users\Administrator\mambafx`)
| Command | Result |
|---|---|
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs` | **8 passed** |
| Regression `node --test` on step4/step5/legacy/supervisor/auth/unified/status/preparation/feedback/phase49 test files | **212 passed, 0 failed** |
| Broader `node --test` (all `tests/**/*.test.mjs`) | **2649 pass / 4 fail** — all 4 pre-existing and unrelated: `tests/analysis/tradeSignalTickSample.test.mjs` (3) and `tests/trading/riseFallDashboard.test.mjs` (1) — synthetic-sample/DOM data tests, not touched by this stage |

Pre-existing failures were confirmed as unrelated: they exercise analysis/sample-artifact
and dashboard DOM code; no Stage 2 file is imported by them.

---

## 9. Regression results

- SAT: full suite 2150/2150 green after changes; previously-accepted safety/auth/execution
  tests unchanged and passing.
- MambaFX: 212 relevant + 2649/2653 full; 4 failures pre-existing (documented above).
- No test was modified to obtain a passing result; no unrelated test changed.

---

## 10. Security verification

- SAT sole execution authority preserved (unchanged; not touched).
- Execution remains DISARMED; REAL disabled (unchanged; not touched).
- No genuine DEMO purchase / proposal performed (tests use FakeBrowser; no live Deriv).
- No production readiness capability created; readiness remains UNAVAILABLE (not touched).
- No mock evidence accepted as production evidence.
- No second Deriv market-data connection; `src/market_data/**` untouched (git diff empty).
- MambaFX does not own/control the browser (read-only client/supervisor; loopback-only).
- BrowserOwner exposes observation only; no purchase capability.
- No automatic browser startup (explicit `MAMBAFX_BROWSER_OWNER_ENABLED=1`).
- Legacy purchase paths not re-enabled; UNCERTAIN handling unchanged.
- Existing strategy stake ownership and contract families unchanged
  (`contracts/`, `authorization.py`, `auto_execution.py` not modified).
- Existing preparation/execution safety gates intact.

---

## 11. Git preservation

| Repo | Branch | HEAD | Tracked-modified (before → after) | Untracked (before → after) | Staged |
|---|---|---|---|---|---|
| SAT | `step3-sat-contract-compatibility` | `639da7ef…` (unchanged) | 4 → 8 | 38 → 42 | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b0…` (unchanged) | 36 → 36 | 53 → 56 | 0 |

- Backups + SHA-256 manifest saved outside both repos at
  `C:\Users\Administrator\_step6_stage2_backup\` (`sha256_before.txt`).
- No `git reset/clean/checkout/restore/stash`; no commit/stage/push/merge/rebase.
- Modified files (with before/after SHA-256 in backup manifest): SAT `browser.py`,
  `server.py`, `desktop.py`, `gui/services.py`; MFX `server.js`. New files as listed in §1.
- The new MambaFX files are untracked (not staged) and the SAT new files are untracked.
- Existing untracked/modified work from earlier stages preserved (counts only grow by the
  Stage 2 additions).

---

## 12. Known limitations and unresolved issues

- **Firefox retained; Chromium residual artifacts** in the profile are inert (not used).
  No migration performed.
- **Desktop/GUI exclusivity** is enforced by the shared mutex; a desktop/GUI browser will
  fail closed (`owner_already_active`) while the server owns the browser (intended).
- **Health monitor** is a conservative fixed-cadence liveness check; deeper session
  validity detection (login change/expiry) is planned for Stage 3 identity evidence.
- **Observation is not verification:** BrowserOwner only *observes* read-only evidence; it
  does not independently verify account identity (Stage 3) nor mint readiness (Stage 4).
- **No purchase capability anywhere in BrowserOwner** (by design).
- Tests use a `FakeBrowser` and isolated temp profile; no live browser/Deriv was launched.
- The 4 MambaFX failures are pre-existing and out of Stage 2 scope.

---

**Implementation complete. Pending separate, strictly read-only independent acceptance audit. No Stage 3 work started.**
