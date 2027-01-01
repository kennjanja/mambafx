# Phase 4 — Test Report

All commands were run from `C:\Users\Administrator\mambafx` with Node.js **v24.13.0**
on Windows. No live network, no credentials, no Deriv account, no browser.

## 1. Dedicated Phase 4 test commands

```
node --test tests/execution/*.test.mjs
node --test tests/integration/derivMarketDataService.test.mjs tests/integration/phase3MarketDataMigration.test.mjs
node --test tests/integration/*.test.mjs
```

## 2. Phase 4 dedicated test files and results

| File | Tests | Passed | Failed |
|---|---|---|---|
| `tests/execution/phase4Authorization.test.mjs` | 27 | 27 | 0 |
| `tests/execution/phase4Deduplicator.test.mjs` | 16 | 16 | 0 |
| `tests/execution/phase4Lock.test.mjs` | 8 | 8 | 0 |
| `tests/execution/phase4Journal.test.mjs` | 12 | 12 | 0 |
| `tests/execution/phase4Persistence.test.mjs` | 14 | 14 | 0 |
| `tests/execution/phase4Recovery.test.mjs` | 16 | 16 | 0 |
| `tests/execution/phase4Boundaries.test.mjs` | 8 | 8 | 0 |
| `tests/execution/phase4Performance.test.mjs` | 1 | 1 | 0 |
| **Phase 4 total** | **102** | **102** | **0** |

(Stable across 3 consecutive full-directory runs: `node --test tests/execution/*.test.mjs`
→ `tests 102 / pass 102 / fail 0` each run.)

## 3. Areas covered (per the prompt's required matrix)

- **Authorization** (27): valid/invalid, expired, reused, consumed, revoked
  (disarm), invalidated (generation bump), startup DISARMED, persisted-ARMED
  ignored, REAL rejected, unauthorized instruction rejected, operator approval,
  fingerprint binding, one-grant-per-instruction, journaled refusals, dispatch
  survives disarm, evidence file.
- **Deduplication** (16): duplicate instruction id, source/child keys,
  idempotency key uniqueness, purchase-boundary consumed rules, pre-click intent
  re-claimability, corruption fail-closed, single-use capability reuse,
  capability binding, restart persistence, persistent store duplicate across
  restart, capability registry.
- **Submission lock** (8): single acquisition, simultaneous serialization,
  FIFO order, exception release (no leak), acquire timeout, double release no-op,
  state inspection, uncertain/failed op contract.
- **SQLite** (14): isolated init, schema tables, unique constraints, source
  dedup, child identity, idempotency uniqueness, rollback, atomic claim,
  release claim guard, restart reopen, migration idempotency, WAL/synchronous/
  busy_timeout, reconciliation append-only, update-insert behavior.
- **Journal** (12): append/order/sequence, filter by instruction, malformed
  record → corruption error, structurally invalid → error, incomplete final
  line → corruption, never repaired/deleted, unordered append refused after
  corruption, entry validation, contract ids, last state, cross-instruction
  isolation.
- **UNCERTAIN / reconciliation / recovery** (16): UNCERTAIN persists across
  restart, never NOT_EXECUTED, never auto-retried, missing contract id
  unresolved, reconciliation recorded without overwriting row, conclusive
  EXECUTED transition, conflicting evidence accumulates, recoverOnStartup clean
  + corruption, inconsistency detection, verified-DEMO proof positive/negative.
- **Architecture boundaries** (8): no proposal/buy/sell literal, no new
  WebSocket, no Playwright, no SAT Python invocation, no Kenderiv reference,
  no credential/token handling, startup DISARMED + REAL rejected, barrel does
  not import the market-data/browser code.

## 4. Regression — Phase 2 & Phase 3

```
node --test tests/integration/derivMarketDataService.test.mjs tests/integration/phase3MarketDataMigration.test.mjs
```
→ **tests 34 / pass 34 / fail 0** (Phase 2 17/17 + Phase 3 17/17).

```
node --test tests/integration/*.test.mjs
```
→ **tests 181 / pass 181 / fail 0** (164 baseline + 17 Phase 3).

## 5. Broad MambaFX regression

```
node --test tests/integration/*.test.mjs tests/ldpe/*.test.mjs tests/trading/*.test.mjs \
  tests/analysis/*.test.mjs tests/bazu/*.test.mjs tests/consec/*.test.mjs \
  tests/super-mathes/*.test.mjs tests/modules/*.test.mjs
```
→ **tests 1051 / pass 1047 / fail 4**.

The 4 failures are the **same pre-existing failures** recorded in the Phase 3
baseline (they also fail at the unchanged HEAD):
- `tests/analysis/tradeSignalTickSample.test.mjs` — 2 (captured R_100 sample fixtures)
- `tests/trading/riseFallDashboard.test.mjs` — 1 ("opening loads the dashboard once…")
- `tests/bazu/signalLog.test.mjs` — 1 (journal manifest)

No new regressions were introduced; no tests were weakened, skipped or removed.

## 6. Original SAT baseline (informational)

The SAT Python suite (`C:\Users\Administrator\super-ai-trader\tests`) was
inspected for behavior (read-only, not modified, not executed as a live
system). Phase 17 historical baseline reported 1,387 passed / 40 subtests. The
SAT repository was not run in Phase 4 to avoid touching it; behavior equivalents
were ported to the Node tests above.

## 7. Failures classification
- Pre-existing (not caused by Phase 4): the 4 listed in §5.
- New failures: **none**.
- Skipped: **none**.
