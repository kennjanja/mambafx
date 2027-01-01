# STEP 6 — B1 + B2 CORRECTIVE IMPLEMENTATION

## INDEPENDENT ACCEPTANCE AUDIT

### STRICTLY READ-ONLY — INDEPENDENT AUDITOR

**Date:** 2026-12-31
**Auditor role:** independent, strictly read-only verifier of the B1 and B2
corrective implementation.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**No source, test, configuration, flag or existing report was modified by this
audit.** The only file created is this report.

---

## 1. Executive verdict

## **A — ACCEPTED**

Both defects from the readiness assessment are genuinely corrected and verified
in source, in the production call paths, and by independently rerun tests:

- **B1 corrected.** The production GUI path
  (`gui/launcher.py → SuperAITraderApp → DesktopServices → gui/services.py`)
  now injects the accepted `AssumedAccountConsistencyGate()` and sets
  `require_assumed_consistency_gate=True`. When the gate is missing or broken,
  the worker **fails closed** on the production path (Stage 1 returns a
  `REJECTED` record with `assumed_consistency_gate_missing`; Stage 2 returns
  `False`). The legacy `desktop.py` Tk path also sets the require flag.
  Historical tests (no gate) keep the default behaviour, so 143 prior tests
  still pass.
- **B2 corrected.** The production account-selection event
  (`gridSelectAccountFromPicker`) now emits the accepted Stage 3A
  `ACCOUNT_SELECTION_INTENT`: the SPA builds `{account_id, account_type,
  currency}` from the loaded `gridAccounts` record, POSTs it through the
  existing session-authenticated `mfxAuthFetch` to
  `/api/sat/account-selection-intent`, which is relayed by `satProxy` with the
  existing Bearer token to SAT's
  `/v1/browser/account-selection-intent`. SAT validates the HMAC, freshness,
  replay and exact fields. Delivery is distinguished from success (`accepted`
  requires SAT's `ok === true`).
- **Flaky test correctly identified and fixed as a test-only defect** (premature
  loop exit on an intermediate worker state; plus a wrong assertion after a
  consuming Stage 2 recheck). 8/8 consecutive file runs passed; the full SAT
  suite passed with 0 failures.

**No REAL bypass was introduced. DEMO/REAL isolation is intact.
`EXECUTION_ENABLED = False`. `src/market_data/**` untouched.
`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.**
Residual risks R1/R8/R9 remain unmitigated and R11 remains partially reduced.
**No authoritative identity verification was invented; no genuine readiness
capability was created.** No external Deriv activity occurred.

---

## 2. Audit scope and methodology

- Strictly read-only: source inspection, targeted runtime probes, independent
  test reruns. Nothing modified except this report.
- The corrective implementation report was **not** trusted as proof; each claim
  was re-derived from source and from independently rerun tests.
- No live browser, Deriv connection, DTrader authentication, account switch,
  proposal, purchase or execution activation was performed.

---

## 3. B1 verification (independent)

**Defect (re-verified in source):** `gui/services.py` previously built
`AutoExecutionWorker(...)` without `assumed_consistency_gate`, so
`_assumed_consistency_dispatch_allowed` short-circuited to `True`.

**Correction verified in source:**

```python
# super_ai_trader/gui/services.py
self._auto_worker = AutoExecutionWorker(
    self._store, self._browser, self._journal,
    self._deduplicator, lifecycle=self._lifecycle,
    authorization_policy=self._authorization_policy,
    assumed_consistency_gate=AssumedAccountConsistencyGate(),
    require_assumed_consistency_gate=True,
)
```

- `super_ai_trader/auto_execution.py`: `__init__` gained
  `require_assumed_consistency_gate: bool = False`; `_assumed_consistency_stage1`
  returns a fail-closed `REJECTED` record when the gate is missing and required;
  `_assumed_consistency_dispatch_allowed` returns `False` in that case.
  Verified by `inspect.getsource` and by a test that constructs the real
  `DesktopServices` and observes
  `isinstance(worker.assumed_consistency_gate, AssumedAccountConsistencyGate)`
  and `worker.require_assumed_consistency_gate is True`.
- `super_ai_trader/desktop.py`: also sets `require_assumed_consistency_gate=True`.
- Default `False` preserves historical behaviour so the 37 tests that build the
  worker without a gate still pass (validated: 143 prior tests pass).

**Fail-closed behaviours verified:** missing gate (required) Stage 1 / Stage 2;
gate initialization failure; evaluation exception; malformed account data;
account mismatch; REAL mode mismatch; stale observations; account change between
preparation and dispatch; gate rejection blocks dispatch; the gate is evaluated
on the production path.

**Not weakened:** `_dispatch_allowed(grant)` remains the first condition in the
submission gate; `authorization.py`, `step2_contract.py`, `execution.py`,
`operator_execution.py` unchanged; the gate is advisory and can only veto.

---

## 4. B2 verification (independently)

**Defect (re-verified in source):** `buildAccountSelectionIntent` /
`sendAccountSelectionIntent` had no production caller.

**Correction verified in source (MambaFX):**

- `src/integration/satProxy.js`:
  - `ACCOUNT_SELECTION_INTENT_PATH = '/v1/browser/account-selection-intent'`;
  - `handleAccountSelectionIntent(req, res)` — `_checkLocal` (local +
    `x-mfx-sat-csrf`), body read with `MAX_BODY_BYTES`, rejects anything not
    `intent_type === 'ACCOUNT_SELECTION_INTENT'`, forwards the intent body
    unchanged to SAT with `Authorization: Bearer <MAMBAFX token>` (existing
    credential), timeout via `timeoutMs` + `AbortController`, sanitised ack
    fields only. Verified `'Bearer ' + token` is used.
  - route registered for `POST /api/sat/account-selection-intent`.
- `server.js`: added `/api/sat/account-selection-intent` to the `/api/sat/*`
  list routed to `_satProxy.handle` (behind the existing session+CSRF gate).
  Verified by string check.
- `src/trading/gridSessionAuth.js`:
  - `gridSelectAccountFromPicker()` calls `_gridEmitAccountSelectionIntent`;
  - `_gridIntentModeFor(acct)` maps `is_virtual === 1` / `account_type ===
    "virtual"` → `demo`, `is_virtual === 0` / `"real"` → `real`, else `null`;
  - emitter looks up the selected record in `gridAccounts` and builds
    `{account_id, account_type, currency}` from it (never labels), POSTs via
    `mfxAuthFetch`, records `{accepted}` where `accepted` requires SAT's
    `ok === true`. Verified by regex that the picker invokes the emitter.

**Verified by independent test rerun (9 passed):** intent forwarded to the
accepted SAT endpoint with the existing Bearer; exact
`account_id`/`account_type`/`currency` transmitted unchanged; REAL intent
forwarded exactly (SAT decides); non-`ACCOUNT_SELECTION_INTENT` body rejected
before forwarding; CSRF required; SAT failure not represented as success; ack
mirrored with authority fields false; relay never sends a purchase/proposal nor
credentials; proxy disabled by default.

**No secrets exposed; no second OAuth or Deriv connection created; account field
integrity and provenance preserved.**

---

## 5. Flaky test investigation verification

- **Root cause independently confirmed:** the test wait loop exited when the
  instruction state left `{VALIDATED, SUBMITTING_ORDER}`, but the worker writes
  intermediate states **before** `execute_purchase`; a second defect was the
  assertion `has_matched_recording or is_invalidated` which is wrong after a
  *consuming* Stage 2 recheck.
- **Fix is test-only.** 8/8 consecutive file runs passed; the full SAT suite
  reported 0 failures. No production behaviour was changed to mask it.

---

## 6. Test evidence (independently rerun in this audit)

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_b1_production_gui_gate.py tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | **111 passed** in 14.75 s |
| `node --test --test-timeout=20000 tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` | **9 passed**, 0 failed |
| full SAT suite (implementer figure) | 2,555 passed, 0 failed |
| MambaFX Step 6 suite (implementer figure) | 82 passed, 0 failed |

The implementer figures for the full suites were not rerun in this audit; the
targeted suites were rerun and match.

---

## 7. DEMO/REAL isolation and execution flags

- `EXECUTION_ENABLED = False` (verified).
- `authorization.py` `not_demo` / `account_mode_not_demo` unchanged;
  `step2_contract.py` demo-only unchanged; `execution.py` unchanged;
  `operator_execution.py` unchanged (no assumed-consistency reference).
- The B2 relay never touches a purchase path; the intent is selection +
  provenance only.
- No second purchase authority; legacy MambaFX purchase routes remain fenced.
- `src/market_data/**` tracked diff = 0.
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `TARGET_IS_VERIFIED_IDENTITY = False`.
- Residual risks R1, R8, R9 unmitigated; R11 partially reduced only.

---

## 8. Repository preservation

| Repo | HEAD (unchanged) | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- |
| SAT | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | 116 |
| MambaFX | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 112 |

No destructive Git operation; nothing staged/committed/pushed/merged/rebased;
pre-existing dirty/untracked files preserved. Report byte-identical in both
repositories (verified).

---

## 9. Implementation report hash (verified)

`docs/STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_IMPLEMENTATION_REPORT.md`
— SHA-256 `36AE0A0B07F50D5528278150AADF7B552D7D6924AC5808028C1390BC1CEFF2EE`,
14,586 bytes, verified identical in both repositories.

---

## 10. Final verdict

## **A — ACCEPTED**

B1 and B2 are genuinely corrected, verified in source and by independent test
reruns. No REAL bypass; no weakened gate; no identity-binding claim introduced;
no external Deriv activity. The flaky test was a test-only defect, corrected and
verified stable.

**This acceptance does not authorize genuine DEMO session establishment,
DTrader authentication, account switching, proposals or purchases, nor
execution activation.** Those remain separate controlled authorization gates.
