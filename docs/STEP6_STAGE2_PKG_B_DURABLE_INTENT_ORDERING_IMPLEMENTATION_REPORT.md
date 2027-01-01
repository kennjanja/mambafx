# STEP 6 — STAGE 2 — PKG-B — DURABLE INTENT ORDERING IMPLEMENTATION REPORT

**Package:** PKG-B (fixes D-2 HIGH — MFX-restart intent-ordering deadlock)
**Date:** 2026-12-31
**Scope:** MFX `src/integration/satProxy.js` only. No SAT change, no route enablement, no execution.

---

## 1. Defect (reproduced/confirmed)

- `satProxy.js` `createSatProxy` closure: `_p4EventSeqCounter` in-memory (reset to 0 on MFX restart); `_p4SourceGeneration()` hard-coded `1`.
- SAT `account_selection_intent.py` (lines 426–437): rejects `source_generation < pending` ⇒ `stale_source_generation`; rejects equal-generation `event_seq <= pending` ⇒ `out_of_order_event`. `pending_account_target` is a singleton that is never cleared.
- ⇒ After an MFX restart the next intent (seq resets to 1, generation still 1) is rejected permanently. **D-2.**

## 2. Change (smallest safe correction)

File: `C:\Users\Administrator\mambafx\src\integration\satProxy.js`

- Adds `node:fs` / `node:path` requires.
- Replaces the in-memory/hard-coded helpers with a **durable, restart-safe** state model inside the same `createSatProxy` closure:
  - State path: `env.MAMBAFX_ACCOUNT_SELECTION_SEQ_STATE || <cwd>/data/mambafx_account_selection_seq_state.json` (never under `src/market_data/**`).
  - On first use, loads `{source_generation, event_seq}` if present; else defaults.
  - **Generation**: each process start derives `source_generation = max(prev+1, Date.now())` → strictly higher than any prior generation, so a restarted MFX is accepted as a newer generation (SAT rule line 431 only rejects lower).
  - **Sequence**: continues from the persisted `event_seq`.
  - **Atomic persist**: writes `<file>.tmp` then `renameSync`.
  - **Fail-safe**: missing/corrupt file → in-memory ordering still applies; exceptions are caught.

SAT's signature, freshness, and ordering checks are **unchanged** and remain mandatory. No counters reset, no ordering checks disabled, no history deleted, no second sync mechanism.

## 3. Test evidence (isolated temp state file, stub fetch, no network, no prod DB, no secret printed)

| Command | Exit | Result |
| --- | --- | --- |
| `node --check satProxy.js` | 0 | syntax valid |
| `node .data/stage2_impl/pkg_b_test.mjs` | 0 | **11/11 pass** |
| `node .data/stage2_impl/pkg_b_e2e.mjs` | 0 | restart: gen `1798736863419→…431`, seq `1→2`, **SAT-acceptable** |

PKG-B test cases (after fix):

- T1 first intent → 200, emitted, seq 1, generation finite; state file persisted.
- T2 second intent same gen → seq 2.
- T3 **simulated MFX restart** (fresh proxy on same state) → intent emitted; generation strictly higher; event_seq continued.
- T4 repeated restart → generation monotonic.
- T5 corrupt state file tolerated → still emits with positive generation.
- T6 missing CSRF → 403 (gate intact).
- T7 production state file NOT created by test.

## 4. Changed-file manifest

| File | Before | After |
|---|---|---|
| `C:\Users\Administrator\mambafx\src\integration\satProxy.js` | 31137 B / `29d22b5a7ae3c67ff976b1e01c8422503c88b0a556712efc9a77415f521732c1` | 33701 B / `9f01142a8ee2e60c3bc4ce096419620f47dd2db2e3adb5c7b13ad0faa5aaf7eb` |

SHA-256 after: `9f01142a8ee2e60c3bc4ce096419620f47dd2db2e3adb5c7b13ad0faa5aaf7eb` (33701 bytes).

## 5. Known limitations

- The state file is local to the MFX process's data dir. Independent of SAT's ordering (SAT remains authoritative).
- PKG-B does not address D-3 (binding wiring) or F-2/F-3.

## 6. Security analysis

- No secret exposure: the state file contains only `source_generation`, `event_seq`, `updated_at_ms`.
- A restarted MFX cannot *downgrade* generation (monotonic), cannot overwrite a newer target (higher generation accepted only if SAT's own rules allow), and replay/nonce protection is unchanged on SAT.
- No execution authority introduced.

## 7. Recommendation

Independent PKG-B acceptance review. Do not declare Stage 2 complete.
