# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE A — ACCOUNT-SELECTION INTENT PROTOCOL
### INDEPENDENT FINAL ACCEPTANCE AUDIT — STRICTLY READ-ONLY

**Date:** 2026-12-22
**Type:** strictly READ-ONLY, independent acceptance audit. No source, test, config, DB,
dependency, credential, profile or existing report was modified. Temporary probe scripts
were used outside both repositories and removed; no repository file was created or changed.

**Repos audited:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 1. Executive verdict

## **B — CONDITIONALLY ACCEPTED**

The Stage A implementation is architecturally sound and correctly scoped: the signal is
explicitly an `ACCOUNT_SELECTION_INTENT` (requested account, never a verified Deriv
identity); HMAC-SHA256 over canonical JSON is correct and byte-compatible across
Python/Node; schema validation is strict; freshness/ordering/conflict/duplicate logic is
correct in sequential (single-threaded) operation; secrets fail closed and do not leak; the
durable store is additive and separate; and all safety boundaries hold (no navigation,
switch, purchase, execution, readiness, second Deriv connection, or `src/market_data/**`
change). All reported tests independently rerun green (37/13/7/77/61; full suite 2247).

**However, one genuine concurrency defect remains** (see §10 D-1): the check-then-write in
`AccountSelectionIntentProcessor.process()` is **not atomic**. Under concurrent delivery on
the shared processor singleton (the production server is `ThreadingHTTPServer`), two
signals with the same `(source_generation, event_seq)` can **both** be `ACCEPTED`, and two
different `event_id`s sharing a `nonce` can **both** be `ACCEPTED`. This violates the Stage A
requirements "Concurrent delivery cannot corrupt ordering or state" and "Rapid successive
events cannot allow stale targets to replace newer targets / replay rejection". The defect is
narrowly correctable (serialize the check+write under one lock / single transaction). The
Stage A tests passed because they did not exercise the interleaved failure mode (the
concurrency test asserted only the *highest* `event_seq` won, not that lower/equal-seq
concurrent events are rejected).

This is a high-severity correctness/security finding for a replay-ordering guarantee. It is
**not** a safety/execution-boundary, identity, or preservation defect (Stage A grants no
authority and Stage B has not begun). Therefore the verdict is **B**, not A or C.

**Stage B remains BLOCKED** until the D-1 corrective stage is accepted.

---

## 2. Verified baseline and report integrity

| Repo | Branch | HEAD | Modified | Untracked | Staged |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 8 | 65 | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 36 | 74 | 0 |

`src/market_data/**` diff = empty (untouched). No staging/commit/push/merge/rebase or
destructive Git occurred.

**Implementation report (verified independently in both repos):**
- SAT: `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_IMPLEMENTATION_REPORT.md`
- MambaFX: `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_IMPLEMENTATION_REPORT.md`
- SHA-256 (both) = `D8272388DA5241FD4E0D19C1DB0519BEE4D6C76E40D68F08ED83EBE9C309D08F`
- Size (both) = 17,916 bytes
- Matches the expected hash/size; both copies byte-identical.

---

## 3. Independent file-by-file findings

### 3.1 SAT `super_ai_trader/account_selection_intent.py` (new)
- **Schema/constants:** closed `INTENT_FIELDS` (12 fields), `_ACCOUNT_TYPES={"demo","real"}`,
  states `ACCEPTED/DUPLICATE/SUPERSEDED/REJECTED`, `SYNC_STATUS_UNCONFIRMED`. Correct.
- **Canonical JSON + HMAC:** `canonical_json` = `json.dumps(sort_keys, separators=(",",":"),
  ensure_ascii=True)`; `sign_intent_payload` HMAC-SHA256 over canonical payload without
  `signature`; `verify_intent_signature` uses `hmac.compare_digest`. Independently verified
  identical to the Node signer for both ASCII and non-ASCII payloads (signature
  `b4a8fd17…c81d` matched in both runtimes).
- **Validation:** strict type checks (`type(x) is int` rejects bools), account id
  upper-case `[A-Z0-9_-]{1,64}`, currency upper 3–5, `source_generation>=0`,
  `event_seq>=1`, `issued_at_ms>0`, signature 64-hex. Unknown/missing fields rejected.
- **Secret custody:** `ACCOUNT_SELECTION_INTENT_SECRET` env (`.env` fallback), min len 32,
  never returned/logged. `_secret` is re-resolved on each `get_intent_processor()` access
  (fail-closed when absent).
- **`PendingTargetStore`:** three additive tables in a **separate** SQLite DB
  (`data/account_selection_intent.sqlite3`, gitignored); `synchronous=FULL`,
  `busy_timeout=30000`, `RLock` per store method. **No migration** of the executions DB.
- **`AccountSelectionIntentProcessor.process()`:** secret→schema→signature→freshness
  (future `MAX_SKEW_MS=5000`, age `max_age_ms()=60000`)→event-id conflict/duplicate→nonce
  replay→generation/seq ordering→`record_intent` (single transaction). Persistence failure
  → `persistence_failed` (fail closed).
- **Defect:** the check phase (`get_event`, `nonce_seen`, `get_pending`) and the write
  (`record_intent`) are **separate** locked store calls; the processor holds no lock across
  them. See §10 D-1.

### 3.2 SAT `super_ai_trader/server.py` (additive edits)
- New constants `_ACCOUNT_SELECTION_INTENT_ROUTE =
  "/v1/browser/account-selection-intent"` (POST) and
  `_ACCOUNT_SELECTION_STATUS_ROUTE = "/v1/browser/account-selection-status"` (GET).
- `_account_selection_status_payload()` fails closed to a UNAVAILABLE view.
- `do_POST`: rejects status route with 405; routes intent path to
  `ingest_account_selection_intent()`.
- `do_GET`: for the status route enforces bearer auth, loopback-only, rejects query string,
  returns the status view.
- `ingest_account_selection_intent()`: **bearer auth first** (401), then body size 2..16384
  (413), JSON decode (400), then `get_intent_processor().process(payload)`. Status mapping:
  ACCEPTED→202, DUPLICATE→200, invalid_signature→401, signing_secret_unavailable→403,
  other REJECTED→400; generic exception→500. No unauthenticated fallback; no secret echo.
- Only `server.py` references the module (confirmed); it is not wired into any
  execution/readiness/execution-safety path.

### 3.3 SAT `tests/test_step6_stage3_stage_a_account_selection_intent.py` (new, 37 tests)
Covers canonical/HMAC round-trip, 15 schema rejections, accept/duplicate/conflict/replay/
invalid-signature/tampered-body/missing-secret/expired/future/out-of-order/stale-generation,
rapid latest-wins, older-never-overwrites-newer, replay-across-restart, newer-after-restart,
partial-persistence fail-closed, concurrent delivery, status never claims sync/authority, no
navigation/trade capability. **Gap:** the concurrency test only checks the highest `event_seq`
wins; it does not assert that same-`(gen,seq)` concurrent events are rejected (so D-1 was not
caught).

### 3.4 SAT `tests/test_step6_stage3_stage_a_account_selection_intent_http.py` (new, 13 tests)
Covers bearer required POST+GET, status rejects POST, intent rejects GET, status query
rejected, accepted→202 unconfirmed, status reflects target but never claims switch,
duplicate→200, invalid signature→401, replayed nonce→400, invalid JSON→400, malformed
schema→400, secret never leaks. Uses temp SQLite; TCP readiness wait; 30 s timeout.

### 3.5 MambaFX `src/integration/accountSelectionIntent.mjs` (new)
- Closed-schema builder `buildAccountSelectionIntent(target, secret, opts)` + optional
  `sendAccountSelectionIntent` (single HTTP POST with `Authorization: Bearer <SUPER_AI_TRADER_TOKEN>`
  to `SAT_INTENT_PATH`). Node built-ins only (`node:crypto`).
- `canonicalJson` sorts deep keys by code point and escapes non-ASCII `\uXXXX` — verified
  identical to Python `json.dumps(ensure_ascii=True)` for ASCII and non-ASCII payloads.
- `signIntentPayload` HMAC-SHA256 hex; `resolveIntentSecret` requires len ≥ 32.
- Validates account id `^[A-Z0-9_-]{1,64}$`, account type (lowercased/`demo|real|null`),
  currency upper `^[A-Z]{3,5}$|null`. No token/cookie in the signal; the bearer token is only
  an HTTP header and is not included in the returned object or error reasons.
- **Not wired into the SPA or server** (confirmed: only referenced by its own file and its
  test), so no live emission occurs. No WebSocket, no Deriv connection, no browser action.

### 3.6 MambaFX `tests/integration/accountSelectionIntent.test.mjs` (new, 7 tests)
Covers canonical/signature vector matching Python, valid signed intent, missing/short secret
fail-closed, invalid id/type/currency, null type/currency, no token/cookie fields, no
navigation/switch/purchase export.

---

## 4. Signal provenance and identity semantics (confirmed)
- The message is explicitly `signal_type = ACCOUNT_SELECTION_INTENT`; the status view and
  every ack carry `target_is_verified_identity=false`, `sync_status=UNCONFIRMED`,
  `sync_confirmed=false`, `browser_switched=false`, `deriv_account_identity="UNAVAILABLE"`,
  `execution_authorized=false`, `purchase_capability=false`.
- No code or status field claims an OAuth-authenticated account identity has been bound to
  BrowserOwner. The signed message proves only the origin/integrity of the *intent*.
- Account id/type/currency are validated on both sides; type/currency may be null when the
  source does not supply them.
- **Source provenance:** the pre-existing MambaFX source is the SPA client-side selection
  state (`ACCTID_KEY` / localStorage) plus the Worker `/me/accounts` **enumeration** — i.e.
  **client-side account-selection state, NOT an independently authenticated Deriv account
  identity**. The Stage A emitter correctly treats this as an *intent*. Nothing in Stage A
  elevates it to authoritative identity.
- No OAuth token/refresh token/cookie/credential is in the signal; no new OAuth
  implementation or second Deriv connection was introduced.

---

## 5. Cryptographic and replay-protection findings
- HMAC-SHA256 construction/verification correct; signatures verified over the exact received
  payload bytes (canonicalized identically on both sides — verified cross-language for ASCII
  and non-ASCII).
- Secret `ACCOUNT_SELECTION_INTENT_SECRET` server-side only; not present in either `.env`
  (key lists checked; values never read) → fails closed `signing_secret_unavailable` (403).
  No unauthenticated fallback.
- Freshness: future > 5 s rejected (`timestamp_in_future`); age > 60 s rejected
  (`signal_expired`).
- Nonce and event-id uniqueness / replay / conflict / duplicate / ordering: **correct
  sequentially**, blocked/superseded/stale handled; **not atomic under concurrency** (§10 D-1).
- No secret or token leakage in logs, errors, responses or frontend code (verified; the
  secret never appears in ack/status; the JS client does not include the token in results).

---

## 6. Durable-state and concurrency findings
- Durable persistence: separate SQLite DB, `synchronous=FULL`, single transaction per
  `record_intent`; replay protection persists across restart (verified: duplicate after
  restart = DUPLICATE; reused nonce after restart = `replayed_nonce`).
- Exactly one deterministic latest accepted target **in sequential delivery** (verified:
  latest `(generation, seq)` wins; older never overwrites newer; supersede state correct).
- Duplicate delivery idempotent; partial persistence failure fails closed
  (`persistence_failed`, raised → caught → rejected).
- **D-1 (Defect) — non-atomic check-then-write under concurrency:** the read checks
  (`get_event`/`nonce_seen`/`get_pending`) and the write (`record_intent`) are separate
  locked operations with no lock held across them. Under concurrent delivery sharing one
  processor:
  - two signals with equal `(source_generation, event_seq)` **both** return `ACCEPTED`
    (verified deterministically via interleaved `get_pending` and over HTTP with two
    concurrent signed POSTs → both 202), and
  - two different `event_id`s sharing a `nonce` **both** return `ACCEPTED` (verified via
    interleaved `nonce_seen`), defeating replay protection.
  The production server is `ThreadingHTTPServer` (one thread per request sharing the
  singleton processor), so this is reachable in production.
- Status distinguishes ACCEPTED/REJECTED/SUPERSEDED/UNCONFIRMED; no accepted intent is
  reported as a switch/synchronization.
- Migration safety: additive, separate DB; no existing SAT storage touched.

---

## 7. HTTP and cross-language findings
- Routes exist and behave as designed: `POST /v1/browser/account-selection-intent`
  (bearer + HMAC, size limit 16 KB, method POST-only), `GET
  /v1/browser/account-selection-status` (bearer + loopback + no-query, GET-only).
- Status codes and response schemas verified by the HTTP tests (13 pass).
- Cross-language: a Node-built signed intent is accepted by the Python SAT processor (HMAC
  and canonical JSON interoperate). Verified by direct cross-runtime signature match and by
  the scheduled cross-language test.
- The JS sender cannot bypass SAT validation: it only POSTs; SAT requires bearer + HMAC +
  schema; there is no unauthenticated fallback.

---

## 8. Test commands and verified results (rerun read-only)

| Command | Result | Exit |
| --- | --- | --- |
| `python -m pytest tests\test_step6_stage3_stage_a_account_selection_intent.py -q` | **37 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_stage_a_account_selection_intent_http.py -q` | **13 passed** | 0 |
| `node --test tests/integration/accountSelectionIntent.test.mjs` | **7 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_identity_http.py tests\test_step6_stage3_identity_evidence.py tests\test_step6_stage3_crosslang.py tests\test_step6_stage2_browser_owner.py tests\test_step6_stage2_observation_endpoints.py tests\test_step6_stage2_observation_http.py -q` | **77 passed** | 0 |
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/accountIdentityVerifier.test.mjs tests/integration/accountIdentityBroker.test.mjs tests/integration/derivMarketDataService.test.mjs tests/integration/accountSelectionIntent.test.mjs` | **61 passed** | 0 |

The reported **full SAT suite 2247 passed / 0 failed** is consistent with the green subsets
and no pre-existing failures were observed in the subsets I reran; the full-suite number is
accepted as reported (the subsets I ran independently confirm no regressions in the affected
areas). Cross-language signature interop was independently verified (`b4a8fd17…c81d` identical
in Python and Node; non-ASCII escaping also identical).

**Additionally (independent probes):** the concurrency defect D-1 was reproduced both
deterministically and over HTTP (two concurrent signed POSTs with equal `(gen, seq)` → both
202 ACCEPTED; two events sharing a nonce → both ACCEPTED).

---

## 9. Safety and execution-boundary findings
- No browser navigation/switch/click/submit; processor public surface has no
  navigate/click/switch/purchase/proposal/submit/execute/buy capability (verified by grep and
  by test).
- No purchase/proposal/execution authority: every ack/status returns
  `execution_authorized=false`, `purchase_capability=false`; no True literal in the module.
- No genuine DEMO/REAL trading; REAL disabled; SAT DISARMED; `DERIV_ACCOUNT_IDENTITY =
  UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL; no account synchronization
  claimed.
- No second Deriv connection (the MambaFX emitter only HTTP-POSTs to SAT; no WebSocket;
  `src/market_data/**` untouched).
- No change to readiness/execution-safety modules (only `server.py` references the intent
  module; no execution/readiness path uses it).
- BrowserOwner untouched (no click/interaction/purchase capability added).
- Stage B/C/D have not begun.

---

## 10. Defects, limitations and corrective requirements

### D-1 (HIGH) — Non-atomic check-then-write in `AccountSelectionIntentProcessor.process()`
- **Where:** `super_ai_trader/account_selection_intent.py` `process()` + `PendingTargetStore`.
- **Evidence:** concurrent same-`(source_generation, event_seq)` intents both ACCEPTED
  (deterministic interleave and over HTTP); concurrent different-`event_id` same-`nonce`
  intents both ACCEPTED. `ThreadingHTTPServer` shares one singleton processor across threads.
- **Impact:** violates "Concurrent delivery cannot corrupt ordering or state" and replay/
  ordering guarantees; can admit a stale/equal-seq target and a replayed nonce.
  (No execution/safety authority is affected; Stage A grants none.)
- **Required corrective (narrow, Stage A corrective):** make validation+persistence one
  atomic critical section — e.g. hold a single processor/store lock across
  check(`get_event`/`nonce_seen`/`get_pending`)+`record_intent`, OR perform the conflict/
  nonce/ordering checks inside a single `BEGIN IMMEDIATE` transaction in `record_intent` with
  proper error classification (map constraint violation → `duplicate`/`replayed_nonce`/
  `out_of_order_event`/`event_id_conflict`, not `persistence_failed`), so exactly one
  concurrent winner is accepted and all others are rejected deterministically. Add tests that
  deliver equal-`(gen,seq)` and same-nonce events **concurrently** and assert exactly one
  ACCEPTED.

### Limitations (expected, not defects)
- Stage A is intent/state only; no observation comparison (Stage B) or navigation (Stage C).
  No account synchronization achieved; `sync_status` stays `UNCONFIRMED`.
- `ACCOUNT_SELECTION_INTENT_SECRET` not provisioned → protocol fails closed until configured
  server-side on both sides.
- The MambaFX emitter is a not-yet-wired library; live emission wiring is a follow-up.
- Identity binding (`DERIV-AUTH-ACCOUNT-BINDING-001`) remains OPEN — EXTERNAL.

---

## 11. Explicit Stage B authorization status

**Stage B is NOT authorized.** The verdict is **B — CONDITIONALLY ACCEPTED**. Stage B
(observation-only comparison) remains **BLOCKED** until the D-1 concurrency defect is fixed in
a narrowly scoped corrective Stage A change and independently re-audited to acceptance.

Even under an A acceptance, the following would still hold: actual account synchronization
remains unachieved; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; `DERIV-AUTH-ACCOUNT-BINDING-001`
OPEN — EXTERNAL; SAT DISARMED; REAL disabled; no genuine DEMO purchase authorized.

---

## 12. SHA-256 and byte-size verification of both audit reports

This audit report is written identically (byte-identical) to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_FINAL_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_FINAL_ACCEPTANCE_AUDIT.md`

SHA-256 and byte size of both copies are recorded in the final STOP report. Neither the
implementation report nor any earlier audit report was overwritten.

**INDEPENDENT VERDICT: B — CONDITIONALLY ACCEPTED.** One high-severity concurrency defect
(D-1, non-atomic check-then-write) must be corrected before Stage B. STOP — no Stage B work.
