# STEP 6 — STAGE 2 — FOUR ACCOUNT TRANSITION SCENARIOS

**Phase:** READ-ONLY architecture and security audit
**Date:** 2026-12-31
**Subject:** Independent analysis of transitions A (DEMO A→B), B (REAL A→B), C (DEMO→REAL), D (REAL→DEMO).

**No transition is claimed verified.** Current flags: `MAMBAFX_ACCOUNT_SELECTION_ENABLED` **unset** (SAT selection DISABLED); `REAL_ENABLED=False`; `EXECUTION_ENABLED=False`. Live sync: `SELECTION_INTERRUPTED`, `selection_state:DISABLED`, `intent_accepted:false`, `pending_target:null`.

> The accepted **DEMO assumed-account-consistency** policy is preserved (`assumed_account_consistency.py`): it establishes *observation match*, **not** authoritative Deriv identity. Authoritative identity remains `DERIV-AUTH-ACCOUNT-BINDING-001` = **OPEN / EXTERNAL**. REAL stays disabled for all scenarios.

---

## Common machinery (applies to all four)

| Step | Mechanism |
|---|---|
| MFX event | `gridSessionAuth.js` → `satProxy.js` POST intent (signed HMAC, `source_generation=1`, in-memory `event_seq`) |
| SAT intent validation | ingest: bearer + HMAC + freshness + closed schema + ordering (`pending_account_target` singleton) |
| Current observation | SAT observes current account (DTrader session) — `deriv_account_identity:UNAVAILABLE` |
| Target account | user request validated for shape/type/currency; **not** authoritative |
| BrowserOwner | selection only if `MAMBAFX_ACCOUNT_SELECTION_ENABLED=1`; currently observe-only |
| Evidence | SAT signed record; MFX verify **blocked by D-1** |
| Preparation binding | `checkPreparationBinding` — **no production caller (D-3)** |
| Sync results | `sync_state`, `selection_state`, `intent_accepted`, `pending_target` |
| Failure/recovery | fail-closed; UNCERTAIN never auto-retried; strict ordering |
| Blocking conditions | selection disabled; D-1/D-2 defects; REAL prohibited |
| Authoritative Deriv proof required? | **YES for all four** (not presently available) |
| Supported? | **No — currently BLOCKED (except DEMO-A assumed-observation path is designed but selection DISABLED)** |

---

## Scenario A — DEMO account A → DEMO account B

| Aspect | Analysis |
|---|---|
| MFX event | Intent target = B (account_id B, account_type DEMO, currency USD). |
| SAT intent validation | HMAC + freshness + schema + ordering. **D-2**: after an MFX restart `event_seq` resets → rejected `out_of_order_event` if `pending_account_target` holds prior seq. |
| Current observation | SAT observes current DEMO A. `_sameIdentity` anchors A. |
| Target account | B is a user-selected target, not proven owned by the operator. |
| BrowserOwner behavior | Only selects if selection enabled (flag unset → **DISABLED**). Observe-only otherwise. |
| Evidence | SAT issues evidence for observed account; on switch detection → `account_switched_between_observations` + durable revocation of **both** A and B (466–473). MFX verify blocked by D-1. |
| Preparation binding | `checkPreparationBinding` would match target B against evidence — but it is **not wired** (D-3). If called: B≠A → `preparation_target_account_mismatch` until a verified observation of B exists. |
| Sync result states | `SELECTION_INTERRUPTED` → would become selection-permitted if flag set and BrowserOwner switches; `intent_accepted` false today. |
| Failure & recovery | Interrupted selection recorded (live: 46); UNCERTAIN never auto-retried; recovery cap 200. |
| Block when | selection disabled; D-1 (evidence never verified); D-2 (2nd intent ordering); target not observed. |
| Authoritative proof needed? | **Yes** — need Deriv-side proof that B is the operator's selected account. |
| Status | **BLOCKED now** (selection disabled; D-1/D-2); DEMO-A assumed-observation path is *designed* but not functional end-to-end. **Not claimed verified.** |

---

## Scenario B — REAL account A → REAL account B

| Aspect | Analysis |
|---|---|
| MFX event | Target B, account_type REAL. |
| SAT intent validation | schema accounts for account_type; **REAL is prohibited** regardless of intent. |
| Current observation | Current REAL A observation is **not** allowed for execution (DEMO-only gates `account_evidence.py:217`, `assumed_account_consistency.py:31,71`). |
| Target account | REAL B — no authority; prohibited. |
| BrowserOwner | REAL remains prohibited; observe-only. |
| Evidence | A REAL evidence record would additionally fail `conflicting_account_mode` if flags inconsistent; and REAL execution is never authorized. |
| Preparation binding | Would never proceed to execution (REAL_ENABLED=False). |
| Sync result states | REAL path stays blocked; `real_account_authorized:False`. |
| Failure & recovery | fail-closed. |
| Block when | REAL prohibition; selection disabled; D-1/D-2. |
| Authoritative proof needed? | **Yes** — and even with proof, REAL stays disabled by policy. |
| Status | **BLOCKED (prohibited).** |

---

## Scenario C — DEMO → REAL

| Aspect | Analysis |
|---|---|
| MFX event | Target B with account_type REAL (from DEMO context). |
| SAT intent validation | schema/type check; REAL prohibited. |
| Current observation | Current observed = DEMO A (is_virtual:true). |
| Target account | REAL B — prohibited. |
| BrowserOwner | Does not select REAL; DEMO-only. |
| Evidence | Mode/virtual change → `account_switched_between_observations` (466–473) + revocation of prior account. A DEMO evidence **cannot** be reused as REAL (`conflicting_account_mode` at 429–432 if flags inconsistent). |
| Preparation binding | Would fail `preparation_target_account_type_mismatch`; but binding unwired (D-3). |
| Sync result states | blocked. |
| Failure & recovery | fail-closed. |
| Block when | REAL prohibition; mode-change detection; selection disabled. |
| Authoritative proof needed? | **Yes** — operator ownership of REAL account; and REAL must be explicitly authorized (not today). |
| Status | **BLOCKED (prohibited).** |

---

## Scenario D — REAL → DEMO

| Aspect | Analysis |
|---|---|
| MFX event | Target B with account_type DEMO. |
| SAT intent validation | schema/type check. |
| Current observation | Current observed = REAL A (is_virtual:false). REAL is not an execution-authorizing state. |
| Target account | DEMO B — user-selected, not proven. |
| BrowserOwner | selection disabled (flag unset); DEMO paths could be enabled later. |
| Evidence | Mode/virtual change → `account_switched_between_observations` (466–473) + revocation of prior REAL account; a REAL evidence must not be treated as current. MFX verify blocked by D-1. |
| Preparation binding | matching observation only; unwired (D-3). |
| Sync result states | blocked (REAL side prohibited; selection disabled). |
| Failure & recovery | fail-closed. |
| Block when | REAL source is prohibited state; selection disabled; D-1/D-2. |
| Authoritative proof needed? | **Yes** — for DEMO B ownership; and REAL→DEMO transition needs a valid DEMO observation pair. |
| Status | **BLOCKED now**; designed DEMO-only after REAL prohibition + selection enable. **Not claimed verified.** |

---

## Summary

| Scenario | Status | Authoritative proof needed | Reason blocked |
|---|---|---|---|
| A DEMO A→B | **BLOCKED** (designed-not-functional) | YES | selection disabled; D-1; D-2 |
| B REAL A→B | **BLOCKED** (prohibited) | YES | REAL disabled |
| C DEMO→REAL | **BLOCKED** (prohibited) | YES | REAL disabled |
| D REAL→DEMO | **BLOCKED** | YES | REAL source prohibited; selection disabled |

**No transition verified.** `DERIV-AUTH-ACCOUNT-BINDING-001` = **OPEN / EXTERNAL**. REAL remains disabled. DEMO assumed-account-consistency is preserved as *observation match only*.

**Verdict: B — PARTIALLY VERIFIED.**