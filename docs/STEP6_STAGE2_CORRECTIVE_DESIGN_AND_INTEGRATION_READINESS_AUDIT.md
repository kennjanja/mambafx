# STEP 6 — STAGE 2 — CORRECTIVE DESIGN AND INTEGRATION-READINESS AUDIT

**Phase:** READ-ONLY architecture and security audit
**Date:** 2026-12-31
**Subject:** Implementation-ready architecture for integrating MambaFX account-selection events with SAT's account-synchronization and identity-evidence infrastructure.
**Method:** Fresh read-only source audit + live read-only probes. No source/config change, no route enablement, no restart, no account switch, no intent submission, no proposal/purchase, no REAL, no secret disclosure.

---

## 0. Formal verdict

**VERDICT: B — PARTIALLY VERIFIED**

The *controlling architecture* is sound and the safety invariants hold. But two material integration paths are **not** verified and one material defect was found:

1. **D-1 (HIGH, NEW): MFX cold-store bootstrap deadlock.** The MFX-side verifier can never reach `VERIFIED` against live SAT evidence. A cold MFX identity store rejects the first live record (`stable_observation_count_inflated`) and, because the rejection precedes the anchor commit, stays cold forever. Proven live (§5.2, trivial 3-cycle trace in 5.2b). *This blocks the MFX half of the identity-evidence integration.*
2. **D-2 (HIGH, NEW): MFX-restart intent-ordering deadlock.** The MFX intent `event_seq` is an in-memory counter that resets to 1 on MFX restart, while `source_generation` is hard-coded `1` and SAT's singleton `pending_account_target` is never cleared. A second intent after an MFX restart is rejected `out_of_order_event` with no self-healing path. *This blocks the second-and-subsequent selection event in the intended lifecycle.*
3. **D-3 (MEDIUM): `checkPreparationBinding` has no production caller.** It is invoked only from `verify()` (line 504) and tests. The preparation pipeline uses the *readiness* verifier, not this identity verifier. So the "preparation binding" is a designed helper **not currently wired** to any production preparation boundary.

Because D-1/D-2 are path-blocking **defects** (not merely unverified assumptions), and because §7 states REAL must remain disabled, the architecture is *safe* (nothing unsafe is reachable) but **not yet implementation-complete**. Hence **B**.

*Note:* an unsafe authorization path was **not** introduced; the invariants (`execution_authorized:false`, `purchase_capability:false`, REAL prohibited, DEMO-only) hold in source and live state. This is a hard-reject only if an invariant is violated (verdict C). It is not; verdict is B.

---

## 1. Controlling architecture — conformance check

| Requirement | Status | Evidence |
|---|---|---|
| MFX remains user-facing app; keeps OAuth, account-selection UI, market data, strategies | **Confirmed** | MFX `server.js`; `src/trading/gridSessionAuth.js`; `src/market_data/**` untouched (see §6) |
| MFX sends account-selection intent automatically | **Partially** — intent is emitted by `gridSessionAuth.js` on every account selection, forwarded through `satProxy.js` `/api/sat/account-selection-intent`; SAT ingestion is real; but the end-to-end path fails at D-2 for the 2nd+ event and is gated by SAT selection DISABLED | §4 trace |
| SAT is the sole execution authority; owns sync, readiness, execution gates | **Confirmed** | `account_sync_orchestrator.py`; `auto_execution.py` (DEMO-only gate at line 60); `account_evidence.py:217` |
| SAT returns synchronization/lifecycle results to MFX | **Confirmed** | `/v1/browser/account-sync-status` live: `selection_state:DISABLED`, `sync_state:SELECTION_INTERRUPTED`, `intent_accepted:false`; `satProxy` forwards to `/api/sat/account-sync-status` |
| No 2nd OAuth, no 2nd market-data connection, no 2nd execution authority, no manual SAT workflow, no MFX purchase route | **Confirmed** | MFX `server.js` has no purchase/proposal submission route; `satProxy` only relays; SAT owns execution |
| `src/market_data/**` unchanged | **Confirmed** | git status: no changes; files dated 12/16–17 (pre-session) |
| Existing DEMO residual-risk acceptance preserved | **Confirmed** | `assumed_account_consistency.py:31` DEMO ONLY; `execution_scope = DEMO` |
| Fail-closed preserved | **Confirmed** | verifier `_result()` hard-codes false; route catch → disabled; broker rejects on non-2xx |
| Strategy-owned stake decisions; no global stake caps / daily loss limits | **Confirmed absent** | search found no `daily_loss_limit` / `global_stake_cap` anywhere |

---

## 2. Baseline and repository audit (freshly verified, not assumed)

| Item | Verified value |
|---|---|
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` |
| MFX process | pid 24820 (node), alive; **started 3:59 PM — after `.env` written 3:18 PM** (so env flags loaded) |
| MFX port | 8787 — `GET /api/browser/identity` → **401** (unauthenticated) |
| MFX untracked | **counts moved vs prior baseline** (other workstreams); HEAD unchanged |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| SAT process | pid 30520 (python), alive; health: `execution_enabled:false`, `account_mode:DEMO` |
| SAT port | 8765 |
| SAT untracked | moved vs baseline; HEAD unchanged |
| BrowserOwner | live owner_id **`cbe83f01dcaa4a2692fdd802735f79ad`**, session_generation **1** (matches Stage-2 baseline) — but note Stage-1 churn report (see §6) |
| Flags | MFX: `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1`, `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` **unset**; SAT: `MAMBAFX_BROWSER_OWNER_ENABLED=1`, `MAMBAFX_ACCOUNT_SELECTION_ENABLED` **unset** |
| Secrets | `DERIV_IDENTITY_EVIDENCE_SECRET` present both, **128**; `ACCOUNT_SELECTION_INTENT_SECRET` present both, **64**; values never printed |
| Prior report | `STEP6_STAGE2_MFX_IDENTITY_HTTP_INTEGRATION_AUDIT_REPORT.md` byte-identical in both docs/ (SHA-256 recorded in §6) |

**Live SAT state snapshot (read-only):** owner `cbe83f01…`, `session_generation:1`, `sync_state:SELECTION_INTERRUPTED`, `selection_state:DISABLED`, `selection_enabled:false`, `intent_accepted:false`, `pending_target:null`, `browser_connected:true`, `active_account:DEMO|USD|active`. Account-selection **DISABLED** (flag unset).

---

## 3. F-2 and F-3 corrective design review

### 3.1 F-2 — disabled route returns 200, not an explicit disabled 4xx/5xx
Current contract (`server.js:481–485`): GET returns `200` with body `{ ok:false, application:'mambafx-unified', deriv_account_identity:'UNAVAILABLE', readiness_capability:false, purchase_capability:false, execution_authorized:false, status:'UNAVAILABLE', reason:'identity_evidence_disabled' }`. The *unauthenticated* path returns 401 (session gate 207–227) — that is separate and correct.

- **Do clients distinguish states?** Yes — consumers must key on `reason` (`identity_evidence_disabled` / `verification_unavailable`) plus `status` (`UNAVAILABLE`/`INVALID`/`STALE`/`VERIFIED`). A 200 with `ok:false` is semantically "answered: unavailable". Robust clients will *not* treat `ok:false` as success.
- **Is 404/403/409/503 appropriate?** 404 → wrong (route exists). 403 → wrong (authentication passed). 409 → wrong (no conflict). **503** is the only defensible alternative: "service unavailable – identity evidence disabled". It would break any client expecting 200 JSON, and adds no security value (the body already says disabled, `execution_authorized:false`).
- **Would changing it break clients?** No client currently consumes this route (verified exhaustive grep across MFX JS/MJS/HTML: only server def + broker constant). So the risk is *future* client confusion, not a current break.
- **Is disabled-by-default preserved?** Yes — flag unset → disabled response, no store created.
- **Is enablement independent of execution auth?** Yes — the route always returns hard-coded `execution_authorized:false, purchase_capability:false` regardless of flag.

**Recommendation (do NOT implement now):** keep the contract, but make the *disabled* semantics explicit and non-ambiguous by (a) leaving HTTP 200 with `ok:false` (compat) **or** switching to 503 only under a clearly-versioned v2 endpoint; (b) adding an explicit `state:"DISABLED"` field to the body so clients never misread `UNAVAILABLE`. Preferred: **add `state` enum**, keep 200. Document that F-2 is a *client-contract clarity* matter, not a security defect.

### 3.2 F-3 — internal verifier exception indistinguishable from flag-disabled
Current: `server.js` catch (line 519) returns the **same** `disabled` body as the flag-off path; an exception is swallowed to fail-closed.

- **Existing exception handling:** server route wraps `broker.establish()` in try/catch; verifier itself converts all failures to structured `{status, reason}`; broker converts transport failures to `UNAVAILABLE`.
- **Are failures observable via safe structured codes?** Only for the *verifier* path (`reason`), not for an *exception* (becomes the disabled body). That is a real observability gap: an exception is indistinguishable from "flag off".
- **Could exception details leak secrets?** The catch returns a fixed body — **no** leak. (No `err.message` is included.) So fail-closed is preserved and no secret exposure exists.
- **Can reporting improve without weakening fail-closed?** Yes — add a distinct, safe `reason:"verification_exception"` (a constant, not the exception text) in the catch body, keep 200/`ok:false`/all flags false. That keeps fail-closed identical and makes the *cause* distinguishable.

**Recommendation (do NOT implement now):** in the catch, emit `{ok:false, status:'UNAVAILABLE', reason:'verification_exception', execution_authorized:false, purchase_capability:false}` using a **constant** reason (never `err.message`). Add a `state` enum as in F-2.

### 3.3 Should F-2/F-3 be corrected before any controlled route activation?
**Yes — but they are LOW and not blockers. Correct F-2 and F-3 in the same package as route activation, and only after D-1 (bootstrap deadlock) is fixed**, because activating the route against D-1 would make the route answer `REJECTED` permanently. Sequence: fix D-1 → fix D-2 → then F-2/F-3 cosmetic → then route activate (still no execution).

---

## 4. Complete account-selection event trace (production path)

```
[1] User selects account in MFX UI
      gridSessionAuth.js: selection handler fires
      NOTE: MFX itself does NOT switch the account here – SAT owns selection.
[2] MFX validates the UI selection (client-side shape only)
[3] Existing MFX server authenticates the session
      server.js 207–227: cookie session gate → 401 if no session
      CSRF: /api/sat/* under session + origin guard (server.js 180–227)
[4] MFX creates/signs account-selection intent
      accountSelectionIntent.mjs: buildAccountSelectionIntent() → nonce, intent_id,
      account_id / account_type / currency, event_seq (in-memory counter → resets on restart D-2),
      source_generation (hard-coded 1 in _p4SourceGeneration), signature HMAC (64-char secret)
[5] MFX sends intent through existing SAT proxy
      satProxy.js handler (~495–560): _checkLocal gate (enabled = MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1),
      POST /v1/browser/account-selection-intent with Authorization Bearer SUPER_AI_TRADER_TOKEN
[6] SAT verifies signature and request freshness
      server.py ingest_account_selection_intent → AccountSelectionIntentProcessor.process()
      verifies HMAC (intent secret), freshness, source_generation, closed schema
[7] SAT validates account ID / account type / currency
      validate_intent_schema (closed fields); account_type ∈ DEMO; currency
[8] SAT records intent
      resolve_and_record(): persists `pending_account_target` singleton; enforces ordering (event_seq strictly > stored → else out_of_order_event)
[9] SAT determines whether a supported synchronization action is permitted
      MAMBAFX_ACCOUNT_SELECTION_ENABLED unset → selection DISABLED; sync_state→SELECTION_INTERRUPTED
[10] BrowserOwner selects/observes the account only when permitted
      browser_owner.py: selection only via request_account_selection when enabled; else observe-only
[11] SAT returns synchronization status
      /v1/browser/account-sync-status → {sync_state, selection_state, intent_accepted, pending_target...}
[12] MFX displays the result
      satProxy → /api/sat/account-sync-status → UI (no current UI consumer of the identity route)
```

### Boundaries — data, trust, auth, signature, replay, idempotency, failure, durability, state-changing

| Boundary | Auth | Trust assumption | Replay/idempotency | Failure behaviour | Durable? | Obs vs state-changing |
|---|---|---|---|---|---|---|
| MFX session gate (server.js 207–227) | cookie session | MFX trusts its own session | n/a | 401 | session store | — |
| MFX intent build (accountSelectionIntent.mjs) | HMAC secret (shared 64-char) | SAT trusts MFX signature | `event_seq` ordering; `nonce` | reject on malformed | intent_id | **state-changing (requests change)** |
| SAT proxy relay (satProxy.js) | Bearer token + local gate | SAT trusts bearer token | relayed | 401/503 | — | relay only |
| SAT ingest (server.py) | bearer + HMAC | SAT trusts secret | closed schema; freshness | 401/400/409 | intent table | **records** |
| SAT ordering (resolve_and_record) | — | SAT trusts monotonic `event_seq` per `source_generation` | strict ordering | `out_of_order_event` | `pending_account_target` singleton (never cleared) | **records** |
| SAT selection (account_selection.py) | internal | SAT trusts policy | cap on attempts | **fail-closed**; UNCERTAIN never auto-retried | interruption records (live: 46) | **state-changing only if enabled** |
| BrowserOwner observe (browser_owner.py) | internal | SAT trusts its observation | — | observation | in-memory | **observational** |
| Evidence issue (account_identity_evidence.py) | HMAC secret 128 | SAT trusts observation | anchor + stable count | fail-closed | SAT sqlite | observational+record |
| MFX verify (accountIdentityVerifier.mjs) | HMAC | MFX trusts secret | replay table + anchor | **fail-closed** (D-1 bug) | MFX sqlite (cold) | **observational only** |

### Missing / disconnected production callers (verified by exhaustive grep)

| Component | Production caller? | Evidence |
|---|---|---|
| `checkPreparationBinding` | **NO** — only `verify()` line 504 + tests | exhaustive grep (src/server, excl tests) |
| `AccountIdentityBroker.establish()` | **NO** — only inside disabled HTTP route | route 486–520 requires flag (unset) |
| MFX `accountSyncOrchestrator.mjs` | **NO** — only tests import it | grep |
| `/api/browser/identity` HTTP route | **NO UI consumer** | exhaustive grep (JS/MJS/HTML) |
| SAT `request_account_selection` | only when selection enabled (flag unset) | account_selection.py |
| SAT `AccountSelectionIntentProcessor.process()` | **YES** — reachable from ingest route | server.py |

**Conclusion of trace:** the intent chain is *designed* and *partially wired* — MFX builds/signs/sends, SAT verifies/records — but the **state-changing half (BrowserOwner acting on the selection) is DISABLED** by `MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset, and the **MFX verify path is unreachable/defective** (D-1, D-3). "A builder/helper exists" is **not** a production path.

---

## 5. Preparation-binding audit

### 5.1 `checkPreparationBinding()` (accountIdentityVerifier.mjs 307–385) — confirmed rules
- **Optional binding** (line 309) → absent binding is `{ok:true, reason:'no_binding_requested'}` — *a binding can legitimately be omitted* (by design; it is optional).
- **Strict primitive types** (316–335): 8 string fields primitive `string`; `session_generation` integer; arrays/objects/numbers/booleans/null → `preparation_binding_malformed:<field>`.
- **Exact comparisons** (337–365): target_account_id↔login_id, target_account_type↔account_mode, target_currency↔currency, owner_id, session_generation.
- **Owner + generation** enforced.
- **Preparation-scoped keys** (preparation_id, preparation_fingerprint, contract_family, execution_attempt_id) must be non-empty and match preparation record (367–385).
- **Absent / malformed / conflicting** → fail closed with distinct reasons.

### 5.2 Defects found (independent)

**D-3 (MEDIUM) — no production caller.** `checkPreparationBinding` is invoked only by `verify()` (line 504) and tests. The preparation pipeline (`preparationManager.mjs`) uses the **readiness verifier** (`readinessVerifier.mjs`), a different module. Therefore:
- The "preparation binding" is **not** part of the production preparation boundary today.
- "Whether every relevant preparation boundary invokes the verifier" → **NO**.
- "Whether binding failures prevent preparation from progressing" → currently **moot** (never called in prod).

**D-1 (HIGH) — cold-store bootstrap deadlock (MFX verifier).**
- `verify()` lines: at 492, on a cold store (`anchor` null) the stable count is capped at 1 (declared `2` is not reachable from a cold anchor); at 496 it rejects with `stable_observation_count_inflated`; the **anchor commit happens at 513–521, after the reject**. Therefore every live SAT record (which always declares `stable_observation_count=2`) is rejected and the anchor is **never** written → the store stays cold **forever**.
- **Proven live:** a fresh isolated store verified the live record → `REJECTED / stable_observation_count_inflated`; three successive fresh live records → all rejected; the store anchor stayed `null`. (Harness `step6_stage2_corrective_live_probe.mjs` + `step6_stage2_cold_warm_probe.mjs`, isolated `%TEMP%` sandbox, removed after.)
- **Consequence:** `AccountIdentityBroker.establish()` returns immediately on `REJECTED` (broker 114–116) — route would answer `REJECTED` forever. **The MFX half cannot reach `VERIFIED` on live evidence.**

**D-2 (HIGH) — MFX-restart intent ordering deadlock** (detailed in §4/§6; root facts):
- `satProxy.js _p4NextEventSeq()` = module-level in-memory counter (resets to 1 on MFX restart).
- `_p4SourceGeneration()` returns hard-coded `1`.
- SAT `resolve_and_record()` rejects `event_seq ≤ stored pending_seq` → `out_of_order_event` (lines 434–437).
- SAT `pending_account_target` singleton is **never cleared** (grep: only written, never deleted/updated to null).
- After an MFX restart, the next intent (seq 1) is rejected permanently until manual intervention.

### 5.3 Separation of the five states — verdict

| State | Cannot become execution authority? | Evidence |
|---|---|---|
| 1 Account-selection intent | Yes, cannot | intent is a record only; selection gated by flag; `execution_authorized:false` |
| 2 Observed account info | Yes | observation payload `deriv_account_identity:UNAVAILABLE`, `target_is_verified_identity:false` |
| 3 Preparation binding | Yes (when it runs) | binding returns `{ok,reason}` only; `_result()` hard-codes false; test L5 |
| 4 Readiness | Yes | readiness verifier separate; `auto_execution.py:60` gated; `account_evidence.py:217` DEMO-only |
| 5 Execution authorization | Only SAT | `EXECUTION_ENABLED=False`, `REAL_ENABLED=False`; MFX has no purchase route |

**No path found where any of 1–4 becomes execution authority**, or where a required binding bypass/omission exists. The risk is that the binding is *not wired* (D-3), not that it is bypassable.

---

## 6. Evidence lifecycle & session generation

### 6.1 Lifecycle (from source)

| Aspect | Detail | Source |
|---|---|---|
| Issuance | `IdentityEvidenceIssuer.issue()` builds 17 closed fields, signs | account_identity_evidence.py 529–760 |
| HMAC | HMAC-SHA256 hex, 64-char, min secret 32 | verifier 97–103; py 152–178 |
| Canonical JSON | code-point key sort, ensure_ascii-equiv | verifier 64–95; py 152–162 |
| Freshness/TTL | skew 5s, expiry in record; MFX checks `evidence_expired`/`evidence_stale`/`clock_skew` | verifier 434–439 |
| Stable observations | `REQUIRED_STABLE_OBSERVATIONS=2`, interval 1000ms | verifier 31–53, 526 |
| Owner ID | BrowserOwner `_owner_id`; MFX verify uses evidence's owner only | browser_owner.py; verifier 268–278 |
| Session generation | BrowserOwner `_generation`; MFX `_sameIdentity` includes it | verifier 268–278 |
| Revocation | Durable: session/account/evidence scopes | verifier 196–233; py 249–527 |
| MAX_OBSERVATION_AGE (SAT) | 60s record max age in consistency gate | assumed_account_consistency.py 77 |

### 6.2 Stage-1 restart behavior (confirmed in source)
- `browser_owner.py`: `_owner_id = uuid4().hex` **per process** → owner_id **changes on SAT restart**; `_generation = 0` initialized at construction.
- **Consequence:** after SAT restart, the previous owner's evidence must not be treated as current. The current-owner check rejects old-owner evidence (new owner_id mismatch). The new generation must **not** be revoked during startup (revocation is not performed on a fresh owner). Old-owner evidence fails current-owner checks.
- **MFX handling of owner churn:** verified via `_sameIdentity` + anchor: the MFX verifier treats `owner_id` as a key in `_sameIdentity`, and the anchor is per-owner. **But** since MFX `verify()` is only reached from the disabled route (unprimed store), MFX currently has **no live path** exercising owner churn.
- **`_sameIdentity` (268–278)** requires generation+login_id+account_mode+is_virtual+currency equality; a change → `account_switched_between_observations` and durable revocation of both accounts (466–473). A generation change → `session_changed_between_observations` (457–465). *(Tested E1/E2 in prior harness — still holds.)*

### 6.3 Unsafe windows (identified)
- **W-1 (from D-1):** between SAT observation and MFX verification, a cold MFX store rejects; no window of accepted-but-stale evidence exists; the risk is a **permanent block**, not a leak.
- **W-2 (from D-2):** between MFX restart and the next selection, the intent is rejected; no unsafe acceptance, but a functional deadlock.
- **W-3:** between a recorded intent (pending_target) and the (disabled) selection action, the pending row persists; if selection is later enabled, the stale pending row could mislead ordering — **must be cleared before enabling** (corrective package).
- **Concurrency:** `pending_account_target` is a singleton (last-writer wins); concurrent selections rely on strict `event_seq`; an out-of-order event is rejected (fail-closed).

**No unsafe window where observational evidence is treated as authoritative Deriv identity.** Two stable observations are **not** authoritative identity attestation (policy `DOES_NOT_ESTABLISH = authoritative_deriv_identity`, `ESTABLISHES = observation_match`).

---

## 7. Four account transition scenarios — see companion report `STEP6_STAGE2_FOUR_ACCOUNT_TRANSITION_SCENARIOS.md`.

Summary: **all four are BLOCKED/assumed** with the current flags — none is genuinely verified. REAL stays disabled. `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN / EXTERNAL.

---

## 8. HMAC integrity ≠ identity attestation; HTTP identity route design — see `STEP6_STAGE2_IDENTITY_HTTP_ROUTE_DESIGN.md`.

---

## 9. Security invariants (independently verified)

| Invariant | Verified | Evidence |
|---|---|---|
| `EXECUTION_ENABLED = False` | Yes | SAT health `execution_enabled:false`; `auto_execution.py:60` |
| `REAL_ENABLED = False` | Yes | `account_evidence.py:217`; `assumed_account_consistency.py:31,71`; policy `real_account_authorized:False` |
| `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` | Yes | observation payloads; `policy_status` does not set it |
| `TARGET_IS_VERIFIED_IDENTITY = False` | Yes | observation payloads |
| `EXECUTION_AUTHORIZED = False` | Yes | verifier `_result()`; route hard-coded; assumed policy |
| `PURCHASE_CAPABILITY = False` | Yes | verifier `_result()`; route |
| HMAC ≠ identity attestation | Yes | `DOES_NOT_ESTABLISH = authoritative_deriv_identity` |
| Account enumeration ≠ selected-account proof | Yes | MFX no listing endpoint; SAT observation-based |
| MATCHED is observation only | Yes | `ESTABLISHES = observation_match` |
| Preparation ≠ execution authorization | Yes | binding returns `{ok,reason}`; `_result()` |
| READY ≠ execution authorization | Yes | readiness verifier + auto_execution gates |
| MFX cannot submit purchases | Yes | no purchase route in MFX `server.js` |
| SAT sole purchase authority | Yes | all execution in SAT |
| UNCERTAIN never auto-retried | Yes | recovery rule; `account_selection.py` |
| No overlapping purchases without reconciliation | Yes | recovery/interruption; 46 interrupted / 200 attempts (live) |
| Strategy stake ownership unchanged | Yes | no change found; no global cap |
| No global stake cap / daily loss limit | Yes | removed/absent |
| REAL prohibited | Yes | DEMO-only gates |

---

## 10. Deriv identity attestation blocker

### 10.1 Distinction ladder

| Layer | What it proves | Not proven |
|---|---|---|
| MFX OAuth identity | user logged into Deriv via MFX OAuth | not the selected trading account |
| BrowserOwner browser session | a browser session owned by the BrowserOwner exists | not account authority |
| DTrader displayed account | what DTrader shows | display ≠ credential proof |
| Same-session account API observation | SAT observed the account with its session | observation ≠ attestation |
| Signed SAT evidence | SAT (secret holder) observed this account | HMAC integrity ≠ identity |
| MFX signature verification | MFX verified SAT's HMAC | integrity of carrier, not identity |
| **Authoritative Deriv selected-account identity** | the Deriv platform asserts "this session is this account" | **NOT achieved** |

### 10.2 What would actually close the external blocker
- A **Deriv-side authoritative attestation** that binds the session/user to a specific account ID (e.g. a signed statement from Deriv's auth API, an account-scoped token/session response the SAT trusted via a separate approved channel). **Not invented here** — no Deriv API capability is assumed.
- **No** use of `/options/accounts/{id}/otp` as an unapproved workaround.
- **No** second Deriv connection; **no** Deriv inquiry.

`DERIV-AUTH-ACCOUNT-BINDING-001` = **OPEN — EXTERNAL**. Not closed by this audit.

---

## 11. Deliverables & hashes

Companion reports written to both repos' `docs/` (byte-identical, hashes in §11.1 table):
1. `STEP6_STAGE2_CORRECTIVE_DESIGN_AND_INTEGRATION_READINESS_AUDIT.md` (this file)
2. `STEP6_STAGE2_ACCOUNT_SELECTION_EVENT_TRACE.md`
3. `STEP6_STAGE2_PREPARATION_BINDING_AND_EVIDENCE_LIFECYCLE_AUDIT.md`
4. `STEP6_STAGE2_FOUR_ACCOUNT_TRANSITION_SCENARIOS.md`
5. `STEP6_STAGE2_IDENTITY_HTTP_ROUTE_DESIGN.md`

All 5 also copied to `C:\Users\Administrator\super-ai-trader\docs\`.

### 11.1 Audited source hashes (read-only; informative)
| Path | Bytes | SHA-256 |
|---|---|---|
| `C:\Users\Administrator\mambafx\server.js` | 56803 | `1bf0c485…7089f96` |
| `…\mambafx\src\integration\accountIdentityVerifier.mjs` | 26477 | `726441d8…c41ec3343` |
| `…\mambafx\src\integration\accountIdentityBroker.mjs` | 6041 | `68fb939c…c7c1eceb8` |
| `…\mambafx\src\integration\accountSelectionIntent.mjs` | 8074 | `8f212199…d694e2a7` |
| `…\mambafx\src\integration\satProxy.js` | 31137 | `29d22b5a…1521732c1` |
| `…\mambafx\src\integration\accountSyncOrchestrator.mjs` | 9026 | `f2f329e6…c7316d6` |
| `…\mambafx\src\integration\browserOwnerClient.mjs` | 4712 | `a945c090…ce388c9f` |
| `…\mambafx\src\trading\gridSessionAuth.js` | 13164 | `c8dada0a…e61a69c` |
| `…\super_ai_trader\server.py` | 49370 | `b0eb47aa…894049` |
| `…\super_ai_trader\account_selection_intent.py` | 32413 | `46665ffa…cbdcb2` |
| `…\super_ai_trader\account_selection.py` | 53064 | `076ea262…e4de246` |
| `…\super_ai_trader\account_selection_comparison.py` | 20905 | `e6df3255…a42318` |
| `…\super_ai_trader\account_selection_recovery.py` | 19809 | `df7e6d47…f1eb29` |
| `…\super_ai_trader\account_sync_orchestrator.py` | 16808 | `ab1fd6a7…69b2e7` |
| `…\super_ai_trader\browser_owner.py` | 38073 | `057cef73…0e156d5` |
| `…\super_ai_trader\account_identity_evidence.py` | 38475 | `f7d17768…9f5158` |
| `…\super_ai_trader\assumed_account_consistency.py` | 31991 | `7dbadc38…c7a1f5` |
| `…\super_ai_trader\account_evidence.py` | 9214 | `eebdde2b…c56ce4` |
| `…\super_ai_trader\auto_execution.py` | 52972 | `14facf14…34710c9` |

*(Secrets `DERIV_IDENTITY_EVIDENCE_SECRET` (128) and `ACCOUNT_SELECTION_INTENT_SECRET` (64) were never printed/disclosed. Full SHA-256 values are in the per-report tables.)*

---

## 12. Recommended corrective packages (do NOT implement now)

| Package | Fixes | Scope | Depends on |
|---|---|---|---|
| **PKG-A** | D-1 cold-store bootstrap deadlock | verifier: allow a cold-anchor first observation to advance the anchor from `stable_count==1` (or treat declared `2` on cold store as bootstrap), while preserving the inflated-count defence | none |
| **PKG-B** | D-2 MFX-restart ordering deadlock | persist MFX `event_seq` + real `source_generation`; SAT clear/supersede `pending_account_target` on resolved/settled or gen-bump | PKG-A |
| **PKG-C** | D-3 wire binding into preparation | call `checkPreparationBinding` at the real preparation boundary (or clearly document it as designed-not-wired) | PKG-A |
| **PKG-D** | F-2/F-3 response clarity | add `state` enum + `verification_exception` constant reason; keep fail-closed | PKG-A |
| **PKG-E** | route activation (still no execution) | enable `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` only after PKG-A/B | PKG-A/B |

### Implementation dependencies
PKG-A before PKG-B; PKG-A before PKG-D; PKG-A before PKG-E; PKG-E last. PKG-C independent of A/B but must not change authority.

### Acceptance criteria (per package)
- PKG-A: cold temp store + live SAT evidence reaches `VERIFIED` with `execution_authorized:false`; inflated-count still rejected; live evidence verifies; no production DB writes in tests.
- PKG-B: after an MFX restart, second intent accepted (no `out_of_order_event`); stale pending cleared; replay rejected.
- PKG-C: a preparation boundary fails closed on binding mismatch (tested); no authority change.
- PKG-D: disabled and exception responses are distinguishable; both `execution_authorized:false`.
- PKG-E: route returns `VERIFIED` (signature) but `execution_authorized:false, purchase_capability:false`; `DERIV_ACCOUNT_IDENTITY` stays `UNAVAILABLE`.

### Safety & rollback
- Every package keeps `execution_authorized:false`, `purchase_capability:false`, REAL disabled.
- Route stays disabled until PKG-A verified.
- Rollback = revert flag to unset + code revert; no migration required for PKG-A/B (in-memory/shared secret).

---

## 13. Independent audit verdict

Re-read of the deliverables and source confirms the above. Documented **facts** (source-verified) are separated from **assumptions** (unverified) and **recommendations**. **No invariant is violated; the architecture is safe; two path-blocking defects (D-1, D-2) and one unwired gate (D-3) are open.**

**Formal verdict: B — PARTIALLY VERIFIED.**

**Recommended next implementation package: PKG-A** (fix the MFX cold-store bootstrap deadlock in the verifier), then PKG-B (intent ordering persistence). Only after these should the route be considered for controlled activation (PKG-E), and even then **no execution**. `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**; REAL remains disabled.