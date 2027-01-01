# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE A CORRECTIVE 1 — D-1 ATOMICITY
### INDEPENDENT FINAL ACCEPTANCE AUDIT — STRICTLY READ-ONLY

**Date:** 2026-12-22
**Type:** strictly READ-ONLY independent audit. No source, test, config, DB, dependency or
existing report was modified. Independent probe scripts were run outside both repos and
removed; no repository file was created or changed.

**Repos audited:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 1. Independent verdict

## **A — STAGE A COMPLETE AND ACCEPTED**

**Defect D-1 is independently resolved.** The non-atomic check-then-write has been replaced
by a single SQLite `BEGIN IMMEDIATE` transaction (`PendingTargetStore.resolve_and_record`)
that performs every database-dependent check (event-id duplicate/conflict, nonce replay,
stale generation, out-of-order sequence) **and** the writes **and** the commit as one atomic
unit; the acknowledgement is returned only after the commit. Atomicity is enforced by the
SQLite write lock (DB-level), not merely an in-process lock, so it holds across threads,
across separate store instances, and across separate OS processes sharing the database file.

The two reproductions from the prior audit verdict are now impossible (independently
reconfirmed with 8 concurrent threads and cross-instance/cross-process):
- identical `(source_generation, event_seq)` concurrent → exactly one ACCEPTED, the rest
  `out_of_order_event`;
- identical nonce, different event ids concurrent → exactly one ACCEPTED, the rest
  `replayed_nonce`; exactly one durable nonce claim.

No critical or high-severity issue remains. Verified: all reported tests pass (corrective
12, Stage A 62, SAT Step 2/3 regression 77, MambaFX subset 61, full SAT suite 2259/0);
safety boundaries hold; git preservation intact; `src/market_data/**` untouched.

---

## 2. Baseline and report integrity (verified)

| Repo | Branch | HEAD | Modified | Untracked | Staged |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 8 | 68 | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 36 | 76 | 0 |

`src/market_data/**` diff = empty (untouched). No staging/commit/push/merge/rebase.

**Corrective implementation report (both repos):**
- `docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_CORRECTIVE_1_IMPLEMENTATION_REPORT.md`
- SHA-256 (both) = `5EA4739512EBAF3B84D240DED0E372228A8F894333C5F8487899CDAE0B0654AD`
- Size (both) = 12,798 bytes — byte-identical, matches the expected hash/size.
- Earlier reports (Stage A implementation report, Stage A acceptance audit) present and
  not overwritten.

---

## 3. Source-level transaction analysis

`AccountSelectionIntentProcessor.process()` (verified):
1. Stateless pre-checks (unchanged, before any transaction): secret availability,
   `validate_intent_schema`, `verify_intent_signature`, `timestamp_in_future`,
   `signal_expired`. None of these depend on DB state → no TOCTOU.
2. Then a single call: `self._store.resolve_and_record(event_id=…, nonce=…, account_id=…,
   source_generation=…, event_seq=…, issued_at_ms=…, signal_digest=…, now_ms=…)`.
3. Outcome mapping: `ACCEPTED`→ack; `DUPLICATE`→ack DUPLICATE; `persistence_failed`→REJECTED
   `persistence_failed`; other outcome (event_id_conflict/replayed_nonce/
   stale_source_generation/out_of_order_event)→REJECTED with that reason. No acknowledgement
   before the commit succeeds.

`PendingTargetStore.resolve_and_record()` (verified):
- Opens one connection via `_connect_immediate()` (`isolation_level=None`, `synchronous=FULL`,
  `busy_timeout=30000`), executes `BEGIN IMMEDIATE` (acquires the SQLite reserved write lock
  up front → serializes writers across all connections/processes).
- **Inside the transaction:** checks `selection_intent_events` by `event_id` (digest equal →
  DUPLICATE; different → `event_id_conflict`), `selection_intent_nonces` by `nonce`
  (`replayed_nonce`), `pending_account_target` (`stale_source_generation`,
  `out_of_order_event`). Each failing branch issues `ROLLBACK` and returns the specific
  outcome (no state change).
- **If all checks pass:** `_write_intent_on_connection` on the **same connection** inserts the
  event, claims the nonce (`INSERT OR IGNORE`, unused because the nonce was just verified
  absent), upserts the singleton pending target, and supersedes prior accepted events →
  `COMMIT`. Returns `ACCEPTED, "ok"` only after the commit.
- **Any exception** → `ROLLBACK` (best effort) and re-raise → outer handler returns
  `persistence_failed` (fail closed; nothing persisted). `finally: db.close()`.

**Bypass check:** `record_intent` (standalone, unvalidated, pre-existing Stage A low-level
write) is called by **no production path**. `server.py` only calls
`get_intent_processor().process()` / `.status()`. Within `resolve_and_record`, the
`record_intent` branch executes **only** when the method has been replaced (instance-level
`record_intent` in `self.__dict__`, or a class override) — used by a test to inject a write
failure; the default path uses `_write_intent_on_connection` on the locked connection. So
`record_intent` cannot bypass atomic validation in production. (Minor hardening note: the
method remains a public low-level writer; it requires direct in-process access and is not
reachable via SAT HTTP.)

**Constraint-failure mapping:** the ordering/conflict/nonce cases are classified by the
explicit in-transaction checks (specific reasons); `persistence_failed` is reserved for
genuine DB/commit errors (e.g. lock timeout, I/O). Verified: a contended `BEGIN IMMEDIATE`
that hits the busy timeout returns REJECTED `persistence_failed` with **zero** partial rows.

---

## 4. Concurrency reproduction results (independent)

Reproduced independently (deterministic `threading.Barrier`, no sleep-as-race):
- **A — equal `(source_generation, event_seq)`, 8 threads:** exactly **1 ACCEPTED**, 7
  `out_of_order_event`; exactly 1 ACCEPTED event in the DB; pending == that event.
- **B — same nonce, different event ids, 8 threads:** exactly **1 ACCEPTED**, 7
  `replayed_nonce`; exactly **1** row in `selection_intent_nonces` for that nonce.
- **C — `ThreadingHTTPServer`:** the audit's earlier deterministic HTTP reproduction is now
  covered by the corrective test (two concurrent signed POSTs equal `(gen,seq)` → one 202
  ACCEPTED / one 400; persisted state agrees). Rerun green.
- **D — cross-instance / cross-process:** two separate `PendingTargetStore` instances on the
  same SQLite file (no shared in-process lock) → exactly one ACCEPTED; a separate OS process
  presenting a conflicting nonce on the same DB → `replayed_nonce`. DB-level lock confirms
  serialization beyond a single process.

---

## 5. Database and rollback analysis
- Rollback on every failing branch → no partial accepted event/nonce/pending-target survives.
- Contended `BEGIN IMMEDIATE` past `busy_timeout` → `persistence_failed`, 0 events / 0 nonces
  persisted (verified by probe). No false acceptance, no partial state.
- Duplicate idempotency preserved: identical re-delivery → `DUPLICATE` (no mutation); same
  `event_id` with different content → `event_id_conflict`.
- Schema is unchanged (same three additive tables in the separate
  `account_selection_intent.sqlite3` DB; no migration of existing SAT storage).

---

## 6. Test commands and exact results (rerun read-only)

| Command | Result | Exit |
| --- | --- | --- |
| `python -m pytest tests\test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py -q` | **12 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_stage_a_account_selection_intent.py tests\test_step6_stage3_stage_a_account_selection_intent_http.py tests\test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py -q` | **62 passed** | 0 |
| `python -m pytest tests\test_step6_stage3_identity_http.py tests\test_step6_stage3_identity_evidence.py tests\test_step6_stage3_crosslang.py tests\test_step6_stage2_browser_owner.py tests\test_step6_stage2_observation_endpoints.py tests\test_step6_stage2_observation_http.py -q` | **77 passed** | 0 |
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/accountIdentityVerifier.test.mjs tests/integration/accountIdentityBroker.test.mjs tests/integration/derivMarketDataService.test.mjs tests/integration/accountSelectionIntent.test.mjs` | **61 passed** | 0 |
| `python -m pytest tests -q` (full SAT suite) | **2259 passed, 0 failed** (267.68 s) | 0 |

All reported numbers match the independent reruns. No regressions; no pre-existing failures.
The corrective test file uses barriers for concurrency (the only `time.sleep(0.05)` is the
HTTP-server readiness loop, not a race primitive).

---

## 7. Safety findings
- No browser navigation/switch/click/submit; no purchase/proposal/execution authority; every
  ack/status returns `execution_authorized=false`, `purchase_capability=false`; no `True`
  literal for those fields in the module.
- No second Deriv connection; no WebSocket; `src/market_data/**` unchanged; BrowserOwner and
  readiness modules untouched; no Stage B/C/D work.
- Cryptographic verification and strict schema validation unchanged by the corrective; only
  the atomic decision/store and one new test file changed; `server.py` unchanged by this
  corrective.
- `ACCOUNT_SELECTION_INTENT` semantics preserved; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
  `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL; SAT DISARMED; REAL disabled.

---

## 8. Git preservation
- SAT: 8 modified (unchanged pre-existing set), 68 untracked, 0 staged. Stage A files
  (`account_selection_intent.py`, three Stage A test files) remain untracked; the corrective
  added one new test file. Branch/HEAD unchanged.
- MambaFX: 36 modified (unchanged), 76 untracked, 0 staged; no MambaFX source changed by this
  corrective (accountSelectionIntent emitter/test remain as Stage A). Branch/HEAD unchanged.
- No destructive Git; no staging/commit/push/merge/rebase; no dependency installation; all
  pre-existing modifications/untracked files preserved; `src/market_data/**` zero diff.

---

## 9. Remaining limitations (not defects)
- Stage A is intent/state only; no observation comparison (Stage B) or navigation (Stage C).
  No account synchronization achieved; `sync_status` stays `UNCONFIRMED`.
- `ACCOUNT_SELECTION_INTENT_SECRET` not provisioned → protocol fails closed until configured
  server-side on both sides.
- MambaFX emitter remains an unwired library (no live emission).
- Identity binding (`DERIV-AUTH-ACCOUNT-BINDING-001`) remains OPEN — EXTERNAL.
- Minor hardening note: `PendingTargetStore.record_intent` remains a public low-level writer
  (no production caller; not reachable via SAT HTTP); could be made private in a later pass.

---

## 10. SHA-256 and byte-size verification of both audit reports

This audit report is written identically (byte-identical) to:
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md`

SHA-256 and byte size of both copies are recorded in the final STOP summary. No previous
report was overwritten.

**INDEPENDENT VERDICT: A — STAGE A COMPLETE AND ACCEPTED.** D-1 is independently resolved;
atomicity is established across store instances/processes; no critical or high-severity issue
remains. STOP — Stage B requires separate explicit authorization. No account synchronization,
genuine DEMO trading or REAL readiness is claimed or authorized.
