# STEP 6 — B1 + B2 CORRECTIVE IMPLEMENTATION REPORT
## Production DEMO Gate Integration and MambaFX Account-Selection Intent Integration

**Date:** 2026-12-31
**Status:** B1 and B2 implemented; tests and regressions pass. Independent
acceptance audit is a separate next step. No acceptance verdict is issued here.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

---

## 1. Baseline repository evidence

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 11 | 104 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 100 |

All pre-existing dirty/untracked files preserved. No destructive Git operation;
nothing staged/committed/pushed/merged/rebased. `src/market_data/**` untouched
(tracked diff = 0).

Assessment reviewed:
`docs/STEP6_GENUINE_DEMO_SESSION_PREPARATION_SAFETY_READINESS_ASSESSMENT.md`
SHA-256 `2C6731C25B56A8994DD9B8B625EEF941D1157AF78AFF8967A84DBF24BD94B621` —
verified identical in both repositories before any change.

---

## 2. B1 original defect

`super_ai_trader/gui/services.py` constructed:

```python
self._auto_worker = AutoExecutionWorker(
    self._store, self._browser, self._journal,
    self._deduplicator, lifecycle=self._lifecycle,
    authorization_policy=self._authorization_policy,
)
```

— **without** `assumed_consistency_gate`. In that state
`_assumed_consistency_dispatch_allowed` short-circuits (`gate is None → True`),
so the accepted `ASSUMED-ACCOUNT-CONSISTENCY-V1` gate did not participate in
the production GUI worker path. Only the legacy `desktop.py` Tk path injected it.

---

## 3. B1 source changes

### `super_ai_trader/auto_execution.py`

- `AutoExecutionWorker.__init__` gains
  `require_assumed_consistency_gate: bool = False`, stored as
  `self.require_assumed_consistency_gate`.
- `_assumed_consistency_stage1` — when `gate is None` and the flag is required,
  returns a fail-closed record (`matched=False`,
  `reason="assumed_consistency_gate_missing"`, `execution_scope="DEMO"`,
  `deriv_auth_account_binding="OPEN — EXTERNAL"`, authority flags False)
  instead of `None`.
- `_assumed_consistency_dispatch_allowed` — when `gate is None` and the flag is
  required, returns **False** (no click) instead of `True`.

Default stays `False`, so the 37 historical tests that build the worker without
a gate keep the historical behaviour. The production paths set it `True`.

### `super_ai_trader/gui/services.py` (production GUI path)

```python
from ..assumed_account_consistency import AssumedAccountConsistencyGate

self._auto_worker = AutoExecutionWorker(
    self._store, self._browser, self._journal,
    self._deduplicator, lifecycle=self._lifecycle,
    authorization_policy=self._authorization_policy,
    assumed_consistency_gate=AssumedAccountConsistencyGate(),
    require_assumed_consistency_gate=True,
)
```

### `super_ai_trader/desktop.py` (legacy Tk path)

Added `require_assumed_consistency_gate=True` alongside the existing gate
injection.

---

## 4. B1 production call-path verification

```
gui/launcher.py → SuperAITraderApp → DesktopServices
  → gui/services.py _build() → AutoExecutionWorker(
        assumed_consistency_gate=AssumedAccountConsistencyGate(),
        require_assumed_consistency_gate=True)
  → Stage 1: _record_assumed_consistency → _assumed_consistency_stage1
  → Stage 2: submission_gate = _dispatch_allowed(grant)
                            AND _assumed_consistency_dispatch_allowed(...)
```

Verified by a test that constructs the real `DesktopServices` and inspects the
built worker: `isinstance(worker.assumed_consistency_gate,
AssumedAccountConsistencyGate)` and
`worker.require_assumed_consistency_gate is True`.

---

## 5. B1 tests and results

`tests/test_step6_b1_production_gui_gate.py` — **20 passed**.

Covered: production GUI source injects the gate + require flag; real
`DesktopServices` builds the worker with the gate; legacy Tk path also requires
it; missing gate fails closed on the production path (Stage 1 and Stage 2);
missing gate without `require` keeps the historical behaviour; gate rejection
blocks; valid DEMO accepted and evaluated; gate initialization failure fails
closed; evaluation exception fails closed; malformed account data; account
mismatch; REAL mode mismatch; stale observations; account change between
preparation and dispatch; operator controller has no assumed-consistency
reference; `EXECUTION_ENABLED` False; `step2_contract` demo-only; `authorization`
`not_demo`/`account_mode_not_demo` refusals intact.

---

## 6. B2 original defect

`src/integration/accountSelectionIntent.mjs` defines
`buildAccountSelectionIntent` / `sendAccountSelectionIntent`, but **no
production code invoked them** — their only reference was that module's own
test. The production account-selection event never emitted the Stage 3A
`ACCOUNT_SELECTION_INTENT`, so the SAT Stage A `pending_target` (the D1 source
of the DEMO target account) was never populated by the real MambaFX workflow.

---

## 7. B2 source changes

### `src/integration/satProxy.js`

- Added `ACCOUNT_SELECTION_INTENT_PATH = '/v1/browser/account-selection-intent'`.
- Added `handleAccountSelectionIntent(req, res)`: `_checkLocal` (local +
  `x-mfx-sat-csrf`), JSON body read with `MAX_BODY_BYTES`, rejects anything
  that is not `intent_type === 'ACCOUNT_SELECTION_INTENT'`, forwards the
  **intent body unchanged** to SAT with `Authorization: Bearer <MAMBAFX token>`
  (existing credential — no new connection), timeout via the existing
  `timeoutMs` + AbortController, and mirrors only sanitised acknowledgement
  fields (`status`, `reason`, `event_id`, `intent_type`, `sync_status`,
  `target_is_verified_identity`, `execution_authorized`, `purchase_capability`,
  `error`).
- Registered route `POST /api/sat/account-selection-intent` in `handle`.

### `server.js`

- Added `/api/sat/account-selection-intent` to the list of `/api/sat/*` paths
  routed to `_satProxy.handle` (they sit behind the existing session+CSRF gate).

### `src/trading/gridSessionAuth.js` (production selection event)

- `gridSelectAccountFromPicker()` now calls
  `_gridEmitAccountSelectionIntent(sel.value)` after the existing
  `localStorage` write.
- `_gridIntentModeFor(acct)` maps the loaded account (`is_virtual === 1` /
  `account_type === "virtual"` → `demo`; `is_virtual === 0` / `"real"` →
  `real`; unknown → `null`, no intent).
- `_gridEmitAccountSelectionIntent(id)` looks the selected account up in
  `gridAccounts`, builds `{account_id, account_type, currency}` from that
  record (never from labels), and POSTs it via the existing `mfxAuthFetch` to
  `/api/sat/account-selection-intent`. It records
  `window.__mfxLastAccountSelectionIntent = {accepted, http, event_id, at}`
  where `accepted` requires SAT's `ok === true`; a transmission attempt is
  never rendered as synchronization success.

---

## 8. B2 production call-path verification

```
gridSelectAccountFromPicker (user selection event)
  → _gridEmitAccountSelectionIntent(accountId)
  → gridAccounts lookup → {account_id, account_type, currency}
  → mfxAuthFetch → POST /api/sat/account-selection-intent (session + CSRF)
  → server.js → _satProxy.handle → handleAccountSelectionIntent
  → POST SAT /v1/browser/account-selection-intent (Bearer MAMBAFX token)
  → SAT Stage 3A validation (HMAC, freshness, replay, revocation, exact fields)
```

Verified by source inspection and by tests.

---

## 9. B2 tests and results

`tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` —
**9 passed** (Node `--test`).

Covered: intent forwarded to the accepted SAT endpoint with the existing Bearer;
exact `account_id`/`account_type`/`currency` transmitted unchanged; REAL intent
forwarded exactly (SAT decides); non-`ACCOUNT_SELECTION_INTENT` body rejected
before forwarding; CSRF required; SAT failure not represented as success;
SAT acknowledgement mirrored (`accepted` only when `ok === true`, authority
fields false); relay never sends a purchase/proposal nor forwards credentials;
proxy disabled by default (no intent route when
`MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` is unset).

SPA-side emission verified by source inspection: `_gridEmitAccountSelectionIntent`
and `_gridIntentModeFor` present, the picker invokes the emitter.

---

## 10. Flaky test investigation

**Reported symptom:** `test_matching_demo_target_stage1_passes_and_grant_is_minted`
passed in isolation but failed ~17–25 % in the full file.

**Root cause (found, not a sleep/suppression fix):**

1. The test's wait loop broke when the instruction state left
   `{VALIDATED, SUBMITTING_ORDER}`. The worker writes **intermediate** states
   (`VERIFYING_ACCOUNT`, `CONFIGURING_CONTRACT`, `VERIFYING_CONTRACT`,
   `SUBMITTING_ORDER`, …) **before** it reaches `execute_purchase`. The loop
   therefore exited mid-cycle and asserted on `execute_purchase.call_count`
   before the call existed.
2. A second, smaller defect: the assertion
   `has_matched_recording or is_invalidated` is wrong for a *successful* Stage 2
   recheck, which consumes the recording (`has_matched_recording → False`,
   `is_invalidated → False`).

**Fix (test-only):** wait for a genuinely **terminal** state set
(`EXECUTED`, `REJECTED`, `CANCELLED`, `EXPIRED`, `FAILED`,
`EXECUTION_UNCERTAIN`) or the purchase call; and assert
`self.assertFalse(self.gate.is_invalidated)` for the matched path.

**Result:** 8/8 consecutive runs of the file pass (32 passed each). The full
SAT suite then passed with 0 failures. **No production implementation
behaviour was changed for this; it was purely a test reliability defect.**

---

## 11. Full regression results

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_b1_production_gui_gate.py -q` | 20 passed |
| `python -m pytest tests/test_step6_stage4b_assumed_account_consistency.py -q` | 59 passed |
| `python -m pytest tests/test_step6_stage4b_worker_desktop_integration.py -q` | 32 passed |
| those three combined, 6 consecutive runs | 111 passed each (0 failed) |
| `python -m pytest tests/test_authorization.py test_authorization_integration.py test_authorization_race.py test_auto_execution.py test_phase17_operator_execution.py -q` | 102 passed |
| `python -m pytest tests` (full SAT suite) | **2,555 passed in 241.00 s, 0 failed** |
| `node --test tests/integration/step6*.test.mjs --test-timeout=20000` (MambaFX) | **82 passed, 0 failed** |

No failures hidden or relabelled.

---

## 12. Execution-safety verification

- `EXECUTION_ENABLED = False` (verified after the change).
- `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`, `TARGET_IS_VERIFIED_IDENTITY = False`,
  `EXECUTION_AUTHORIZED = False`, `PURCHASE_CAPABILITY = False` (unchanged).
- `authorization.py` DEMO-only refusals and `step2_contract.py` demo-only rule
  unchanged; `execution.py` unchanged; `operator_execution.py` unchanged and
  has no assumed-consistency reference.
- The consistency gate is advisory and can only veto; it never grants authority.
- No REAL bypass introduced; REAL remains prohibited.
- Legacy MambaFX purchase routes remain fenced; no second purchase authority;
  no second OAuth/Deriv connection; `src/market_data/**` untouched.

---

## 13. Identity-binding status (unchanged)

- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `ASSUMED-ACCOUNT-CONSISTENCY-V1` remains assumption-based, advisory,
  fail-closed, DEMO-only: `establishes = observation_match`,
  `does_not_establish = authoritative_deriv_identity`.
- No authoritative identity verification was invented, no genuine readiness
  capability created, no issuer introduced. HMAC is not treated as Deriv
  identity attestation; enumeration is not selected-account proof; BrowserOwner
  observation is not authoritative identity; `MATCHED` is not identity
  verification; no atomic identity-to-purchase binding is claimed.
- Successful B2 intent delivery does **not** prove the BrowserOwner DTrader
  account is the same account.

---

## 14. Residual-risk status (unchanged)

- R1 — unmitigated.
- R8 — unmitigated.
- R9 — unmitigated.
- R11 — partially reduced only (accepted exposure preserved: `_submission_lock`
  vs `BrowserOwner._lock`, cross-process serialization not established, final
  observation not age-bounded to the click).

B1/B2 do not resolve these residual risks.

---

## 15. Files changed / deliberately untouched

**SAT changed:**
- `super_ai_trader/auto_execution.py`
- `super_ai_trader/gui/services.py`
- `super_ai_trader/desktop.py`
- `tests/test_step6_b1_production_gui_gate.py` (new)
- `tests/test_step6_stage4b_worker_desktop_integration.py` (flaky-test fix only)

**MambaFX changed:**
- `server.js`
- `src/integration/satProxy.js`
- `src/trading/gridSessionAuth.js`
- `tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` (new)

**Deliberately untouched:** `src/market_data/**`, `execution.py`,
`authorization.py`, `step2_contract.py`, `operator_execution.py`,
`account_selection*.py`, `browser*.py`, `productionReadinessGuard.mjs`,
`accountIdentityVerifier.mjs`, all existing accepted reports, credentials,
tokens, database data.

---

## 16. Git preservation evidence

No `git reset`/`clean`/`checkout`/`restore`/`stash`; nothing staged, committed,
pushed, merged or rebased. Pre-existing dirty and untracked files preserved;
temporary helper files removed. HEADs unchanged in both repos.

---

## 17. SHA-256 and file size

This report is authored byte-identically in:
- `C:\Users\Administrator\mambafx\docs\STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_IMPLEMENTATION_REPORT.md`

Identity verified after writing with `Get-FileHash -Algorithm SHA256` and
`Length`. The digest is not embedded (so the copies stay byte-identical).

---

## 18. No live Deriv activity confirmation

No Deriv connection, no DTrader authentication, no account switch, no credential
creation/refresh, no Deriv request, no proposal, no purchase, no execution
activation, no genuine DEMO testing occurred. All tests were in-process with
fakes/mocks. `EXECUTION_ENABLED = False` before and after.

---

## 19. Next step

Independent, strictly read-only acceptance audit is required and must issue its
own A/B/C verdict. This report does not self-certify acceptance.