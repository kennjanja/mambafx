# STEP 6 — STAGE 3C: FINAL ACCEPTANCE AUDIT
## Independent, Read-Only Acceptance Audit — MambaFX + Super AI Trader

**Audit type:** Independent, strictly read-only acceptance audit of the completed Stage 3C implementation in both repositories.
**Scope:** Stage 3C only. No source modification was performed during this audit. Stage 3D was NOT begun.

---

## 1. Independent verdict

**A — STAGE 3C COMPLETE AND ACCEPTED.**

After independent source inspection and independent test execution (not relying on the implementation report's numbers), all critical architecture, security, race, ownership and preservation requirements for Stage 3C are satisfied. The implementation is account-navigation only and preserves every required safety invariant.

Two low-severity, non-blocking observations are recorded for the record (Section 4/5); neither is a material defect and neither breaks a Stage 3C invariant (a second, atomic guard already enforces the single-flight invariant).

---

## 2. Baseline verification

### 2.1 SAT (`C:\Users\Administrator\super-ai-trader`)
- Branch: `step3-sat-contract-compatibility` (verified).
- HEAD: `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` (verified).
- Staged files: none.
- Modified tracked files: 8; untracked: 78 (before and after the audit, unchanged).

### 2.2 MambaFX (`C:\Users\Administrator\mambafx`)
- Branch: `step2-mambafx-orchestrator-integration` (verified).
- HEAD: `50a700b014e96a36346b319676c1262824340c06` (verified).
- Staged files: none.
- Modified tracked files: 36; untracked: 80; `src/market_data/**` diff: empty.

No forbidden git operation was used; no file was modified by the audit.

---

## 3. Source files inspected

### SAT (read/inspected directly)
- `super_ai_trader/account_selection.py` (full).
- `super_ai_trader/browser.py` (`_ACCOUNT_SELECTOR_JS`, `_ACCOUNT_SELECTED_JS`, `select_dtrader_account`, `_call_account_select`).
- `super_ai_trader/browser_owner.py` (`request_account_selection`, `is_browser_connected`).
- `super_ai_trader/server.py` (Stage C request/status routes, handlers, method allowlist).
- `super_ai_trader/account_selection_intent.py` (Stage A; unchanged).
- `super_ai_trader/account_selection_comparison.py` (Stage B; unchanged).
- `super_ai_trader/account_identity_evidence.py` (unchanged).
- `super_ai_trader/execution.py`, `super_ai_trader/authorization.py`, readiness/verifier modules (checked for Stage C references — none).
- Stage C test modules (`tests/test_step6_stage3_stage_c_account_selection.py`, `..._http.py`, `..._dtrader_selector.py`).

### MambaFX (inspected via read-only copy, then removed)
- `src/integration/accountSelectionIntent.mjs` (Stage A emitter; unchanged).
- `src/integration/browserOwnerClient.mjs` (GET-only read client; unchanged — no Stage C request path).
- `src/integration/browserOwnerSupervisor.mjs` (unchanged, no Stage C reference).

Confirmed: the actual code matches the Stage C implementation report. MambaFX has no Stage C control surface; its client remains strictly GET-only.

---

## 4. Architecture and browser-ownership findings

- **Single owner preserved.** Stage C drives only the existing server-owned `BrowserOwner` (`get_browser_owner` singleton in `account_selection._resolve_owner`). No second browser, second Deriv connection or OAuth integration is created. Confirmed.
- **Owner-thread execution.** `DerivBrowser.select_dtrader_account` runs its closure through `_call_account_select` → `_call`, which dispatches on the single command-queue worker thread and refuses re-entrant calls from the owner thread. Confirmed.
- **Ownership/lifecycle cannot be bypassed for normal operation.** `BrowserOwner.request_account_selection` requires `self._enabled`, `account_selection.feature_enabled()`, `self.state == RUNNING`, and `self._browser.connected`. Fail closed otherwise. Confirmed.
- **Feature flag disabled by default.** `feature_enabled()` requires `MAMBAFX_ACCOUNT_SELECTION_ENABLED=1` (env/.env), default `"0"`. Confirmed.
- **Disconnection / unhealthy / shutdown fail closed.** Owner not RUNNING or browser not connected → `BROWSER_DISCONNECTED`; startup/shutdown paths do not advance a selection. Confirmed.
- **No arbitrary URL navigation, no general-purpose control API.** The target is a closed-schema in-memory dict (only `event_id, account_id, account_type, currency, source_generation, event_seq` allowed); any extra key (url, handle, selector, browser command) is rejected. `_call_account_select` is a single-closure helper used only by `select_dtrader_account`. Confirmed.
- **No purchase/proposal/execution reachable.** `AccountSelectionService` and `BrowserOwner` expose no `buy/purchase/propose/execute/submit_order/click_buy/arm` methods; `select_dtrader_account` only performs DOM reads, one bounded `el.click()` on a selector item, and a DOM re-read. Confirmed.

### Low-severity observation (OBS-1, non-blocking)
`AccountSelectionService.request_account_selection` uses a check-then-set single-flight (`if not self._in_flight.is_set(): self._in_flight.set()`), which is not atomic. However, the `BrowserOwner.request_account_selection` guard (`_selection_in_flight`) IS atomic under `self._lock` and rejects a concurrent second navigation as `operation_in_flight`, so the single-flight invariant is still enforced. In a 15-trial × 6-way concurrent burst probe, max navigation dispatch observed was 1. Severity: Low (defense-in-depth note only; no invariant violated).

### Low-severity observation (OBS-2, non-blocking)
In `BrowserOwner.request_account_selection`, the call `select_fn(target, gate_lock=..., allowed=...)` is wrapped in `except TypeError:` that retries `select_fn(target)`. With the real `DerivBrowser.select_dtrader_account` signature (which accepts those kwargs), a `TypeError` raised from inside the method would be swallowed and a second bare call attempted. The real method itself catches broad `Exception` internally and returns a structured dict, so this is a robustness nit rather than an exploitable path. Severity: Low.

---

## 5. Exact-account selection findings

- **Exact 3-field requirement.** The selector match requires simultaneous equality on `account_id` + `account_type` (`demo`/`real`) + `currency`. No mode-only or prefix match; never selects "any DEMO"/"any REAL". Confirmed.
- **Host validation.** `_is_smarttrader_host(url)` gates on `dtrader.deriv.com` / `dsmarttrader.deriv.com` (exact hostname, not substring). Off-host → `TARGET_UNAVAILABLE` (`not_on_dtrader_host`). Confirmed.
- **Unknown/changed UI fail closed.** Missing selector → `TARGET_UNAVAILABLE` (`selector_not_found`); malformed items → `AMBIGUOUS_SELECTION`; unreadable probe → `TARGET_UNAVAILABLE`. Confirmed.
- **Ambiguous rejected.** Multiple exact matches → `AMBIGUOUS_SELECTION`; no click. Confirmed.
- **Unavailable rejected; no fallback.** Zero exact matches → `TARGET_UNAVAILABLE`; never clicks a different account. Confirmed.
- **Click alone is not success.** After the click the method re-reads the selected state (`_ACCOUNT_SELECTED_JS`) and requires the selected entry to reflect all three fields; otherwise `FAILED` (`selector_not_reflecting_target`, `clicked=True`). Confirmed.
- **No injection.** Target values are only compared (string normalisation), never interpolated into selector/script text; the click script uses only the matched integer index. Confirmed.
- **Bounded timeouts.** The owner-thread dispatch uses `_call_account_select(..., timeout=timeout)` (default 30s; `BrowserError` → `TIMEOUT`). Confirmed.

**DOM-evidence sufficiency:** the DOM probe establishes that the DTrader account *selector display* currently marks the exact target entry as selected. This is UI/DOM display confirmation only. It is NOT, and is explicitly documented as NOT, independent Deriv identity verification — the Stage C success is `SELECTED_UNVERIFIED`, and `DERIV_ACCOUNT_IDENTITY` remains `UNAVAILABLE`.

---

## 6. Single-flight and race-condition findings

Independently probed (controlled doubles, no live Deriv):
- **Concurrent requests:** one proceeds, others rejected as `operation_in_flight`; navigation dispatch = 1. Confirmed.
- **Duplicate requests:** a repeated identical request that is still the current target is re-evaluated, never a stale match; duplicate completion cannot overwrite because of the commit guard. Confirmed by the test suite and probe.
- **Conflicting/older requests:** older/conflicting target rejected as `SUPERSEDED`; newer status preserved. Confirmed by probe (`SELECTED_UNVERIFIED` retained after an old-target request).
- **Newer target superseding older:** re-read before acting, during navigation and before verification; a change during navigation → `SUPERSEDED` (`target_changed_during_selection`). Confirmed by probe.
- **Late completion of an old request:** `_commit_terminal` refuses to overwrite when `current_key` no longer matches the latest target. Confirmed.
- **Session-generation change:** two observations on different generations → `UNSTABLE_OBSERVATION`. Confirmed by probe.
- **Owner shutdown during selection:** owner not RUNNING → `BROWSER_DISCONNECTED`. Confirmed.
- **Stale status updates:** `status()` reports the last committed terminal result (not a transient/ rejected in-flight state). Confirmed.

An older operation cannot overwrite a newer target's status or report a false current selection.

---

## 7. Stage A and Stage B integration findings

- **Stage A unchanged and not weakened.** `account_selection_intent.py` (HMAC validation, nonce replay, atomic `BEGIN IMMEDIATE` check-and-write, generation/event_seq ordering, latest accepted target) is byte-identical to the documented baseline. Stage C only reads the latest accepted target (`get_intent_processor().status()["pending_target"]`) and never mutates Stage A state.
- **Stage B unchanged and reused.** `account_selection_comparison.py` is byte-identical. Constants verified: `DEFAULT_MAX_OBSERVATION_AGE_MS = 30_000`, `MAX_SKEW_MS = 5_000`, `REQUIRED_STABLE_OBSERVATIONS = 2`. Stage C's `_verify_selection` invokes the Stage B `AccountSelectionComparisonService.evaluate()` and maps `MATCHED` → `SELECTED_UNVERIFIED` (observation agreement only), `MISMATCHED` → `ACCOUNT_MISMATCH`, `UNSTABLE`/`STALE`/`UNCONFIRMED`/`INVALID_OBSERVATION` → `UNSTABLE_OBSERVATION`, `DISCONNECTED` → `BROWSER_DISCONNECTED`, `NO_TARGET` → `TARGET_UNAVAILABLE`.
- Stage C does NOT replace Stage B with weaker DOM-only confirmation: the DOM confirmation in `select_dtrader_account` is only a navigation gating step; final success still requires the Stage B two-observation comparison, and `MATCHED` explicitly means observation agreement only.

---

## 8. HTTP and authorization findings

- `POST /v1/browser/account-selection-request`: bearer auth (`authorized()`), loopback-only (`_is_loopback_host`, else 403), no query (else 400), feature gate (default OFF → 503 `account_selection_disabled`), closed schema (only `target` allowed; extra fields → 400), invalid target → 400. Returns 200 only for `SELECTED_UNVERIFIED`, else 409.
- `GET /v1/browser/account-selection-execution-status`: bearer auth, loopback-only, GET only, no query; returns the safety envelope.
- Method allowlist: non-allowed methods → 405 (GET/POST mismatch; PUT/DELETE/PATCH rejected on all Stage C and Stage A/B routes).
- No credentials or secrets in responses/logs; no arbitrary browser-command endpoint; no endpoint arms SAT or authorizes execution; no status response implies identity verification (all enforce `deriv_account_identity="UNAVAILABLE"`, `comparison_is_identity_verification=false`, `target_is_verified_identity=false`, `execution_authorized=false`, `purchase_capability=false`, `account_binding_status="OPEN — EXTERNAL"`).
- Independently tested POST/GET behavior, unauthorized access (401), loopback, method rejection and the closed schema (see Section 10).

---

## 9. Safety-invariant findings

Every Stage C response/status/error envelope preserves:
`deriv_account_identity = "UNAVAILABLE"`, `comparison_is_identity_verification = false`, `target_is_verified_identity = false`, `execution_authorized = false`, `purchase_capability = false`, `account_binding_status = "OPEN — EXTERNAL"`. Confirmed in source and by probe.

- SAT remains DISARMED (`authorization.AuthorizationPolicy` default; no Stage C path arms it).
- REAL remains disabled (`execution.EXECUTION_ENABLED = False`).
- No TestSessionAuthorization is minted by Stage C.
- Production readiness verifier is NOT modified and does NOT reference Stage C — grep of readiness/execution/authorization modules found zero Stage C / BrowserOwner references, so an apparent successful selection cannot be consumed by production readiness or execution authorization logic.
- No genuine DEMO purchase is authorized; no proposal/purchase/execution capability was introduced.
- Account navigation does not close `DERIV-AUTH-ACCOUNT-BINDING-001` (remains OPEN — EXTERNAL).

---

## 10. Independent test execution (commands and actual results)

All tests were executed by the auditor. All use controlled test doubles; no live Deriv account, no real browser, no trade.

### 10.1 Stage C focused suites
```
python -m pytest tests/test_step6_stage3_stage_c_account_selection.py \
  tests/test_step6_stage3_stage_c_account_selection_http.py \
  tests/test_step6_stage3_stage_c_dtrader_selector.py -q -p no:cacheprovider
→ 74 passed, exit 0
```
(On the first auditor run, one HTTP test hit a transient `ConnectionAbortedError` in the test harness socket; the Stage C HTTP suite then passed 14/14 in 3 consecutive re-runs and the combined 74 passed cleanly — a non-deterministic test-harness socket timing artifact, not a product defect. The isolated test passed 3/3.)

### 10.2 Stage C + Stage 2/3A/3B regression
```
python -m pytest tests/test_step6_stage3_stage_c_account_selection.py \
  tests/test_step6_stage3_stage_c_account_selection_http.py \
  tests/test_step6_stage3_stage_c_dtrader_selector.py \
  tests/test_step6_stage2_browser_owner.py \
  tests/test_step6_stage2_observation_endpoints.py \
  tests/test_step6_stage2_observation_http.py \
  tests/test_step6_stage3_stage_a_account_selection_intent.py \
  tests/test_step6_stage3_stage_a_account_selection_intent_http.py \
  tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py \
  tests/test_step6_stage3_stage_b_account_selection_comparison.py -q -p no:cacheprovider
→ 206 passed, exit 0
```

### 10.3 Complete SAT suite
```
python -m pytest tests/ -q -p no:cacheprovider
→ 2373 passed, exit 0
```

### 10.4 MambaFX Stage A/B + BrowserOwner client
```
node --test tests/integration/accountSelectionIntent.test.mjs \
  tests/integration/step6Stage2BrowserOwnerClient.test.mjs
→ 15 pass, 0 fail, exit 0
```

### 10.5 MambaFX market-data boundary
```
node --test tests/integration/derivMarketDataService.test.mjs \
  tests/integration/phase3MarketDataMigration.test.mjs
→ 34 pass, 0 fail, exit 0
```

No pre-existing failures were observed. No skipped/expected-fail substitution was used as a pass.

---

## 11. Preservation evidence

- SAT branch `step3-sat-contract-compatibility` and HEAD `639da7ef…` unchanged before/after audit; 0 staged; 8 modified tracked (same set); 78 untracked (unchanged). The 4 Stage C source/test files and the Stage C implementation report are the only Stage C additions.
- MambaFX branch `step2-mambafx-orchestrator-integration` and HEAD `50a700b0…` unchanged; 0 staged; 36 modified tracked (unchanged); 80 untracked (unchanged); `src/market_data/**` diff empty.
- Stage A/B/evidence critical files unchanged (byte-identical to baseline): `account_selection_intent.py`, `account_selection_comparison.py`, `account_identity_evidence.py`, `lifecycle.py`, `store.py`, `step2_contract.py`.
- Existing implementation reports were not overwritten: `docs/STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_IMPLEMENTATION_REPORT.md` in both repos is byte-identical, SHA-256 `EE0C1736F06674CDCDB33387A8B01664460CB35C4D51DFD235E48C344B64EF9C`, size `22618` bytes (matches expected).
- No source/test/config modification was caused by this audit (temp inspection copies were created inside the workspace and removed).

---

## 12. Known limitations and unresolved external dependencies

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL. Account navigation is not identity verification.
- The DTrader selector probe depends on `data-testid="dt_account_selector_item"` and its `data-*` attributes; if the live DTrader UI changes, the probe fails closed (`TARGET_UNAVAILABLE`). Selector stability against the live DTrader UI was not exercised (no live Deriv connection in this audit, by requirement).
- No genuine DEMO testing or purchase was performed (not authorized for Stage 3C).
- Feature is disabled by default (`MAMBAFX_ACCOUNT_SELECTION_ENABLED=1` required).
- Observations OBS-1 (non-atomic service-level single-flight check, mitigated by the atomic BrowserOwner guard) and OBS-2 (broad `except TypeError` retry in BrowserOwner.request_account_selection) are low-severity, non-blocking.

---

## 13. Audit report integrity

This audit report is written byte-identically to both repositories:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_FINAL_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_FINAL_ACCEPTANCE_AUDIT.md`

The report's own SHA-256 and byte size are recorded in the accompanying delivery confirmation (a file cannot embed its own hash); both copies are byte-identical.

---

**STOP.** Verdict A. Do not begin Stage 3D. Do not modify implementation. Do not perform genuine DEMO testing or purchases. Do not enable REAL trading. Do not close the external identity-binding dependency. Stage 3D awaits the user's separate authorization.
