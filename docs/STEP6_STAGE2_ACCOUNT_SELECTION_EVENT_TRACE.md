# STEP 6 — STAGE 2 — ACCOUNT-SELECTION EVENT TRACE

**Phase:** READ-ONLY architecture and security audit
**Date:** 2026-12-31
**Subject:** Complete production trace from the MambaFX account-selection UI to SAT, with boundary-by-boundary trust analysis.

---

## 0. Method & honesty statement

The trace is reconstructed from **source inspection** and **live read-only probes**. No intent was submitted, no account was switched, no selection was enabled. Where a step is *designed* but *not reachable in production*, it is marked **NOT REACHABLE**. "A builder/helper exists" is **not** treated as a production path.

Current flags (live `.env`, verified):
- MFX: `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1`, `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` **unset**
- SAT: `MAMBAFX_BROWSER_OWNER_ENABLED=1`, `MAMBAFX_ACCOUNT_SELECTION_ENABLED` **unset**
- Live SAT sync: `sync_state:SELECTION_INTERRUPTED`, `selection_state:DISABLED`, `intent_accepted:false`, `pending_target:null`, BrowserOwner id `cbe83f01dcaa4a2692fdd802735f79ad`, generation `1`.

---

## 1. The trace (16 steps, with file/line references)

### Step 1 — User selects account in MFX UI
- **Source:** `src/trading/gridSessionAuth.js` selection handler (~L195–275).
- **What happens:** on selection the handler emits the selection and posts the intent to MFX's own `/api/sat/account-selection-intent`. **MFX does not itself switch the Deriv account** — SAT owns selection.
- **Data:** `account_id`, `account_type` (DEMO), `currency` (USD), selection metadata.
- **Trust:** client-supplied target; **untrusted** until SAT validates.
- **Auth:** user must hold an authenticated MFX session (see step 3).
- **State-changing:** request only (no switch here).

### Step 2 — MFX validates the UI selection
- **Source:** `gridSessionAuth.js`.
- **What happens:** client-side shape check (target present, type in DEMO, currency). **Not authoritative**; it is a UX guard only.
- **Failure:** abort intent; no network call.

### Step 3 — MFX server authenticates the session
- **Source:** `server.js` session gate lines 207–227.
- **What happens:** `parseCookies` → `getSession`; missing/invalid session → **401 before any route**.
- **Additional protection:** `server.js` 180–227 — `/api/sat/*` is behind the session gate + Origin guard (CORS preflight at 160–172, no wildcard).
- **Trust:** MFX trusts its own session store.
- **Verified live:** unauthenticated `GET /api/browser/identity` → **401** (same gate family).

### Step 4 — MFX creates/signs the account-selection intent
- **Source:** `src/integration/accountSelectionIntent.mjs` (155 lines).
- **Fields (closed schema):** intent id, nonce, target account identity (`account_id`, `account_type`, `currency`), `source_generation`, `event_seq`, `source`, timestamps, `signature`.
- **Signing:** HMAC with shared `ACCOUNT_SELECTION_INTENT_SECRET` (64 chars, present both sides).
- **Defaults / risk:** `source_generation` defaults to `0` in the builder and is supplied by `satProxy.js _p4SourceGeneration()` **hard-coded to `1`**; `event_seq` comes from an in-memory counter (`_p4EventSeqCounter`) that **resets to 1 on MFX restart** → **D-2** (see §2).
- **Trust:** SAT trusts MFX's HMAC; MFX trusts its shared secret.
- **Idempotency:** `nonce`/`intent_id` uniqueness; ordering by `event_seq`.
- **State-changing:** the intent is a **request**, not a switch.

### Step 5 — MFX sends the intent through the existing SAT proxy
- **Source:** `src/integration/satProxy.js` handler (≈L495–560); `_checkLocal` gate requires `enabled = MAMBAFX_INSTRUCTION_SUBMIT_ENABLED === '1'` (set → passes live).
- **Transport:** POST to SAT `/v1/browser/account-selection-intent` with `Authorization: Bearer SUPER_AI_TRADER_TOKEN` (≥32, present).
- **Trust:** loopback-only SAT URL; bearer token.
- **Failure:** 401 (bad token), 503 (disabled gate), 400 (bad body). Fail-closed.

### Step 6 — SAT verifies signature and request freshness
- **Source:** `server.py ingest_account_selection_intent()` → `account_selection_intent.py AccountSelectionIntentProcessor.process()`.
- **Checks:** HMAC (intent secret), freshness window, `source_generation` present, closed schema.
- **Replay:** nonce/`intent_id` uniqueness; sample-level IP?
- **Fail-closed:** yes — invalid → 4xx, not recorded.

### Step 7 — SAT validates account ID / type / currency
- **Source:** `account_selection_intent.validate_intent_schema()` (closed fields, types, DEMO-only type).
- **Trust:** SAT trusts its schema; target remains an **unverified** user request.

### Step 8 — SAT records the intent
- **Source:** `resolve_and_record()` (account_selection_intent.py ≈ line 300–520).
- **Durable:** writes `pending_account_target` **singleton**; strict ordering: `event_seq` must be strictly greater than the stored pending seq (lines ≈434–437 otherwise `out_of_order_event`).
- **Idempotency/ordering:** relies on monotonic `event_seq` **per `source_generation`**.
- **Defect D-2:** `pending_account_target` is **never cleared/superseded to null** (grep: only written). Combined with MFX's in-memory seq reset, a second intent after MFX restart is rejected permanently.

### Step 9 — SAT determines whether a supported synchronization action is permitted
- **Source:** `account_selection.py` — selection service; `MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset → **selection DISABLED**; `sync_state → SELECTION_INTERRUPTED`.
- **Live:** `selection_state:DISABLED`, `selection_enabled:false`, `intent_accepted:false`.
- **State-changing:** none while disabled.

### Step 10 — BrowserOwner selects/observes only when permitted
- **Source:** `browser_owner.py` (`request_account_selection` exists; selection only when enabled; otherwise **observe-only**). `account_selection.py` `_verify_selection`.
- **Observation:** DTrader displayed account via the single existing browser session; never a second Deriv connection.
- **RECOVERY:** `account_selection_recovery.py`; interruptions recorded (live: 46 interrupted, 200 recovery attempts); **UNCERTAIN is never auto-retried**.

### Step 11 — SAT returns synchronization status
- **Source:** `server.py` `/v1/browser/account-sync-status` (bearer-gated).
- **Live payload keys:** `sync_state`, `selection_state`, `selection_enabled`, `intent_accepted`, `pending_target`, BrowserOwner fields, interrupted counts.
- **Trust:** SAT-signed? (returned over bearer-authenticated channel; no client-side signature needed for status display).

### Step 12 — MFX displays the result
- **Source:** `satProxy.js` forwards to `/api/sat/account-sync-status`; UI displays status.
- **Note:** MFX's `accountSyncOrchestrator.mjs` has **no production caller** (tests only). `/api/browser/identity` has **no UI consumer**. So the *display* is via the sync-status proxy, not the identity route.

---

## 2. Boundaries: the table

| Boundary | Data | Trust | Auth | Signature | Replay | Idempotency | Failure | Durable | Obs/State |
|---|---|---|---|---|---|---|---|---|---|
| 1 UI select | target acct | untrusted | UI | none | n/a | n/a | abort | no | request |
| 2 client validate | shape | untrusted | UI | none | n/a | n/a | abort | no | request |
| 3 MFX session gate (server.js 207–227) | session cookie | MFX trusts session | cookie | no | session | n/a | 401 | session store | — |
| 4 intent build (accountSelectionIntent.mjs) | intent fields | MFX | HMAC secret | HMAC-SHA | nonce | intent_id | reject | intent_id | state-changing request |
| 5 proxy relay (satProxy.js) | intent JSON | bearer | Bearer | HMAC payload | relayed | relayed | 503/401 | no | relay |
| 6 SAT verify (ingest + processor) | intent | secret | bearer+HMAC | verify HMAC | nonce | intent_id | 400/409 | intent table | records |
| 7 SAT validate schema | account id/type/currency | schema | — | — | — | — | 400 | no | — |
| 8 SAT order/record (resolve_and_record) | pending_target | SAT | — | — | event_seq | singleton | out_of_order_event | **singleton persists (D-2)** | state-changing |
| 9 SAT permission (account_selection.py) | selection allowed | SAT | internal | — | — | — | fail-closed | interruption rows | **state-changing only if enabled** |
| 10 BrowserOwner (browser_owner.py) | observed account | SAT | internal | — | — | — | observation | in-memory + sqlite | observational |
| 11 SAT status (server.py) | sync status | bearer | Bearer | — | — | — | 401 | — | observational |
| 12 MFX display (satProxy→UI) | status | bearer (server→SAT) | session (browser→MFX) | — | — | — | 401 | — | observational |

---

## 3. Missing / disconnected production callers (verified exhaustively)

| Component | Production caller | Notes |
|---|---|---|
| `checkPreparationBinding` | **NONE** (only `verify()` L504 + tests) | D-3 |
| `AccountIdentityBroker.establish()` | **NONE** (only inside disabled route 486–520) | flag unset |
| MFX `accountSyncOrchestrator.mjs` | **NONE** (tests only) | grep |
| `/api/browser/identity` (MFX) | **NONE** (no UI/JS consumer) | exhaustive grep |
| SAT `request_account_selection` | only when selection enabled (flag unset) | disabled live |
| SAT `AccountSelectionIntentProcessor.process()` | **YES** via ingest route | reachable |

---

## 4. What the trace proves and does not prove

- **Proves:** the intent path (steps 1→8, 11→12) is **designed and partially wired**; MFX signs and sends; SAT verifies and records; SAT returns status.
- **Does not prove:** that a *selection actually completes* — step 9/10 is **DISABLED** (`MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset).
- **Defect interaction:** step 8's singleton + step 4's in-memory seq (D-2) means even if selection were enabled, the **2nd** selection after an MFX restart fails `out_of_order_event`.
- **Defect interaction:** the MFX identity route (step 12 alt) would answer `REJECTED` forever from a cold store (D-1).

---

## 5. Verdict note

Per report #1: **B — PARTIALLY VERIFIED**. Trace is complete as an audit artifact; the state-changing half is disabled and two ordering/verification defects (D-1, D-2) block full integration. No execution/purchase authority introduced. REAL disabled. `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN / EXTERNAL.