# STEP 6 — STAGE 2 — CROSS-PACKAGE INTEGRATION TEST REPORT

**Date:** 2026-12-31
**Scope:** PKG-A + PKG-B + PKG-C + PKG-D integrated behaviour. Isolated stores only. No proposals, purchases, execution or REAL.

## 1. What is tested (all real code paths, isolated state)

| Area | How |
|---|---|
| Cold/warm MFX evidence store | `pkg_a_test.mjs` (isolated temp SQLite), `pkg_a_live_probe.mjs` (live SAT evidence read-only) |
| Durable intent ordering across MFX restarts | `pkg_b_test.mjs` (real `createSatProxy` handler + stub fetch + temp state file), `pkg_b_e2e.mjs` |
| Production preparation binding | `pkg_c_test.mjs` (real `PreparationManager` + temp SQLite + mock readiness) |
| Identity route response contract | `pkg_d_test.mjs` (source contract + in-process harness) |
| End-to-end chain (evidence→verify→binding) | `cross_package_e2e.mjs` (live SAT evidence, isolated store) |
| Existing preparation suite (no regression) | `node --test tests/preparation/phase48Preparation.test.mjs` |

## 2. Exact commands, exit codes, counts

| Command | Exit | Result |
|---|---|---|
| `node .data/stage2_impl/pkg_a_test.mjs` | 0 | **17/17** |
| `node .data/stage2_impl/pkg_a_regression.mjs` | 0 | **7/7** |
| `node .data/stage2_impl/pkg_a_live_probe.mjs` | 0 | cold→`bootstrap_anchor_established`; 2nd→`VERIFIED`; broker `establish()`→`VERIFIED`; flags false |
| `node .data/stage2_impl/pkg_b_test.mjs` | 0 | **11/11** |
| `node .data/stage2_impl/pkg_b_e2e.mjs` | 0 | gen `…141→…158`, `sat_accepts_restarted:true` |
| `node .data/stage2_impl/pkg_c_test.mjs` | 0 | **15/15** |
| `node .data/stage2_impl/pkg_d_test.mjs` | 0 | **16/16** |
| `node .data/stage2_impl/cross_package_e2e.mjs` | 0 | **6/6** |
| `node --test tests/preparation/phase48Preparation.test.mjs` | 0 | **23/23** |
| `node --check` on all 4 changed files | 0 | syntax valid |

Totals: **102 assertions passed, 0 failed** across the isolated harnesses + 23/23 existing suite.

## 3. End-to-end chain verified (cross_package_e2e)
1. Live SAT signed evidence → MFX cold store → `bootstrap_anchor_established` (PKG-A).
2. Second live observation → `VERIFIED` (PKG-A) with `execution_authorized:false, purchase_capability:false`.
3. PKG-C binding evaluation against the evidence → `ok` (observational only); wrong generation → `preparation_session_generation_mismatch`.
4. Evidence is DEMO (`account_mode:DEMO, is_virtual:true`) — REAL prohibited.

## 4. Scenarios tested by coverage
- cold store, warm store, MFX restart, duplicate/replay, out-of-order (SAT rule), corrupt state, CSRF gate, binding mismatch/malformed/revoked/REAL, internal-error constant, disabled state.

## 5. Limitations / NOT tested live
- **No service restart** was performed: the running MFX pid 24820 and SAT pid 30520 still run pre-PKG code; live HTTP remains 401 unauth / disabled. PKG-E activation is gated on separate restart authorisation.
- SAT restart and BrowserOwner owner-ID churn were NOT exercised live (no restart allowed); covered by source analysis + SAT's unchanged ordering rule.
- No genuine DEMO purchase, proposal or execution was attempted.

## 6. Verdict
Cross-package integration: **B — PARTIALLY VERIFIED** for the live runtime (because activation/restart is gated), **A for the isolated corrected code paths**. Proceed to final independent audit with this explicit distinction.