# STEP 4 — One Unified MambaFX Application

Status: **COMPLETE AND ACCEPTED** (see Phase 4 final audit).
Roadmap boundary: STEP 4 only. STEP 5 (DEMO end-to-end) and STEP 6 (autonomous/REAL)
remain **NOT AUTHORIZED**. No Playwright install, no Deriv authentication, no DTrader,
no live proposal, no purchase, no autonomous execution.

## 1. Architecture (one unified application)

```
User
 │  single browser UI (index.html + existing modules)
 ▼
MambaFX unified shell  (server.js, loopback-only, session + CSRF)
 ├─ Auth / session (src/auth/**)
 ├─ Preparation (src/preparation/**, /api/preparation/*)
 ├─ Orchestrator (src/integration/preparationOrchestrator.mjs)
 ├─ SAT proxy   (src/integration/satProxy.js, /api/sat/*)
 ├─ Feedback receiver (HMAC, /api/sat/feedback)
 ├─ Unified status + lifecycle (GET /api/unified/status, GET /api/unified/lifecycle)
 ├─ Legacy purchase fence (/ws/*, /api/legacy/* -> 410 delegate to SAT)
 ├─ Market-data (read-only, src/market_data/**)
 └─ SAT supervisor (src/integration/satSupervisor.mjs, one child, loopback)
        │  spawns exactly one
        ▼
 Super AI Trader  (python -m super_ai_trader.server, 127.0.0.1:5099)
   sole execution authority (DISARMED; EXECUTION_ENABLED=False;
   MAMBAFX_EXECUTION_ENABLED=False; REAL not ready)
```

- **MambaFX** owns market data, strategies, prediction, analysis and the UI.
- **SAT** is the internal, sole execution authority (preparation boundary,
  proposal/purchase binding, contract identity, monitoring, settlement,
  recovery, lifecycle feedback).
- The user never operates two applications and never copies predictions by hand:
  `strategy layer → PREPARE → READY → SAT submission → SAT execution authority`.

## 2. Process ownership and startup/shutdown

- One process owns the shell: `server.js` (Node, loopback-only).
- SAT is supervised by `src/integration/satSupervisor.mjs`:
  - opt-in (`SUPER_AI_TRADER_SUPERVISE=1`), disabled by default;
  - single instance — duplicate `start()` returns the same handle, never spawns a
    second authority;
  - fail-closed — spawn/exit/health failure → `UNAVAILABLE`, never a fake READY;
  - `execution_authorized=false`, `purchase_capability=false` always;
  - bounded graceful stop (SIGTERM then SIGKILL deadline).
- Startup order: config → instance lock → data dir/ACL → auth DB → preparation DB
  (+ orphan recovery) → execution bootstrap (DISARMED) → SAT supervisor →
  HTTP listen (loopback only). Listener opens only after required init succeeds.
- Shutdown (`__mfxShutdown`, idempotent, bounded): flags → HTTP close →
  SAT supervisor stop → preparation close → execution shutdown → auth close →
  instance-lock release. Starting never arms execution.

## 3. Unified UI

`index.html` retains all existing strategy/dashboard functionality and adds a
read-only unified block:

- `#unifiedStatusBar` — SAT service state/health, execution `DISARMED`,
  legacy purchase paths `retired → SAT`, preparation initialized, tracked
  lifecycle count, signed-feedback stats, execution authority.
- `#unifiedLifecyclePanel` — per-prediction lifecycle:
  strategy · prediction · preparation status · SAT segment/result · signed
  feedback lifecycle state (contract identity / monitoring / settlement) · error.

Both poll the authenticated read-only endpoints:
`GET /api/unified/status`, `GET /api/unified/lifecycle`.

## 4. Legacy purchase-path isolation

| Legacy path | Original capability | Final state | Evidence |
|---|---|---|---|
| `index.html` gridWs (rfaExecuteTrade etc.) | proposal/buy on Deriv WS | blocked | client purchase gate wraps `window.WebSocket`; `window.__mfxPurchaseGate` |
| `src/ldpe/exec.js` / `bridge.js` | proposal/buy via gridWs | blocked | same gated socket (purchaseGate tests) |
| `src/super-mathes/derivExecution.js` / `execution.js` | proposal/buy via `createDerivRequest` | blocked | sends through gated `gridWs` |
| `src/trading/candleTradeBroker.js` / engine / panel | propose/buy | blocked | gated socket |
| `src/bazu/choke3m.js` (buy) | buy | blocked | gated socket |
| `src/ui/widgets/mfxBot.js`, `dabBot.js` | proposal/buy | blocked | gated socket |
| `src/trading/dashboardAuto.js` | buy | blocked | gated socket |
| `satProxy.js` legacy `/api/sat/instructions` | forward legacy signal | disabled by default | 410 `legacy_bridge_disabled` |
| Cloudflare worker `/ws/otp` (`src/index.js`) | obtain trade OTP | retired | 410 `legacy_execution_retired`, no Deriv call |
| `server.js` `/ws/otp`,`/ws/buy`,`/ws/proposal`,`/api/legacy/*` | routes | fenced | 410 delegate to SAT (server-side) |

All strategies still compute and still generate predictions; predictions flow
through the orchestrator to SAT. The read-only market-data service
(`src/market_data/**`) is untouched and remains strictly read-only.

## 5. Contract compatibility preserved (STEP 3)

- UP_DOWN / RISE_FALL (RISE/FALL)
- DIGITS / DIGIT_MATCH (`parameters.target_digit` 0–9, 1 tick)
- HIGH_LOW / HIGH_LOW_TICKS (HIGH/LOW, `selected_tick` 1–5, 5 ticks)
- Canonical instruction + configuration fingerprint behaviour unchanged.

## 6. Safety

- Execution DISARMED; `EXECUTION_ENABLED=False`; `MAMBAFX_EXECUTION_ENABLED=False`.
- No new execution authority; no global stake caps / daily loss limits; strategy
  owns stake; UNCERTAIN never auto-retried.
- No Playwright/browser/Deriv activity in STEP 4.
- Production DTrader verifier + authoritative browser-account binding remain an
  explicit later-roadmap blocker (REAL readiness unavailable).

## 7. Tests (exact)

- MambaFX new STEP 4 suites:
  - `tests/integration/step4UnifiedApplication.test.mjs` — 6 passed
  - `tests/integration/step4UnifiedLifecycle.test.mjs` — 11 passed
- MambaFX regression:
  - `tests/preparation`, `tests/execution`, `tests/auth` — 511 passed
  - `tests/integration`, `tests/trading` — 386 passed, 1 pre-existing unrelated
    failure (`riseFallDashboard.test.mjs`, reproduces on unmodified index.html)
  - `tests/analysis` 337/339, `tests/bazu` 231/232 — 3 pre-existing unrelated
    failures (missing/mismatched committed sample artifacts in `reports/`)
  - `tests/ldpe` 150, `tests/super-mathes` 73, `tests/refactor` 62,
    `tests/modules` 5, `tests/consec` 3, `tests/phase8` 4, `tests/phase9` 69,
    `tests/phase11` 651, `tests/phase12` 133, `tests/backend` 21 — all passed
- SAT full suite: `pytest` — **2032 passed, 40 subtests passed**.

## 8. Git preservation

- MambaFX: branch `step2-mambafx-orchestrator-integration`, HEAD `50a700b0…`
  unchanged; 36 modified (unchanged count), 34 untracked (baseline 33 + new
  `step4UnifiedLifecycle.test.mjs`).
- SAT: branch `step3-sat-contract-compatibility`, HEAD `639da7ef…` unchanged;
  working tree identical to baseline.
- No reset/clean/checkout/restore/stash/stage/commit/push/merge/rebase.
- Pre-edit backups + SHA-256 manifest under MambaFX `.local/step4-backup/`
  (gitignored), verified.
