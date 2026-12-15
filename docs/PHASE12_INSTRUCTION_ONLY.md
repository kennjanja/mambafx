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
