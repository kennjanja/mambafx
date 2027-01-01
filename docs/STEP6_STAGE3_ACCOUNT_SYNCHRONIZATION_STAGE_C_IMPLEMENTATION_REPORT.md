# STEP 6 — STAGE 3C: BrowserOwner Account-Selection Capability

## Implementation Report — MambaFX + Super AI Trader

**Scope:** Stage 3C only (bounded DTrader account NAVIGATION). Stage 3D has NOT started.

---

## 1. Executive verdict

**IMPLEMENTED — PASS (Stage 3C only).**

A narrowly bounded, feature-gated, single-flight **account-navigation** capability
was added to the existing single server-owned `BrowserOwner`. It navigates
DTrader's account selector to the exact account named by the latest accepted
MambaFX account-selection intent (durable Stage A target), and reports a
structured, fail-closed outcome verified by two fresh BrowserOwner observations
and a re-run of the Stage B comparison.

This is account navigation **only**. It does not create, imply or grant Deriv
identity verification, execution authorization, purchase capability, proposal
capability, REAL readiness or genuine DEMO readiness. Account navigation is not
proof of identity.

**No new dependency was added.** The existing Playwright 1.65.3 / Python 3.14.6
stack was sufficient; the DTrader selector navigation is implemented with
in-page DOM evaluation via the existing browser owner thread.

---

## 2. Pre-implementation architecture / dependency audit

### 2.1 BrowserOwner lifecycle, thread ownership, locking and shutdown

- `super_ai_trader/browser_owner.py` — `BrowserOwner`. State machine
  `STOPPED → STARTING → RUNNING → DEGRADED → CLOSING → STOPPED`, `FAILED` on
  unrecoverable init/ownership error. `threading.RLock` guards state; a
  cross-process Windows named mutex (`CrossProcessOwnership`) enforces one
  owner per profile. A conservative health monitor thread (`_health_loop`)
  flips to `DEGRADED` on disconnect. `stop()` does `CLOSING → close → STOPPED`.
- Browser work is dispatched to a single `DerivBrowser` owner thread
  (`super_ai_trader/browser.py`, `_call` across a command queue); re-entrant
  calls from the owner thread are refused; an optional submission gate
  (`_call_with_submission_gate`) guards execution-critical commands.

### 2.2 Current browser observation mechanisms and DTrader selector

- `DerivBrowser.read_trade_state`, `read_live_account_evidence` (DOM+API),
  `DerivBrowser._is_smarttrader_host` recognises `dtrader.deriv.com` and
  `dsmarttrader.deriv.com`. The account identity is read from
  `localStorage.active_loginid` + the authenticated Deriv API account record
  (`execution._live_account_mode_evidence`).
- There was **no existing DTrader account-selector mechanism**. Stage C adds one
  bounded method (`DerivBrowser.select_dtrader_account`) plus two read-only DOM
  probes (`_ACCOUNT_SELECTOR_JS`, `_ACCOUNT_SELECTED_JS`).

### 2.3 Stage A intent validation, ordering, replay protection, durable store

- `super_ai_trader/account_selection_intent.py` — closed-schema HMAC-SHA256
  signed `ACCOUNT_SELECTION_INTENT`; `PendingTargetStore` (SQLite,
  `PRAGMA synchronous=FULL`) with `BEGIN IMMEDIATE` atomic check-and-write
  (`resolve_and_record`) for replay/nonce/ordering protection and the single
  authoritative latest target (`pending_account_target`, singleton_id=1).
  Ordering on `(source_generation, event_seq)`. Stage C consumes the latest
  accepted target read-only and never mutates Stage A state.

### 2.4 Stage B comparison service and freshness

- `super_ai_trader/account_selection_comparison.py` — stateless/derived
  comparison of the latest accepted target vs. BrowserOwner observations.
  Requires two distinct, fresh, stable observations agreeing on login id / mode
  / currency, plus target type and currency. States: `NO_TARGET`,
  `DISCONNECTED`, `INVALID_OBSERVATION`, `STALE`, `UNSTABLE`, `MISMATCHED`,
  `MATCHED`, `UNCONFIRMED`. Freshness 30 s, skew 5 s. `MATCHED != identity
  verification`. Stage C re-runs this service for post-navigation verification.

### 2.5 Browser session ownership and authentication assumptions

- One server-owned `BrowserOwner` (`get_browser_owner` singleton) on the
  existing persistent Playwright profile; authenticated Deriv session is the
  logged-in DTrader page. Stage C never authenticates Deriv and reuses the live
  page session only.

### 2.6 Existing browser automation dependencies and installed versions

- Python 3.14.6; Playwright 1.65.3 (installed, `browser_engine.py`,
  `browser.py`). No new dependency added.

### 2.7 Selector stability and DTrader UI version assumptions

- The selector probe targets `[data-testid="dt_account_selector_item"]` with
  `data-account-id` / `data-loginid`, `data-account-type` / `data-account-mode`,
  `data-currency`, and selected state via `data-selected="true"` or a
  `selected` class. If the selector is absent/unrecognised the operation fails
  closed (TARGET_UNAVAILABLE), never guesses.

### 2.8 Browser disconnection, restart and recovery

- Disconnection → owner `DEGRADED`; Stage C maps it to `BROWSER_DISCONNECTED`.
  Restart bumps `session_generation`; Stage C rejects a generation change during
  verification as `UNSTABLE_OBSERVATION` and never assumes the previous
  selection remains valid. Recovery is observed via `is_browser_connected()`.

### 2.9 MambaFX→SAT intent delivery and retry

- `src/integration/accountSelectionIntent.mjs` signs and POSTs to
  `/v1/browser/account-selection-intent` (Stage A). Stage C adds no new delivery
  channel and no change to the intent emitter. Stage C re-reads the durable
  latest target before, during and after navigation.

### 2.10 Existing security boundaries between navigation and execution

- Execution is gated by `authorization.AuthorizationPolicy` (DISARMED by
  default) and `execution.EXECUTION_ENABLED = False`; the legacy purchase fence
  is untouched. Stage C adds no proposal/purchase/execution path.

---

## 3. Files inspected and changed

### 3.1 Inspected (read-only)

- SAT: `account_selection_intent.py`, `account_selection_comparison.py`,
  `browser_owner.py`, `browser.py`, `browser_engine.py`, `execution.py`,
  `authorization.py`, `server.py`, `account_identity_evidence.py`,
  `step2_contract.py`; test conventions in `tests/test_step6_stage3_*`,
  `tests/test_step6_stage2_*`.
- MambaFX: `src/integration/accountSelectionIntent.mjs`,
  `src/integration/browserOwnerClient.mjs`,
  `src/integration/browserOwnerSupervisor.mjs` (copied out to inspect; no
  MambaFX source was modified).

### 3.2 Changed (SAT)

- **NEW** `super_ai_trader/account_selection.py` — state machine +
  `AccountSelectionService` (bounded, single-flight navigation coordinator).
- **MODIFIED** `super_ai_trader/browser.py` — added
  `DerivBrowser.select_dtrader_account` (owner-thread, ownership-gated) and the
  read-only DOM probes `_ACCOUNT_SELECTOR_JS` / `_ACCOUNT_SELECTED_JS`, plus
  `_call_account_select` (a single ownership-gated dispatch helper).
- **MODIFIED** `super_ai_trader/browser_owner.py` — added
  `BrowserOwner.request_account_selection` and `is_browser_connected`
  (feature-gated, single-flight, RUNNING+healthy required).
- **MODIFIED** `super_ai_trader/server.py` — added the Stage C loopback-only,
  bearer-authenticated, method-allowlisted, closed-schema endpoints
  `POST /v1/browser/account-selection-request` and
  `GET /v1/browser/account-selection-execution-status`; added PUT/DELETE/PATCH
  → 405 rejection for all Stage C routes.
- **NEW TESTS** `tests/test_step6_stage3_stage_c_account_selection.py` (45),
  `tests/test_step6_stage3_stage_c_account_selection_http.py` (14),
  `tests/test_step6_stage3_stage_c_dtrader_selector.py` (15).

### 3.3 Changed (MambaFX)

- **NONE.** No MambaFX source was modified. `src/market_data/**` diff is empty.

---

## 4. Account-selection architecture

```
MAMBAFX ACCOUNT_SELECTION_INTENT (Stage A, durable)
        │  latest accepted target (pending_account_target)
        ▼
AccountSelectionService.request_account_selection()   (account_selection.py)
   ├─ feature gate (MAMBAFX_ACCOUNT_SELECTION_ENABLED, default OFF)
   ├─ single-flight lock (one operation at a time)
   ├─ re-read durable latest target; supersession/ordering guard
   ├─ BrowserOwner state RUNNING + connected (is_browser_connected)
   └─ BrowserOwner.request_account_selection(target)   (browser_owner.py)
         └─ DerivBrowser.select_dtrader_account(...)   (browser.py, owner thread)
              └─ read-only DOM probe → exact 3-field match → bounded click
        ┌─ post-navigation verify (browser_owner observations)
        ▼
AccountSelectionComparisonService.evaluate()  (Stage B, re-run)
   → MATCHED = observation match only (never identity verification)
```

The single server-owned BrowserOwner is preserved; no second browser, second
Deriv connection or OAuth integration is created. SAT remains the sole execution
authority.

---

## 5. State machine and transition rules

Explicit bounded states (`account_selection.py`):

`DISABLED`, `IDLE`, `VALIDATING_TARGET`, `WAITING_FOR_BROWSER`,
`SELECTING_ACCOUNT`, `VERIFYING_SELECTION`, `SELECTED_UNVERIFIED`,
`SUPERSEDED`, `TARGET_UNAVAILABLE`, `AMBIGUOUS_SELECTION`,
`BROWSER_DISCONNECTED`, `TIMEOUT`, `UNSTABLE_OBSERVATION`, `ACCOUNT_MISMATCH`,
`FAILED`.

- Resting: `DISABLED`, `IDLE`. Transient in-flight: `VALIDATING_TARGET`,
  `WAITING_FOR_BROWSER`, `SELECTING_ACCOUNT`, `VERIFYING_SELECTION`.
- Terminal (fail closed): every other state. The ONLY success is
  `SELECTED_UNVERIFIED` (explicitly "unverified"; never a plain `SELECTED`,
  `VERIFIED`, `SYNCED` or `READY`).
- A newer accepted target supersedes an older one; a late completion for an old
  target can never overwrite the status of a newer target (`_commit_terminal`
  guard + ordering guard). A rejected/stale/superseded request does not
  overwrite the last committed terminal status.

---

## 6. Exact-account selection behavior

The target must carry and match **all three** exact fields: `account_id`
(login id), `account_type`/mode (`demo`/`real`) and `currency`. Selection is by
exact 3-field equality — never "any DEMO" or "any REAL". Supports DEMO→DEMO,
REAL→REAL, DEMO→REAL and REAL→DEMO. Switching to REAL never arms SAT or
authorizes a purchase. `validate_target` rejects any unknown/extra field (URL,
handle, selector, browser command) so a caller can never smuggle one in.

Before navigation: validate signed intent target + generation ordering;
confirm BrowserOwner RUNNING + healthy + connected; re-read the latest accepted
target (superseded rejected); confirm the account selector is present and the
match is unambiguous. If the requested account is not selectable it fails
closed (`TARGET_UNAVAILABLE`) and **never selects a different account as a
fallback** (`AMBIGUOUS_SELECTION` for multiple matches).

---

## 7. Single-flight and supersession protection

- Single-flight: `AccountSelectionService._in_flight` (in-process) +
  `BrowserOwner._selection_in_flight` + the browser submission gate. Only one
  account-selection operation executes at a time; a concurrent request is
  rejected (`operation_in_flight`).
- Supersession: the durable latest target is re-read before acting, during
  navigation and before verification. A changed target during navigation →
  `SUPERSEDED` (no false success). Ordering on `(source_generation, event_seq)`
  rejects older/conflicting targets.

---

## 8. Post-selection observation verification

After navigation the service obtains **two distinct fresh BrowserOwner
observations** (via the Stage B comparison service, which requires the same
owner id, the same session generation, distinct observation seq/timestamp,
agreement on login id / mode / currency, and freshness within the Stage B
window) and re-runs the Stage B comparison. A successful outcome
(`SELECTED_UNVERIFIED`) is reported **only** when both observations are stable
and agree with the latest accepted target (`MATCHED`).

Semantic distinction preserved: `MATCHED = browser observations agree with the
account-selection intent`; `MATCHED != independently verified Deriv identity`.
`DERIV_ACCOUNT_IDENTITY` remains `UNAVAILABLE`.

---

## 9. Manual-switch and browser-restart handling

- Manual account switch: detected as a Stage B mismatch → `ACCOUNT_MISMATCH`
  (no false success).
- Repeated manual switching / unreachable target: a short per-(owner,
  generation, target-identity) cooldown refuses immediate re-runs, preventing
  endless switching loops; only one operation runs at a time; stale browser
  observations are never acted upon.
- Browser disconnect / page reload / restart / owner shutdown /
  session-generation change: detected (owner state ≠ RUNNING, not connected, or
  generation change) → `BROWSER_DISCONNECTED` or `UNSTABLE_OBSERVATION`. The
  previous selection is never assumed valid after a session change.

---

## 10. Security and execution isolation

Stage C makes the following impossible: creating a proposal, buying a contract,
executing a trade, granting an execution capability, arming SAT, enabling REAL
trading, minting a TestSessionAuthorization, marking an account as
independently verified, treating a DTrader UI observation as cryptographic proof
of Deriv identity.

- `account_selection.py` exposes no buy/purchase/propose/execute/arm methods.
- Every status/outcome envelope preserves:
  `deriv_account_identity = "UNAVAILABLE"`,
  `comparison_is_identity_verification = false`,
  `target_is_verified_identity = false`,
  `execution_authorized = false`,
  `purchase_capability = false`,
  `identity_verification = "UNAVAILABLE"`,
  `account_binding_status = "OPEN — EXTERNAL"`.
- The production readiness verifier was NOT modified to accept Stage C
  evidence; Stage A HMAC/nonce/ordering/atomic persistence and Stage B
  freshness/stability/owner-binding are unweakened; the MambaFX market-data
  subsystem is unchanged.
- The DTrader selector navigation is only reachable through the BrowserOwner
  owner thread with the submission gate; `DerivBrowser.select_dtrader_account`
  never dispatches a proposal/purchase and only acts on a `dtrader.deriv.com` /
  `dsmarttrader.deriv.com` host.

---

## 11. API and authorization behavior

Minimum authenticated, loopback-only interface added in `server.py`:

- `POST /v1/browser/account-selection-request` — bearer auth (`Authorization`),
  loopback-only (else 403), no query string (else 400), closed request schema
  (`{"target"?}` only; any other field → 400), feature-gated (default OFF →
  503 `account_selection_disabled`), single-flight. Returns 200 only for
  `SELECTED_UNVERIFIED`; other terminal outcomes return 409.
- `GET /v1/browser/account-selection-execution-status` — bearer auth,
  loopback-only, GET only, no query; returns the status envelope.
- Method allowlist: the Stage C request/status routes and Stage A/B routes
  reject non-allowed methods (GET/POST mismatch → 405; PUT/DELETE/PATCH → 405).
- No secrets in responses/logs. No arbitrary browser command. No account-switch
  endpoint accessible without authorization.
- Bounded history (`MAX_HISTORY = 50`). Correlation to the accepted intent
  `event_id` and `(source_generation, event_seq)`. Explicit distinction between
  navigation result, observation match and identity verification.

---

## 12. Test commands and exact results

All tests use controlled test doubles for browser navigation; no live Deriv
account, no real browser, no trade.

### 12.1 Stage C focused suites

```
python -m pytest tests/test_step6_stage3_stage_c_account_selection.py \
  tests/test_step6_stage3_stage_c_account_selection_http.py \
  tests/test_step6_stage3_stage_c_dtrader_selector.py -q
→ 74 passed in 12.84s
```

- `test_step6_stage3_stage_c_account_selection.py` → 45 passed
- `test_step6_stage3_stage_c_account_selection_http.py` → 14 passed
- `test_step6_stage3_stage_c_dtrader_selector.py` → 15 passed

### 12.2 Stage C + Stage A/B + Stage 2 BrowserOwner regression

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
  tests/test_step6_stage3_stage_b_account_selection_comparison.py -q
→ 206 passed in 28.14s
```

### 12.3 Complete SAT suite

```
python -m pytest tests/ -q -p no:cacheprovider
→ 2373 passed in 207.52s (0:03:27)
```

### 12.4 MambaFX relevant suites (Stage A/B, BrowserOwner client, market-data)

```
node --test tests/integration/accountSelectionIntent.test.mjs \
  tests/integration/step6Stage2BrowserOwnerClient.test.mjs
→ tests 15, pass 15, fail 0

node --test tests/integration/derivMarketDataService.test.mjs \
  tests/integration/phase3MarketDataMigration.test.mjs
→ tests 34, pass 34, fail 0
```

All listed suites were actually executed; the counts above are the observed
results.

---

## 13. Known limitations and unresolved external dependencies

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL. Account navigation is
  not proof of Deriv identity.
- The DTrader account-selector probe assumes the live selector exposes
  `data-testid="dt_account_selector_item"` with the expected `data-*` attributes;
  if Deriv changes the DTrader UI the probe fails closed
  (`TARGET_UNAVAILABLE`) rather than guessing. Selector stability against the
  live DTrader UI has not been exercised by these tests (controlled doubles
  only), consistent with the requirement not to connect to a live Deriv account.
- No genuine DEMO testing or purchasing was performed (not authorized in Stage
  3C).
- The feature is disabled by default (`MAMBAFX_ACCOUNT_SELECTION_ENABLED=1`
  required).

---

## 14. Before/after Git preservation evidence

### 14.1 SAT (`C:\Users\Administrator\super-ai-trader`)

- Branch: `step3-sat-contract-compatibility` (before and after).
- HEAD: `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` (before and after).
- Staged files: none (before and after).
- Modified tracked files: 8 (before) → 8 (after), same set:
  `browser.py`, `desktop.py`, `gui/services.py`, `lifecycle.py`, `server.py`,
  `step2_contract.py`, `store.py`, `tests/test_step2_preparation_contract.py`.
  All pre-existing working-tree changes preserved; of these, Stage C added
  code only to `browser.py` and `server.py` (plus the pre-existing untracked
  `browser_owner.py`).
- Untracked files: 73 (before) → 77 (after). The 4 new files are:
  `super_ai_trader/account_selection.py`,
  `tests/test_step6_stage3_stage_c_account_selection.py`,
  `tests/test_step6_stage3_stage_c_account_selection_http.py`,
  `tests/test_step6_stage3_stage_c_dtrader_selector.py`.
- Critical-file SHA-256 (current, after implementation):
  - `account_selection_intent.py`: `46665ffa3975467ce233198b7e6a806c0e6fe9979424946675664ac113cbdcb2` (unchanged from baseline)
  - `account_selection_comparison.py`: `e6df3255511944652710f747c2b2b9682bd81a4468a362abeb07aaed29a42318` (unchanged)
  - `account_identity_evidence.py`: `f7d17768aa7824880a57d0be80d606c7758e6d5062381e10c14ebd0f579f5158` (unchanged)
  - `lifecycle.py`: `abc78297ab636a8b021ad238cee137ba6bfc7b60c82a7cda9f72e69d2df59cb0` (unchanged)
  - `store.py`: `675ccc4a677bb74a401f741f4e9fda7bf818af0a15c83d46ca36d2890c206bcf` (unchanged)
  - `step2_contract.py`: `a10a520c041725604b626b779b57c334952828a5b8f8123964fb3d43e59ea62f` (unchanged)
  - `browser.py`: `272d134446f1d9ac4f1b7641db4de17a02a0450bb68f35c886aa8ad9416433e6` (49,372 bytes — intended Stage C edits: `select_dtrader_account`, `_call_account_select`, `_ACCOUNT_SELECTOR_JS`, `_ACCOUNT_SELECTED_JS`)
  - `browser_owner.py`: `6bc6bb55dd5cdd7d80749096fe522271e4851e6873c95fdb53953dc83e3b37af` (34,245 bytes — intended Stage C edits: `request_account_selection`, `is_browser_connected`)
  - `server.py`: `a69c8c8027b123b2ec9514028e1aaf6f0ae45401b666bad80379f34b56d675a6` (42,774 bytes — intended Stage C edits: Stage C request/status routes and handlers)
  - `account_selection.py` (new): `e281cf84bd75e9aac71c53249090fbda887397043ee1bf9c5e84457a46cbd502` (37,701 bytes)
- No forbidden git operations were used (no reset/clean/checkout/restore/stash);
  nothing was staged or committed.

### 14.2 MambaFX (`C:\Users\Administrator\mambafx`)

- Branch: `step2-mambafx-orchestrator-integration` (before and after).
- HEAD: `50a700b014e96a36346b319676c1262824340c06` (before and after).
- Staged files: none (before and after).
- Modified tracked files: 36 (before) → 36 (after), unchanged set.
- Untracked files: 79 (before) → 79 (after), unchanged.
- `src/market_data/**` diff: empty (before and after).
- Critical-file SHA-256 (unchanged): `accountSelectionIntent.mjs`
  `8f2121992ae528cad8655fa718714c32cb4086a5b23fc7514b44c987d694e2a7`,
  `browserOwnerClient.mjs` `a945c090d1950fbd24c7ab0cbcb3e0f089fe95aca21718b2c79f434ece388c9f`,
  `browserOwnerSupervisor.mjs` `44f7135c4f8aaae022f5fbb3c18c6b1a6e248029db842cf0255b78a140b02660`,
  `accountIdentityBroker.mjs` `68fb939c50e81414689175529a8aff2a29c7b060d9b6d9633de9c6457c1eceb8`.

---

## 15. SHA-256 and byte size of both reports

This report is written byte-identically to:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_IMPLEMENTATION_REPORT.md`

The report's own SHA-256 and byte size cannot be embedded inside itself; the
identical values are recorded here for verification against the two files on
disk (see the delivery confirmation accompanying this report):

- SHA-256 and byte size of both report files are reported in the final delivery
  message / audit record and are identical for both files.

---

## 16. Mandatory final safety declaration

- Stage C implements account navigation **only**.
- Account navigation does **not** prove Deriv identity.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**.
- SAT remains **DISARMED**.
- REAL trading remains **disabled**.
- No genuine DEMO purchase is authorized.
- No purchase, proposal or execution capability was introduced.
- Stage 3D has **not** started.

**STOP.** No next-stage work is authorized until a separate independent Stage C
acceptance audit returns verdict A and the user separately authorizes the next
stage.
