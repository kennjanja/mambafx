# Phase 4 — Outstanding Phase 3 Architecture Issues (Audit & Documentation Only)

No protected implementation was modified in Phase 4. Each item below is an
investigation + a separately-authorized future proposal.

---

## Issue A — Protected public market-data modules (`src/trading/dashboardAuto.js`, `mtf/src/charts/socket.js`)

### Evidence
- Test: `tests/bazu/filters.test.mjs:120`
  ```
  test('protected modules have zero diff', () => {
    const out = execSync('git diff --stat origin/main -- research mtf src/trading src/features src/dashboard src/ui', ...)
  ```
- The invariant checks that **`research`, `mtf`, `src/trading`, `src/features`,
  `src/dashboard`, `src/ui` have zero diff versus `origin/main`** — it is a
  *source-text integrity* guard (via `git diff`), not a behavioral/snapshot test.
- It protects *whole files by path* (any change to a file under those trees fails it).

### What the invariant checks / protects
1. Checks: `git diff --stat origin/main -- <protected paths>` must be empty.
2. Protects: exact source text of those trees (currently used as a frozen-IP /
   "don't touch these modules" guard).
3. Why the Phase 3 attempt failed: migrating `src/trading/dashboardAuto.js` and
   `mtf/src/charts/socket.js` produced a non-empty diff in protected paths.
4. Is it an actual architectural requirement or source-text? It is **source-text
   integrity** (git diff), not a behavioral assertion — it does not assert any
   runtime behavior; it simply forbids any byte change to those paths.
5. Is a safe migration possible without weakening tests? **Not while this
   invariant is enforced.** A migration requires the owner to explicitly revise
   the invariant (a separately-authorized change).

### Future migration proposal (NOT implemented)
- **Protected behavior to preserve:** the dashboard/MTF public feeds behave
  identically (tick/candle history, live updates, reconnect).
- **Compatibility contract:** `dashboardAuto.openFeed()` and
  `mtf/src/charts/socket.js connect()/requestPanelData()/resubscribeAll()/
  fetchCandlesOnce()` keep their external behavior; underlying transport
  switches to `window.MFXDerivMarketData` (`subscribeStream`/`request`/
  `subscribeTicks`).
- **Proposed change:** replace the private `WebSocket` in each with the shared
  service (as prototyped in Phase 3); the existing tests would be updated to
  inject a fake `MFXDerivMarketData` (kept assertions).
- **How existing tests stay meaningful:** the `tests/bazu/filters.test.mjs`
  invariant would need an explicit allow-list/behavioural replacement (e.g.
  replace "zero diff" with a behavioral test suite for those modules).
- **Additional tests needed:** tick/candle parity through the shared service;
  no independent WebSocket; reconnect parity.
- **How source protection can be updated without losing behavioral protection:**
  add a new behavioral test that asserts the protected modules consume the
  shared service and never open their own socket, then remove those paths from
  the git-diff invariant (owner-approved change).

---

## Issue B — Bazu hybrid connection (`src/bazu/engine.js`)

### Evidence
- `src/bazu/engine.js:40` `const WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';`
- `src/bazu/engine.js:83` `const sock = new WebSocket(WS_URL);`
- `src/bazu/engine.js:455` `const r = await send({ proposal: 1, ... })`
- `src/bazu/engine.js:456`, `:651` use `r.proposal` / `res.buy` (buy related).

### Responsibilities today (single shared socket)
**Market-data (read-only public):** `active_symbols`, `contracts_for`,
`ticks_history` (candles/ticks), `ticks` subscribe, `forget_all: 'ticks'`.

**Purchase-related:** `proposal: 1` (pricing) and a `buy` path via `send(...)`,
used for the BAZU bot's trading. This is a **purchase/pricing path** and must not
change in Phase 4.

### Future separation plan (NOT implemented)
1. Introduce a read-only Bazu feed backed by the Phase 2 shared service
   (`getActiveSymbols`, `getContractsFor`, `request(ticks_history)`,
   `subscribeStream`/`subscribeTicks`) — reusing the same `send()`-shaped
   adapter used for LDPE/sosSowPage.
2. Keep proposal/buy on an isolated account-authorized connection
   (`gridWs` or a dedicated authenticated channel) — **never** put proposal/buy
   into the shared read-only service (its allow-list refuses them).
3. Split `send()` into `marketDataSend` (shared) and `accountSend` (isolated);
   move trading to the future single Playwright purchase authority in a later
   phase.
4. Additional tests: bazu market-data parity via shared service; proposal/buy
   behavior unchanged; no API purchase in the shared service.

---

## Issue C — Sandboxed rise-fall dashboard (`rise-fall-dashboard.html`)

### Evidence
- Parent: `index.html:2952`
  `<iframe id="riseFallDashboardFrame" title="Rise/Fall market dashboard" sandbox="allow-scripts" ...>`
  (opaque origin — no `allow-same-origin`).
- Parent loads it lazily: `index.html:27176` sets `src` only while that page is
  active, and removes it on leave (`:27177`).
- The iframe (`rise-fall-dashboard.html`) opens its own public Deriv socket
  (`new WebSocket(...)` at `:229`) and only adds `offline`/`online` listeners
  (`:295-296`); there is no existing `postMessage` bridge.

### Security assessment
- Opaque-origin iframe: `event.origin` is `"null"`; **origin cannot be used to
  authenticate the sender**. Safety must rely on:
  - parent **owns** the shared service and the subscription set;
  - parent → iframe messaging uses `event.source === iframe.contentWindow`;
  - strict message schema + **type allow-list** + payload/symbol validation;
  - the iframe may only *receive* market data (never commands that could
    trigger purchases) and can never control the shared service;
  - sequence numbers for ordering; explicit cleanup on iframe unload/reload;
  - never expose credentials/account tokens in messages.

### Future implementation proposal (NOT implemented)
A parent-owned bridge: parent subscribes via `window.MFXDerivMarketData` and
`postMessage`s sanitized tick/candle snapshots to `iframe.contentWindow` with
`targetOrigin='*'` **only** because the iframe is opaque (must not be used as
substitute for validation). The iframe validates the source window and schema,
keeps a symbol allow-list, and surfaces errors. Sandbox is NOT weakened. Additional
tests required (schema validation, source-window checks, symbol allow-list,
no command channel, cleanup). Requires separate authorization.

---

## Issue D — Phase 3 connection-count discrepancy (reconciled)

The Phase 3 report's prose was inconsistent (said "8" but listed 9 sites). Using
the current source tree:

**Direct `new WebSocket(` sites in the app runtime (verified by grep):**
| Site | File:line | Classification |
|---|---|---|
| `gridWs` | `index.html:29895` | **account-authorized** |
| `bazu` socket | `src/bazu/engine.js:83` | **hybrid** (market data + `proposal`) |
| `dashboardAuto` feed | `src/trading/dashboardAuto.js:148` | public (blocked/protected) |
| `mtf` socket | `mtf/src/charts/socket.js:30` | public (blocked/protected) |
| `rise-fall-dashboard` | `rise-fall-dashboard.html:229` | public (sandboxed iframe) |

**Counts (automatable sites in runtime source):**
1. Total independent WebSocket **instances** before Phase 3: 1 per mutable
   site; 5 site locations remain today (a site can open multiple instances over
   time via reconnect; the count of *site locations* is 5, not instances).
2. Public/read-only connection **sites** before Phase 3 (incl. migrated): 8 —
   `index.html` main tick feed, `index.html` tfWs, `index.html` rfaWs,
   `sosSowPage`, `tradeSignalPage`, `consecAlert`, LDPE collector,
   `dashboardAuto`, `mtf` socket, `rise-fall-dashboard` = **10** site locations;
   two of those are **protected/blocked**, one **hybrid** (bazu), one
   **sandboxed** (rfd). Counting method: static scan for `new WebSocket(` +
   the migrated loader paths (LDPE collector had its own socket).
3. Account-authorized sites: **2** (`gridWs` in index.html;
   `src/super-mathes/browser.js` `readAccountBalance` path — `createDerivRequest`).
4. Hybrid: **1** (`src/bazu/engine.js`).
5. Sandboxed iframe: **1** (`rise-fall-dashboard.html`).
6. Compatible public sites (migratable): **7 migrated** —
   main tick feed, tfWs, rfaWs, sosSowPage, tradeSignalPage, consecAlert,
   LDPE collector.
7. Migrated: **7** (the same 7).
8. Protected/blocked: **2** (`dashboardAuto`, `mtf` socket).
9. Intentionally retained: **3** (`bazu` hybrid, `rise-fall-dashboard`
   sandboxed, plus the dev script `scripts/trade-signal-tick-sample.mjs` which
   is not app runtime).
10. Remaining independent public WebSocket **connections** after Phase 3:
    the 3 retained public sites that still open a socket themselves —
    `dashboardAuto` (blocked), `mtf` (blocked), `rise-fall-dashboard` (sandbox) —
    plus the hybrid `bazu` (which also handles proposals). The 7 migrated
    consumers no longer open their own public socket.

Counting method note: a "site" is a source location that can construct a
WebSocket; it is not the same as a live *instance* (which depends on runtime
connect/reconnect and page navigation). The previous report's "8 compatible
public sites including the 2 blocked" was wrong: the compatible public set was
7 migrated + 2 blocked = 9 public sites, plus the retained hybrid/sandbox ones.
The Phase 3 implementation and its historical tests were NOT changed in Phase 4;
this reconciliation is documentation only.
