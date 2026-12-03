# Market State Discovery Laboratory
### Mamba FX — Scientific Trading Research Platform

A zero-build-step, single-file web application for live Deriv market tick analysis, automated trading bots, and statistical discovery of significant market states.

---

## What This Is

The Market State Discovery (MSD) Laboratory is a scientific platform for:

1. **Live tick monitoring** — Real-time Deriv WebSocket feed with indicator computation (MACD, BB, CCI, Choppiness, ADX, RSI, ATR, Stochastic, EMA, ROC)
2. **Automated bots** — Multiple configurable trading bots with different strategies
3. **Market State capture** — Captures labeled market snapshots into browser IndexedDB at event detection moments
4. **Statistical discovery** — Permutation-based hypothesis testing across 80 Non-Classical feature × lead-time combinations
5. **Phase 8 Campaign** — First official NC discovery protocol: tests whether path-dependent tick features predict 5-tick run outcomes

---

## Quick Start

### Development (Replit / local)

```bash
node server.js
# App available at http://localhost:5000
```

No npm install required. Server uses Node.js built-in modules only.

### Production

- **Frontend**: hosted on GitHub Pages (`https://kennjanja.github.io/mambafx/`)
- **Backend**: Cloudflare Worker (`https://mambafx-backend.kenkin1122.workers.dev`)

Open the frontend in a current Android Chrome or Windows desktop browser. On a
phone, use the page menu below the market selector; wide tables and tab bars can
be scrolled sideways. The floating bots start collapsed on small screens.
Trading runs in the browser, not as a background service: screen locking,
switching apps, battery saving, or losing connectivity can suspend trading and
settlement updates. Keep the page open and check the account and contracts
after reconnecting.

On Candle Charts, the movable Chart trading panel uses the selected market and
connected account. Rise/Fall buttons place manual contracts; auto repeats the
selected direction at a flat stake after each confirmed settlement. Stop blocks
new purchases but does not sell an open contract. If a purchase response is
lost, trading stops; identify the exact purchase in Deriv before using Reconcile
ID. Matching contract details alone do not prove it belongs to this panel.
If no matching contract can be verified, the panel remains blocked; do not
clear browser storage to bypass an unresolved purchase.

---

## Application Structure

All pages are in `index.html` (~36K lines). Navigation uses a single-page show/hide pattern.

### Trading Pages
| Page | Key | Description |
|------|-----|-------------|
| Live Tick Feed | `live` | Real-time V100 1s tick stream with 5-in-a-row run detection |
| Candle Charts | `candles` | Real-time candlestick chart with indicators |
| 5-Tick Engine | `engine` | Pattern-match run prediction engine |
| Trading Grid | `grid` | Authenticated Deriv trading interface |
| Analysis Tool | `analysis` | Technical analysis dashboard |
| Indicator Charts | `charts` | MACD, BB, CCI, Choppiness, ADX indicator charts |
| MTF Structure | `mtf` | Multi-timeframe structure analysis |
| Njanja Analysis | `njanja` | Multi-timeframe dashboard (11 timeframes) |

### BAZU CRT Demo Strategy
The CRT analyzer is isolated from BAZU's existing prediction and order decisions. Its playbook scans 1H, 2H, 4H, and 8H parent ranges (prior-candle Mode A and five-candle Mode B), uses Wilder ATR and prior-day/prior-week POIs, and accepts only the 5m MSS trigger; 1m fallback, Turtle Soup, CISD, FVG, and order-block additions are disabled. A 10-signal shadow sample is collected regardless of account type (hypothetical outcomes only; each record is tagged with the account type); outcomes use the first tick after the 5m break candle closes (`c3Timestamp` is that candle's close time), exit at the first tick at or after entry + 300 s, and are logged with thesis scoring (midpoint vs swept extreme first), opposite/random matched controls and a config version stamp; the panel then generates a five-minute outcome report and a decision-time replay/lookahead audit. Offline validation is required and remains `not-run`; CRT has no order route, and any future execution must fail closed unless validation has passed and the connected account is explicitly identified as demo. No actual Demo collection or report is claimed until the browser confirms the authenticated Demo connection.

### Bot Pages
| Page | Key | Description |
|------|-----|-------------|
| Only Ups/Downs Bot | `oubot` | Multi-filter Rise/Fall bot |
| Rise/Fall Autobot | `rfabot` | ADX-pattern Rise/Fall automation |
| ADX Bot | `adxbot` | ADX + DI direction bot |
| Aggression Bot | `aggression` | High-frequency consecutive signal bot |
| Mamba FX Bot | `mfxbot` | Floating panel trading bot |

### MSD Laboratory Pages
| Page | Key | Description |
|------|-----|-------------|
| Positive Event Browser | `msdexplorer` | Browse and inspect captured market events |
| Snapshot Inspector | `msdinspector` | Detailed view of individual state snapshots |
| Feature Distribution | `msddistribution` | Statistical distributions of all features |
| Correlation Matrix | `msdcorrelation` | Feature correlation heatmap |
| Search / Filter | `msdsearch` | Query states by feature ranges |
| Experiment Runner | `msdexperiment` | Run parameterized discovery experiments |
| Knowledge Base | `msdknowledge` | Confirmed hypothesis registry |
| Research Validation Suite | `msdvalidation` | 20-point integrity checklist |
| Workbench | `msdworkbench` | Free-form analysis workspace |
| **Phase 8 Campaign** | `msdphase8` | **Official NC discovery campaign** |

---

## Phase 8 Campaign

The Phase 8 Campaign tests 80 hypotheses (16 Non-Classical features × 5 lead times) using 1,000-permutation Mann-Whitney tests.

### Running a Campaign

1. Open the app and go to **Phase 8 Campaign**
2. Wait for the Pre-flight Checklist to pass (≥20 checks)
3. Accumulate NC-eligible MarketStates (leave Live Tick Feed open)
4. Click **Run Campaign** when the checklist shows readiness
5. Results are ranked by p-value; significant findings are highlighted

### Campaign API (server-side compute)

```bash
# Get frozen search space seal
GET http://localhost:5000/api/phase8/seal

# Run campaign with state array
POST http://localhost:5000/api/phase8/run
Content-Type: application/json
{"states": [...MarketState records from IndexedDB...]}
```

---

## Key Files

| File | Purpose |
|------|---------|
| `index.html` | Entire application frontend |
| `server.js` | Static file server + Phase 8 API |
| `phase8-engine.js` | Node.js Phase 8 discovery engine |
| `mtf/src/index.js` | MTF ES module entry point |
| `src/index.js` | Cloudflare Worker OAuth backend |
| `wrangler.jsonc` | Cloudflare deployment config |

---

## Documentation

| Document | Contents |
|----------|----------|
| `PROJECT_STRUCTURE.md` | Full file tree with descriptions |
| `SYSTEM_ARCHITECTURE.md` | Architecture diagrams, data flow |
| `ENGINE_MAP.md` | All engines, functions, constants |
| `MODULE_DEPENDENCIES.md` | Import graph, dependency tree |
| `DATABASE_SCHEMA.md` | IndexedDB schema, all field definitions |
| `PHASE8_PROTOCOL.md` | Phase 8 campaign protocol, API, statistics |
| `SCIENTIFIC_PIPELINE.md` | End-to-end data → discovery pipeline |
| `DISCOVERY_PIPELINE.md` | Discovery engine internals, experiment system |
| `FEATURE_REGISTRY.md` | All 22 classical + 18 NC features |
| `CLAUDE_HANDOFF.md` | Developer handoff for continued development |
| `BACKEND.md` | Cloudflare Worker backend documentation |
| `RESEARCH_ROADMAP.md` | Future research directions |
| `RESEARCH_DEBT_REGISTER.md` | Outstanding scientific debt items |

---

## Audit & Standalone Tools

| File | Purpose |
|------|---------|
| `msd-phase7-audit.html` | Data sufficiency audit (read-only) |
| `msd-phase7b-discovery.html` | Phase 7B discovery runner |
| `msd-phase7c-verification.html` | Mathematical verification tool |
| `msd-nc-validation.html` | NC feature validation |
| `msd-phase8-campaign.html` | Campaign report viewer |

---

## Architecture Notes

- **No bundler, no transpiler, no framework** — runs directly in any modern browser
- **Zero npm dependencies** in production server code
- **Single-file design** — `index.html` is the application; add features by extending it
- **IndexedDB** stores all scientific data locally in the browser
- **GitHub Pages** compatible — all static assets, no server-side rendering
- **Cloudflare Worker** handles OAuth (session, token exchange) separately

## Research Module Switches

The Modules panel controls three page groups and stores its settings under the separate `mfx_modules_v1` localStorage key. R1, R2, and R3 default to off. Turning a group off blocks new work from its pages immediately; enabling a group requires reload. The one-time `?modules=off` and `?modules=on` URL overrides set and persist all three groups, then remove the override from the address bar.

The switches do not pause the shared Live Tracker research collector or its `mfx_msd_events` / `mfx_msd_states` writes because the excluded Feature Distribution page consumes that data. Module diagnostics label disabled intervals as page-group intervals, not raw-data collection gaps.
