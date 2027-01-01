# STEP 6 — STAGE 4A: READ-ONLY ARCHITECTURE AND DEPENDENCY AUDIT
## Autonomous Operational Orchestration and Recovery Integration — MambaFX + Super AI Trader

**Scope:** Read-only audit performed before any Stage 4 source change. No application
source was modified during Stage 4A. Stage 5 is not authorized.

---

## 1. Executive verdict

**AUDIT COMPLETE — a safe, bounded Stage 4 implementation path exists.**

Stages 3A–3D already deliver the durable, concurrency-safe **pieces** of account
synchronization: signed + atomically-persisted intent acceptance (Stage 3A),
read-only two-observation comparison (Stage 3B), bounded single-flight
BrowserOwner account navigation + selector compatibility (Stage 3C/3D), and a
durable operation store + idempotent recovery coordinator (Stage 3D).

What is **missing** for autonomous operational orchestration is a single
read-only coordinator that (a) drives the existing pieces through a defined
lifecycle, (b) exposes one authoritative, bounded, authenticated synchronization
status/observability view, and (c) surfaces that status to MambaFX with correct
semantics — while never collapsing navigation/observation/identity/execution.

No new external service, second Deriv connection, OAuth flow, second browser
owner, or new dependency is required. The implementation is additive and
backward-compatible.

**Blocked external dependency (unchanged):** `DERIV-AUTH-ACCOUNT-BINDING-001`
(OPEN — EXTERNAL) and `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. Stage 4 does not
attempt to resolve these and does not derive identity/execution authority from
account synchronization.

---

## 2. Preservation baseline

### SAT (`C:\Users\Administrator\super-ai-trader`)
- Branch `step3-sat-contract-compatibility`, HEAD `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` (matches accepted baseline).
- Staged: none. Modified tracked: 8 (pre-existing set). Untracked: 85 (Stage 3 files + reports).
- Accepted Stage 3C/3D reports present and unchanged.

### MambaFX (`C:\Users\Administrator\mambafx`)
- Branch `step2-mambafx-orchestrator-integration`, HEAD `50a700b014e96a36346b319676c1262824340c06` (matches accepted baseline).
- Staged: none. Modified tracked: 36. Untracked: 83. `src/market_data/**` diff empty (covered by the pre-existing `src/market_data` working tree, not a tracked diff).

No forbidden git operation was used. Pre-existing work preserved.

---

## 3. Actual architecture and dependency map

### 3.1 SAT (sole execution authority; server-owned BrowserOwner)
- **Startup/shutdown** (`server.py:run_server`): creates `Store`, optional
  feedback outbox, `ThreadingHTTPServer`; conditionally starts the single
  `BrowserOwner` (gated by `MAMBAFX_BROWSER_OWNER_ENABLED=1` + loopback); runs
  Stage 3D `recover_on_startup()` (idempotent, fail-closed, never blocks start);
  shutdown closes BrowserOwner (`stop`) and the server.
- **BrowserOwner** (`browser_owner.py`): single owner per profile (OS mutex),
  lifecycle `STOPPED→STARTING→RUNNING→DEGRADED→CLOSING→STOPPED`, `FAILED`,
  owner-thread dispatch through `DerivBrowser._call`, generation bump on each
  start, health monitor, `request_account_selection` (feature-gated,
  single-flight, RUNNING+connected required), `is_browser_connected`.
- **Account-selection intent (Stage 3A)** (`account_selection_intent.py`):
  HMAC-SHA256 signed closed-schema `ACCOUNT_SELECTION_INTENT`;
  `PendingTargetStore` (SQLite `synchronous=FULL`, `BEGIN IMMEDIATE` atomic
  check-and-write in `resolve_and_record`) for replay/nonce/ordering protection
  and the single latest accepted target; `AccountSelectionIntentProcessor`.
- **Account-selection capability (Stage 3C)** (`browser.py`):
  `DerivBrowser.select_dtrader_account` (owner-thread, `_call_account_select`),
  exact 3-field match (login id + mode + currency), DTrader host validation,
  delayed DOM confirmation; fail-closed selector handling.
- **Selector compatibility (Stage 3D)** (`account_selector_compat.py`):
  `SUPPORTED_SELECTOR_VERSION = dt_account_selector_v1`, `classify_selector_probe`.
- **Comparison (Stage 3B)** (`account_selection_comparison.py`): stateless
  two-distinct-fresh-observation comparison; 30 s freshness, 5 s skew; `MATCHED`
  = observation agreement only.
- **Selection service (Stage 3C/3D)** (`account_selection.py`):
  `AccountSelectionService` — single-flight, supersession/ordering, durable op
  record (`_record_op_start/_record_op_terminal`), `recover_on_startup()`,
  `reconcile_current()` (read-only observation, never returns
  `SELECTED_UNVERIFIED`), `status()` with `observability`
  (`observation_fresh`, `selection_current_valid`, `interrupted_operation_count`,
  `selector_compatibility`, `recovery`, counters), `record_selector_compatibility`.
- **Recovery store (Stage 3D)** (`account_selection_recovery.py`):
  `OperationStateStore` (additive tables `account_selection_operations`,
  `account_selection_recovery_log`), `RecoveryCoordinator`.
- **HTTP surface** (`server.py`): loopback-only, bearer-authenticated,
  method-allowlisted, closed-schema, query-rejected. Stage 2 observation routes,
  Stage 3 identity-evidence, Stage 3A intent POST + status GET, Stage 3B
  comparison GET, Stage 3C request POST + execution-status GET, Stage 3D
  recovery-status GET.
- **Execution/safety**: `authorization.AuthorizationPolicy` (DISARMED default),
  `execution.EXECUTION_ENABLED = False`; readiness/execution/authorization
  modules do not reference account-selection (verified in Stage 3D).

### 3.2 MambaFX (unified user-facing app; market-data owner)
- **`satSupervisor.mjs`**: one supervised SAT child per MambaFX instance; state
  `DISABLED/STARTING/AVAILABLE/UNAVAILABLE/STOPPED/STOPPING`; health loop;
  bounded start/stop; exposes `status()`, `execution_authorized:false`,
  `purchase_capability:false`.
- **`browserOwnerSupervisor.mjs`**: status-only projection over the SAT
  BrowserOwner (GET only, read-only, never execution-authorizing).
- **`browserOwnerClient.mjs`**: strict GET-only read client over loopback with
  the SAT bearer token; strips sensitive keys; rejects any capability claim.
- **`accountSelectionIntent.mjs`**: signs + POSTs `ACCOUNT_SELECTION_INTENT` to
  SAT `/v1/browser/account-selection-intent` (Stage A). Reuses existing account
  source; no new OAuth/Deriv connection.
- **`feedbackReceiver.mjs`**: SAT→MambaFX lifecycle feedback with HMAC +
  timestamp skew + replay store (`FEEDBACK_RECEIVE_PATH = /api/sat/feedback`).
- **`preparationOrchestrator.mjs`**: prediction → SAT preparation/instruction
  normalization + idempotency; preserves contract families and strategy stakes.
- **Existing OAuth-authenticated account source**: the unified app's account
  enumeration / selected account (unchanged; reused for intent creation).

### 3.3 Dependency inventory (all existing; no new dependency required)
Python 3.14.6, stdlib `sqlite3`, Playwright 1.65.3 (existing browser install),
Node.js (existing MambaFX runtime), existing HMAC bearer/service auth, existing
BrowserOwner loopback channel, existing OAuth/account source, existing test
infrastructure (pytest; `node --test`). No dependency install/upgrade needed.

---

## 4. Existing implementation and call graphs

```
MambaFX (authenticated account change)
  → accountSelectionIntent.sendAccountSelectionIntent(target)  [HMAC signed]
      → POST SAT /v1/browser/account-selection-intent
          → AccountSelectionIntentProcessor.process → PendingTargetStore.resolve_and_record (atomic)
  → SAT: GET /v1/browser/account-selection-status  (latest accepted target)

SAT selection (operator/automation):
  POST /v1/browser/account-selection-request → AccountSelectionService.request_account_selection
     → BrowserOwner.request_account_selection → DerivBrowser.select_dtrader_account (owner thread)
     → AccountSelectionComparisonService.evaluate (two fresh observations)
     → durable op record (OperationStateStore)
SAT recovery:
  run_server → AccountSelectionService.recover_on_startup → RecoveryCoordinator
```

Gaps found: no single coordinator that (1) sequences the lifecycle from the
latest accepted target through monitoring/mismatch/supersede/disconnect/
interrupted detection to a single truthful "current synchronization status";
(2) exposes a bounded unified op-status projection for MambaFX; (3) provides
MambaFX a bounded, authenticated, read-only *operational synchronization status*
consumer (intended vs observed vs comparison vs identity-unavailable) that can
be polled/monitored without creating execution authority.

---

## 5. Identified gaps and risks

1. **No unified sync-status projection** that maps the Stage 3C/3D states +
   Stage 3B comparison + observability into the Part 3.4 state vocabulary, with
   explicit distinction between navigation success, observation match, verified
   identity (always UNAVAILABLE) and execution readiness (always false).
2. **No MambaFX consumer** for that projection: MambaFX can read BrowserOwner
   status but has no single authenticated projection that shows intended account,
   observed account, mode/currency, selection status, comparison result, last
   successful observation, stale/disconnected, interrupted, recovery, supersession,
   and identity-unavailable.
3. **No explicit "unconfirmed" classification** when nothing is matched.
4. **Stage 3D low-severity observations** (safe to correct within Stage 4 scope):
   - OBS-1: `recover_on_startup` status label truthiness (`reconciled` dict).
   - OBS-2: missing `selector_version` tolerance (documented; keep, or record).
5. **Operational monitoring**: no bounded read-only monitor for target
   generation/seq, op state, observation freshness, comparison result,
   interrupted count, recovery progress, supersession — beyond the current
   `status()`.
6. **Feedback**: no MambaFX display of sync status distinguishing intended vs
   observed vs navigation vs comparison vs identity.

Risks mitigated by design: keep everything read-only, bounded, authenticated,
loopback; never introduce execution/purchase/identity claims.

---

## 6. Proposed operational state machine (Part 3.4 vocabulary)

A computed **synchronization status** (read-only projection; not a new
authoritative execution state) over the existing pieces:

- `NO_TARGET` — no accepted Stage A target.
- `TARGET_ACCEPTED` — latest accepted target exists (validated + persisted).
- `SELECTION_PENDING` / `SELECTION_IN_PROGRESS` — Stage 3C op active.
- `SELECTION_INTERRUPTED` — durable op `INTERRUPTED` (recovery).
- `SELECTION_FAILED` — terminal non-success (disconnected/selector/timeout/ambiguous/mismatch).
- `SELECTION_COMPLETED_UNVERIFIED` — Stage 3C `SELECTED_UNVERIFIED` (navigation +
  two-observation match) — **not** verified identity.
- `OBSERVATION_STALE` / `OBSERVATION_UNSTABLE` — Stage 3B STALE/UNSTABLE.
- `ACCOUNT_MISMATCHED` — Stage 3B MISMATCHED.
- `ACCOUNT_MATCHED` — Stage 3B MATCHED (observation agreement only).
- `SYNC_UNCONFIRMED` — no match yet / unconfirmed.
- `RECOVERY_PENDING` / `RECOVERY_COMPLETED` — recovery sweep status.
- `TARGET_SUPERSEDED` — newer target superseded older.
- `BROWSER_DISCONNECTED` — owner not RUNNING / not connected.
- `SELECTOR_INCOMPATIBLE` — selector compatibility not SUPPORTED.

Ownership: **SAT** computes the authoritative status (from Stage A–3D state);
MambaFX only *displays* a read-only projection. Durable vs transient: durable =
accepted target (Stage A), operation records (Stage 3D store), recovery counters;
transient = service in-memory state + live observations.

Transition/ordering/concurrency: reuse Stage 3C/3D ordering
(`(source_generation, event_seq)`), supersession guard, single-flight, and the
durable op record; no new mutation path is added. A newer target always
supersedes; older/replayed targets cannot become current.

---

## 7. Proposed orchestration design

Add one read-only **coordinator** (not a competing authority):

- **SAT** — `super_ai_trader/account_sync_orchestrator.py`
  `AccountSyncOrchestrator` (pure, read-only): composes the existing
  `AccountSelectionService.status()`, the Stage B comparison
  (`get_comparison_service().status()`), the latest accepted target, recovery
  stats and selector compatibility into a single bounded
  `synchronization_status` + `state` (Part 3.4 vocabulary) and a MambaFX-facing
  projection. It NEVER calls selection/request, NEVER navigates, NEVER grants
  authority. Exposed via one new loopback-only, bearer-auth, GET-only endpoint
  `GET /v1/browser/account-sync-status` (query rejected; method-allowlisted).
  `AccountSelectionService` gains a small `sync_status()` accessor that delegates
  to the orchestrator (or the orchestrator reads the existing public pieces).
- **MambaFX** — `src/integration/accountSyncOrchestrator.mjs`
  `createAccountSyncOrchestrator({ client, ... })`: bounded, read-only monitor
  over the SAT endpoint (loopback + bearer only), producing an operational
  status projection for the unified app: intended account, observed account,
  mode/currency, selection status, comparison result, last successful
  observation, stale/disconnected, interrupted, recovery, supersession, and an
  explicit `identity_unavailable: true` / `deriv_account_identity: 'UNAVAILABLE'`
  / `deriv_auth_account_binding: 'OPEN — EXTERNAL'`. No new OAuth/Deriv
  connection; reuses existing account source + `browserOwnerClient` loopback
  pattern. Bounded polling; no unbounded queues/history.

---

## 8. Required changes by repository and file

### SAT
- **NEW** `super_ai_trader/account_sync_orchestrator.py` (read-only coordinator +
  computed synchronization status).
- **MODIFIED** `super_ai_trader/server.py` — new `GET /v1/browser/account-sync-status`
  route (loopback/bearer/GET/no-query) + method guards (POST/PUT/DELETE/PATCH →
  405). Reuse existing payload guards.
- **MODIFIED** `super_ai_trader/account_selection_recovery.py` — safe correction
  of OBS-1 (status label only).
- **NEW TESTS** `tests/test_step6_stage4_account_sync_orchestration.py`.

### MambaFX
- **NEW** `src/integration/accountSyncOrchestrator.mjs` (bounded read-only
  monitor + operational status projection + explicit identity-unavailable).
- **NEW** `tests/integration/accountSyncOrchestrator.test.mjs`.
- No change to `src/market_data/**`; no new OAuth/Deriv connection.

---

## 9. Backward-compatibility considerations

- New SAT endpoint is additive; existing routes/auth unchanged.
- Orchestrator consumes existing public APIs; no change to Stage 3A/3B/3C
  semantics or response shapes.
- `status()` keeps all existing keys; orchestration status is an additional
  projection.
- OBS-1 correction changes only a recovery status *label*; payload `reconciled`
  and durable op state unchanged; Stage 3D tests that accept
  `INTERRUPTED_RECONCILED` remain satisfied (label still produced when
  reconciled True; when unreconciled the op remains `INTERRUPTED`).

---

## 10. Concurrency and recovery design

- Reuse Stage 3C single-flight (atomic) + Stage 3D durable op store/recovery.
- Orchestrator is stateless/derived (recomputed per call) — no shared mutable
  state; concurrent calls are safe; no unbounded history.
- Recovery remains idempotent; never replays navigation; never converts an
  interrupted op to success without fresh verification.
- Monitoring (MambaFX) is bounded (interval + max-in-flight + timeout); no
  unbounded polling/queues.

---

## 11. Security and safety analysis

- Every new response preserves the six safety constants; orchestrator never
  produces `execution_authorized=true` / `purchase_capability=true` /
  `deriv_account_identity!="UNAVAILABLE"`.
- New endpoint: loopback-only, bearer-auth, GET-only, closed schema, no query.
- No execution/proposal/purchase import in the orchestrator; no
  `TestSessionAuthorization`; no readiness fabrication.
- No second Deriv connection / OAuth / browser owner; market data unchanged.
- Account synchronization never treated as identity verification or execution
  authority; `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL.

---

## 12. Test plan (Stage 4C)

Cover the 35 required items (valid/invalid/replay/generation/sequence/
concurrency/owner-unavailable/disconnected/selector/success+mismatch/stale/
unstable/manual-switch/supersession/interrupted/restart/recovery idempotency/
no-replay/monitor dedupe/feedback failure/replay/persistence failure/shutdown/
bounded resources/identity-unavailable/no-arm/no-TestSessionAuth/no-purchase)
via SAT orchestration tests + MambaFX monitor tests + re-run Stage 2/3
regression + full suites.

---

## 13. Explicitly out of scope (Stage 4)

Resolving/claiming `DERIV-AUTH-ACCOUNT-BINDING-001` or authoritative identity;
genuine DEMO readiness/purchases; enabling REAL; arming SAT; production
readiness evidence; `TestSessionAuthorization`; proposal/purchase execution
changes; second Deriv connection/OAuth; replacing MambaFX account source;
second BrowserOwner; market-data changes; global stake caps/daily loss limits;
UNCERTAIN auto-retry; Stage 5+.

---

## 14. Preservation evidence (Stage 4A)

Recorded before any change (Section 2): SAT branch/HEAD unchanged, 8 modified
tracked, 85 untracked, 0 staged; MambaFX branch/HEAD unchanged, 36 modified,
83 untracked, `src/market_data/**` diff empty. Stage 3C (`EE0C1736…`, 22618 B)
and Stage 3D (`6E961860…`, 19636 B) implementation reports and prior audit
reports present and unmodified. No application source modified during Stage 4A.
