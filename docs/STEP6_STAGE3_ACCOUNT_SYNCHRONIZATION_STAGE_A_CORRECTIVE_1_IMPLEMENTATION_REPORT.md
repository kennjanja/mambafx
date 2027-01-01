# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE A CORRECTIVE 1 — ATOMIC REPLAY, NONCE AND ORDERING ENFORCEMENT
### IMPLEMENTATION REPORT — MAMBAFX + SUPER AI TRADER

**Date:** 2026-12-22
**Type:** narrowly scoped D-1 corrective implementation + deterministic concurrency tests.
**Repos:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`
**Governing audit:** `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_FINAL_ACCEPTANCE_AUDIT.md`
(verdict **B — CONDITIONALLY ACCEPTED**, defect **D-1**).

---

## 1. Executive verdict

**D-1 corrective: COMPLETE.** The non-atomic check-then-write in
`AccountSelectionIntentProcessor.process()` is replaced by a single SQLite
`BEGIN IMMEDIATE` transaction that performs **all** database-dependent checks (event-id
conflict/duplicate, nonce replay, stale generation, out-of-order sequence) **and** the
persistence **and** the commit as one atomic unit. Exactly one concurrent claimant can now
win a nonce or a `(source_generation, event_seq)` slot — across threads **and** across
separate processes/instances sharing the database file.

The independent audit's two reproductions are now impossible:

1. Two concurrent signed requests with identical `(source_generation, event_seq)` → **exactly
   one 202 ACCEPTED**, the other `400 out_of_order_event`.
2. Two different `event_id`s sharing a `nonce` → **exactly one ACCEPTED**, the other
   `400 replayed_nonce`; exactly one durable nonce claim.

Scope was not expanded: no Stage B/C work, no browser action, no purchase/execution, no
second Deriv connection, `src/market_data/**` untouched, cryptographic verification and strict
schema validation unchanged. `ACCOUNT_SELECTION_INTENT` semantics, `DERIV_ACCOUNT_IDENTITY =
UNAVAILABLE`, `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL, SAT DISARMED, REAL disabled,
`execution_authorized=false`, `purchase_capability=false` are all preserved.

**Tests:** new deterministic concurrency tests **12 passed**; Stage A unit **37 passed**;
Stage A HTTP **13 passed**; SAT Step 2/3 regression **77 passed**; MambaFX Step 6 + market-data
**61 passed**; full SAT suite result recorded in §10. No regressions.

---

## 2. Root cause

`AccountSelectionIntentProcessor.process()` performed the conflict/replay/ordering checks with
separate read calls (`store.get_event`, `store.nonce_seen`, `store.get_pending`), each taking
the in-process `RLock` only for its own short read, and then called `store.record_intent(...)`
in a **separate** locked write. No lock spanned the read→write gap, and the checks were not
inside the write transaction. Under the production `ThreadingHTTPServer` (one thread per
request sharing the singleton processor) two concurrent requests could both read "no conflict"
before either wrote, so both were accepted. Because the lock is per-instance, two separate
processes sharing the same DB file would have the same race.

---

## 3. Atomicity design

New `PendingTargetStore.resolve_and_record(...)` performs the whole decision in **one**
SQLite transaction on **one** connection:

1. `db.isolation_level = None` + explicit `BEGIN IMMEDIATE` → acquires the SQLite **reserved
   write lock up front**, so concurrent `BEGIN IMMEDIATE` from any number of connections
   (same process or other processes) serialize; a second writer waits at `busy_timeout`
   (30 s) rather than proceeding on a stale read. This is DB-level serialization, not merely
   an in-process lock.
2. Inside the transaction: check `selection_intent_events` (event-id conflict/duplicate),
   `selection_intent_nonces` (nonce replay), `pending_account_target` (stale generation /
   out-of-order sequence).
3. If any check fails → `ROLLBACK` and return the specific outcome (no state change).
4. If all pass → perform the writes on the same connection (`_write_intent_on_connection`:
   insert event, claim nonce, upsert pending target, supersede prior accepted events) →
   `COMMIT`.
5. Any exception → `ROLLBACK`, return `persistence_failed` (fail closed; nothing acknowledged).

`process()` only reaches `resolve_and_record` after the unchanged cryptographic + schema +
freshness checks (secret→schema→HMAC→future/age window). The acknowledgement is returned only
after `resolve_and_record` reports the commit succeeded.

---

## 4. Transaction boundaries

- **Before the transaction (unchanged, stateless):** secret availability, `validate_intent_schema`,
  `verify_intent_signature`, `timestamp_in_future`, `signal_expired`.
- **Inside the single transaction (`resolve_and_record`):** event-id conflict/duplicate,
  nonce replay, stale generation, out-of-order sequence, the writes, and the commit.
- **No** acknowledgement precedes the commit; a failed transaction cannot leave a partially
  accepted event, nonce, or pending target (rollback).

---

## 5. Conflict / replay mapping

| Inside-txn condition | Outcome | HTTP | Ack reason |
| --- | --- | --- | --- |
| event_id exists, same digest | `DUPLICATE` | 200 | `duplicate_event` (idempotent, no mutation) |
| event_id exists, different digest | `REJECTED` | 400 | `event_id_conflict` |
| nonce already claimed | `REJECTED` | 400 | `replayed_nonce` |
| `source_generation` < current | `REJECTED` | 400 | `stale_source_generation` |
| same generation, `event_seq` <= current | `REJECTED` | 400 | `out_of_order_event` |
| all checks pass + commit | `ACCEPTED` | 202 | `ok` |
| any DB/commit error | `REJECTED` | 400 | `persistence_failed` |

Database-level constraint violations and ordering conflicts are classified by the explicit
in-transaction checks (not a generic `persistence_failed`); `persistence_failed` is reserved
for genuine DB/commit failures.

---

## 6. Files changed

### SAT (`C:\Users\Administrator\super-ai-trader`)
| File | Change | Reason |
| --- | --- | --- |
| `super_ai_trader/account_selection_intent.py` | **MODIFIED** | Added `_connect_immediate()`, `resolve_and_record()` (atomic `BEGIN IMMEDIATE` check+write+commit), `_write_intent_on_connection()` (single write implementation), refactored `record_intent()` to delegate; `process()` now calls `resolve_and_record()` instead of separate checks + write. Schema unchanged (additive/no migration). |
| `tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py` | **NEW** | 12 deterministic concurrency + regression tests. |

No other SAT source/test/config/schema file changed; `server.py` untouched by this corrective.
The MambaFX files are unchanged by this corrective (no MambaFX edits were required).

---

## 7. New deterministic concurrency tests

`tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py` (uses
`threading.Barrier`, no sleep-as-race):

- **Test A** — equal `(source_generation, event_seq)` concurrent: exactly one ACCEPTED, the
  other `out_of_order_event`; exactly one accepted target durably recorded, pending == it.
- **Test B** — same nonce, different event ids concurrent: exactly one ACCEPTED, the other
  `replayed_nonce`; exactly one durable nonce claim row.
- **Test C** — HTTP concurrency through the real `ThreadingHTTPServer` endpoint: equal
  `(gen,seq)` → exactly one 202 ACCEPTED; same nonce → exactly one ACCEPTED / one
  `replayed_nonce`; persisted state agrees with the HTTP responses.
- **Test D** — cross-instance on the same SQLite DB file (two separate `PendingTargetStore` +
  processor instances, no shared in-process lock): same `(gen,seq)` → exactly one ACCEPTED,
  the other `out_of_order_event`; same nonce → exactly one ACCEPTED, the other `replayed_nonce`.
- **Test E** — regressions: sequential duplicate idempotent; event-id conflict rejected;
  replay protection survives restart; rapid successive ordering latest-wins; persistence
  failure (instance `record_intent` override) → `persistence_failed`; atomic-path DB error →
  `persistence_failed` (fail closed).

All 12 passed.

---

## 8. Separate-process / database test results

The cross-instance Test D uses two independent `PendingTargetStore` instances bound to the
same SQLite file — i.e. separate connections with no shared in-process lock — and confirms the
database transaction alone prevents duplicate acceptance (`BEGIN IMMEDIATE` serializes
writers). This exercises the same mechanism that protects separate OS processes sharing the
DB file (SQLite write-lock serialization); the in-process `RLock` is no longer the guard.

---

## 9. Regression results (exact commands, exit codes)

| Command | Result | Exit |
| --- | --- | --- |
| `python -m pytest tests\test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py -q` | **12 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_stage_a_account_selection_intent.py tests\test_step6_stage3_stage_a_account_selection_intent_http.py tests\test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py -q` | **62 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_identity_http.py tests\test_step6_stage3_identity_evidence.py tests\test_step6_stage3_crosslang.py tests\test_step6_stage2_browser_owner.py tests\test_step6_stage2_observation_endpoints.py tests\test_step6_stage2_observation_http.py -q` | **77 passed** | 0 |
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/accountIdentityVerifier.test.mjs tests/integration/accountIdentityBroker.test.mjs tests/integration/derivMarketDataService.test.mjs tests/integration/accountSelectionIntent.test.mjs` | **61 passed** | 0 |

**Full SAT suite:** **2259 passed, 0 failed** (207.71 s) = previous 2247 + 12 new corrective tests.
Stage A unit (37), HTTP (13), corrective concurrency (12) = **62**; regression subsets 77 (SAT)
and 61 (MambaFX) all green. No regressions; no pre-existing failures observed.

---

## 10. Full SAT suite result

- Command: `python -m pytest tests -q` (SAT root).
- Result: **2259 passed, 0 failed, exit code 0** (207.71 s). No pre-existing failures observed.

---

## 11. Safety-boundary verification

- No browser navigation/switch/click/submit; no purchase/proposal/execution authority; every
  ack/status still returns `execution_authorized=false`, `purchase_capability=false`.
- The corrective touched only the SAT intent processor/store (atomic decision) and one new
  test file. Cryptographic verification and strict schema validation are unchanged.
- No second Deriv connection; `src/market_data/**` untouched (zero diff); BrowserOwner and
  readiness modules untouched; no Stage B/C/D work.
- `ACCOUNT_SELECTION_INTENT` semantics, `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`,
  `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL, SAT DISARMED, REAL disabled preserved.

---

## 12. Git preservation

- SAT: branch `step3-sat-contract-compatibility` @
  `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`; modified 8 (unchanged set; `account_selection_intent.py`
  is a Stage A untracked file, now edited in place); untracked +1 new corrective test file and
  +1 this report; staged 0.
- MambaFX: branch `step2-mambafx-orchestrator-integration` @
  `50a700b014e96a36346b319676c1262824340c06`; modified 36 (unchanged); untracked +1 this
  report; staged 0.
- No destructive Git commands, no staging/commit/push/merge/rebase, no dependency
  installation. All pre-existing modifications and untracked files preserved.
- `src/market_data/**`: zero diff.

*(Exact counts are recorded in the final STOP summary.)*

---

## 13. Remaining limitations

- Stage A is intent/state only; no observation comparison (Stage B) or navigation (Stage C).
  No account synchronization achieved; `sync_status` stays `UNCONFIRMED`.
- `ACCOUNT_SELECTION_INTENT_SECRET` not provisioned → protocol fails closed until configured
  server-side on both sides.
- MambaFX emitter remains an unwired library (no live emission).
- Identity binding (`DERIV-AUTH-ACCOUNT-BINDING-001`) remains OPEN — EXTERNAL.

---

## 14. SHA-256 and byte-size verification of both copies

This report is written identically (byte-identical) to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_CORRECTIVE_1_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_CORRECTIVE_1_IMPLEMENTATION_REPORT.md`

SHA-256 and byte size of both copies are recorded in the final STOP summary. The original
Stage A implementation report and the independent acceptance audit were NOT overwritten.

**D-1 corrective: COMPLETE.** STOP — awaiting a new independent, strictly read-only Stage A
corrective acceptance audit. Stage A remains **B — CONDITIONALLY ACCEPTED** until that audit
formally verifies D-1 is resolved. Stage B NOT started. No account synchronization, genuine
DEMO trading, or REAL readiness is claimed or authorized.
