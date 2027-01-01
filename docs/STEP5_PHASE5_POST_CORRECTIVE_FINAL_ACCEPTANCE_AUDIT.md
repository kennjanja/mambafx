# STEP 5 — PHASE 5 RESTART — FINAL INDEPENDENT ACCEPTANCE AUDIT
# POST-CORRECTIVE VERIFICATION — UNIFIED MAMBAFX + SUPER AI TRADER

**Audit type:** strictly read-only. No source/config/test/report modified during
this audit. Temporary probes written only under `%TEMP%`.

**Filename note:** `docs/STEP5_PHASE5_FINAL_ACCEPTANCE_AUDIT.md` already exists
(the pre-corrective verdict B audit) in both repos and was **not overwritten**.
This post-corrective audit is written to the new file
`docs/STEP5_PHASE5_POST_CORRECTIVE_FINAL_ACCEPTANCE_AUDIT.md`.

---

## 1. Executive verdict

**B — STEP 5 CONDITIONALLY ACCEPTED — SPECIFIC CORRECTIONS REQUIRED.**

Corrective Stage 1 genuinely closes both previously-uncovered simulated gaps
(monitoring interruption, settlement interruption). The interruption is real
(test provider `InterruptionError`; test `InterruptingStore` raising before/after
the durable `save_settlement` transaction boundary), recovery uses the real
durable state (fresh `Store` + `ExecutionJournal` + `LifecycleCoordinator` on
the same DB), and it is idempotent at the DB level (`feedback_outbox.event_key
TEXT NOT NULL UNIQUE` + `INSERT OR IGNORE`): 1 settlement, 1 `CONTRACT_SETTLED`
across repeated recoveries. Regression suites reproduce the corrective report's
totals (SAT full 2105 pass exit 0; MFX 29 / 88 / 511 pass, integration 391 pass
+ the same pre-existing `riseFallDashboard.test.mjs` failure). Preservation is
verified; safety invariants intact.

**However**, the new production recovery code contains **one real code-quality
defect and one uncovered (minor) integrity edge**, so unconditional acceptance
(A) is not justified:

- **Defect D1 (idempotency skip-check never fires).** In
  `LifecycleCoordinator._recover_missing_settlement_feedback()` the exclusion
  set `pending_ids` is built from `feedback_outbox.feedback_id`, but the lookup
  key computed is `event_key = sha256("CONTRACT_SETTLED:<iid>:<cid>")`. Since
  `feedback_id = sha256(event_key)` (a different value), the `pending_ids`
  comparison **never matches**; the skip is dead code. Idempotency is still
  guaranteed by `INSERT OR IGNORE` + the unique `event_key` constraint (probed:
  re-enqueue with the same `event_key` leaves the row count at 1), so **no
  duplicate feedback is produced**. Still, the guard that was written to avoid
  duplicate work does not do that; it should be corrected to compare on
  `event_key` (e.g. `SELECT event_key FROM feedback_outbox`).
- **Edge E1 (recovery trusts the `settlements` table).** Recovery emits for any
  `settlements` row, without re-checking the contract's journal proof. In
  production only the journal-proof-gated `ContractMonitor.check →
  SettlementProcessor.resolve → store.save_settlement` writes that table, so
  this is acceptable; it is a fail-closed hardening opportunity (skip rows whose
  contract lacks proof / is missing). Classified PARTIAL (hardening, not a
  safety failure).
- Plus the disclosed process point: a production change was made outside the
  original test-only plan (it is described in the corrective report and now
  reviewed here).

**Genuine DEMO execution remains NOT achieved (BLOCKED).** No genuine DEMO
evidence exists; all evidence is `evidence_kind = simulated`, `genuine_demo =
false`. STEP 6 is not authorized.

---

## 2. Audit methodology

- Verified branches/HEADs, full porcelain status, hashes, and all STEP 5
  reports in both repos.
- Read the diff of `super_ai_trader/lifecycle.py` and traced the recovery code
  against `store.py` schema/constraints and `feedback.py` event_key formula.
- Probed the recovery behavior empirically on temp SQLite (idempotency across
  repeated recovery, duplicate-insert resistance, schema, identity, HMAC,
  orphan-settlement behavior) — read-only, in `%TEMP%`.
- Inspected `tests/test_step5_monitoring_interruption.py`,
  `tests/test_step5_settlement_interruption.py`, `tests/step5_interruption_support.py`.
- Independently re-ran SAT focused, SAT life/recovery focused, SAT full, and
  the MFX suites.

---

## 3. Prior Phase 5 conditions (from the B verdict)

1. Monitoring interruption and recovery — **NOT COVERED** then.
2. Settlement interruption and recovery — **NOT COVERED** then.
Plus: preparation expiry / fingerprint mismatch were STEP 2–covered (informational);
the MFX `riseFallDashboard.test.mjs` failure was pre-existing.

---

## 4. Corrective-stage verification

| Check | Result |
|---|---|
| Reports present in both repos, SHA-256 match claimed | **PASS** |
| Corrective final report identical both repos | **PASS** (`31C95154…236203`) |
| Report file hashes match disk (lifecycle + 3 tests) | **PASS** (0 mismatches) |
| Phase 4 evidence still `simulated` / `genuine_demo=false` | **PASS** (25/25) |
| No simulated record labelled genuine DEMO | **PASS** |

---

## 5. Production lifecycle recovery review (`lifecycle.py`, SHA `02F00F0F…`)

`LifecycleCoordinator._recover_missing_settlement_feedback()`, called from
`initialize()` (which `recover_after_restart()` and `poll_contracts()` call;
guarded by `self._initialized`):

| # | Question | Finding | Class |
|---|---|---|---|
| 1 | Implementation + invocation | Called after `feedback_outbox.recover()` inside `initialize()`, guarded by `_initialized` | PASS |
| 2 | Discovery of settled contracts lacking feedback | Iterates `store.list_settlements(limit=10000)` | PARTIAL (silently truncates at 10k settlements in one pass) |
| 3 | Exclusion of already-enqueued feedback | **Does not work** — compares `event_key` against `feedback_id` set; wrong key | **FAIL (D1, harmless — see #5)** |
| 4 | Deterministic `event_key` | `sha256("CONTRACT_SETTLED:<iid>:<cid>")` == `FeedbackEvent.event_id` | PASS |
| 5 | `INSERT OR IGNORE` guarantees idempotency | **YES** — `event_key TEXT NOT NULL UNIQUE`; probed: repeated recovery & re-enqueue keep 1 row | PASS |
| 6 | Safe when invoked repeatedly | YES — probed rec1/rec2/rec3 → 1 event, 1 settlement | PASS |
| 7 | Concurrent init duplicates | No — the DB unique constraint blocks; `_initialized` guard prevents same-instance re-entry | PASS |
| 8 | Existing feedback preserved | YES (INSERT OR IGNORE; never updates) | PASS |
| 9 | Can emit for invalid/incomplete/unrelated settlement | Only for rows already in `settlements`; no proof re-check | PARTIAL (E1) |
| 10 | Settlement/contract identity checked | Uses `stl.contract_id`/`instruction_id`; looks up contract row for metadata; no further cross-check | PARTIAL (E1) |
| 11 | Original settlement unchanged | YES — recovery only reads settlements, never writes | PASS |
| 12 | Invokes execution/purchase/proposal | **NO** — lifecycle.py has no execution/purchase import; `process_instruction` raises | PASS |
| 13 | Can publish false settlement outcomes | Only mirrors `stl.outcome` already persisted; no fabrication | PASS |
| 14 | Transactional safety | `enqueue_feedback` uses `store.session()` (single transaction) | PASS |
| 15 | HMAC + feedback schema preserved | Payload same shape (`event_type/instruction_id/contract_id/outcome/source_id/metadata`), signs+verifies (probed) | PASS |

**Net:** the recovery repairs only the missing-feedback condition and cannot
duplicate settlement/execution. D1 is a real defect in a redundant guard
(idempotency still holds via the DB constraint). E1 is a hardening opportunity.

---

## 6. Monitoring interruption evidence

`tests/test_step5_monitoring_interruption.py` (4 tests, re-run PASS):
real durable lifecycle (real `Store`, `ExecutionJournal`, `ContractMonitor`,
`SettlementProcessor`, `FeedbackOutbox`); only the provider is a test double
(`StubContractProvider` raising `InterruptionError`).
- All-families interruption → recovery: provider raises → `MONITORING_ERROR`,
  contract stays OPEN, `snapshot.monitoring_error`, no settlement, no
  `CONTRACT_SETTLED`; restart (fresh coordinator on same DB+journal);
  `recover_after_restart()`; `poll_contracts()` settles **exactly once**;
  1 settlement, 1 `CONTRACT_SETTLED`; identities preserved; no duplicate on
  re-poll; payload HMAC-signable.
- Before-first-checkpoint, after-snapshot (journal has
  `contract_monitoring_error`, not `contract_settled`), duplicate worker
  prevented (`LifecycleScheduler.start()` → single thread).

Evidentiary strength: **STRONG** — real persistence; test double limited to
the authoritative-status provider (an explicitly sanctioned test seam).

---

## 7. Settlement interruption evidence

`tests/test_step5_settlement_interruption.py` (3 tests, re-run PASS):
- **Before write** (interrupt before `save_settlement`, all families):
  `MONITORING_ERROR`, contract OPEN, no settlement row, no feedback → restart →
  settles exactly once; no duplicate.
- **After write** (interrupt after durable `save_settlement`, before feedback,
  all families): 1 settlement, contract SETTLED, no feedback yet → restart +
  recovery → `CONTRACT_SETTLED` exactly once; no duplicate settlement;
  identities preserved; re-poll no duplicate.
- **Conflicting settlement data** → `ValueError`; existing settlement unchanged.

Probed independently: repeated recovery yields 1 event and 1 settlement.
Evidentiary strength: **STRONG** — real `InterruptingStore` at the actual
transaction boundary (not a final-state assignment).

---

## 8. Three-family compatibility

- UP_DOWN / RISE_FALL: RISE/FALL, CALL/PUT normalization, invalid direction
  rejected, binding, monitoring+settlement recovery — PASS (existing matrix +
  corrective tests).
- DIGITS / DIGIT_MATCH: digits 0–9, one tick, canonical target digit,
  digit-sensitive fingerprint, malformed rejected — PASS.
- HIGH_LOW / HIGH_LOW_TICKS: HIGH/LOW × ticks 1–5, five ticks, strict rejects —
  PASS.
All family-specific identities/semantics remain intact (status validation and
canonical identity untouched).

---

## 9. Lifecycle integrity

Monitoring + settlement interruption + durable restart + reconciliation +
exactly-once settlement/feedback verified on real persistence; no premature
terminal state; identities preserved; no duplicate contracts/settlements/
feedback; UNCERTAIN untouched and non-retryable.

---

## 10. Feedback and idempotency

- `event_key` deterministic and unique; `INSERT OR IGNORE` idempotent at DB
  level (`event_key TEXT NOT NULL UNIQUE`) — probed.
- Recovered payload identical schema to normal `CONTRACT_SETTLED`; HMAC
  sign/verify passes; feedback receiver replay protection unchanged.
- Minor: D1 guard dead (does not change behaviour; DB enforces idempotency).

---

## 11. Regression results (independently re-run)

| Suite | tests | pass | fail | skip | exit | duration |
|---|---|---|---|---|---|---|
| SAT STEP 2 + STEP 5 focused incl. 2 new | 178 | 178 | 0 | 0 | 0 | ~13.7 s |
| **SAT full** (`pytest tests -q -p no:cacheprovider`) | **2105** | **2105** | **0** | 0 | **0** | 216.91 s |
| MFX core (step5 L4+LF, step4 unified, purchaseGate, cross-system, feedback) | 29 | 29 | 0 | 0 | 0 | 22.44 s |
| MFX isolation + execution boundary | 88 | 88 | 0 | 0 | 0 | 22.15 s |
| MFX preparation/execution/auth | 511 | 511 | 0 | 0 | 0 | 14.33 s |
| MFX integration + trading | 392 | 391 | **1** | 0 | 0 | 23.07 s |

SAT lifecycle/recovery focused also re-run PASS (143).

---

## 12. MambaFX pre-existing failure classification

`tests/trading/riseFallDashboard.test.mjs` still fails with
`TypeError: Cannot read properties of null (reading 'classList')` from
`index.html::showPage` (`document.getElementById("pageNavigation").classList.remove(...)`).
`tests/trading/riseFallDashboard.test.mjs` is unmodified (`git status` clean;
last commit `07bfa55`); `index.html` is the accepted working-tree STEP 4
unified UI. Classification **remains: pre-existing test/mock mismatch,
unrelated to STEP 5**. Not fixed (read-only audit).

---

## 13. Safety and execution isolation

SAT sole execution authority; SAT DISARMED; REAL disabled; no genuine DEMO
authorization minted (`NoEvidenceDemoAccountVerifier` → UNAVAILABLE, mint →
None); production readiness verifier unavailable; mock readiness refused in
production; legacy MFX routes fenced (410); no second Deriv connection;
`src/market_data/**` unchanged; UNCERTAIN never auto-retried; fault injection
unreachable from production (`step5_interruption_support` not imported by any
production module); the recovery pass imports no execution/purchase/proposal.
**All PASS.**

---

## 14. Genuine DEMO blockers

Unchanged: no authoritative live DEMO evidence, no production readiness
verifier, no authenticated Deriv DEMO session, no unified-shell execution
driver, UP_DOWN/DIGITS mock-only, HIGH_LOW not execution-authorized, REAL
disabled. **BLOCKED** — not bypassed.

---

## 15. Git preservation

- SAT `step3-sat-contract-compatibility` @ `639da7ef…`; MFX
  `step2-mambafx-orchestrator-integration` @ `50a700b0…` — unchanged.
- Vs. the corrective-before snapshot: differences are exactly the corrective set
  (1 modified `super_ai_trader/lifecycle.py`, 3 new test files, 3 corrective
  docs per repo, staged copies). No unexpected changes.
- Manifest: 31/32 pre-existing files unchanged; only `lifecycle.py` changed
  (matches `02F00F0F…8901E790`). New test hashes match the corrective report.
- No forbidden git operations; nothing overwritten/deleted; this audit only
  added the new post-corrective report file.

---

## 16. Remaining limitations

1. **D1** — recovery skip-check keyed on `feedback_id` instead of `event_key`
   (dead guard; idempotency still DB-enforced). Request correction.
2. **E1** — recovery trusts `settlements` without re-checking the journal proof
   (production writers are proof-gated; hardening only).
3. `list_settlements(limit=10000)` truncation in one recovery pass (minor).
4. Genuine DEMO execution remains BLOCKED.
5. Pre-existing `riseFallDashboard.test.mjs` failure remains.

---

## 17. Final STEP 5 acceptance decision

**B — STEP 5 CONDITIONALLY ACCEPTED — SPECIFIC CORRECTIONS REQUIRED.**

The two Phase 5 coverage gaps are closed and independently supported; the
corrective code is safe in behavior (no duplicate settlement/feedback, no
execution/purchase path, idempotent at the DB level). Unconditional acceptance
(A) is withheld only because of D1 (dead idempotency guard that should be
corrected to compare on `event_key`) and E1 (hardening: re-check journal proof
before re-emitting). Genuine DEMO end-to-end is **not** achieved (BLOCKED).
STEP 6 is not authorized; no corrections were implemented during this audit.
