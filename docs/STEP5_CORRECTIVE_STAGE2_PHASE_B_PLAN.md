# STEP 5 — CORRECTIVE STAGE 2 — PHASE B
# MINIMAL CORRECTIVE IMPLEMENTATION PLAN: D1 + E1 + SETTLEMENT ENUMERATION

Built on `STEP5_CORRECTIVE_STAGE2_PHASE_A_AUDIT.md`. Scope is limited to D1, E1
and settlement enumeration. No MambaFX change. No execution/purchase/proposal,
no proof manufacture, no settlement write, no `src/market_data/**` change.

---

## Change 1 — D1: idempotency guard compares like-for-like

| Item | Detail |
|---|---|
| File / function | `super_ai_trader/lifecycle.py` → `LifecycleCoordinator._recover_missing_settlement_feedback()` |
| Current defect | Skip-set built from `row["feedback_id"]` (`= sha256(event_key)`) but compared against `event_key` → never matches (dead guard). |
| Proposed correction | Build the skip-set from the **stored `event_key`** (new `Store` helper returning existing `event_key` values, see Change 3) and test `event_key in existing_event_keys`. Keep `INSERT OR IGNORE` + unique `event_key` as the independent DB safeguard (unchanged). |
| Compatibility impact | None on identity: `event_key` is the canonical outbox identity used by `FeedbackEvent.event_id`. Existing rows untouched; no schema change. |
| Tests required | Existing matching event recognized (no new row); repeated recovery → exactly 1 event; existing valid feedback preserved (status/payload unchanged); concurrent/repeated recovery cannot duplicate. |
| Failure behaviour | On read error of the existing-event-key query → fall back to `INSERT OR IGNORE` (still idempotent); never raise out of recovery. |
| Preservation | Only this function body changes; no data migration; no re-settlement. |

## Change 2 — E1: journal-proof validation before publishing `CONTRACT_SETTLED`

| Item | Detail |
|---|---|
| File / function | `super_ai_trader/lifecycle.py` → `_recover_missing_settlement_feedback()` (add a private predicate, e.g. `_settlement_feedback_proof_ok(settlement_row, contract_row)`) |
| Current defect | Recovery emits for any `settlements` row without re-checking the contract's verified-DEMO journal proof. |
| Proposed correction | Before enqueue, require: (a) contract row exists for `settlement.contract_id`; (b) `contract_row["instruction_id"] == settlement["instruction_id"]`; (c) `contract_row["metadata"]["purchase_confirmation"]["execution_attempt_id"]` is a non-empty `str`; (d) `verified_demo_attempt_for(self.journal, instruction_id, attempt_id, contract_id)` returns the exact pair (reusing the existing `journal_proof` API — same rule as `ContractMonitor._has_journal_proof`); (e) settlement `outcome` in {WIN, LOSS, TIE}. Otherwise **skip** (fail closed) and log. Never write settlement/contract/journal; only read. |
| Compatibility impact | Recovery only skips rows that lack valid proof; legitimately proof-backed settlements (the production-only write path) are emitted exactly as before. No API change. |
| Tests required | Valid proof → feedback emitted; missing proof → no feedback; invalid/partial proof → no feedback; conflicting contract/settlement identity → no feedback; incomplete settlement identity (missing outcome / contract / instruction) → no feedback; rejected recovery does not alter the existing settlement (row unchanged, count unchanged). |
| Failure behaviour | Any missing/malformed/conflicting proof or exception in the predicate → skip that settlement (fail closed), never emit, never raise out of `initialize()`. |
| Preservation | Uses existing `journal_proof.verified_demo_attempt_for`; no new proof path; no proof manufactured; `lifecycle.py` stays free of execution/purchase imports. |

## Change 3 — Settlement (and event-key) enumeration without silent truncation

| Item | Detail |
|---|---|
| File / function | `super_ai_trader/store.py` → **additive** helpers: `iter_settlements(batch_size=1000)` (keyset pagination on `(settled_at, contract_id)` DESC with deterministic tie-break; yields all rows, no cap) and `list_feedback_event_keys(batch_size=1000)` (or `iter_feedback_event_keys()` — keyset on `feedback_id`, returns `event_key` values only). |
| Current defect | `list_settlements(limit=10000)` / `list_feedback(limit=100000)` silently truncate recovery. |
| Proposed correction | Recovery iterates `store.iter_settlements()` (all eligible settlements) and `store.list_feedback_event_keys()` (all existing event keys). Existing `list_settlements(limit)` / `list_feedback(limit)` callers unchanged. |
| Compatibility impact | Purely additive Store methods; reuse `_settlement_row` decoder; existing queries unchanged. |
| Tests required | >10,000 settlement rows: an old eligible settlement beyond the former 10k cap is still recovered (and not silently skipped); no eligible settlement skipped; repeated recovery idempotent. |
| Failure behaviour | On DB read error → recovery returns/skips (no partial emit beyond what already succeeded; `INSERT OR IGNORE` keeps idempotency). |
| Preservation | Additive only; no existing method modified. |

---

## Files expected to change (Phase C, after authorization)

| File | Change | Kind |
|---|---|---|
| `super_ai_trader/lifecycle.py` | D1 + E1 in `_recover_missing_settlement_feedback` (+ private predicate) | production, recovery-only |
| `super_ai_trader/store.py` | additive `iter_settlements` / feedback event-key enumeration helpers | production, additive read-only |
| `tests/test_step5_recovery_feedback_stage2.py` (new) | D1, E1, enumeration tests | test-only |

No MambaFX file; no `src/market_data/**`; no schema change; no new dependency.

## Risks / mitigations

- **Proof gate too strict → recovery emits nothing**: covered by "valid proof
  permits recovery feedback" test using the existing `prepare_registered_contract`
  fixture (writes the four ordered journal events). Re-verify against the
  existing `test_step5_settlement_interruption.py` after-write scenario.
- **Enumeration change regresses existing callers**: additive methods only;
  existing `list_settlements(limit)` untouched; full SAT suite re-run.
- **Concurrent init**: unchanged design; DB unique `event_key` + `INSERT OR
  IGNORE` remains the independent safeguard.

**STOP — Phase B complete. Awaiting explicit authorization before Phase C
implementation.**
