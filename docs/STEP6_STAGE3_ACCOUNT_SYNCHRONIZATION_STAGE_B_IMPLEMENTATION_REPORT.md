# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION

## STAGE B — OBSERVATION-ONLY ACCOUNT COMPARISON

### IMPLEMENTATION REPORT — MAMBAFX + SUPER AI TRADER

**Date:** 2026-12-22
**Type:** Stage B only — observation-only comparison of the latest accepted Stage A target
against the current BrowserOwner account observation. Strictly read-only.
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`
**Governing audit:** `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_ARCHITECTURE_AUDIT.md`;
Stage A verdict **A — COMPLETE AND ACCEPTED**
(`..._CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md`).

---

## 1. Executive verdict

**Stage B implementation: COMPLETE (observation-only comparison; read-only).**

- SAT now compares the **latest accepted `ACCOUNT_SELECTION_INTENT`** (durable Stage A target)
  against the **current BrowserOwner account observation** and returns a versioned, strictly
  typed comparison record with explicit states
  (`NO_TARGET`, `DISCONNECTED`, `INVALID_OBSERVATION`, `STALE`, `UNSTABLE`, `MISMATCHED`,
  `MATCHED`, `UNCONFIRMED`).
- **`MATCHED` = observation match only.** It is explicitly **not** an identity-verification
  result. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved;
  `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**; the comparison base record
  always carries `comparison_is_identity_verification=false`,
  `target_is_verified_identity=false`, `execution_authorized=false`,
  `purchase_capability=false`, `browser_switched=false`, `sync_confirmed=false`.
- **No browser action** (no navigation/click/submit/switch), **no purchase/proposal/execution
  authority**, **no second Deriv connection**, **no OAuth change**, **`src/market_data/**`
  untouched**. SAT remains **DISARMED**; REAL disabled; no genuine DEMO purchase; **Stage C
  has NOT started**. Actual account switching remains unimplemented.

**Tests:** Stage B focused **40 passed**; Stage A unit+HTTP+corrective+Stage B **102 passed**;
SAT Step 2/3 regression **77 passed**; MambaFX Step 6 + market-data subset **61 passed**;
full SAT suite result recorded in §10. No regressions.

---

## 2. Pre-implementation architecture / dependency audit

Read-only audit performed before editing:

- **Latest accepted target (Stage A):** `super_ai_trader/account_selection_intent.py` —
  `get_intent_processor().status()["pending_target"]` (and `get_intent_processor()._store.get_pending()`).
  Pending target exposes `event_id`, `account_id`, `account_type`, `currency`,
  `source_generation`, `event_seq`, `state`, `sync_status`, `requested_target_type`
  (`ACCOUNT_SELECTION_INTENT`).
- **Stage A HTTP:** `GET /v1/browser/account-selection-status` (loopback+bearer, no query);
  `POST /v1/browser/account-selection-intent` (bearer+HMAC). Ingress unchanged by Stage B.
- **BrowserOwner observation:** `super_ai_trader/browser_owner.py`
  `observe_account_identity()` returns `{owner_id, session_generation, observation_seq,
  observed_at_ms, login_id, account_mode(DEMO|REAL|UNVERIFIED), is_virtual, currency,
  provenance, session_status(ACTIVE|UNAVAILABLE), error}`. It fails closed (UNAVAILABLE +
  `error` = `browser_not_connected` / `owner_not_running` / `identity_not_verified` /
  `currency_unavailable` / `api_dom_mode_conflict`). BrowserOwner lifecycle: single owner,
  `owner_id` + monotonically bumped `generation` on `start()`, monotonic `observation_seq`
  per observation. **Observation-only** — no navigation/click/switch/purchase capability.
- **Identity evidence channel (Stage 3):** `account_identity_evidence.py` — HMAC-signed
  evidence + two-stable-observation stability; unchanged. Stage B does NOT emit or alter
  identity evidence and does NOT change `DERIV_ACCOUNT_IDENTITY`.
- **MambaFX:** `src/integration/accountSelectionIntent.mjs` (signed intent builder/sender,
  unwired library); `accountIdentityBroker.mjs` consumes SAT identity evidence. No MambaFX
  change was required for Stage B (the comparison is SAT-side, read-only, exposed on SAT's
  loopback status interface). No unified-status UI change was necessary — see §9.

**Answers to the audit questions:**

1. SAT obtains the target from the Stage A processor's `status()["pending_target"]` (durable).
2. SAT obtains the current account from `BrowserOwner.observe_account_identity()` (fresh each
   call; the service reads the target before and after the observations).
3. Trustworthy/available observation fields: `login_id`, `account_mode`, `currency`
   (plus `owner_id`, `session_generation`, `observation_seq`, `observed_at_ms`,
   `session_status`, `error`).
4. `account_id` (login_id), `account_mode` (type) and `currency` are available together only
   when `session_status == ACTIVE` and no `error`; otherwise the observation is
   DISCONNECTED/UNCONFIRMED (fail closed).
5. Generation/owner/timestamp/freshness: `owner_id`, `session_generation`, `observed_at_ms`,
   `observation_seq`; freshness window `ACCOUNT_COMPARISON_MAX_OBSERVATION_AGE_MS` (30 s) +
   5 s future skew.
6. Two observations can be established as stable: distinct `observation_seq` /
   `observed_at_ms`, same `owner_id` + `session_generation`, agreeing `login_id`/`account_mode`/
   `currency`.
7. Disconnect (`session_status=UNAVAILABLE`, `browser_not_connected`/`owner_not_running` →
   DISCONNECTED), owner restart/generation change (→ UNSTABLE), account change between
   observations (→ UNSTABLE), stale observation (→ STALE), target change mid-observation
   (→ not MATCHED, reason `target_changed_during_observation`).
8. Comparison is exposed on a **GET-only, loopback+bearer** read-only route; it carries no
   execution/purchase/browser authority.
9. **No new dependency** was necessary (stdlib only); no installation.

**Minimal implementation:** one new SAT module (comparison logic + service), one additive
GET route in `server.py`, one new test file. No new persistence — the comparison is recomputed
on every request (stateless/derived), so no stale result can overwrite a newer one and no false
MATCHED can survive a restart.

---

## 3. Actual interfaces and data provenance

| Field | Source | Trust |
| --- | --- | --- |
| `target_event_id` | Stage A `pending_target.event_id` | accepted intent (Stage A) |
| `target_account_id` / `target_account_type` / `target_currency` | Stage A `pending_target` | **requested** intent (never verified identity) |
| `observed_account_id` (`login_id`) | BrowserOwner `observe_account_identity()` | browser-session observation (in-session; **not** independently authoritative) |
| `observed_account_type` (`account_mode`) | same | DOM+API mode (DEMO/REAL) |
| `observed_currency` | same | API account currency |
| `owner_id`, `session_generation`, `observation_seq`, `observed_at_ms` | same | BrowserOwner identity/lifecycle |
| `comparison_result`, `reason`, `stability_result`, `freshness_status`, `stable_observation_count` | computed | Stage B verdict |

A match proves the two **observed values agree**; it does **not** prove the OAuth account is
the authenticated Deriv account or that the BrowserOwner session is bound to that OAuth
identity. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 4. Exact files changed and reasons

### SAT (`C:\Users\Administrator\super-ai-trader`)

| File | Change | Reason |
| --- | --- | --- |
| `super_ai_trader/account_selection_comparison.py` | **NEW** | Strict observation validation, pure `compare_observations()` (two-observation stability, freshness, generation/owner binding, target compare, explicit states), `AccountSelectionComparisonService` (read target before/after observations, fail-closed on target change/observer error), read-only singleton. |
| `super_ai_trader/server.py` | **MODIFIED (additive)** | Added `_ACCOUNT_SELECTION_COMPARISON_ROUTE = "/v1/browser/account-selection-comparison"`, `_account_selection_comparison_payload()`, GET handler (bearer+loopback+no-query), POST→405 guard. |
| `tests/test_step6_stage3_stage_b_account_selection_comparison.py` | **NEW** | 40 focused Stage B tests. |

### MambaFX (`C:\Users\Administrator\mambafx`)

No MambaFX source/test file was changed by Stage B (Stage B is a SAT-side read-only comparison
exposed on SAT's loopback status interface; no MambaFX change required, no second account
authority created). The Stage A `accountSelectionIntent.mjs`/test remain as previously
accepted.

**No other source/test/config/schema/dependency file changed. No dependency installed.**

---

## 5. Comparison contract and state machine

Closed, versioned record (`schema_version = "mfx.deriv.account_selection_comparison.v1"`),
carrying: `comparison_id`, `created_at_ms`, `comparison_is_identity_verification` (always
false), `intent_type`, `deriv_account_identity` (always `UNAVAILABLE`),
`target_is_verified_identity`/`execution_authorized`/`purchase_capability`/`browser_switched`/
`sync_confirmed` (always false), `target_event_id`, `target_account_id`,
`target_account_type`, `target_currency`, `observed_account_id`, `observed_account_type`,
`observed_currency`, `owner_id`, `session_generation`, `observation_seq_first/second`,
`observed_at_ms_first/second`, `stable_observation_count`, `stability_result`,
`freshness_status`, `comparison_result`, `reason`.

**States (evaluated in order, fail closed):**

| Condition | `comparison_result` | `reason` |
| --- | --- | --- |
| no accepted Stage A target | `NO_TARGET` | `no_accepted_target` |
| browser disconnected / owner not running | `DISCONNECTED` | `browser_owner_disconnected` |
| observation malformed (types/format) | `INVALID_OBSERVATION` | specific `invalid_*` |
| observation `UNAVAILABLE` (e.g. `identity_not_verified`) | `UNCONFIRMED` | the error code |
| no usable observations | `UNCONFIRMED` | `no_observations` |
| observation beyond freshness window / future skew | `STALE` | `observation_expired` / `observation_in_future` |
| < 2 observations | `UNCONFIRMED` | `insufficient_observations` |
| same observation returned twice (same seq+time) | `UNSTABLE` | `observations_not_distinct` |
| owner_id changed / generation changed | `UNSTABLE` | `owner_id_changed` / `session_generation_changed` |
| two observations disagree (id/type/currency) | `UNSTABLE` | `observations_disagree` |
| target id/type/currency absent | `UNCONFIRMED` | `target_*_unavailable` |
| target id / type / currency disagrees | `MISMATCHED` | `account_id_mismatch` / `account_type_mismatch` / `currency_mismatch` |
| all agree across two stable, fresh observations | `MATCHED` | `observation_match` |
| target changed during the observation window | not `MATCHED` | `target_changed_during_observation` |

**`MATCHED` is documented as an observation match, never identity verification.** No
`ACCOUNT_SYNCHRONIZED` verified-identity state is produced.

---

## 6. Two-observation stability design

`MATCHED` requires two usable observations where: distinct `observation_seq` **or**
`observed_at_ms` (a cached duplicate with equal seq+time → `UNSTABLE observations_not_distinct`);
same `owner_id`; same `session_generation` (no owner restart / generation change); identical
`login_id` + `account_mode` + `currency`; both within the freshness window; no intervening
target change (the service re-reads the latest target after the observations; a changed
target yields `target_changed_during_observation`, never a stale match). The comparison always
uses the **latest accepted Stage A target**.

---

## 7. Freshness and generation handling

- Freshness window: `ACCOUNT_COMPARISON_MAX_OBSERVATION_AGE_MS` (default 30,000 ms); future
  observation beyond `MAX_SKEW_MS` (5,000 ms) → `STALE`.
- Generation/owner: `session_generation` and `owner_id` must match across the two
  observations; a change → `UNSTABLE` (invalidates the stability sequence).
- Target generation/sequence ordering is already enforced by Stage A (the latest accepted
  target is the one persisted).

---

## 8. Persistence and concurrency design

**No Stage B persistence is introduced.** The comparison is recomputed on every request from
the durable Stage A target + fresh BrowserOwner observations (stateless/derived). Consequences:
a stale comparison can never overwrite a newer result; no false `MATCHED` survives a restart;
the result is always bound to the current target `event_id` and BrowserOwner generation/owner.
Concurrent requests each evaluate independently (read-only; `observation_seq` is monotonic per
BrowserOwner) and cannot corrupt state. No DB writes → no persistence failure path; a read
error fails closed to `UNCONFIRMED comparison_unavailable`.

---

## 9. HTTP and UI integration

- New route: `GET /v1/browser/account-selection-comparison` — **loopback-only, bearer-auth
  required, GET-only, no query string**; POST → 405. Returns the comparison record. It carries
  no execution/purchase/browser authority and never exposes secrets/tokens.
- The existing Stage A status route and its guards are unchanged.
- **MambaFX UI:** not changed. The unified status UI may consume this SAT read-only endpoint
  in a later step; doing so must distinguish requested target vs observed BrowserOwner account
  vs comparison result vs the independent identity status (which remains `UNAVAILABLE`). No new
  account authority was created.

---

## 10. Test commands and exact results

| Command | Result | Exit |
| --- | --- | --- |
| `python -m pytest tests\test_step6_stage3_stage_b_account_selection_comparison.py -q` | **40 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_stage_a_account_selection_intent.py tests\test_step6_stage3_stage_a_account_selection_intent_http.py tests\test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py tests\test_step6_stage3_stage_b_account_selection_comparison.py -q` | **102 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_identity_http.py tests\test_step6_stage3_identity_evidence.py tests\test_step6_stage3_crosslang.py tests\test_step6_stage2_browser_owner.py tests\test_step6_stage2_observation_endpoints.py tests\test_step6_stage2_observation_http.py -q` | **77 passed** | 0 |
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/accountIdentityVerifier.test.mjs tests/integration/accountIdentityBroker.test.mjs tests/integration/derivMarketDataService.test.mjs tests/integration/accountSelectionIntent.test.mjs` | **61 passed** | 0 |

**Full SAT suite:** `python -m pytest tests -q` → **2299 passed, 0 failed** (208.34 s) =
2259 prior + 40 new Stage B tests. **No regressions; no pre-existing failures.**

Stage B tests cover: comparison correctness (exact match / id / type / currency mismatch /
missing fields / invalid types / unknown-malformed observation), stability (two distinct
matching observations; cached duplicate; account/currency/type change between observations;
owner-id change; generation change; target change mid-observation; stale first/second; future),
lifecycle/recovery (disconnect, no target, observer exception, target change, rapid changes,
service happy path), safety (no navigation/execution surface, execution/purchase always false),
and the GET-only HTTP route (bearer required, query rejected, POST→405, read-only result,
injected-service MATCHED).

---

## 11. Safety-boundary verification

- No browser navigation/click/submit/switch (`account_selection_comparison.py` only references
  these words in its docstring; no such capability exists; `server.py` adds only a GET route).
- No purchase/proposal/execution authority; every record has `execution_authorized=false`,
  `purchase_capability=false`, `browser_switched=false`, `sync_confirmed=false`,
  `target_is_verified_identity=false`, `deriv_account_identity="UNAVAILABLE"`.
- BrowserOwner remains observation-only and unmodified; no Stage C account-selection capability
  introduced; no legacy execution path reopened.
- No second Deriv connection; no WebSocket; `src/market_data/**` untouched; no OAuth change.
- SAT DISARMED; REAL disabled; no genuine DEMO purchase; Stage C not started.

---

## 12. Git preservation

- SAT: branch `step3-sat-contract-compatibility` @
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`; modified 8 (unchanged pre-existing set; `server.py`
  carries additive Stage A + Stage B edits); untracked +2 (comparison module + Stage B test)
  and +1 this report; staged 0.
- MambaFX: branch `step2-mambafx-orchestrator-integration` @
  `50a700b014e96a36346b319676c1262824340c06`; modified 36 (unchanged); untracked +1 this report;
  staged 0. No MambaFX source changed by Stage B.
- No destructive Git; no staging/commit/push/merge/rebase; no dependency installation; all
  pre-existing modifications/untracked files preserved; `src/market_data/**` zero diff.

*(Exact counts in the final STOP summary.)*

---

## 13. Remaining limitations and external blockers

- Stage B is **observation comparison only**; actual account switching remains unimplemented
  (Stage C, not started). `sync_status` semantics remain `UNCONFIRMED` for identity.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL.
- `ACCOUNT_SELECTION_INTENT_SECRET` not provisioned → Stage A protocol fails closed until
  configured server-side.
- MambaFX emitter remains an unwired library; MambaFX UI integration of the comparison
  endpoint (if desired) is not done here.
- A `MATCHED` comparison does not, and must not, be used as identity evidence or to authorize
  execution.

---

## 14. Full SAT suite result

- Command: `python -m pytest tests -q` (SAT root).
- Result: **2299 passed, 0 failed, exit code 0** (208.34 s). No pre-existing failures.

---

## 15. SHA-256 and byte-size verification of both copies

This report is written identically (byte-identical) to:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_IMPLEMENTATION_REPORT.md`

SHA-256 and byte size of both copies are recorded in the final STOP summary. Stage A reports
and earlier audit reports were NOT overwritten.

**Stage B implementation: COMPLETE (observation-only, read-only).** STOP — awaiting a separate
independent, strictly read-only Stage B acceptance audit. Stage C NOT started. No account
switching; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN —
EXTERNAL; SAT DISARMED; REAL disabled; no genuine DEMO purchase authorized.
