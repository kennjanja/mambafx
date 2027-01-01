# System Architecture — Market State Discovery Laboratory

## Overview

Mamba FX / MSD Laboratory is a **zero-build-step, single-file web application** for live Deriv market tick analysis, signal generation, and scientific discovery of statistically significant market states.

The entire front-end is contained in one file (`index.html`, ~36K lines). There is no bundler, no transpiler, no framework. The application is designed to be hosted on GitHub Pages and runs entirely in the browser.

**MambaFX is the user-facing application** — it owns market data, strategies,
prediction, analysis and the UI. It retains its existing Deriv OAuth/API and
market-data infrastructure. **It does not execute contracts itself:** trading
signals are submitted as *instructions* to Super AI Trader (SAT), the **sole
execution and purchase authority**. See "Phase 12 — Instruction-only execution
and the purchase gate" below.

```
┌─────────────────────────────────────────────────────────────────────┐
│                        USER BROWSER                                  │
│                                                                      │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │                     index.html                                │   │
│  │   ┌────────────────┐  ┌──────────────────┐  ┌────────────┐  │   │
│  │   │  Inline CSS    │  │  Inline JS ~32K  │  │  HTML DOM  │  │   │
│  │   │  (~500 lines)  │  │  lines of app    │  │  (~4K ln)  │  │   │
│  │   └────────────────┘  └──────────────────┘  └────────────┘  │   │
│  │                              │                                │   │
│  │   <script type="module" src="mtf/src/index.js">              │   │
│  │         ↓                                                     │   │
│  │   ┌─────────────────────────────────────────┐                │   │
│  │   │     mtf/src/ ES Module Tree             │                │   │
│  │   │  (MTF Structure + Njanja Analysis)      │                │   │
│  │   └─────────────────────────────────────────┘                │   │
│  │                                                               │   │
│  │   ┌──────────────┐  ┌────────────────┐  ┌────────────────┐  │   │
│  │   │  IndexedDB   │  │  localStorage  │  │  sessionStorage│  │   │
│  │   │  (3 DBs)     │  │  (drawings,    │  │  (bot drag     │  │   │
│  │   │              │  │   preferences) │  │   positions)   │  │   │
│  │   └──────────────┘  └────────────────┘  └────────────────┘  │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                  │                              │                     │
│          WebSocket (wss://)            HTTPS API calls               │
└──────────────────│──────────────────────────────│────────────────────┘
                   │                              │
    ┌──────────────▼────────────┐    ┌────────────▼───────────────────┐
    │   Deriv Public WebSocket  │    │  Cloudflare Worker Backend     │
    │   wss://ws.binaryws.com   │    │  mambafx-backend               │
    │   (tick feed, account     │    │  (workers.dev host: verify in  │
    │    data; NOT purchase)    │    │  Cloudflare dashboard)         │
    │                           │    │  /auth/start  (OAuth PKCE)     │
    │                           │    │  /me/session  (session check)  │
    └───────────────────────────┘    │  /me/accounts (account list)   │
                                     │  /ws/otp      (RETIRED -> 410) │
                                     │  /logout      (session clear)  │
                                     │  KV: SESSION namespace          │
                                     └────────────────────────────────┘

    ┌────────────────────────────────────────────────────────────────┐
    │   Replit / Local: node server.js                               │
    │   Port 5000 — static file server + Phase 8 API                │
    │   GET  /api/phase8/seal   → phase8-engine.js getSeal()        │
    │   POST /api/phase8/run    → phase8-engine.js runCampaign()    │
    └────────────────────────────────────────────────────────────────┘
```

## Front-End Architecture (index.html)

### Page System

The application uses a single-page show/hide pattern. All ~30 pages exist simultaneously in the DOM; `showPage(which)` toggles `display:block/none` and calls each page's init hook if needed.

Pages are organized in navigation rows:
- **Row 1**: Live Tick Feed, Candle Charts, 5-Tick Engine, Trading Grid, Analysis Tool, ML Features
- **Row 2**: Ups/Downs Bot, Digit Tracker, Digits Bot, API Diagnostics
- **Row 3**: MTF Structure, Njanja Analysis, Rise/Fall Autobot, ADX Bot, Aggression Bot, Mamba FX Bot
- **Row 4 (MSD Lab)**: Positive Event Browser, Snapshot Inspector, Feature Distribution, Correlation Matrix, Search/Filter, Experiment Runner, Knowledge Base, Research Validation Suite, Workbench, Phase 8 Campaign

### Inline JavaScript Architecture

The inline JS in `index.html` is organized into major functional sections:

1. **Developer AI Mode** (~lines 3388–4360): Real-time debug state broadcaster
2. **MSD Core** (~lines 4360–12460): All MSD functions, constants, IndexedDB operations
3. **Live Tracker** (~lines 12461–14000): WebSocket tick processing, run detection
4. **Trading Grid** (~lines 14000–18000): Authenticated trading interface
5. **Bot Engines** (~lines 18000–25000): Prediction Bot, Only Ups/Downs Bot, ADX Bot, Aggression Bot, RFA Bot, Mamba FX Bot, DAB Bot
6. **Page routing + session** (~lines 25680–26000): showPage(), session checks, OAuth flow
7. **Indicator Charts** (~lines 26000–28000): Real-time MACD, BB, CCI, CHOP rendering
8. **MTF/Njanja hooks** (~lines 28000–30000): Grid session check
9. **MSD Lab UI** (~lines 30000–33200): Explorer, Snapshot Inspector, Distribution, Correlation, Search, Experiment Runner, Knowledge Base, Validation Suite, Workbench, Phase 8 Campaign UI

### MTF Module System (mtf/src/)

The MTF Structure and Njanja Analysis pages load `mtf/src/index.js` as a native ES module. This module tree is fully independent from the inline JS in `index.html` — it communicates only via `window.mtfPageInit()` and `window.__mtfDebug`.

**Boot sequence** (mtf/src/index.js):
1. Construct Panel instances and register in AppState
2. Wire module init functions (each subscribes to eventBus events)
3. Expose global handlers for inline onclick attributes
4. Connect WebSocket, load drawings from localStorage, start render loop

### Data Persistence

| Store | API | Contents | Scope |
|-------|-----|----------|-------|
| `mfx_msd_events` IndexedDB | `IDBDatabase` | MarketEvent records | Browser |
| `mfx_msd_states` IndexedDB | `IDBDatabase` | Labeled MarketState snapshots | Browser |
| `mfx_msd_experiments` IndexedDB | `IDBDatabase` | Experiment configurations | Browser |
| localStorage | `localStorage` | MTF drawings, user preferences, last market | Browser |
| sessionStorage | `sessionStorage` | Bot panel drag positions | Browser tab |

## Server Architecture (server.js)

A minimal Node.js HTTP server (zero npm production dependencies):

- Serves all static files from the project root
- Exposes `GET /api/phase8/seal` — calls `phase8-engine.js:getSeal()`
- Exposes `POST /api/phase8/run` — calls `phase8-engine.js:runCampaign(states)`
- 50 MB body limit for campaign payloads (large state arrays)
- CORS headers on all responses

## Phase 8 Engine (phase8-engine.js)

The Phase 8 statistical campaign engine runs in a Node.js `vm` context to isolate the MSD function library extracted from `index.html`:

1. **getSeal()**: Extracts lines `[4360, 12460)` from `index.html`, strips non-ASCII, executes in sandboxed vm, freezes the search space definition. Returns a cryptographically-hashed seal JSON.
2. **runCampaign(states)**: Receives MarketState records from the browser, runs `msdRunPhase7bDiscovery()` inside the vm context, returns ranked hypothesis results.

## Phase 12 — Instruction-only execution and the purchase gate

MambaFX generates finalized signals and submits them as **instructions** to
Super AI Trader. It no longer places Deriv contracts itself. **Super AI Trader
is the only component that can execute a Deriv purchase** (and only after
explicit operator authorization on a DEMO account).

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

### Purchase gate (browser)

`src/integration/purchaseGate.js` — plus the inline script installed in
`index.html` before any other script — wraps `window.WebSocket` and drops every
Deriv purchase frame (`proposal` / `buy`) from *any* code path: grid, engine,
digit, over-under, rise/fall, LDPE, manual, auto and UI widgets. Non-purchase
traffic (ticks, ticks_history, subscribe, authorize, balance, ping, forget,
active_symbols, contracts_for, proposal_open_contract, sell, …) passes through
unchanged. When a purchase frame is dropped the gate logs/emits
**`EXECUTION DELEGATED TO SUPER AI TRADER`**. It fails closed for
unclassified purchase-like frames.

`buyRiseFall` (`src/bazu/execution.js`) is disabled: it throws
`E_MFX_EXECUTION_DELEGATED` and never opens a proposal or a buy, so all Bazu
purchase callers can no longer purchase.

### Instruction client

`src/integration/satInstructionClient.mjs` builds a validated instruction
payload from a finalized signal, assigns a stable `instruction_id`
(deterministic hash of `(source, symbol, direction, epoch)`), prevents
duplicates with a file-backed `DedupStore` written *before* the HTTP call, and
handles HTTP 202/409/400/401/403/5xx, timeouts and network failures. It has
**no** Deriv fallback. Submission is opt-in
(`MAMBAFX_INSTRUCTION_SUBMIT_ENABLED`, default off) and the token is sent as
`Authorization: Bearer <MAMBAFX_API_TOKEN>` to the configured
`SUPER_AI_TRADER_BASE_URL`.

### Server-side SAT communication

`server.js` (Node, loopback-only) hosts the authenticated `/api/sat/*`
routes and the HMAC-signed feedback receiver (`/api/sat/feedback`).
Instruction submission and feedback correlation stay on the server, so the
browser never holds the SAT token and never talks to SAT directly. The SAT
supervisor (`src/integration/satSupervisor.mjs`) spawns at most one SAT child
on loopback and reports `UNAVAILABLE` — never a fake READY — if it
fails. The legacy Worker `/ws/otp` route is retired
(`410 legacy_execution_retired`), and the legacy purchase paths in `server.js`
return `410` and delegate to SAT.

### SAT authorization and purchase boundary

Super AI Trader validates and stores the instruction with provenance, then —
only after explicit operator authorization on a DEMO account — executes the
purchase through its own browser execution path. Authorization and identity
gates remain mandatory: MambaFX submits intent, it never asserts account
identity or approves a purchase.

### Lifecycle feedback

The only states Super AI Trader actually emits are: `VALIDATED`,
`NOT_EXECUTED`, `REJECTED`, `EXECUTING`, `EXECUTED`, `UNCERTAIN`,
`CONTRACT_IDENTIFIED`, `CONTRACT_SETTLED`. `FeedbackCorrelator` correlates
feedback by `instruction_id` and original signal id, ignores
duplicate/stale/out-of-order events, never treats `VALIDATED` as `EXECUTED`,
never treats `UNCERTAIN` as `NOT_EXECUTED`, and never triggers a purchase.
Feedback is optional on the MambaFX side: Super AI Trader POSTs to
`MAMBAFX_FEEDBACK_URL` when configured. The MambaFX receiver is fail-closed and
**off by default** — it requires `MAMBAFX_FEEDBACK_RECEIVE_ENABLED=1` and a
`MAMBAFX_FEEDBACK_SECRET` of at least 32 characters, with a
`MAMBAFX_FEEDBACK_MAX_SKEW_SECONDS` (default 300) replay window.

### Fail-closed behaviour and uncertain outcomes

If Super AI Trader is unavailable the signal is simply not executed — there is
no direct Deriv fallback, because a fallback would bypass SAT's operator
authorization, DEMO-only gate, journal and reconciliation. A timeout keeps the
instruction id locked: no new id is minted and no direct purchase happens.
**An `UNCERTAIN` outcome is never automatically retried.** It is not treated as
`NOT_EXECUTED`; the operator must identify the contract in Deriv before any
reconcile step, and an unresolved outcome remains blocked.

The prediction engine, signal generation, indicators, market subscriptions
and dashboards are unchanged. Configuration: `SUPER_AI_TRADER_BASE_URL`,
`MAMBAFX_API_TOKEN`, `SUPER_AI_TRADER_TIMEOUT_MS` (default 8000),
`MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` (default off). Never commit tokens; keep
them in local config/env and rotate by changing `MAMBAFX_API_TOKEN` in both
Super AI Trader `.env` and MambaFX.

## Authentication Flow

1. User clicks **Login** → browser redirects to `BACKEND_URL/auth/start`
2. Cloudflare Worker initiates Deriv OAuth2 Authorization Code + PKCE
3. Deriv redirects back to Worker callback
4. Worker exchanges code for tokens, stores in KV SESSION store (HttpOnly cookie)
5. Browser calls `/me/session` to confirm authentication
6. Browser calls `/ws/otp` — **retired**: the Worker returns
   `410 legacy_execution_retired` and delegates to Super AI Trader (no Deriv
   call). Direct MambaFX trading WebSocket authorisation is retired.
7. With SAT configured, instruction submission and execution happen through
   Super AI Trader (see the Phase 12 section above); the browser does not
   obtain a trading WebSocket authorisation of its own.

## Deployment Targets

| Component | Target | Method |
|-----------|--------|--------|
| Front-end | GitHub Pages | `git push` to `main` branch |
| Backend | Cloudflare Workers | `wrangler deploy` |
| Development | Replit (node server.js) | Replit workflow |

## BAZU

Prediction (validation.js, worker) -> Decision (decision.js trade gate, risk.js) -> Execution (execution.js). UI (page.js) only sends commands and renders state.

In the instruction-only model, the BAZU `Execution` stage no longer places
contracts: `src/bazu/execution.js:buyRiseFall` throws `E_MFX_EXECUTION_DELEGATED`
and the browser purchase gate blocks any `proposal` / `buy` frame on the
WebSocket. BAZU output is a signal that must be submitted to Super AI Trader as
an instruction.
