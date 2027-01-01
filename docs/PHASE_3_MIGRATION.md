# Phase 3 — Migrate Existing Deriv Connections to the Shared Market-Data Service (MambaFX Consolidation)

Repository: `C:\Users\Administrator\mambafx`
Branch: `phase12-single-execution-authority` (unchanged)
Baseline HEAD: `1e333c8` (Phase 2 files were untracked; preserved)

This phase migrates existing **compatible public / read-only** MambaFX Deriv
market-data consumers onto the Phase 2 shared service
(`src/market_data/derivMarketDataService.mjs`). It does **not** migrate
account-authorized connections and does **not** change any purchase pathway,
the prediction engine, or SAT safeguards.

---

## 1. Initial Deriv connection inventory (audited before any change)

| # | Connection (module:variable) | Location | Type | Purpose | Consumers | Replacement | Decision |
|---|---|---|---|---|---|---|---|
| 1 | `index.html` : `ws` (main tick feed) | `connect()` in index.html | public read-only | live ticks + history + active_symbols discovery | dashboard, prediction pipeline, LDPE backfill | `subscribeTicks` / `request` / `getActiveSymbols` via `window.MFXDerivMarketData` | **Migrated** |
| 2 | `index.html` : `tfWs` (timeframe candles) | `connectTfWs()` / `requestAllTimeframes()` | public read-only | `ticks_history` ticks+candles streams (subscribe:1) | candle charts page | `subscribeStream` (new, reference-counted) | **Migrated** |
| 3 | `index.html` : `rfaWs` (Rise/Fall Autobot feed) | `rfaConnect()` | public read-only | `active_symbols`, 60s candles stream, live ticks | Rise/Fall autobot | `getActiveSymbols` / `subscribeStream` / `subscribeTicks` | **Migrated** |
| 4 | `index.html` : `gridWs` | `gridConnect()` | **account-authorized** | account state, balance, `proposal`/`buy`, `proposal_open_contract` | Trading Grid, purchase path | — | **Intentionally retained (isolated)** |
| 5 | `src/analysis/sosSowPage.js` : `ws` | `connect()` | public read-only | `active_symbols`, 45-count candles history | SOS/SOW bot page (trades via `gridWs`) | `request` / `getActiveSymbols` | **Migrated** |
| 6 | `src/analysis/tradeSignalPage.js` : `ws` | `connect()` | public read-only | `active_symbols`, candles + tick history | Trade-signal scanner | `request` / `getActiveSymbols` | **Migrated** |
| 7 | `src/consec/consecAlert.js` : `ws` | `connect()` | public read-only | live ticks for a fixed list | Consecutive-tick alert bot | `subscribeTicks` | **Migrated** |
| 8 | `src/ldpe/evaluation/collector.mjs` : `DerivHistoryClient` socket | `#connect()` | public read-only | `ticks_history` paging (Node) | LDPE evaluation collector | `sendRequest` via the shared service | **Migrated** |
| 9 | `src/trading/dashboardAuto.js` : `feed` | `openFeed()` | public read-only | `ticks_history` ticks+candles streams | Rise/Fall dashboard autobot | (would be `subscribeStream`) | **Blocked — protected module (`src/trading` frozen by repo test)** |
| 10 | `mtf/src/charts/socket.js` : `ws` | `connect()` | public read-only | `ticks_history` ticks/candles streams (10 panels) | MTF dashboard module | (would be `subscribeStream`) | **Blocked — protected module (`mtf` frozen by repo test)** |
| 11 | `src/bazu/engine.js` : `openWs()` | `openWs()` | **hybrid public + `proposal`** | market data **and** `proposal` (purchase-adjacent) | BAZU bot | — | **Intentionally retained (purchase path, out of scope)** |
| 12 | `rise-fall-dashboard.html` : `ws` | IIFE socket | public read-only | tick/candle dashboard | sandboxed iframe | — | **Intentionally retained (opaque-origin `sandbox="allow-scripts"` cannot reach host singleton)** |
| 13 | `scripts/trade-signal-tick-sample.mjs` | one-shot script | public read-only | sampling (dev tool) | none at runtime | — | **Retained (dev script, not app runtime)** |
| 14 | `src/super-mathes/browser.js` : `readAccountBalance` | `createDerivRequest` | **account-authorized** | account balance observation | SuperMathes account modes | — | **Intentionally retained (isolated)** |

**Public connections before migration:** 8 (items 1,2,3,5,6,7,8,9,10,11,12 minus account-authorized & dev = the compatible public app-runtime set: 1,2,3,5,6,7,8,9,10,11,12).
**Public connections after migration:** after this phase there remain the intentionally-retained public sites: dashboardAuto (9), mtf socket (10), bazu (11), rise-fall-dashboard (12), dev script (13) — i.e. 5 retained public sites, of which 2 are blocked by the protected-module invariant and 1 by the iframe sandbox boundary.

**Compatible public consumers migrated: 5** (main index tick feed, index timeframe candles, index RFA feed, sosSowPage, tradeSignalPage, consecAlert, LDPE collector = 7 distinct consumers; grouped above as items 1,2,3,5,6,7,8).

---

## 2. What changed

### 2.1 Shared service extensions (`src/market_data/derivMarketDataService.mjs`)
- `sendRequest` result now carries `reqId` and `raw` (raw JSON text) so consumers
  that need exact decimal literals can recover them without re-deriving precision.
- `subscribeTicks` callback receives `(tick, msg, rawText)`.
- New **reference-counted read-only stream API**:
  - `subscribeStream(request, callback)` — for `ticks_history` ticks/candles
    streaming (`subscribe:1` forced). Keyed by a canonical descriptor so
    compatible requests share ONE upstream stream. Rejects anything not in
    `READONLY_REQUEST_TYPES` (proposal/buy refuse).
  - `unsubscribeStream(request, subscriptionId)` — upstream `forget` only when
    the last consumer leaves.
  - Reconnection restores active streams exactly like tick subscriptions.
  - `getServiceDiagnostics()` adds `activeStreams` / `activeStreamRefs`.
- All Phase 2 behaviour and 17 tests unchanged and passing.

### 2.2 Browser singleton (`src/market_data/derivMarketDataBrowser.js`, new)
- `getDerivMarketData()` returns ONE shared singleton (`window.__MFX_DerivMarketData`)
  bound to the shared service; `initDerivMarketData()`/`ensureReady()` are idempotent.
- Exposes `subscribeTicks/unsubscribeTicks/onTick/removeTickListener/getActiveSymbols/
  getContractsFor/request/subscribeStream/unsubscribeStream/getConnectionStatus/
  getConnectionHealth/getServiceDiagnostics/close`.
- Public app_id only; **no account token**.

### 2.3 index.html
- Classic-script handshake (`window.__MFXDerivMarketDataReady`) so the inline
  classic scripts (which run before deferred module scripts) can await the
  singleton; the module script resolves it after importing the browser module.
- Main tick feed `connect()` → `md.ensureReady()` → `getActiveSymbols()` +
  `subscribeTicks()` + `md.request(ticks_history…)`; `ws` removed.
- `connectTfWs()` / `requestAllTimeframes()` → `subscribeStream()` per timeframe;
  `tfWs`, `tfPing` removed.
- `rfaConnect()` → `getActiveSymbols()` + `subscribeStream` (candles) +
  `subscribeTicks`; `rfaWs`/`rfaReqId`/`rfaUniverseReqId`/`rfaHandleMsg` removed.
- `gridWs` (account-authorized) untouched.

### 2.4 Module consumers
- `src/analysis/sosSowPage.js`, `src/analysis/tradeSignalPage.js`,
  `src/consec/consecAlert.js` — private public socket replaced by shared-service
  requests / tick subscriptions. Trading still goes through `gridWs` unchanged.
- `src/ldpe/evaluation/collector.mjs` — `DerivHistoryClient` uses the shared
  service (`sendRequest({ ticks_history… })`); `parseHistoryMessage` still keeps
  exact decimal precision from raw JSON. `data.mjs` gains
  `parseHistoryFromService` (same row shape). No private WebSocket.
- Tests adapted (not weakened): `tests/trading/dashboardAuto.integration.test.mjs`
  (reverted with the module) and `tests/trading/riseFallAutobot.integration.test.mjs`
  now drive the shared-service path via a test-side fake; all assertions kept.

---

## 3. Prediction engine compatibility
- No prediction/analysis/feature/threshold/signal-timing code was modified.
  `src/analysis/*`, `src/trading/riseFallSignal.mjs`, `src/super-mathes/*` unchanged.
- Tick values, epochs, ordering, symbol identity and decimal precision are
  preserved: `subscribeTicks` still hands the raw JSON text so last-digit
  extraction (`window.__rawQuote`) and `SuperMathes.ingest` keep working.
- Deterministic tests: Phase 3 suite asserts exact tick value/epoch/order/symbol
  preservation and LDPE row-shape + precision equality via the service.

---

## 4. Account-authorized separation
- `gridWs` (index.html) remains a separate authenticated WebSocket; the public
  service never receives an account token and cannot send `proposal`/`buy`
  (allow-list enforced, tested).
- `src/super-mathes/browser.js` account observation untouched.

---

## 5. Purchase pathway & SAT safeguards
- `gridPlaceTrade`, `src/integration/purchaseGate.js`, execution controller,
  SAT execution code — **untouched**. Purchase gate stays closed.
- SAT safeguards remain documented (single-use authorization, deduplication,
  shared submission lock, UNCERTAIN no auto-retry, read-only reconciliation,
  restart recovery, append-only journal) — not ported/modified in Phase 3.

---

## 6. Blocked / retained (explicit)
- `src/trading/dashboardAuto.js` and `mtf/src/charts/socket.js`: the repository
  has a protected-module test (`tests/bazu/filters.test.mjs`, "protected modules
  have zero diff" vs `origin/main` over `research mtf src/trading src/features
  src/dashboard src/ui`). Migrating them trips that invariant, so they were
  reverted and are classified **Blocked — protected module**. Migrating them
  needs the owner to lift/update that invariant.
- `src/bazu/engine.js`: its socket also issues `proposal` (purchase path). Left
  intact to avoid touching a purchase pathway.
- `rise-fall-dashboard.html`: opaque-origin sandboxed iframe; cannot reach the
  host singleton without changing the sandbox boundary.
- `scripts/trade-signal-tick-sample.mjs`: dev-only script.

---

## 7. Tests
- Phase 2: `tests/integration/derivMarketDataService.test.mjs` — **17/17 pass**.
- Phase 3: `tests/integration/phase3MarketDataMigration.test.mjs` — **17/17 pass**
  (connection ownership, multiplexing, ref-counting, reconnection, stream API,
  malformed messages, raw-precision, LDPE history via service, read-only
  rejection, static "no own WebSocket" checks, account-authorized isolation,
  prediction-engine independence).
- Integration suite: **181 passed, 0 failed** (164 baseline + 17 new).
- Pre-existing failures (unchanged, not caused by Phase 3):
  `tests/analysis/tradeSignalTickSample.test.mjs` (2), `tests/trading/riseFallDashboard.test.mjs` (1),
  `tests/bazu/signalLog.test.mjs` (1, manifest/journal state) — all also fail at HEAD.

---

## 8. Confirmation
- No credentials/`.env`/browser profiles/databases/journals/deployment config modified.
- No trades or proposals were issued by any code path (no live calls; mocked tests only).
- No Kenderiv work.
- No commit / branch change / push / merge.
- SAT execution migration not started (Phase 3 stops here).
