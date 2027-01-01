# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE B — OBSERVATION-ONLY ACCOUNT COMPARISON
### INDEPENDENT FINAL ACCEPTANCE AUDIT — STRICTLY READ-ONLY

**Date:** 2026-12-22
**Type:** strictly READ-ONLY independent audit. No source, test, config, DB, dependency,
credential, profile or previous report was modified. Probe scripts ran outside both repos
and were removed; no repository file was created or changed by this audit.

**Repos audited:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 1. Executive verdict

## **A — STAGE B COMPLETE AND ACCEPTED**

Stage B is a genuinely **observation-only, read-only** comparison of the latest accepted Stage A
`ACCOUNT_SELECTION_INTENT` target against the current BrowserOwner account observation. Every
comparison, stability, freshness, target-race, HTTP/authentication, identity-semantics and
safety requirement is independently verified against the actual source (not just the report).

- The comparison record is a **stateless, versioned, read-only** evaluation recomputed on each
  request from the durable Stage A target + fresh BrowserOwner observations; no competing
  persistent comparison state, so no stale result can overwrite a newer target and no false
  `MATCHED` can survive a restart.
- **`MATCHED` = observation match only.** Every response and status path preserves
  `comparison_is_identity_verification=false`, `deriv_account_identity="UNAVAILABLE"`,
  `target_is_verified_identity=false`, `execution_authorized=false`, `purchase_capability=false`,
  `browser_switched=false`, `sync_confirmed=false`.
- No navigation/click/submit/switch, no purchase/proposal/execution/readiness, no second Deriv
  connection, no OAuth change, `src/market_data/**` untouched, BrowserOwner unchanged, no
  Stage C capability.
- Independent reruns match the report (Stage B 40; Stage A+corrective+Stage B 102; SAT Step 2/3
  regression 77; MambaFX subset 61; full SAT suite **2299 passed, 0 failed**).
- No critical or high-severity issue remains. One minor, non-security observation is noted
  (unknown extra field tolerance on the internal observation dict) — not a defect.

---

## 2. Baseline and report integrity (verified)

| Repo | Branch | HEAD | Modified | Untracked | Staged |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 8 | 72 | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 36 | 78 | 0 |

`src/market_data/**` diff = empty. No staging/commit/push/merge/rebase.

**Stage B implementation report (both repos):**
- `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_IMPLEMENTATION_REPORT.md`
- SHA-256 (both) = `9150AEC3A3BEB48C54EF14F1693EC3F06A09B79E3D20963F90F44642BDA43291`
- Size (both) = 18,509 bytes — byte-identical, matches expected. Earlier Stage A reports and
  audit reports present and not overwritten.

---

## 3. Independent source-level findings

### SAT `super_ai_trader/account_selection_comparison.py` (new)
- **Constants (verified):** `DEFAULT_MAX_OBSERVATION_AGE_MS=30_000`, `MAX_SKEW_MS=5_000`,
  `DEFAULT_MIN_STABLE_INTERVAL_MS=0`, `REQUIRED_STABLE_OBSERVATIONS=2`, versioned
  `COMPARISON_SCHEMA_VERSION="mfx.deriv.account_selection_comparison.v1"`.
- **`validate_observation(obs)`:** strict type/format checks — `owner_id` non-empty str;
  `session_generation` `type is int` ≥0; `observation_seq` `type is int` ≥1;
  `observed_at_ms` `type is int` >0; `session_status` ∈ {ACTIVE, UNAVAILABLE} and must be
  ACTIVE; no `error`; `login_id` upper-case `[A-Z0-9_-]{1,64}`; `account_mode` ∈ {DEMO, REAL};
  `is_virtual` bool-or-None; `currency` upper alpha 3–5. No guessed/defaulted values.
- **`_obs_usable_or_disconnected(obs)`:** classifies DISCONNECTED (`UNAVAILABLE` with
  `browser_not_connected`/`owner_not_running`/None), `unconfirmed:<err>` (e.g.
  `identity_not_verified`, `currency_unavailable`), `invalid:<reason>` (malformed), or usable.
- **`compare_observations(...)`:** pure, ordered, fail-closed state machine (§4).
- **`AccountSelectionComparisonService.evaluate()`:** reads target *before*, takes N observations
  (REQUIRED_STABLE_OBSERVATIONS), re-reads target *after*; if the target `event_id` changed
  mid-observation it **never reports MATCHED** (rewrites MATCHED→UNSTABLE and any other→UNCONFIRMED
  with reason `target_changed_during_observation`). Observer exception is represented as a
  disconnected observation (fail closed). `status()` wraps `evaluate()` and fails closed to
  `UNCONFIRMED comparison_unavailable`.
- **Identity envelope (`_base_record`):** every record (all states, including the `status()`
  fallback) carries `comparison_is_identity_verification=False`,
  `deriv_account_identity="UNAVAILABLE"`, `target_is_verified_identity=False`,
  `execution_authorized=False`, `purchase_capability=False`, `browser_switched=False`,
  `sync_confirmed=False`, `intent_type="ACCOUNT_SELECTION_INTENT"`, `schema_version`.
- **No navigation/click/switch/purchase** capability exists (the words appear only in the
  module docstring; `execution_authorized`/`purchase_capability` are literal `False`).

### SAT `super_ai_trader/server.py` (additive)
- Added `_ACCOUNT_SELECTION_COMPARISON_ROUTE = "/v1/browser/account-selection-comparison"`,
  `_account_selection_comparison_payload()` (fail-closed fallback), a GET handler
  (bearer 401 → loopback 403 → query 400 → 200), and a POST→405 guard.
- No other route changed; Stage A routes unchanged.

### SAT `tests/test_step6_stage3_stage_b_account_selection_comparison.py` (new, 40 tests)
Covers match/id/type/currency mismatch, missing target fields (fail closed), 9 parametrized
invalid-observation cases, `not-a-dict`/`validate_observation` strictness, stability (two
distinct, cached duplicate, observation disagreement on id/currency/type, owner-id change,
generation change, one observation, stale first/second, future), lifecycle (disconnect,
no-target, observer exception, target-change mid-flight, service happy path), safety (no
navigation/execution surface, execution/purchase False), and the HTTP route (bearer required,
query rejected, POST→405, read-only result, injected-service MATCHED). Uses deterministic
synchronization.

### MambaFX
- **No Stage B source change** (verified: Stage B is a SAT-side read-only comparison on SAT's
  loopback interface). No competing account authority was introduced. The Stage A
  `accountSelectionIntent.mjs`/test remain as accepted.

---

## 4. Comparison-state and precedence analysis

Ordered evaluation in `compare_observations`, each branch `ROLLBACK`-free (pure) and returning
a specific state/reason:

| Precedence | Condition | Result | Reason |
| --- | --- | --- | --- |
| 1 | no accepted target (no `event_id`) | `NO_TARGET` | `no_accepted_target` |
| 2 | any observation disconnected | `DISCONNECTED` | `browser_owner_disconnected` |
| 3 | any observation malformed | `INVALID_OBSERVATION` | specific `invalid_*` |
| 4 | any observation `UNAVAILABLE` (non-disconnect, e.g. `identity_not_verified`) | `UNCONFIRMED` | the error code |
| 5 | no usable observations | `UNCONFIRMED` | `no_observations` |
| 6 | any observation beyond freshness / future skew | `STALE` | `observation_expired` / `observation_in_future` |
| 7 | < 2 usable observations | `UNCONFIRMED` | `insufficient_observations` |
| 8 | same seq+timestamp (cached duplicate) | `UNSTABLE` | `observations_not_distinct` |
| 9 | owner_id / generation changed | `UNSTABLE` | `owner_id_changed` / `session_generation_changed` |
| 10 | two observations disagree (id/type/currency) | `UNSTABLE` | `observations_disagree` |
| 11 | target id/type/currency absent | `UNCONFIRMED` | `target_*_unavailable` |
| 12 | target id / type / currency disagrees | `MISMATCHED` | `account_id_mismatch` / `account_type_mismatch` / `currency_mismatch` |
| 13 | all agree across two stable fresh observations | `MATCHED` | `observation_match` |

**Independently verified (probes):** disconnected-first / invalid-first / stale-first with a
valid second observation return DISCONNECTED / INVALID_OBSERVATION / STALE (never MATCHED);
no-target with valid observations → NO_TARGET; target id is compared exactly
(`target_id != first["login_id"]`); type compares `target_type` (lower-cased) vs
`account_mode.lower()`; currency exact-upper. **An invalid/stale/disconnected observation can
never produce MATCHED** (each returns before the match step). Target `event_id` is retained as
`target_event_id` in every record.

---

## 5. Two-observation stability verification

`MATCHED` requires two usable observations (REQUIRED_STABLE_OBSERVATIONS=2):
- **Distinct:** not (same `observation_seq` AND same `observed_at_ms`) — a cached response
  returned twice → `UNSTABLE observations_not_distinct` (verified by test and probe).
- **Same `owner_id`** and **same `session_generation`** across the two observations —
  owner restart / generation change → `UNSTABLE`.
- **Agreement** on `login_id`, `account_mode`, `currency` — any disagreement → `UNSTABLE
  observations_disagree` (verified: account change, currency change, type change).
- **Both fresh** (window/skew check applies to *every* usable observation, line 301-308).
- **No intervening target change** (service re-read, §6).
Verified: cached-duplicate, equal-seq+time, different-seq-conflicting-data, owner change,
generation change, id/currency/mode changes between observations, stale first, stale second
(all usable observations are freshness-checked), future timestamp, all behave as required.

---

## 6. Freshness and generation findings

- **Freshness:** `DEFAULT_MAX_OBSERVATION_AGE_MS = 30_000` (env
  `ACCOUNT_COMPARISON_MAX_OBSERVATION_AGE_MS`, min 1_000) → an observation older than this is
  `STALE observation_expired`; `MAX_SKEW_MS = 5_000` → `observed_at_ms > now + 5000` is
  `STALE observation_in_future`. Confirmed against implementation and a future-observation probe.
- **Generation/owner:** `session_generation` and `owner_id` must match across the two
  observations; a change → `UNSTABLE` (invalidates the stability sequence). Stage A enforces
  target generation/sequence ordering (latest accepted target only).

---

## 7. Target-race analysis

`AccountSelectionComparisonService.evaluate()`:
1. read `target_before` from `get_intent_processor().status()["pending_target"]` (the durable
   latest accepted target);
2. take N observations;
3. re-read `target_after`;
4. if `target_after.event_id != target_before.event_id` → **never MATCHED**: a MATCHED result is
   downgraded to `UNSTABLE`, otherwise `UNCONFIRMED`, reason `target_changed_during_observation`.
Verified by probe (target changed mid-observation → UNSTABLE + that reason). The service caches
no target (it re-reads every call); it cannot bypass Stage A's latest-target policy.
**Concurrency:** 8 concurrent `evaluate()` calls on the shared service (deterministic barrier)
all evaluated correctly; each call uses its own local `observations` list — no shared mutable
state in the comparison service. Rapid target changes are reflected because the target is read
before and after.

---

## 8. HTTP and authentication findings

`GET /v1/browser/account-selection-comparison`:
- **Bearer auth first** (`self.authorized()`, 401 on failure); **loopback-only**
  (`_is_loopback_host`, 403); **no query string** (400 `unexpected_query`); **GET-only**
  (POST → 405 `method_not_allowed`).
- Returns the versioned comparison record; fail-closed `_account_selection_comparison_payload`
  fallback if the service raises. No unauthenticated fallback; no 2xx without auth.
- Response schema is strict and versioned; the record carries only account-identity
  observation fields (no cookies/tokens/passwords; no credentials are read or returned).
- The endpoint exposes **no navigation/account-selection command** — it is a read-only status
  GET; there is no POST command, no browser action.

---

## 9. Identity-semantics verification

Every path (all comparison states, the service `status()` fallback, and the server payload
fallback) sets:
`comparison_is_identity_verification=False`, `deriv_account_identity="UNAVAILABLE"`,
`target_is_verified_identity=False`, `execution_authorized=False`, `purchase_capability=False`,
`browser_switched=False`, `sync_confirmed=False`.
The module header documents `MATCHED` = observation match only. No code, report, or status field
claims OAuth-to-BrowserOwner identity binding, independently verified Deriv identity, actual
account synchronization, or execution readiness. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
`DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**.

---

## 10. Persistence and restart findings

- **No Stage B persistence.** The comparison is recomputed on every request from the durable
  Stage A target + fresh BrowserOwner observations (stateless/derived); no competing persistent
  comparison state exists; `get_comparison_service()` holds only the callable providers.
- Therefore a stale comparison can never overwrite a newer result; no old `MATCHED` survives a
  restart as current evidence; every request uses the current accepted target and current
  observations. Errors and missing evidence fail closed (`UNCONFIRMED comparison_unavailable`
  or a specific state). No comparison state is cached.

---

## 11. Safety-boundary verification

- No browser navigation / click / submit / account switch (only docstring mentions; no such
  capability; `server.py` adds only a GET route). No DTrader interaction.
- No proposal / purchase / execution readiness; all authority fields literal `False`.
- BrowserOwner remains observation-only and **unchanged** (source `LastWriteTime` precedes the
  Stage B work; `browser_owner.py` is untracked/pre-existing, not modified by Stage B).
- No second Deriv connection / WebSocket; no OAuth change; `src/market_data/**` diff = 0.
- SAT DISARMED; REAL disabled; no genuine DEMO purchase; no Stage C capability present.

---

## 12. Test commands and exact results (rerun read-only)

| Command | Result | Exit |
| --- | --- | --- |
| `python -m pytest tests\test_step6_stage3_stage_b_account_selection_comparison.py -q` | **40 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_stage_a_account_selection_intent.py tests\test_step6_stage3_stage_a_account_selection_intent_http.py tests\test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py tests\test_step6_stage3_stage_b_account_selection_comparison.py -q` | **102 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_identity_http.py tests\test_step6_stage3_identity_evidence.py tests\test_step6_stage3_crosslang.py tests\test_step6_stage2_browser_owner.py tests\test_step6_stage2_observation_endpoints.py tests\test_step6_stage2_observation_http.py -q` | **77 passed** | 0 |
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/accountIdentityVerifier.test.mjs tests/integration/accountIdentityBroker.test.mjs tests/integration/derivMarketDataService.test.mjs tests/integration/accountSelectionIntent.test.mjs` | **61 passed** | 0 |
| `python -m pytest tests -q` (full SAT suite) | **2299 passed, 0 failed** (209.21 s) | 0 |

All reported numbers match the independent reruns. No regressions; no pre-existing failures.

---

## 13. Git preservation

- SAT: branch/HEAD unchanged (`step3-sat-contract-compatibility` @ `639da7ef…34e1f`); 8 modified
  (pre-existing set; `server.py` carries additive Stage A + Stage B edits), 72 untracked, 0
  staged. BrowserOwner unmodified by Stage B.
- MambaFX: branch/HEAD unchanged (`step2-mambafx-orchestrator-integration` @ `50a700b0…340c06`);
  36 modified, 78 untracked, 0 staged; no MambaFX source change from Stage B.
- No destructive Git; no staging/commit/push/merge/rebase; no dependency installation;
  `src/market_data/**` zero diff; all pre-existing modifications/untracked files preserved.

---

## 14. Defects, limitations and remaining blockers

**No blocking defect.** One minor non-security observation:
- `validate_observation()` checks the known identity fields but tolerates unknown extra keys in
  an observation dict. The observation is produced internally by
  `BrowserOwner.observe_account_identity()` (a fixed internal dict), not an external input, so
  this is not a security gap; it is a future-hardening nicety (strict unknown-field rejection)
  that can be applied without changing semantics.

Remaining limitations (not defects):
- Stage B is observation comparison only; actual account switching remains unimplemented
  (Stage C, not started).
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL.
- `ACCOUNT_SELECTION_INTENT_SECRET` not provisioned → Stage A fails closed until configured.
- MambaFX emitter unwired; MambaFX UI integration of the comparison endpoint not done.
- `MATCHED` must never be used as identity evidence or to authorize execution.

---

## 15. SHA-256 and byte-size verification of both audit reports

This audit report is written identically (byte-identical) to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_FINAL_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_FINAL_ACCEPTANCE_AUDIT.md`

SHA-256 and byte size of both copies are recorded in the final STOP summary. No previous report
was overwritten.

**INDEPENDENT VERDICT: A — STAGE B COMPLETE AND ACCEPTED.** All comparison, stability,
freshness, target-race, HTTP/authentication, identity-semantics and safety requirements are
independently verified; no critical or high-severity issue remains. STOP — Stage C requires
separate explicit authorization. Browser account switching remains unimplemented;
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL; SAT
DISARMED; REAL disabled; no genuine DEMO purchase authorized.
