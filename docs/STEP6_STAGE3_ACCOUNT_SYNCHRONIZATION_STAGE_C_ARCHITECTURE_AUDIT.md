# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE C — BROWSEROWNER ACCOUNT-SELECTION CAPABILITY
### ARCHITECTURE AND DEPENDENCY AUDIT — STRICTLY READ-ONLY

**Date:** 2026-12-30
**Type:** strictly READ-ONLY architecture and dependency audit. No source, test, config,
dependency, database or previous report was modified.
**Repos audited:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 0. Audit verdict and authorization status

**Feasibility: FEASIBLE with a narrowly scoped, feature-gated, single-flight BrowserOwner
capability `request_account_selection(target)`.**

**IMPORTANT STATUS NOTE (recorded faithfully):** Stage C has already been implemented and
independently accepted (see section 12). This document is the requested *architecture and
dependency audit*, produced strictly read-only against the **current** repository state, which
already contains that implementation. The design below is therefore grounded in the actual
code present in both repositories; where the audit was asked to assess "proposed" behaviour, it
documents the behaviour that the existing, accepted implementation provides, mapping each
requirement to the concrete code and constants that satisfy it.

**RECOMMENDED IMPLEMENTATION AUTHORIZATION STATUS: NOT GRANTED BY THIS DOCUMENT.**
This is an audit only. No Stage C implementation is being authorized or performed here.
Stage D MUST NOT begin. Stage D (recovery hardening) already exists in the tree as a separately
authorized later stage; it is outside this audit's scope and is not re-authorized here.

Accepted baseline preserved:
- Stage A: **A — COMPLETE AND ACCEPTED**.
- Stage A Corrective 1: **A — D-1 RESOLVED AND ACCEPTED**.
- Stage B: **A — COMPLETE AND ACCEPTED**.

---

## 1. Existing architecture findings

### 1.1 BrowserOwner (SAT, `super_ai_trader/browser_owner.py`)
- **Single owner.** `BrowserOwner` is the ONE authoritative owner of the Deriv browser. A
  cross-process Windows named mutex (`CrossProcessOwnership`, prefix `MFX_BrowserOwner_`,
  derived from the resolved profile directory) enforces exactly one owner per profile.
- **Lifecycle state machine:** `STOPPED -> STARTING -> RUNNING -> DEGRADED -> CLOSING -> STOPPED`,
  plus `FAILED` for unrecoverable init/ownership failures. A `threading.RLock` guards state.
- **Identity/generation:** `owner_id` (uuid hex) and `generation` (int). On each `start()`,
  `generation` is incremented and prior identity evidence for the old generation is durably
  revoked. `is_browser_connected()` is `True` only when the browser is connected AND state is
  `RUNNING`.
- **Read-only observations:** `observe_health`, `observe_session`, `observe_account_display`,
  `observe_account_identity`, `observe_dtrader_config`, `observe_snapshot`, plus `status()` —
  all monotonic-sequence, masked, no credentials.
- **Health monitor:** conservative background loop flips to `DEGRADED` on crash/disconnect/page
  close/session expiry.
- **Stage C capability:** `BrowserOwner.request_account_selection(target)` — feature-gated,
  single-flight (`self._selection_in_flight` guarded by `self._lock`), delegates to the owned
  browser's bounded `select_dtrader_account`.

### 1.2 Account-selection orchestration (SAT, `super_ai_trader/account_selection.py`)
- `AccountSelectionService` owns the lifecycle states:
  `DISABLED`, `IDLE`, `VALIDATING_TARGET`, `WAITING_FOR_BROWSER`, `SELECTING_ACCOUNT`,
  `VERIFYING_SELECTION`, `SELECTED_UNVERIFIED` (the ONLY success), plus terminal
  `SUPERSEDED`, `TARGET_UNAVAILABLE`, `AMBIGUOUS_SELECTION`, `BROWSER_DISCONNECTED`,
  `TIMEOUT`, `UNSTABLE_OBSERVATION`, `ACCOUNT_MISMATCH`, `FAILED`.
- **Single-flight:** atomic check-and-set of `self._in_flight` (a `threading.Event`) under
  `self._lock`; concurrent request -> `STATE_FAILED` reason `operation_in_flight`. This is a
  second, atomic guard in addition to the BrowserOwner-level `_selection_in_flight`.
- **Target authority:** the durable Stage A latest accepted target (via
  `account_selection_intent`) is always re-read; a caller-supplied target is re-validated and
  rejected (`caller_target_not_latest`) if it does not match the durable latest. Ordering guard
  `_is_newer_key` prevents an older/conflicting generation from replacing a newer current.
- **Supersession:** re-checked before selection, again after navigation, and before
  verification (`target_superseded_before_selection`, `target_changed_during_selection`,
  `target_superseded_during_verification`).
- **Cooldown:** a failed unreachable target on the same `(owner_id, generation, target)` is
  put on a short cooldown to avoid manual-switch loops.
- **Verification:** `_verify_selection` calls the Stage B comparison service and maps
  `MATCHED -> SELECTED_UNVERIFIED` (reason `observation_match`); otherwise explicit terminal
  states. This is observation agreement only — never identity verification.
- **Durable op records (Stage 3D):** an `IN_PROGRESS` record is persisted before the browser
  action; `recover_on_startup()` marks interrupted operations `INTERRUPTED` (never success)
  and reconciles via fresh observations + Stage B — it never replays a navigation.

### 1.3 DTrader selector mechanism and evidence (SAT, `super_ai_trader/browser.py`)
- **Read-only probe `_ACCOUNT_SELECTOR_JS`** enumerates `[data-testid="dt_account_selector_item"]`
  entries, reading `data-account-id`/`data-loginid`, `data-account-type`/`data-account-mode`,
  `data-currency`, and a selected flag (`data-selected === 'true'` or `selected` class). It
  never clicks or mutates. `_ACCOUNT_SELECTED_JS` reads the currently selected entry.
- **Bounded navigation `DerivBrowser.select_dtrader_account(target, ...)`:** runs ONLY on the
  browser owner thread via `_call_account_select` (same re-entrancy guard, submission gate and
  timeout as the rest of `DerivBrowser`). Boundaries: in-memory validated target only (no URL,
  no handle); only acts on a page whose host is the DTrader terminal (`_is_smarttrader_host`);
  requires an **unambiguous exact 3-field match** on account_id + account_type + currency
  simultaneously; never selects a different account as a fallback.
- **Selector compatibility gate:** `account_selector_compat.classify_selector_probe` rejects
  an unknown/changed selector structure or version (`SUPPORTED_SELECTOR_VERSION =
  "dt_account_selector_v1"`), and incomplete per-item fields, fail-closed and blocks selection.
- **Post-click confirmation:** after clicking the matched entry it re-reads
  `_ACCOUNT_SELECTED_JS`; it never trusts the click — only a DOM confirmation reflecting the
  exact target returns `SELECTING_ACCOUNT` (observation still required by Stage B).

### 1.4 SAT HTTP surface (`super_ai_trader/server.py`)
- `POST /v1/browser/account-selection-request` -> `request_account_selection()`:
  bearer auth (401), loopback-only (403), no query (400), feature gate default OFF
  (503 `account_selection_disabled`), closed request schema (only optional `target`,
  size <= 4096, no URL/handle/selector/browser-command field), re-validated caller target;
  response 200 only when `SELECTED_UNVERIFIED`, else 409.
- `GET /v1/browser/account-selection-status` and `GET /v1/browser/account-sync-status`
  (read-only, bearer, loopback); POST/other methods rejected 405.
- Stage A intent/status and Stage B comparison routes unchanged.

### 1.5 MambaFX side (`C:\Users\Administrator\mambafx`)
- `src/integration/accountSelectionIntent.mjs` is the Stage A **intent emitter only**:
  `canonicalJson`, `signIntentPayload`, `buildAccountSelectionIntent`,
  `sendAccountSelectionIntent` -> POST `/v1/browser/account-selection-intent` with HMAC + bearer.
  It never includes OAuth tokens/cookies/session tokens and never touches the browser.
- MambaFX does **not** drive browser interaction: account navigation is owned exclusively by
  SAT's `BrowserOwner`. There is no second browser owner or second Deriv connection.

---

## 2. Exact DTrader account-selection feasibility

**Feasible, using the existing authenticated DTrader session, without a second Deriv connection
or new OAuth integration.**

Evidence from existing code:
- Account identity is present in the live session DOM via a stable test-id anchor
  (`dt_account_selector_item`) and `data-*` attributes populated by DTrader (id/type/currency/
  selected). The selector is versioned via `data-selector-version` and guarded by
  `account_selector_compat`.
- The capability acts only after confirming the page host is the DTrader terminal, so it
  remains within the existing authenticated browser session.
- Selection is not trusted on the click: the DOM is re-read (`_ACCOUNT_SELECTED_JS`) and the
  authoritative confirmation is the Stage B **two-fresh-observation** comparison.

Residual limitations (see section 10): the DOM anchor and `data-*` attribute names are DTrader UI
contract points; a DTrader redesign that removes/renames them would be detected by the
compatibility gate as `UNSUPPORTED_*`/`INCOMPLETE_FIELDS` and would fail closed, not guess.

---

## 3. BrowserOwner capability design (`request_account_selection(target)`)

| Requirement | How the existing implementation satisfies it |
| --- | --- |
| Callable only through authenticated SAT server-side control | `server.py` route requires bearer + loopback + feature flag; `BrowserOwner` is server-owned |
| Owned exclusively by BrowserOwner | Only `AccountSelectionService` calls `owner.request_account_selection` |
| Strictly validated exact target | `validate_target` + exact 3-field match in `select_dtrader_account` |
| Only one in-flight selection | `BrowserOwner._selection_in_flight` (under `_lock`) AND `AccountSelectionService._in_flight` (atomic Event) |
| Reject stale/superseded generations | Durable latest target re-read; `_is_newer_key`; supersession re-checks at 3 points |
| No arbitrary URLs/JS/selectors/user browser commands | Closed schema (`allowed_fields = {"target"}`), no URL/handle/selector field; bounded selector closure only |
| Never expose raw browser-control to MambaFX frontend/strategies | MambaFX has no browser control; only the intent emitter exists |
| Never expose the underlying browser object | Returned outcomes are structured dicts; no browser/page/handle is returned |
| No proposal/purchase/execution methods | `select_dtrader_account` is navigation-only; it uses `_call_account_select`, not the execution/proposal path |
| Disabled by default behind a feature flag | `account_selection.feature_enabled()` defaults OFF (`MAMBAFX_ACCOUNT_SELECTION_ENABLED`) |
| Fail closed on disconnect/owner loss/timeout/mismatch/unexpected UI | Explicit terminal states (`BROWSER_DISCONNECTED`, `TIMEOUT`, `ACCOUNT_MISMATCH`, `UNSUPPORTED_*`, `FAILED`) |
| Isolated from execution functionality | Separate `account_selection.py` / `account_selector_compat.py`; no execution/auth gate weakened |

---

## 4. Security and authority boundaries

- **`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`** preserved everywhere.
- **`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`** preserved.
- Every result/status/recovery payload carries:
  `comparison_is_identity_verification = False`, `target_is_verified_identity = False`,
  `execution_authorized = False`, `purchase_capability = False`, `account_binding_status
  = "OPEN — EXTERNAL"`.
- `SELECTED_UNVERIFIED` means only that two fresh, distinct BrowserOwner observations agree
  with the latest accepted target. It is **not**: authoritative Deriv account identity,
  genuine account synchronization, production readiness, or trading authorization.
- No `ACCOUNT_SYNCHRONIZED` / `DERIV_ACCOUNT_IDENTITY_VERIFIED` labels are used.
- The Stage A durable replay protection and `BEGIN IMMEDIATE` atomicity remain intact; the
  Stage C capability consumes the Stage A durable target and Stage B comparison without
  weakening either.

---

## 5. Single-flight and concurrency design

- **One BrowserOwner:** cross-process named mutex (`CrossProcessOwnership`).
- **One operation in flight:** two independent guards — BrowserOwner `_selection_in_flight`
  and service `_in_flight` (atomic `Event` set under `_lock`). A concurrent request is rejected
  (`operation_in_flight`), not queued.
- **Durable request identity / target ordering:** the durable Stage A target's
  `(source_generation, event_seq)` + `event_id` is the authority; a caller target that does not
  match the durable latest is rejected as `caller_target_not_latest`; `_is_newer_key` rejects
  older/conflicting targets.
- **Superseded rejection:** re-checked before selection, after navigation, and before
  verification.
- **No concurrent conflicting UI interaction:** navigation runs only on the single browser
  owner thread; the submission gate/timeout path is the same serialized queue.
- **No automatic retry after uncertain outcome:** there is no retry loop; a `TIMEOUT`/`FAILED`/
  uncertain outcome remains uncertain and requires a fresh request (and manual-switch cooldown
  prevents immediate re-run of the same unreachable target).
- **Safe recovery after restart:** durable `IN_PROGRESS` record + idempotent
  `recover_on_startup()` marks interrupted ops `INTERRUPTED` (never success) and reconciles
  only through fresh observations + Stage B.
- **No false success before two stable observations:** success (`SELECTED_UNVERIFIED`) is
  reachable only through `_verify_selection` -> Stage B `MATCHED` (requires two distinct fresh
  observations).

---

## 6. Account-switching scenarios — safe expected outcomes

| # | Scenario | Expected safe outcome |
| --- | --- | --- |
| 1 | DEMO A -> DEMO B | Exact 3-field match -> navigate -> two fresh observations -> `SELECTED_UNVERIFIED` only if matched |
| 2 | REAL A -> REAL B | Same; REAL/DEMO identity never independently attested |
| 3 | DEMO -> REAL | Exact type match required; mismatch -> `ACCOUNT_MISMATCH` / `TARGET_UNAVAILABLE`, fail closed |
| 4 | REAL -> DEMO | Same, fail closed on mismatch |
| 5 | Same account requested again | `already_selected` -> no click; still requires observation verification |
| 6 | Rapid successive target changes | Newer target supersedes; older -> `SUPERSEDED`; single-flight rejects concurrent |
| 7 | Duplicate account-selection requests | `operation_in_flight` or immediate re-run guard; no duplicate click |
| 8 | Old request after newer target | `caller_target_not_latest` / `SUPERSEDED` (never applied) |
| 9 | Manual account change during selection | Supersession/observation disagreement -> `SUPERSEDED`/`ACCOUNT_MISMATCH`/`UNSTABLE_OBSERVATION` |
| 10 | Browser disconnect during selection | `BROWSER_DISCONNECTED` terminal |
| 11 | BrowserOwner restart during selection | `generation` increments; op `INTERRUPTED`; recovery reconciles via fresh observations only |
| 12 | Target account unavailable | `TARGET_UNAVAILABLE` (`requested_account_unavailable`), no fallback |
| 13 | Currency mismatch | `ACCOUNT_MISMATCH` / `TARGET_UNAVAILABLE`; exact 3-field required |
| 14 | Account type mismatch | `ACCOUNT_MISMATCH` / `TARGET_UNAVAILABLE` |
| 15 | DTrader UI selector changes | compatibility gate -> `UNSUPPORTED_*` / `INCOMPLETE_FIELDS`, selection blocked |
| 16 | Click success but observation disagrees | `ACCOUNT_MISMATCH` (mapped from Stage B `MISMATCHED`) |
| 17 | First observation matches, second differs | `UNSTABLE_OBSERVATION` (stability reset), never success |

---

## 7. Failure and recovery handling

- Fail-closed classification of navigation outcomes; ambiguous/multi-match -> `AMBIGUOUS_SELECTION`.
- Cooldown after unreachable target to prevent manual-switch loops.
- Durable op record before navigation; `recover_on_startup` never converts `INTERRUPTED` to
  success and never replays a navigation.
- Health monitor -> `DEGRADED` on disconnect; `is_browser_connected()` gates selection.
- Timeouts bounded via the shared browser call timeout (`account_selection.operation_timeout_s`,
  default configurable; `DerivBrowser._call_account_select` timeout 30s).

---

## 8. Test architecture (existing focused suites)

Present and passing in SAT (read-only audit did not modify them):
- `tests/test_step6_stage3_stage_c_account_selection.py` (service/local lifecycle)
- `tests/test_step6_stage3_stage_c_account_selection_http.py` (HTTP auth/feature-gate/closed schema)
- `tests/test_step6_stage3_stage_c_dtrader_selector.py` (selector probe/exact-match/compat)

Coverage to keep enforced (future test plan maps these requirements):
exact account selection; two DEMO accounts; two REAL accounts; DEMO/REAL transitions; same
account request; single-flight; duplicate/superseded requests; rapid target changes; manual
switch detection; browser crash/disconnect; BrowserOwner restart; selector timeout; missing
target; incorrect account id/currency/type; two stable observations; conflicting observations;
no auto-retry on uncertain outcome; no purchase/proposal capability; SAT restart + durable
recovery; preservation of Stage A/B invariants. Deterministic fixtures and controlled clocks.

**No live account switching or trading was performed during this audit.**

---

## 9. Dependency assessment

**Existing dependencies are sufficient. No new dependency is required.**
- The implementation uses the existing Playwright / Python stack already present in the
  repository environment (`browser.py`, `browser_owner.py`). The Stage C report records
  Playwright 1.65.3 / Python 3.14.6 as sufficient.
- No OAuth redesign, Worker deployment, token migration, second Deriv connection or
  `src/market_data/**` change is implied or permitted.
- No dependency was installed during this audit.

---

## 10. Risks and unresolved blockers

1. **DTrader UI contract dependency:** the selector anchor (`dt_account_selector_item`) and
   `data-*` attribute names/version are external UI contract points. Mitigated by the
   compatibility gate (fail closed on change), not eliminated.
2. **Identity binding remains OPEN:** `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
   `DERIV-AUTH-ACCOUNT-BINDING-001 OPEN — EXTERNAL`. A successful selection is observation
   agreement only and does not cryptographically bind the browser account to the OAuth
   identity. This is a structural limitation, not a defect.
3. **Single-flight is in-process** for the service guard (the cross-process single-owner
   invariant is provided by the BrowserOwner named mutex); multi-process SAT instances would
   still be bounded by the mutex + gate.
4. **Real-browser end-to-end account switching** was not exercised live in this audit (correct:
   no live switching authorized).

---

## 11. Recommended implementation sequence

Stage C is already implemented and accepted in the tree; for the record the sequence that was
used and should be maintained is:
1. Read-only architecture/dependency audit (this document).
2. Minimal plan + implementation of the bounded `request_account_selection` capability in
   `account_selection.py`, `browser_owner.py`, `browser.py`, `account_selector_compat.py`,
   and the `server.py` route only.
3. Focused Stage C unit/HTTP/selector tests.
4. Stage A (incl. atomic concurrency) + Stage B regression.
5. Preservation + safety-boundary verification.
6. Independent read-only acceptance audit (already completed: verdict **A**).

**This audit does NOT re-authorize implementation and does NOT authorize Stage D.**

---

## 12. Explicit implementation authorization status

- **Stage C implementation authorization: NOT GRANTED by this audit.**
- **Stage C implementation status: already implemented and independently accepted (verdict A)
  in the current tree — preserved, not modified by this audit.**
- **Stage D: OUT OF SCOPE — must NOT begin under this authorization.**

Preserved final status:
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL
- No authoritative account synchronization claim
- SAT DISARMED
- REAL disabled
- No genuine DEMO purchase
- No proposal/purchase/execution/trading capability granted by account selection

---

## 13. Preservation verification

- No source, test, config, dependency, database or prior report was modified by this audit.
- `src/market_data/**` remains unchanged (no diff in either repository).
- No staging, commit, push, merge or rebase was performed.
- All pre-existing modified and untracked files preserved.

---

## 14. SHA-256 and byte-size verification of both copies

This audit report is written byte-identically to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_ARCHITECTURE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_ARCHITECTURE_AUDIT.md`

Both copies verified byte-identical by `Get-FileHash -Algorithm SHA256` and file length.
The SHA-256 and byte size of both copies are recorded in the final STOP summary (same
convention as the Stage B implementation report, which also records them outside the body to
avoid a hash-in-own-body circularity).

Stage C implementation report (both repos, unchanged by this audit): SHA-256
`EE0C1736F06674CDCDB33387A8B01664460CB35C4D51DFD235E48C344B64EF9C`, 22,618 bytes.
