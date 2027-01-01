# Phase 2 — Shared Deriv API Market-Data Service (MambaFX Consolidation)

Repository: `C:\Users\Administrator\mambafx`
Branch: `phase12-single-execution-authority`
Baseline HEAD: `1e333c8` (clean)
Phase 2 additions: `src/market_data/derivMarketDataService.mjs`,
`tests/integration/derivMarketDataService.test.mjs`, this document.

This phase builds the **shared, read-only Deriv API market-data foundation**
inside MambaFX. MambaFX remains the sole owner of Deriv API connectivity;
future native SAT modules consume this service rather than opening another
Deriv API client.

## 1. Initial Deriv connection inventory (audited, not all merged)

| # | Location | Kind | Token | Purpose | Shareable now |
|---|----------|------|-------|---------|---------------|
| 1 | `index.html` `gridWs` | account-authorized | yes (`wsToken`) | grid account/trading panel state | **No** — must stay isolated (needs auth) |
| 2 | `index.html` `tickWs` (~4613) | public read-only | no | live tick stream for dashboard/prediction | Yes — target consumer for shared service |
| 3 | `index.html` `tfWs` (~27270) | public read-only | no | timeframe/ticks_history for analysis | Yes |
| 4 | `index.html` `rfaWs` (~27640) | public read-only | no | RFA detector tick feed | Yes |
| 5 | `bazu/engine.js` own WS (`WS_URL`) | public read-only | no | Bazu detector feed | Yes |
| 6 | LDPE collector | public read-only | no | LDPE market-data collection | Yes |
| 7 | `src/super-mathes/browser.js` (`createDerivRequest`/`readAccountBalance`) | account-authorized | yes | account observations | **No** — isolated |
| 8 | `src/super-mathes/derivRequest.js` | account/request helper | depends | request wrapper | stays |
| 9 | `sosSowPage`/`tradeSignalPage`/`consecAlert`/`dashboardAuto` | public | no | detectors/pages | Yes |

Public/read-only connections (2,3,4,5,6,9) can move behind the shared
service. Account-authorized connections (1,7) must remain on their own
authenticated sockets and are **not** merged into the public connection.

## 2. Final connection architecture and ownership

- **Owner:** `DerivMarketDataService` (`src/market_data/derivMarketDataService.mjs`)
  owns exactly one PUBLIC, read-only Deriv WebSocket connection.
- **Public vs account-authorized separation is preserved.** The public service
  never attaches an account token. Account-authorized connections (`gridWs`,
  `readAccountBalance`) remain separate and isolated.
- **Not recalled/retired in Phase 2:** existing `index.html`/`bazu` sockets
  are inventoried but left intact so existing consumers do not regress. They
  are scheduled to migrate onto the shared service in later consolidation
  phases.

## 3. Shared service interface

```javascript
import { DerivMarketDataService, createDerivMarketDataService }
  from './src/market_data/derivMarketDataService.mjs';

const md = createDerivMarketDataService();      // public read-only
await md.connect();

const subId = md.subscribeTicks('R_25', (tick) => { /* {symbol, quote, epoch, ...} */ });
md.unsubscribeTicks('R_25', subId);             // upstream forget when refs==0

const listenerId = md.onTick((tick) => {});      // global listener
md.removeTickListener(listenerId);

const symbols = await md.getActiveSymbols();     // cached
const contracts = await md.getContractsFor('R_25', 'HIGH_LOW_TICKS'); // cached
md.getConnectionStatus();                        // IDLE|CONNECTING|CONNECTED|RECONNECTING|CLOSED
md.getConnectionHealth();                        // state, connectedAt, lastTickAt, reconnectAttempts
md.getServiceDiagnostics();                      // counts only, no credentials
await md.close();
```

## 4. Subscription ownership and lifecycle

- `subscribeTicks(symbol, cb)` returns a `subscriptionId`; multiple consumers
  for the same symbol share **one** upstream subscription (reference counted).
- Upstream `forget` is sent only when the last consumer unsubscribes.
- Malformed messages are ignored safely; `req_id` correlates responses;
  `subscription.id` is managed per symbol.
- `onTick` listeners are deduplicated and removed explicitly.

## 5. Reconnection and resubscription

- Controlled exponential backoff (`reconnectBaseMs` → `reconnectMaxMs`).
- On reconnect, all active tick symbols are re-subscribed; listeners are not
  duplicated.
- `close()` cancels timers and pending requests (clean shutdown).

## 6. Security / read-only boundary

- `sendRequest` rejects any request type not in `READONLY_REQUEST_TYPES`
  (`ping`, `active_symbols`, `contracts_for`, `ticks`, `ticks_history`,
  `forget`, `forget_all`, `time`, `proposal_open_contract`).
- `proposal`, `buy`, `sell` are not in the allow-list — a test asserts no
  purchase can be issued through the service.
- Public connection uses the public app_id only; never an account token.
- Diagnostics expose counts only, no tokens.

## 7. Existing purchase pathway — inventory (NOT modified in Phase 2)

- `gridPlaceTrade` in `index.html` (guarded by `purchaseGate.js` /
  `GatedWebSocket`).
- `purchaseGate.js` keeps the gate **closed** in Phase 2.
- **No purchase-pathway change is claimed in Phase 2.** Final single purchase
  authority will be the integrated SAT execution controller (Playwright
  exclusive purchase mechanism). `gridPlaceTrade` is documented for later
  disposition (route through the single authority or retire safely).

## 8. SAT execution safeguards — to preserve (inventory only)

Existing SAT safety tests to be ported verbatim in a later phase (not modified
here): single-use authorization/deduplication, shared submission lock,
`UNCERTAIN` state (never auto-retried), read-only reconciliation, restart
recovery, append-only journal integrity.

## 9. Prediction compatibility

No prediction algorithm, feature calculation, threshold or signal timing was
modified. The service adapts to existing consumers' tick format.

## 10. Phase boundary — STOP

Implemented and verified in Phase 2: the shared read-only market-data
service and its tests.

Not implemented / reserved for later phases: migrating existing MambaFX
sockets onto the service, SAT authorization/dedup/persistence/journal
migration, native Playwright module, execution-controller migration, session
authorization, single purchase-authority enforcement, unified dashboard,
packaging. Kenderiv was not inspected or modified.
