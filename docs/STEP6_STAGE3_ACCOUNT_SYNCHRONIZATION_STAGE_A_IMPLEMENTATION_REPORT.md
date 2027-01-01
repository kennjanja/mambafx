# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE A — ACCOUNT-CHANGE SIGNAL CONTRACT AND SAT PENDING-TARGET STATE MACHINE
### IMPLEMENTATION REPORT — MAMBAFX + SUPER AI TRADER

**Date:** 2026-12-22
**Type:** controlled implementation of **Stage A only** + tests + report.
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`
**Governing audit:** `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_ARCHITECTURE_AUDIT.md`

---

## 1. Executive verdict

**Stage A implementation status: COMPLETE (protocol + durable pending-target state machine only).**

- An **authenticated, replay-resistant account-selection INTENT protocol** is operational:
  MambaFX signs an `ACCOUNT_SELECTION_INTENT`; SAT verifies the HMAC over the exact received
  payload, validates a closed schema, enforces freshness/ordering/replay, and durably
  registers a single **latest authoritative pending target**.
- The target is explicitly represented as an **`ACCOUNT_SELECTION_INTENT` (requested
  account)**, never a `VERIFIED_DERIV_ACCOUNT_IDENTITY`. A signed message proves the
  **origin and integrity of the intent**, not the independent identity of the active Deriv
  browser account.
- **No browser navigation, account switching, clicking, form submission, proposal or
  purchase** exists in Stage A. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is preserved;
  `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**; SAT remains **DISARMED**;
  REAL disabled; no genuine DEMO purchase; **Stage B has NOT started**.
- **Actual account synchronization has NOT been achieved and is NOT claimed** (no
  observation/navigation exists yet; sync status is `UNCONFIRMED`).

**Test summary:** Stage A tests all pass — SAT unit **37 passed**, SAT HTTP **13 passed**,
MambaFX **7 passed**; cross-language (Node-built signal accepted by the Python SAT
processor) **verified**; Step 6 regression (SAT **77 passed**; MambaFX **61 passed**);
full SAT suite **2247 passed, 0 failed**. No regressions introduced.

---

## 2. Pre-implementation architecture and dependency findings

- **MambaFX OAuth/Worker** (`src/index.js`): OAuth 2.0 Authorization Code + PKCE S256;
  `GET /me/accounts` **enumerates** accounts (`account_id`, `account_type`, `currency`,
  `balance`); KV session `{access_token, created, trade_authorized}` has no selected-account
  field; `POST /ws/otp` retired `410`. **No account-change signal existed** and **no
  Worker<->SAT channel** existed. The SPA "selected account" is client-side (`ACCTID_KEY` /
  localStorage) -> **intent**, not an authoritative identity.
- **SAT** (`server.py`): loopback bearer-auth `ThreadingHTTPServer`; strict closed-schema
  ingest conventions (`/v1/selection`, `/v1/instructions`); Stage 2 read-only BrowserOwner
  observation routes; Stage 3 signed identity-evidence route (`/v1/browser/identity-evidence`).
  Persistence convention: `Store` (SQLite, WAL, `synchronous=FULL`); separate SQLite DBs for
  Stage 3 evidence (`account_identity_evidence.py`) and browser ownership.
- **SAT BrowserOwner** (`browser_owner.py`): single server-owned browser; observation-only
  API; `purchase_capability=False`, `execution_authorized=False`; no navigation/click/switch.
- **Stage 3 evidence channel** (`account_identity_evidence.py`): HMAC-SHA256 over canonical
  JSON (`sort_keys`, compact, `ensure_ascii`), env-only secret `DERIV_IDENTITY_EVIDENCE_SECRET`
  (absent from both `.env` -> fail-closed). The Node verifier (`accountIdentityVerifier.mjs`)
  mirrors the same canonical JSON.
- **Signing convention adopted for Stage A:** canonical JSON + HMAC-SHA256, closed schema,
  constant-time compare — identical to Stage 3 evidence so Python (SAT) and Node (MambaFX)
  inter-operate byte-for-byte (verified).
- **Proposed modifications (minimal):** one new SAT module + a new SAT ingress/status route
  in `server.py`; one new MambaFX emitter module; focused tests in both repos. **No new
  dependency** (Python stdlib + Node built-ins). **`src/market_data/**` untouched.**

---

## 3. Exact files changed and reasons

### SAT (`C:\Users\Administrator\super-ai-trader`)
| File | Change | Reason |
| --- | --- | --- |
| `super_ai_trader/account_selection_intent.py` | **NEW** | Closed-schema + HMAC signing/verification, durable `PendingTargetStore` (SQLite), `AccountSelectionIntentProcessor` state machine (latest-authoritative target, replay/ordering/freshness/conflict), module singletons. |
| `super_ai_trader/server.py` | **MODIFIED (additive)** | Added route constants `_ACCOUNT_SELECTION_INTENT_ROUTE` (POST) and `_ACCOUNT_SELECTION_STATUS_ROUTE` (GET), `_account_selection_status_payload()`, `Handler.ingest_account_selection_intent()`, and dispatch in `do_POST`/`do_GET`. |
| `tests/test_step6_stage3_stage_a_account_selection_intent.py` | **NEW** | 37 focused unit tests. |
| `tests/test_step6_stage3_stage_a_account_selection_intent_http.py` | **NEW** | 13 authenticated HTTP ingress/status tests. |

### MambaFX (`C:\Users\Administrator\mambafx`)
| File | Change | Reason |
| --- | --- | --- |
| `src/integration/accountSelectionIntent.mjs` | **NEW** | Signed `ACCOUNT_SELECTION_INTENT` builder + optional SAT sender (`buildAccountSelectionIntent`, `sendAccountSelectionIntent`, `canonicalJson`, `signIntentPayload`). Reuses existing OAuth/account source; no new OAuth, no Deriv connection, no browser action. |
| `tests/integration/accountSelectionIntent.test.mjs` | **NEW** | 7 focused tests incl. cross-language canonical/signature vector. |

**No other source/test/config/schema/dependency file was modified.** `server.py` was already
among the 8 pre-existing modified files in the SAT baseline; my edits are strictly additive.

---

## 4. Signal schema and trust/provenance model

Closed schema (`INTENT_FIELDS`, unknown/missing fields rejected), canonical JSON
(`sort_keys`, separators `(",", ":")`, `ensure_ascii`), HMAC-SHA256 hex `signature`:

| Field | Type | Source / trust level |
| --- | --- | --- |
| `schema_version` | `"mfx.deriv.account_selection_intent.v1"` | fixed constant |
| `provider` | `"DERIV"` | fixed constant |
| `signal_type` | `"ACCOUNT_SELECTION_INTENT"` | fixed constant — **never a verified identity** |
| `event_id` | hex/str <=128 | MambaFX (unique per selection event; idempotency + conflict key) |
| `nonce` | str <=128 | MambaFX (replay-resistant; random UUID by default) |
| `account_id` | upper-case `[A-Z0-9_-]{1,64}` | MambaFX **client-selected intent** (SPA selection / `/me/accounts`); strictly validated |
| `account_type` | `"demo"` \| `"real"` \| null | MambaFX (only if source supplies it; null allowed) |
| `currency` | upper-case ISO 3-5 \| null | MambaFX (only if source supplies it; null allowed) |
| `source_generation` | int >= 0 | MambaFX source/session generation (ordering/fencing) |
| `event_seq` | int >= 1 | MambaFX monotonic per source (latest-wins ordering) |
| `issued_at_ms` | int > 0 | MambaFX timestamp (bounded freshness) |
| `signature` | 64-hex | HMAC-SHA256 over canonical payload (no `signature` key) |

**Trust distinction (critical):** an authenticated MambaFX->SAT message proves the **origin and
integrity** of the *selection intent*. It does **not** prove the independent identity of the
active Deriv browser account. The target is a *requested* account, never labelled
`VERIFIED_DERIV_ACCOUNT_IDENTITY`. `DERIV_ACCOUNT_IDENTITY` stays `UNAVAILABLE`.

**No secrets in the signal:** only the HMAC `signature` (over the public fields). OAuth
access/refresh tokens, cookies, session tokens and passwords are never included or accepted.

---

## 5. Authentication and replay-protection design

- **Two-layer auth on ingress:** SAT bearer auth (`SUPER_AI_TRADER_TOKEN`) **and** a valid
  MambaFX HMAC over the exact received payload. Either failing -> reject.
- **HMAC key custody:** `ACCOUNT_SELECTION_INTENT_SECRET` (env-only, >=32 chars), resolved in
  SAT (`intent_secret()`) and MambaFX (`resolveIntentSecret()`); never returned or logged.
  **Not configured in either `.env`** (verified) -> SAT rejects `signing_secret_unavailable`
  (HTTP 403) **fail-closed**; there is no unauthenticated fallback.
- **Exact-bytes verification:** SAT recomputes the HMAC over `json.loads(raw)` canonicalized
  identically to the signer (`sort_keys`, compact, `ensure_ascii`); any body alteration
  invalidates the signature.
- **Replay prevention (durable across restart):** `selection_intent_events` (by `event_id`,
  with a canonical `signal_digest`) and `selection_intent_nonces` (by `nonce`) persist in
  SQLite with `PRAGMA synchronous=FULL`. A reused `event_id` with different content is
  `event_id_conflict`; an identical re-delivery is idempotent `DUPLICATE`; a reused `nonce`
  by a different event is `replayed_nonce`.
- **Freshness:** `issued_at_ms` older than `ACCOUNT_SELECTION_INTENT_MAX_AGE_MS` (default
  60 s) -> `signal_expired`; further than `MAX_SKEW_MS` (5 s) in the future ->
  `timestamp_in_future`.
- **Ordering / staleness:** lower `source_generation` -> `stale_source_generation`; equal
  generation with `event_seq <= current` -> `out_of_order_event`. An older signal can never
  overwrite a newer accepted target.
- **Fail-closed status codes:** `ACCEPTED`->202, `DUPLICATE`->200, `invalid_signature`->401,
  `signing_secret_unavailable`->403, other `REJECTED`->400, invalid JSON->400, oversized->413,
  missing bearer->401, wrong method->405, non-loopback/status query->400/403.

---

## 6. Durable pending-target state machine

- **Store tables:** `selection_intent_events` (every accepted/superseded event + digest),
  `selection_intent_nonces`, and the single-row `pending_account_target` (singleton_id=1).
- **States:** `ACCEPTED`, `DUPLICATE`, `SUPERSEDED`, `REJECTED` (plus `RECEIVED` implicit at
  HTTP ingress before processing). Earlier accepted events become `SUPERSEDED` when a newer
  target is registered; they are retained for replay/conflict detection.
- **Pending-target model** clearly separates: the **requested** account-selection target
  (`pending_target`, `requested_target_type = ACCOUNT_SELECTION_INTENT`), the last accepted
  target, and the **actual synchronization status** which stays `UNCONFIRMED` (Stage A has no
  observation/navigation). The status view always returns `deriv_account_identity =
  UNAVAILABLE`, `target_is_verified_identity = false`, `sync_confirmed = false`,
  `browser_switched = false`, `execution_authorized = false`, `purchase_capability = false`.
- **Persistence:** SQLite with `PRAGMA synchronous=FULL`, `busy_timeout=30000`, single
  transaction per accept; a persistence error fails closed (`persistence_failed`).
- **No execution authority:** nothing in the module navigates, switches, proposes, buys, arms
  SAT, enables REAL or issues readiness.

---

## 7. Concurrency and ordering behaviour

- **Latest-authoritative-target policy:** the single pending target is updated only for a
  strictly newer `(source_generation, event_seq)`; the update + supersede of prior accepted
  events is one atomic transaction. Out-of-order / stale signals are rejected, never applied.
- **Duplicate delivery is idempotent** (same `event_id` + same digest -> `DUPLICATE`, no
  mutation; same `event_id` + different digest -> `event_id_conflict`).
- **Concurrent delivery:** the store uses a re-entrant lock and a single transaction; under
  concurrent delivery the final pending target is the highest accepted `event_seq`
  (deterministic), with at least one acceptance (verified by test).
- **Rapid successive changes:** each newer event supersedes the previous; final target = the
  latest accepted (verified).

---

## 8. Tests executed and exact results

**Stage A (new):**
- SAT unit — `tests/test_step6_stage3_stage_a_account_selection_intent.py`: **37 passed**
  (canonical/HMAC round-trip; 15 schema rejections; accept/duplicate/conflict/replay/
  invalid-signature/tampered-body/missing-secret/expired/future/out-of-order/stale-generation;
  rapid latest-wins; older-never-overwrites-newer; replay-across-restart; newer-after-restart;
  partial-persistence fail-closed; concurrent delivery; status never claims sync/authority;
  no navigation/trade capability).
- SAT HTTP — `tests/test_step6_stage3_stage_a_account_selection_intent_http.py`: **13 passed**
  (bearer required POST+GET; status rejects POST; intent rejects GET; status query rejected;
  accepted->202 with unconfirmed state; status reflects target but never claims switch;
  duplicate->200; invalid signature->401; replayed nonce->400; invalid JSON->400; malformed
  schema->400; secret never leaks).
- MambaFX — `tests/integration/accountSelectionIntent.test.mjs`: **7 passed** (canonical +
  signature vector matches Python; valid signed intent; short/missing secret fail-closed;
  invalid id/type/currency rejected; null type/currency allowed; no token/cookie fields;
  no navigation/switch/purchase export).
- **Cross-language end-to-end:** a Node-built signed intent was accepted by the Python SAT
  processor (`STATUS ACCEPTED`, `PENDING CR1234`, `EXEC_AUTH False PURCHASE False`) —
  confirms HMAC/canonical JSON inter-operate.

---

## 9. Regression results and pre-existing failures

- SAT Step 2/3 regression subset (`test_step6_stage3_identity_http.py`,
  `test_step6_stage3_identity_evidence.py`, `test_step6_stage3_crosslang.py`,
  `test_step6_stage2_browser_owner.py`, `test_step6_stage2_observation_endpoints.py`,
  `test_step6_stage2_observation_http.py`): **77 passed**.
- MambaFX Step 6 + market-data subset (`step6Stage2BrowserOwnerClient.test.mjs`,
  `step6Stage3AccountIdentity.test.mjs`, `accountIdentityVerifier.test.mjs`,
  `accountIdentityBroker.test.mjs`, `derivMarketDataService.test.mjs`,
  `accountSelectionIntent.test.mjs`): **61 passed** (market-data service test included and
  green; `src/market_data/**` unchanged).
- **Full SAT suite:** **2247 passed, 0 failed** (199.25 s). Two earlier full-suite runs
  surfaced flakiness in the new HTTP test caused by test-harness timing (a 5-second client
  timeout and a module-import-captured timestamp that went stale past the 60-second freshness
  window under a 3-minute suite). Fixed in the test harness only: client timeout raised to
  30 s, a TCP readiness wait added in the fixture, and the signed timestamp computed per
  request. No production-code issue; no pre-existing failures observed.

---

## 10. Safety-boundary verification

- **No browser action:** no navigation/click/switch/submit anywhere in Stage A code; the
  processor's public surface has no navigate/click/switch/purchase/proposal/submit/execute/buy.
- **No purchase/execution authority:** every acknowledgement and status view returns
  `execution_authorized=false`, `purchase_capability=false`; the intent cannot arm SAT, enable
  REAL or issue readiness.
- **No credentials:** the signal carries no tokens/cookies; neither the HMAC secret nor the
  bearer token is ever echoed or logged (verified by test: secret not in ack/status).
- **No second Deriv connection:** the MambaFX emitter performs one HTTP POST to SAT; it opens
  no WebSocket and reuses the existing OAuth/account source. `src/market_data/**` untouched.
- **BrowserOwner separation preserved:** BrowserOwner was not modified; it still has no
  purchase/proposal/execution or navigation capability.

---

## 11. Git baseline and working-tree preservation

- **Baseline verified unchanged:** SAT `step3-sat-contract-compatibility` @
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`; MambaFX
  `step2-mambafx-orchestrator-integration` @
  `50a700b014e96a36346b319676c1262824340c06`.
- **Preserved:** all pre-existing modified (SAT 8, MambaFX 36) and untracked files; the new
  Stage A files are additive. No staging/commit/push/merge/rebase/reset/clean/checkout/
  restore/stash; no dependency installation; no `.env` value read or changed (only key names
  listed; `ACCOUNT_SELECTION_INTENT_SECRET` is not configured -> fail-closed).
- **`src/market_data/**`:** untouched (zero diff).

---

## 12. Remaining limitations and blockers

- **Stage A is intent/state only.** No observation comparison (Stage B) or account navigation
  (Stage C). **No account synchronization has been achieved**; sync status stays `UNCONFIRMED`.
- **Identity binding unresolved:** `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
  `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL** (no Deriv server-attested
  selected-account identity, no SAT-reachable least-privilege Deriv credential, no mutual-auth
  channel).
- **Secret not provisioned:** `ACCOUNT_SELECTION_INTENT_SECRET` must be configured (server-side
  only) on both sides before the protocol accepts any signal; until then it fails closed.
- **MambaFX emission wiring:** `accountSelectionIntent.mjs` provides the signed builder/sender;
  hooking it to the SPA's existing account-selection event is a Stage A follow-up wiring step
  (not a browser/Deriv action) and should be reviewed before enabling live emission.
- SAT remains **DISARMED**; REAL disabled; no genuine DEMO purchase; **Stage B not started**.

---

## 13. SHA-256 and byte-size verification of both reports

Both copies of this report are written identically to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_IMPLEMENTATION_REPORT.md`

Byte-identical; SHA-256 and byte size are recorded in the final STOP report.

**FINAL STATUS (Stage A):** implementation complete; all Stage A tests pass; no regressions;
the account-selection INTENT protocol is operational; **actual account synchronization is NOT
achieved and NOT claimed**; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
`DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL; SAT DISARMED; REAL disabled; no genuine DEMO
purchase; **Stage B NOT started**. STOP for independent read-only acceptance audit.
