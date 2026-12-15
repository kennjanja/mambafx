# Phase 12 — MambaFX is instruction-only (Super AI Trader is the sole execution authority)

MambaFX now **generates finalized signals and submits them as instructions**;
it no longer places Deriv contracts itself. **Super AI Trader is the only
component that can execute a Deriv purchase** (and only after explicit
operator authorization on a DEMO account).

## Architecture

```
MambaFX prediction engine
  -> finalized MambaFX signal  (onSignalFired / engHandleSignal)
  -> MambaFX instruction adapter (src/integration/satInstructionClient.mjs)
  -> POST <SUPER_AI_TRADER_BASE_URL>/v1/sources/MAMBAFX/instructions
  -> Super AI Trader validation + storage + provenance
  -> contract registry -> execution adapter
  -> explicit operator authorization -> Deriv browser execution
  -> journal + reconciliation -> feedback back to MambaFX
```

## What changed in MambaFX (Phase 12)

1. **Centralized purchase gate** (`src/integration/purchaseGate.js` and the
   inline script installed in `index.html` before any other script). It wraps
   `window.WebSocket` and drops every Deriv purchase frame (`proposal` / `buy`)
   from *any* code path — grid, engine, digit, over-under, rise/fall, LDPE,
   manual, auto and UI widgets. Non-purchase traffic (ticks, ticks_history,
   subscribe, authorize, balance, ping, forget, active_symbols, contracts_for,
   proposal_open_contract, sell, …) passes through unchanged. When a purchase
   frame is dropped it logs/emits:
   **`EXECUTION DELEGATED TO SUPER AI TRADER`**. The gate fails closed for
   unclassified purchase-like frames.
2. **`buyRiseFall`** (`src/bazu/execution.js`) is disabled: it throws
   `E_MFX_EXECUTION_DELEGATED` and never opens a proposal or a buy. All Bazu
   purchase callers (`choke3m.js`) can no longer purchase.
3. **Instruction-only client** (`src/integration/satInstructionClient.mjs`):
   builds a validated instruction payload from a finalized signal, assigns a
   stable `instruction_id`, prevents duplicates with a persistent dedup store,
   handles HTTP 202/409/400/401/403/5xx, timeouts and network failures, and
   correlates lifecycle feedback. It has **no** Deriv fallback.

The prediction engine, signal generation, indicators, market subscriptions
and dashboards are unchanged.

## Configuration (MambaFX)

| Setting | Meaning |
|---|---|
| `SUPER_AI_TRADER_BASE_URL` | e.g. `http://127.0.0.1:8765` |
| `MAMBAFX_API_TOKEN` | dedicated token, sent as `Authorization: Bearer <token>` |
| `SUPER_AI_TRADER_TIMEOUT_MS` | request timeout (default 8000) |
| `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` | `1` enables submission; **default off** |

Submission is **opt-in**. Turning it on can never enable derivative execution
directly. Never commit tokens; keep them in local config/env. Generate with
e.g. `python -c "import secrets;print(secrets.token_urlsafe(48))"`. Rotate by
changing `MAMBAFX_API_TOKEN` in both Super AI Trader `.env` and MambaFX.

## Duplicate prevention

`stableInstructionId(signal)` is a deterministic hash of
`(source, symbol, direction, epoch)`. The id is written to a file-backed
`DedupStore` **before** the HTTP call, so repeated rendering, reconnection,
duplicate WebSocket messages, timeouts or a process restart never resubmit the
same finalized signal as a new instruction. A timeout keeps the id locked
(no new id is minted; no direct purchase).

## Feedback

Lifecycle states used (only ones Super AI Trader actually emits): `VALIDATED`,
`NOT_EXECUTED`, `REJECTED`, `EXECUTING`, `EXECUTED`, `UNCERTAIN`,
`CONTRACT_IDENTIFIED`, `CONTRACT_SETTLED`. `FeedbackCorrelator` correlates by
`instruction_id` and original signal id, ignores duplicate/stale/out-of-order
events, never treats `VALIDATED` as `EXECUTED`, never treats `UNCERTAIN` as
`NOT_EXECUTED`, and never triggers a purchase.

MambaFX's feedback receiver is optional: Super AI Trader POSTs to
`MAMBAFX_FEEDBACK_URL` if configured (see Super AI Trader docs).

## Why there is no direct Deriv fallback

If Super AI Trader is unavailable the signal is simply not executed. Falling
back to a direct Deriv purchase would bypass Super AI Trader's operator
authorization, DEMO-only gate, journal and reconciliation — so no such fallback
exists.

## Verify without trading

```bash
# Super AI Trader side (isolated tests; no network / no purchase)
pytest tests/test_phase12_mambafx_token.py
pytest tests/test_step9_source_roundtrip.py tests/test_source_ingestion.py

# MambaFX side (mocked fetch + fake WebSocket)
node --test tests/integration/satInstructionClient.test.mjs tests/integration/purchaseGate.test.mjs
node scripts/run-all-tests.mjs analysis
node scripts/run-all-tests.mjs ldpe
node scripts/run-all-tests.mjs integration
```

---

## Phase 12.1 — finalized-signal wiring (complete)

The bridge from finalized MambaFX signals to Super AI Trader is now wired:

* **Signal point:** `index.html` — right after `recordSignal(runDir, runPrices, epoch)`
  (the `runLen === RUN_LENGTH` finalized 5-tick-run detection), before the
  arming-gated `onSignalFired(...)`. One call per finalized signal, independent
  of whether auto/arm is on. It is NOT wired inside `engHandleSignal` (that is
  called from `onSignalFired` for the same event → would double-submit).
* **Bridge module:** `src/integration/satSignalBridge.js` (loaded by a
  `<script type="module">` in `index.html`). Reads `window.__MFX_SAT_CONFIG`
  (default **disabled**), calls `buildSignalPayload` → `POST
  /v1/sources/MAMBAFX/instructions` with `Authorization: Bearer <token>`,
  persistent `localStorage` dedup (`mfx_sat_dedup_v1`), feedback correlator
  (`applyFeedback`). No Deriv WebSocket / no buy.
* **Dedup:** deterministic `mfx-<sha256(SOURCE|symbol|direction|epoch)[:32]>`
  (collision-safe stable id) marked in localStorage **before** the HTTP call;
  repeated callbacks/rendering, timeouts, and restarts (same localStorage)
  never resubmit. Server also returns 409 for duplicates.
* **Payload (MambaFX native field names → Super AI Trader MAMBAFX adapter):**
  `signal_id` (→instruction_id), `run_id` (→prediction_id),
  `contract_family=UP_DOWN`, `contract_type=CALL|PUT` (→RISE_FALL),
  `direction=RISE|FALL`, `symbol`, `stake`, `currency`, `duration`,
  `duration_unit`, `account_mode=DEMO`, `created_at`, `expires_at`.
* **Feedback:** lifecycle states `VALIDATED, NOT_EXECUTED, REJECTED, EXECUTING,
  EXECUTED, UNCERTAIN, CONTRACT_IDENTIFIED, CONTRACT_SETTLED`; correlated to
  `instruction_id` + original `signal_id`; duplicates/out-of-order ignored;
  VALIDATED is never EXECUTED; UNCERTAIN is never NOT_EXECUTED; feedback cannot
  trigger a purchase.

### Configuration (never commit a real token)

MambaFX (browser/console before or after load, or inline `window.__MFX_SAT_CONFIG`):
```js
window.__MFX_SAT_CONFIG = {
  baseUrl: "http://127.0.0.1:8765",   // Super AI Trader
  token:   "<MAMBAFX_API_TOKEN>",     // dedicated; do NOT commit/log
  enabled: true,                      // opt-in; default false
  timeoutMs: 8000
};
```
Env-style equivalents (documented): `SUPER_AI_TRADER_BASE_URL`,
`MAMBAFX_API_TOKEN`, `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1`,
`MAMBAFX_FEEDBACK_URL` (optional). Submission is OFF unless explicitly enabled.

Super AI Trader `.env`:
```
MAMBAFX_API_TOKEN=<same dedicated token, >=32 chars>
MAMBAFX_INSTRUCTION_INGEST_ENABLED=1
```

PowerShell setup (placeholders only):
```powershell
# generate a token (do not reuse the global token)
$tok = python -c "import secrets; print(secrets.token_urlsafe(48))"
# Super AI Trader .env
Add-Content C:\Users\Administrator\super-ai-trader\.env "MAMBAFX_API_TOKEN=$tok"
Add-Content C:\Users\Administrator\super-ai-trader\.env "MAMBAFX_INSTRUCTION_INGEST_ENABLED=1"
# restart Supervisor AI Trader, then set the SAME value in MambaFX's __MFX_SAT_CONFIG.token
```

### Verify without trading
```bash
# MambaFX
node --test tests/integration/satSignalBridge.test.mjs tests/integration/satSignalBridge.e2e.test.mjs
node --test tests/integration/satInstructionClient.test.mjs tests/integration/purchaseGate.test.mjs
node scripts/run-all-tests.mjs analysis;  # ... bazu, ldpe, integration
# Super AI Trader
pytest tests/test_phase12_1_bridge_payload.py tests/test_phase12_mambafx_token.py
```

---

## Phase 13.1 — secure credential architecture (server-side proxy)

**The `MAMBAFX_API_TOKEN` never reaches browser JavaScript.** It is read only
by the MambaFX server-side proxy (`server.js` + `src/integration/satProxy.js`)
and by the Super AI Trader server (`.env`).

```
MambaFX browser (index.html, no token)
   |  finalized 5-tick signal  ->  POST /api/sat/instructions  (same-origin + X-MFX-CSRF)
   v
MambaFX local proxy  (server.js -> src/integration/satProxy.js)   [MAMBAFX_API_TOKEN]
   |  Authorization: Bearer <MAMBAFX_API_TOKEN>
   v
Super AI Trader  POST /v1/sources/MAMBAFX/instructions
```

### Proxy (MambaFX, `server.js`)
- `GET /api/sat/config` (same-origin only) → non-secret `{ enabled, proxyEndpoint, csrfToken }`.
- `POST /api/sat/instructions` (same-origin + `X-MFX-CSRF`, default OFF) →
  validates the signal payload (strict field whitelist, 16 KB limit) →
  forwards with the Bearer token server-side to the FIXED `SUPER_AI_TRADER_BASE_URL`
  (validated loopback host allowlist — no arbitrary URL / SSRF) → sanitized
  response (never echoes Authorization/credentials; never logs the token).
- Timeout (default 8 s), 5xx → 502, timeout → 504, 409 passthrough, disabled → 503.
- Preserves the stable `instruction_id`, idempotency (browser dedup + SAT 409).
- No Deriv WebSocket; no direct-purchase fallback.

### Super AI Trader config (`.env`)
```
MAMBAFX_API_TOKEN=<dedicated, >=32 chars; never commit>
MAMBAFX_INSTRUCTION_INGEST_ENABLED=1
```
Dedicated token is accepted ONLY on `/v1/sources/MAMBAFX/instructions`
(not admin/execution endpoints). Global `SUPER_AI_TRADER_TOKEN` is unchanged.

### MambaFX config (server-side env; TOML/`.env` is not required by the browser)
```
SUPER_AI_TRADER_BASE_URL=http://127.0.0.1:8765
MAMBAFX_API_TOKEN=<same dedicated token>
MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1
MAMBAFX_PROXY_HOST=127.0.0.1
MAMBAFX_PROXY_PORT=8787
SUPER_AI_TRADER_TIMEOUT_MS=8000
SUPER_AI_TRADER_ALLOWED_HOSTS=127.0.0.1,localhost,::1
```
The browser's `window.__MFX_SAT_CONFIG` contains **no token** — only optional
`proxyBase`, `enabled`, `timeoutMs`, `dedupKey`. The proxy decides whether
submission is enabled (`MAMBAFX_INSTRUCTION_SUBMIT_ENABLED`).

### PowerShell setup (placeholders only)
```powershell
$tok = python -c "import secrets; print(secrets.token_urlsafe(48))"
Add-Content C:\Users\Administrator\super-ai-trader\.env "MAMBAFX_API_TOKEN=$tok"
Add-Content C:\Users\Administrator\super-ai-trader\.env "MAMBAFX_INSTRUCTION_INGEST_ENABLED=1"
# MambaFX proxy env (process / launcher), NOT in the browser:
#   $env:SUPER_AI_TRADER_BASE_URL="http://127.0.0.1:8765"
#   $env:MAMBAFX_API_TOKEN=$tok
#   $env:MAMBAFX_INSTRUCTION_SUBMIT_ENABLED="1"
#   $env:MAMBAFX_PROXY_PORT="8787"
# restart Super AI Trader, then start MambaFX server.js (node server.js)
```

### Readiness check (read-only; never prints credentials)
```powershell
C:\Users\Administrator\super-ai-trader\.venv\Scripts\python.exe -m super_ai_trader.mambafx_integration_check
```
Statuses: `READY FOR NON-TRADING INTEGRATION TEST` / `CONFIGURATION INCOMPLETE` /
`SECURITY VALIDATION FAILED`. READY is NOT permission to trade.

### Safety
`EXECUTION_ENABLED = False`, `MAMBAFX_EXECUTION_ENABLED = False`, startup
DISARMED, purchase gate intact, `buyRiseFall` fails closed. No DEMO/REAL trades.

---

## Phase 13.2 — non-trading integration verification

**No trading was performed. This phase verifies instruction ingestion,
validation, persistence and feedback with synthetic signals only.**

### Required environment

Super AI Trader `.env`:
```
MAMBAFX_API_TOKEN=<dedicated, >=32 chars>
MAMBAFX_INSTRUCTION_INGEST_ENABLED=1
```
MambaFX server env (process; NOT the browser):
```
SUPER_AI_TRADER_BASE_URL=http://127.0.0.1:8765
MAMBAFX_API_TOKEN=<same dedicated token>
MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1
MAMBAFX_PROXY_HOST=127.0.0.1
MAMBAFX_PROXY_PORT=8787
SUPER_AI_TRADER_TIMEOUT_MS=8000
SUPER_AI_TRADER_ALLOWED_HOSTS=127.0.0.1,localhost,::1
```
(The MambaFX `server.js` port is `process.env.PORT` / `MAMBAFX_PROXY_PORT`, default 5000.)

### Configuration validation (read-only, never prints tokens)
```powershell
C:\Users\Administrator\super-ai-trader\.venv\Scripts\python.exe -m super_ai_trader.mambafx_config_validate
```
Prints per-setting CONFIGURED/MISSING, ENABLED/DISABLED, VALID/INVALID, and
endpoint availability; overall status: `READY FOR NON-TRADING INTEGRATION TEST`
/ `CONFIGURED — SERVICES NOT RUNNING` / `CONFIGURATION INCOMPLETE` /
`SECURITY VALIDATION FAILED`. READY is NOT permission to trade.

### Start / restart
```powershell
# 1) Super AI Trader (loads .env)
cd C:\Users\Administrator\super-ai-trader; .venv\Scripts\python.exe -m super_ai_trader
# 2) MambaFX server-side proxy (env as above)
cd C:\Users\Administrator\mambafx; node server.js
```
Restart = stop and start the process; `.env`/env are re-read.

### Synthetic non-trading end-to-end test (configured live proxy)
```powershell
cd C:\Users\Administrator\mambafx
node scripts\synthetic-signal.mjs --proxy http://127.0.0.1:8787
```
Refuses (exit 3) if the proxy reports submission disabled. Sends ONE
schema-valid synthetic instruction (`mfx-phase132-synthetic-<epoch>`) through
`POST /api/sat/instructions`; expects **HTTP 202** with
`execution_status: NOT_EXECUTED`, `source_id: MAMBAFX`, a preserved
`instruction_id`/`prediction_id`. Expected failure codes: 400 (invalid),
401/403 (auth/CSRF), 409 (duplicate), 503 (disabled), 502/504 (SAT unreachable/timeout).

### Inspecting state (no credential in browser)
- SAT: `GET /v1/executions?instruction_id=<id>` (global token) → `item`,
  `contract`, `settlement`, `source_id`.
- Feedback correlation (browser): `window.__mfxSatBridge.applyFeedback(event)`
  / `feedbackState(instructionId)`; lifecycle states VALIDATED, NOT_EXECUTED,
  REJECTED, EXECUTING, EXECUTED, UNCERTAIN, CONTRACT_IDENTIFIED, CONTRACT_SETTLED.
  VALIDATED is never EXECUTED; UNCERTAIN is never NOT_EXECUTED.

### Confirm execution remains disabled
`EXECUTION_ENABLED = False`, `MAMBAFX_EXECUTION_ENABLED = False`, startup
DISARMED; ingestion creates no purchase authorization.

### Automated non-trading tests (isolated temp DB + temp tokens)
```powershell
# MambaFX: real server.js proxy -> real SAT server, synthetic signals
cd C:\Users\Administrator\mambafx; node --test tests/integration/satLiveServer.integration.test.mjs
node scripts\run-all-tests.mjs integration
# Super AI Trader
cd C:\Users\Administrator\super-ai-trader; .venv\Scripts\python.exe -m pytest tests\test_phase132_config_validate.py
```

### Troubleshooting
- `CONFIGURATION INCOMPLETE`: set the two SAT `.env` vars + MambaFX proxy env.
- `UNREACHABLE` SAT: start the SAT server; check host/port.
- `proxy_config_endpoint UNREACHABLE`: start `node server.js`; check port.
- `AUTH_FAILED`: the MambaFX proxy token differs from SAT `MAMBAFX_API_TOKEN`.
- `DISABLED`: `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1` (proxy) / `MAMBAFX_INSTRUCTION_INGEST_ENABLED=1` (SAT).
