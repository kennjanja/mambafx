# STEP 6 â€” S1 STARTUP GENERATION REVOCATION CORRECTIVE 2

## IMPLEMENTATION + TESTING REPORT

**Date:** 2026-12-31
**Scope:** Correct the BrowserOwner startup defect that durably revoked the
newly incremented session generation, preventing fresh authenticated DTrader
sessions from issuing S1 identity evidence.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

---

## 1. Confirmed defect (root cause)

File: `super_ai_trader/browser_owner.py`
Method: `BrowserOwner.start()`

Before the fix:

```python
self._set_state(STARTING)
with self._lock:
    self._generation += 1          # 0 -> 1
    self._started_at = self._now()
# STEP 6 Stage 3: a new browser generation is a NEW session. Any prior
# evidence bound to the previous generation is durably revoked ...
self._revoke_identity_evidence("session_generation_reset")
```

and:

```python
def _revoke_identity_evidence(self, reason):
    get_identity_store().revoke_session(self._owner_id, self._generation, reason)
```

The comment states the intent â€” revoke *the previous generation* â€” but the
code revokes `self._generation` **after** the increment, i.e. the brand-new
generation 1. The durable store therefore contained
`identity_revocations(subject = "<owner_id>:1", reason = "session_generation_reset")`
written at server startup (10:55:30Z), before any session existed.

Consequence: `AccountIdentityEvidenceIssuer.issue()` checks
`is_session_revoked(owner_id, session_generation)` (line 659) and returns
`_bad("session_revoked:session_generation_reset")` before recording any
observation. Every fresh authenticated DEMO session therefore returned
`session_status: UNAVAILABLE`, `login_id: UNAVAILABLE`, `revocation.revoked: true`,
and no evidence was ever issued for the current generation.

---

## 2. Exact source correction

Two minimal, ordered changes in `super_ai_trader/browser_owner.py`:

### 2.1 `_revoke_identity_evidence` gains an explicit generation target

```python
def _revoke_identity_evidence(self, reason: str, generation: Optional[int] = None) -> None:
    """... ``generation`` defaults to the *current* generation. A caller that has
    just advanced to a new generation MUST pass the *previous* generation
    explicitly so the brand-new session is not revoked at birth (corrective 2)."""
    target_generation = self._generation if generation is None else int(generation)
    try:
        from .account_identity_evidence import get_identity_store
        get_identity_store().revoke_session(self._owner_id, target_generation, reason)
    except Exception:  # noqa: BLE001
        pass
```

### 2.2 `start()` captures the previous generation before incrementing

```python
self._set_state(STARTING)
with self._lock:
    previous_generation = self._generation
    self._generation += 1
    self._started_at = self._now()
# correct previous-generation revocation; the new generation is fresh
self._revoke_identity_evidence("session_generation_reset", generation=previous_generation)
```

No revocation was suppressed, the identity issuer was not bypassed, no durable
revocation record was deleted, and no owner / generation / freshness / account
/ session check was weakened.

---

## 3. Before / after lifecycle semantics

| Event | Before | After |
| --- | --- | --- |
| Initial `start()` (0â†’1) | revokes gen **1** (new) â€” gen 1 permanently blocked | revokes gen **0** (previous); gen 1 fresh, issuable |
| `start()` after `stop()` (1â†’2) | revokes gen **2** (new) | revokes gen **1** (previous); gen 2 fresh |
| `stop()` | revokes current generation | unchanged â€” revokes current generation |
| `_fail()` / interrupted start | revokes current generation (new) | unchanged â€” failed generation revoked (fail closed) |
| `_degrade()` (disconnect) | revokes current generation | unchanged |
| `restart()` from RUNNING | refused (`already_running`) | unchanged (fail closed) |
| Ownership loss | second owner refused (`owner_already_active`) | unchanged |
| Old-generation evidence after restart | invalid | **still invalid** (previous generation revoked) |
| Stale/replayed observation | rejected | unchanged |

The generation-0 revocation is harmless: no evidence can be bound to
generation 0 (the owner starts at 0 and only increments within `start()`).

---

## 4. Required regression tests

New file: `tests/test_step6_s1_startup_generation_revocation_corrective2.py`
(10 test functions; exercises the **real** `BrowserOwner` lifecycle, the
**real** `AccountIdentityEvidenceIssuer`, and the **real**
`IdentityEvidenceStore`, with a fake browser and an isolated temp profile + DB).

| # | Requirement | Test |
| --- | --- | --- |
| 1 | Initial BrowserOwner startup | `test_01_initial_startup_and_generation_zero_to_one` |
| 2 | Generation 0 â†’ 1 transition | same test â€” `generation == 0` then `1` |
| 3 | Restart from generation 1 â†’ 2 | `test_03_restart_generation_one_to_two_revokes_previous` |
| 4 | Previous-generation revocation | `test_04_previous_generation_revoked_and_05_new_generation_issues` |
| 5 | New-generation evidence issuance | same test â€” evidence `session_status: ACTIVE` |
| 6 | Stale-generation evidence rejection | `test_06_stale_generation_evidence_rejected_after_restart` |
| 7 | Revoked-session evidence rejection | `test_07_revoked_session_evidence_rejected` |
| 8 | Disconnect and reconnect | `test_08_disconnect_and_reconnect` |
| 9 | Interrupted startup | `test_09_interrupted_startup_fails_closed` |
| 10 | BrowserOwner ownership loss | `test_10_ownership_loss_prevented_cross_process` |
| 11 | Durable revocation persistence | `test_11_durable_revocation_persists_across_store_reopen` |
| 12 | Existing S1 producer-consumer integration | `test_12_producer_consumer_integration` (validate schema + verify signature) |

All 10 tests pass. The tests fail on the pre-fix code (gen 1 revoked â†’ evidence
`UNAVAILABLE`) and pass on the fix.

---

## 5. Full test results

### 5.1 New corrective-2 suite

```
pytest tests/test_step6_s1_startup_generation_revocation_corrective2.py -q
```

â†’ **10 passed**.

### 5.2 Complete relevant Stage 3/4/S1/Stage 4B regression

```
pytest tests/test_step6_stage3_stage_a_account_selection_intent.py \
       tests/test_step6_stage3_stage_a_account_selection_intent_http.py \
       tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py \
       tests/test_step6_stage3_stage_b_account_selection_comparison.py \
       tests/test_step6_stage3_stage_c_account_selection.py \
       tests/test_step6_stage3_stage_c_account_selection_http.py \
       tests/test_step6_stage3_stage_c_dtrader_selector.py \
       tests/test_step6_stage3_stage_d_recovery_hardening.py \
       tests/test_step6_stage3_stage_d_recovery_http.py \
       tests/test_step6_stage3_identity_evidence.py \
       tests/test_step6_stage3_identity_http.py \
       tests/test_step6_s1_account_identity_evidence_contract.py \
       tests/test_step6_stage4_account_sync_orchestration.py \
       tests/test_step6_stage4b_assumed_account_consistency.py \
       tests/test_step6_stage4b_worker_desktop_integration.py \
       tests/test_step6_stage2_browser_owner.py \
       tests/test_step6_stage2_observation_endpoints.py \
       tests/test_step6_stage2_observation_http.py \
       tests/test_step6_s1_startup_generation_revocation_corrective2.py \
       -q --no-header -p no:cacheprovider
```

â†’ **443 passed** in 58.36 s.

### 5.3 Runtime end-to-end check (isolated temp DB, fake browser)

`BrowserOwner.start()` â†’ generation 1 **not** revoked; generation 0 revoked;
`observe_account_identity()` â†’ `ACTIVE`; `issuer.issue()` â†’ `ACTIVE` evidence
with the observed login id.

### 5.4 Live-preservation probe

SAT 8765 still RUNNING, same owner `35baf38câ€¦`, generation 1, pending_target
null; MFX 8787 up; BrowserOwner not restarted.

---

## 6. Repository preservation

| Repo | Branch | HEAD | Staged | Modified | Untracked (before â†’ after) |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 133 â†’ 134 (+1 test file) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 129 (unchanged) |

HEAD unchanged; tracked-modified sets unchanged. `browser_owner.py` was
already an untracked file in this repo (as was the pre-existing state), so its
change does not alter the tracked-modified count. `src/market_data/**`
untouched. No destructive Git; nothing staged, committed, pushed, merged or
rebased.

Live preservation verified: SAT pid 38880, port 8765, healthy; MFX pid 39668,
port 8787; BrowserOwner RUNNING, generation 1 (untouched); `pending_target:
null`; intent store still empty; MFX account `kennedy_operator` intact; shared
secret present on both sides.

---

## 7. Safety verification

| Invariant | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |

No account picker triggered; no account-selection intent generated; no account
switch; no proposal/purchase; no execution; no REAL activity.
`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN â€” EXTERNAL` unchanged. A successful S1
observation is **not** authoritative Deriv identity attestation.

---

## 8. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S1_STARTUP_GENERATION_REVOCATION_CORRECTIVE_2_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S1_STARTUP_GENERATION_REVOCATION_CORRECTIVE_2_IMPLEMENTATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`); the digest is recorded in the transcript, not embedded in the body,
so the two copies stay byte-identical.

| Artifact | SHA-256 | Bytes |
| --- | --- | --- |
| `super_ai_trader/browser_owner.py` (after fix) | `F47F7A7A60EF0B9FB70778351A8626DEA05A38EF2768BCBD52A78920649D37B2` | 36 349 |
| `tests/test_step6_s1_startup_generation_revocation_corrective2.py` | `13FCB6EE7B7EA1E2E65EC67C3D94F581CAC624AFE31A81F11ED3CF3800A91192` | 11 949 |

---

## 9. Stop condition

Stopped after the independent acceptance audit. The corrective is
observational only; S2 is not authorized by it.
