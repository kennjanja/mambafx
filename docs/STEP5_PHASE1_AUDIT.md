# STEP 5 — PHASE 1: READ-ONLY AUDIT (End-to-End DEMO Testing readiness)

Strictly read-only. No source, config, DB, test or Git state modified.

## 1. Executive assessment

The unified MambaFX shell + SAT execution authority from STEP 4 is intact and
matches the accepted baseline. All safety invariants hold (execution DISARMED,
`EXECUTION_ENABLED=False`, `MAMBAFX_EXECUTION_ENABLED=False`, REAL unavailable,
no legacy purchase authority). Cross-repository instruction/feedback paths are
covered by strong **offline/simulated** integration tests.

A **genuine live DEMO purchase** is **not reachable** from the unified app today:

1. **No production readiness verifier.** `server.js` runs in `mode: 'production'`;
   `resolveProductionReadinessVerifier()` returns **UNAVAILABLE** (no genuine
   DTrader verifier is wired). Therefore PREPARE can never reach READY in the
   real shell -> SAT submission is never triggered. (Explicit known blocker.)
2. **Only HIGH_LOW/HIGH_LOW_TICKS is `VERIFIED`** in the SAT capability registry
   (the sole browser-verified, auto-executable path). UP_DOWN/RISE_FALL and
   DIGITS/DIGIT_MATCH are `IMPLEMENTED_MOCKS_ONLY` -> never auto-executable.
3. **The execution driver has no host in the unified app.** The SAT HTTP server
   only ingests/validates instructions (`/v1/instructions`,`/executions`,`/health`)
   and never purchases. The DEMO purchase path lives in the SAT desktop GUI
   (`OperatorExecutionController` / auto-execution worker), which is not started
   by MambaFX. Auto-execution is OFF and its status file is stale.
4. **Authoritative DEMO identity mechanism exists in code but requires a live
   browser session.** `execution._live_account_mode_evidence` reads the DTrader
   DOM **and** the authenticated Deriv `authorize`/`account_list` record and
   requires DEMO+DEMO+same login id (fail-closed). It only runs on a live
   Playwright browser thread; no offline evidence source exists.

Conclusion for STEP 5: **simulated/offline end-to-end coverage is achievable now;
genuine DEMO purchase remains BLOCKED pending (a) a genuine readiness verifier,
(b) a hosted, operator-approved execution driver in the unified app, and
(c) a live authenticated DEMO session — none introduced by STEP 4 and STEP 5
does not authorize fabricating them.**

## 2. Repository state (matches accepted STEP 4 baseline)

| Repo | Branch | HEAD | Modified | Untracked |
|---|---|---|---|---|
| mambafx | `step2-mambafx-orchestrator-integration` | `50a700b0…` | 36 | 35 |
| sat | `step3-sat-contract-compatibility` | `639da7ef…` | 2 | 9 (dirs) |

- Runtime: Node v24.11.1; `.venv` Python 3.11.9. Playwright is installed in the
  SAT venv (pre-existing), NOT used by STEP 4/5.
- Backups: MambaFX `.local/step4-backup/` + verified SHA-256 manifest (gitignored).

## 3. Verified architecture

- Unified shell: `server.js` (loopback, session+CSRF), `satSupervisor.mjs`
  (single-instance, fail-closed, opt-in `SUPER_AI_TRADER_SUPERVISE=1`),
  `/api/unified/status`, `/api/unified/lifecycle`.
- Preparation: `src/preparation/**` + `/api/preparation/*`; orchestrator
  `src/integration/preparationOrchestrator.mjs` (mode option; `production`
  uses `resolveProductionReadinessVerifier()` -> UNAVAILABLE).
- SAT server `super_ai_trader/server.py`: `GET /health`, `POST /v1/instructions`,
  `POST /v1/executions` (ingest/validate only; `execution_status: NOT_EXECUTED`),
  `POST /api/active_selection`; constant-time bearer auth.
- SAT execution authority: `auto_execution.AutoExecutionWorker` (polling
  worker), `operator_execution.OperatorExecutionController` (prepare -> operator
  approval -> execute), `execution.ExecutionEngine` (Playwright).
- Feedback: SAT `feedback.py` signed (HMAC) -> MambaFX `feedbackReceiver.mjs`
  (HMAC + replay/nonce protection).
- Legacy fences intact (`/ws/*`,`/api/legacy/*` -> 410; worker wsOtp retired;
  client purchase gate wraps `window.WebSocket`).

## 4. Execution capability inventory (classification)

| Capability | Class | Evidence |
|---|---|---|
| Unified shell startup/shutdown | VERIFIED | server.js + step4 tests |
| SAT supervisor (single, fail-closed) | VERIFIED | satSupervisor.mjs |
| Auth / CSRF / session | VERIFIED | tests/auth |
| PREPARE (mock verifier, non-production) | VERIFIED | phase49 preparation tests |
| PREPARE->READY in production shell | **UNAVAILABLE** | `resolveProductionReadinessVerifier()` -> UNAVAILABLE |
| Prediction->instruction->SAT ingest (cross-repo) | VERIFIED (simulated) | cross-system e2e tests (spawn real SAT server; no purchase) |
| SAT proposal/purchase binding, monitoring, settlement, recovery, feedback (simulated) | VERIFIED (simulated) | SAT full suite 2032 pass |
| Authoritative DEMO identity (`is_virtual`, login, currency) | **PARTIALLY VERIFIED** | code in `account_evidence.py` + `execution._live_account_mode_evidence`; requires live browser; no offline source |
| HIGH_LOW/HIGH_LOW_TICKS genuine DEMO execution | **BLOCKED** | only VERIFIED adapter, but no hosted driver + no live session + no READY |
| UP_DOWN/RISE_FALL genuine execution | **BLOCKED (by design)** | `IMPLEMENTED_MOCKS_ONLY` |
| DIGITS/DIGIT_MATCH genuine execution | **BLOCKED (by design)** | `IMPLEMENTED_MOCKS_ONLY` |
| Unified-app-triggered operator approval | **UNAVAILABLE** | operator controller lives in SAT desktop GUI only |

## 5. DEMO account identity verification findings

- `account_evidence.py::account_mode_evidence(url, text, api_account, active_login_id)`:
  authoritative DOM+API path; `REAL` wins; DEMO only when DOM=DEMO AND API=DEMO AND
  same login id; currency exposed (`api_account_currency`). Fail-closed.
- Freshness/switch detection: evidence computed per-page-read on the browser
  thread; active login id compared to the API record; mismatch -> CONTRADICTORY.
- **Limitation:** exercised only inside the live Playwright browser thread. No
  server-side, non-browser evidence source and no persisted "test-session
  authorization" with expiry/revocation.
- Market-data connectivity (`src/market_data/**`, Deriv WS) is read-only and is
  NOT an authenticated trading-account identity source.

## 6. Existing test coverage

- MambaFX: preparation, execution, auth, integration, trading, strategies, and
  cross-system e2e (`step2CrossSystem.e2e`, `stage2fCrossSystemFamilies.e2e`,
  `satLiveServer.integration`, `step2LiveServerFeedback.integration`) — drive the
  **real SAT server** up to ingestion/feedback (no purchase). STEP 4 suites 17.
- SAT: 2032 tests incl. step2/3/4, proposal binding, monitoring, settlement,
  uncertainty, recovery, reconciliation, feedback replay/HMAC, demo readiness,
  M6 demo acceptance — all **simulated/offline** (no live Playwright).

## 7. Missing capabilities (for genuine DEMO)

1. Genuine readiness verifier (blocks READY in production).
2. Hosted, operator-approved execution driver reachable from the unified app.
3. Live authenticated Deriv DEMO session + persisted test-session authorization
   (expiry/revocation) and server-side DEMO evidence.
4. End-to-end DEMO purchase coverage for DIGITS and UP_DOWN (blocked by design).

## 8. Safety risks and blockers

- No fake verifier / mock-to-production promotion may be introduced.
- `account_mode` in `/health` comes from a status file treated as `DEMO` by
  default when absent/stale — health is **not** purchase readiness.
- UNCERTAIN remains non-retryable (auto_execution single-use capability +
  retry-after).
- Any genuine DEMO test requires explicit approval of stake/parameters.

## 9. Files / components implicated (for Phase 2/3 planning)

- MambaFX: `server.js`, `src/integration/preparationOrchestrator.mjs`,
  `src/preparation/readiness/productionReadinessGuard.mjs`,
  `src/integration/satProxy.js`, `src/integration/feedbackReceiver.mjs`,
  `tests/integration/*e2e*`, `tests/integration/step4*`.
- SAT: `contracts/registry.py`, `contracts/adapters.py`, `auto_execution.py`,
  `operator_execution.py`, `execution.py`, `account_evidence.py`,
  `demo_validation.py`, `server.py`, `feedback.py`, `tests/*`.

## 10. Phase 1 conclusion

- Unified architecture and STEP 4 safety invariants: **VERIFIED**.
- Offline/simulated end-to-end lifecycle coverage: **available and strong**.
- Genuine DEMO purchase end-to-end: **BLOCKED** by three independent gaps (no
  production readiness verifier -> no READY; no hosted operator-execution driver
  in the unified app; no live authenticated DEMO session / server-side DEMO
  evidence). Two of three contract families are non-executable by design
  (mock-only), so genuine DEMO can at most cover HIGH_LOW/HIGH_LOW_TICKS.

**PHASE 1 GATE: PASSED (read-only audit complete). Proceed to Phase 2 planning.**
