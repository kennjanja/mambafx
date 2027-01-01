# STEP 6 — GENUINE DEMO SESSION PREPARATION AND OPERATIONAL READINESS REPORT

**Date:** 2026-12-31
**Scope:** session establishment, observation and readiness ONLY.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **Credentials and authentication material are not included in this report.**
> Only hosts, cookie names, lengths, expiry dates and state are recorded.

---

## 1. Authorization and scope

Authorized: establish/attach the existing SAT BrowserOwner to an existing
authenticated Deriv DEMO DTrader session; observe that session through the
existing approved mechanisms; verify availability/freshness; observe account ID,
mode and currency; exercise the accepted DEMO preparation/readiness workflow;
determine whether the system can reach its permitted DEMO preparation/readiness
state.

**Not authorized and not performed:** proposal submission, contract purchase,
`EXECUTION_ENABLED` activation, REAL execution, account switching, credential
creation/refresh, a second OAuth/Deriv connection, gate bypass, readiness
capability issuance, autonomous trading, stake-decision changes, global caps,
`src/market_data/**` changes.

---

## 2. Repository baseline

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | 116 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 112 |

No destructive Git operation; nothing staged/committed/pushed/merged/rebased;
all pre-existing dirty and untracked files preserved. Only this report was
created.

---

## 3. Historical acceptance evidence reviewed (hashes verified)

| Document | SHA-256 | Result |
| --- | --- | --- |
| `STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_IMPLEMENTATION_REPORT.md` | `36AE0A0B07F50D5528278150AADF7B552D7D6924AC5808028C1390BC1CEFF2EE` | MATCH |
| `STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_INDEPENDENT_ACCEPTANCE_AUDIT.md` | `8F3FE2BB99C82C5CA32A31553BC3FEF5782FC71067B4802F022897876C49F383` | MATCH |
| `STEP6_GENUINE_DEMO_SESSION_PREPARATION_SAFETY_READINESS_ASSESSMENT.md` | `2C6731C25B56A8994DD9B8B625EEF941D1157AF78AFF8967A84DBF24BD94B621` | MATCH |
| ADR / DEMO residual-risk package / Stage 2 / Stage 3A–D / Stage 4A / Stage 4B / Stage 5 | present in both repos | present |

All expected hashes matched; both repository copies identical.

---

## 4. BrowserOwner startup and lifecycle

- **State at start:** `STOPPED`, generation `0`, `enabled: False`,
  `is_browser_connected(): False`.
- **Start attempt (read-only probe):** `get_browser_owner().start()` →
  `{"ok": False, "error": "browser_owner_disabled", "state": "STOPPED"}`.
- **Enablement gate:** `BrowserOwner.__init__` reads
  `MAMBAFX_BROWSER_OWNER_ENABLED` (default `"0"`, explicit opt-in); the owner
  never auto-launches a browser. The variable is unset and no `.env` exists,
  so the owner is **disabled by default** and fails closed.
- **Single-owner enforcement:** `CrossProcessOwnership` with a Windows named
  mutex derived from the profile dir (`_mutex_name_for`) and an owner record
  file (`<profile_parent>/mfx_browser_owner.lock`) — unchanged, not engaged
  because no browser was started.
- **Profile:** `.data\deriv-browser-profile` exists and is the configured
  `browser.PROFILE_DIR`.
- **Owner thread / health monitor:** existing accepted Stage 2 implementation,
  unchanged.
- **Outcome:** BrowserOwner was **not** started; no browser process was
  launched, no navigation occurred.

---

## 5. Authenticated DTrader session status

Investigated the existing profile's persisted session state (hosts, names,
lengths, expiry only; no values read into this report):

- An `ory_session`-style Deriv auth cookie exists on a Deriv auth host (length
  428) — **expired 2026-12-29**.
- `options_account_id` (length 0) — expired 2026-12-17.
- `csrf_token` — expired 2026-12-22.
- `cf_clearance` — expired 2026-12-09.
- The profile's local storage (`Local Storage\leveldb`) was last written
  **2026-11-26**, i.e. over a month stale.
- The cookie database was last modified **2026-12-15**.

**Conclusion:** **no valid, authenticated DEMO DTrader session is available.**
The session material is expired; the profile has not been used since. Per the
authorization's own rule, **no credential was supplied, requested, refreshed or
created**, no authentication was attempted, and no account switch was made to
manufacture a matching observation.

**Operator action required:** an operator must authenticate through the existing
DTrader interface to establish a valid DEMO session. No passwords, OAuth
tokens, cookies or credentials were requested or collected by this run.

---

## 6. DEMO account observation evidence

Because there is no valid authenticated DEMO session and the BrowserOwner is
disabled and stopped, **no genuine authenticated DEMO observation was
obtained**:

- `observe_account_identity()` could not be invoked against a live session.
- No account ID, no account mode and no currency were observed from a live
  DTrader page.
- No DOM+API evidence record was produced (`account_mode_evidence` absent).
- The URL/localStorage labels were **not** used or accepted as observation.

**Observed state:** `SESSION_UNAVAILABLE`.

---

## 7. Account-selection intent status

- `get_intent_processor().status()` → `pending_target: None`
  (`deriv_account_identity: UNAVAILABLE`, `execution_authorized: False`,
  `purchase_capability: False`).
- No Stage A `ACCOUNT_SELECTION_INTENT` is present: the accepted B2 production
  emission path exists (verified in the prior audit and unchanged), but no
  selection event has been emitted from the running application in this
  environment, and no intent was fabricated or replayed.
- The exact target (login ID / type / currency) is therefore unavailable; the
  accepted policy has nothing to compare against.

**Intent status:** `NOT_RECEIVED` (`pending_target: None`). No account switch
was triggered.

---

## 8. Account consistency policy result

`assumed_account_consistency.check_consistency(prepared={'account_type':
'DEMO'})` (no target, no observations, no selection status) →

```
result: REJECTED
reason: prepared_preparation_id_malformed
matched: False
establishes: observation_match
does_not_establish: authoritative_deriv_identity
execution_authorized: False
purchase_capability: False
deriv_auth_account_binding: OPEN — EXTERNAL
deriv_account_identity: UNAVAILABLE
```

**Result:** fail-closed `REJECTED`. The policy is unchanged: DEMO-only,
advisory, assumption-based. `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`,
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 9. Readiness engine result

`readiness_engine.evaluate_readiness(expected={...account_mode:DEMO},
observation={browser_connected: False, authenticated: False,
account_mode: 'UNVERIFIED'})` →

```
state: STALE_BROWSER_STATE (blocked on browser_not_connected / not_authenticated)
reasons: ['browser_not_connected', 'not_authenticated']
```

**Result:** `NOT_READY`. No `READY_FOR_OPERATOR_REVIEW` is reachable without a
live, fresh, authenticated DOM+API DEMO observation. A
`READY_FOR_OPERATOR_REVIEW` result would in any case not be purchase
authorization.

---

## 10. Exact blockers

| ID | Blocker | Evidence |
| --- | --- | --- |
| S1 | No valid authenticated DEMO DTrader session exists | Deriv auth cookie expired 2026-12-29; local storage last written 2026-11-26; cookie DB last modified 2026-12-15 |
| S2 | SAT BrowserOwner is disabled and stopped | `MAMBAFX_BROWSER_OWNER_ENABLED` unset (default 0); `start()` → `browser_owner_disabled`; state `STOPPED`, generation 0 |
| S3 | No Stage A intent (`pending_target: None`) | `get_intent_processor().status()` |
| S4 | No live DEMO observation → consistency policy `REJECTED`, readiness `NOT_READY` | §8, §9 |
| S5 | Authoritative identity binding remains unresolved (external) | `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` |

**Operator action required to unblock S1/S2:** authenticate through the existing
DTrader interface (operator-driven; no credential collection by this run), and
enable the existing BrowserOwner (`MAMBAFX_BROWSER_OWNER_ENABLED=1`) under a
separate authorization, then re-run this preparation assessment.

---

## 11. Residual-risk assessment

- **R1** assumed account consistency / identity uncertainty — **unmitigated**
  (no observation exists; even when it does, the policy only equates
  observations).
- **R8** browser/account observation limitations — **unmitigated**.
- **R9** account/session binding limitations — **unmitigated**.
- **R11** TOCTOU exposure — **partially reduced only** (unchanged:
  `_submission_lock` vs `BrowserOwner._lock`, cross-process serialization not
  established, final observation not age-bounded to the click).

No residual risk was mitigated or downgraded by this run.

---

## 12. Account-switch confirmation

**No Deriv account switch occurred.** No account-selection navigation was
triggered, no `select_dtrader_account` call was made, and no account-selection
intent was submitted. BrowserOwner state remained `STOPPED`, generation `0`.

---

## 13. Proposal / purchase confirmation

**No proposal was submitted and no contract was purchased.** No call was made
to any proposal or purchase path (including as a readiness test). No purchase
endpoint was invoked.

---

## 14. Execution state confirmation

- `EXECUTION_ENABLED = False` (verified before and after).
- `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`, `TARGET_IS_VERIFIED_IDENTITY =
  False`, `EXECUTION_AUTHORIZED = False`, `PURCHASE_CAPABILITY = False`.
- No execution flag was changed; SAT remains disarmed; REAL remains prohibited.

---

## 15. Exact test results

**Offline tests (no external effect):**

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_b1_production_gui_gate.py tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | **111 passed** |
| `python -m pytest tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_stage3_stage_b_account_selection_comparison.py tests/test_step6_stage3_stage_c_account_selection.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **166 passed** |

**Read-only runtime probes (no external effect):**

| Probe | Result |
| --- | --- |
| `get_browser_owner().status()` | state `STOPPED`, generation `0`, enabled `False`, connected `False` |
| `get_browser_owner().start()` | `{"ok": False, "error": "browser_owner_disabled", "state": "STOPPED"}` |
| `get_intent_processor().status()` | `pending_target: None`, identity `UNAVAILABLE`, execution/purchase False |
| `check_consistency(prepared={'account_type':'DEMO'})` | `REJECTED` / `prepared_preparation_id_malformed` |
| `readiness_engine.evaluate_readiness(empty observation)` | `STALE_BROWSER_STATE` / `browser_not_connected`, `not_authenticated` |
| profile cookie metadata (names/lengths/expiry only) | auth cookie expired 2026-12-29; local storage 2026-11-26 |
| `execution.EXECUTION_ENABLED` | `False` |

**Not performed:** any genuine authenticated DEMO observation, any proposal or
purchase test, any BrowserOwner start with a live session, any account switch.

---

## 16. Final readiness classification

| State | Reached |
| --- | --- |
| `SESSION_UNAVAILABLE` | **YES — current state** |
| SESSION_OBSERVED | no |
| SESSION_STALE | n/a (no observation) |
| ACCOUNT_MISMATCH | n/a |
| DEMO_OBSERVATION_CONFIRMED | no |
| ASSUMED_CONSISTENCY_ACCEPTED | no |
| READY_FOR_OPERATOR_REVIEW | no |
| `NOT_READY` | **YES — current state** |

**Final status: `SESSION_UNAVAILABLE` / `NOT_READY`.** An authenticated DEMO
DTrader session must be established by the operator through the existing
interface before this preparation-readiness workflow can proceed.

---

## 17. Report SHA-256 and byte size

This report is authored byte-identically in:

- `C:\Users\Administrator\mambafx\docs\STEP6_GENUINE_DEMO_SESSION_PREPARATION_OPERATIONAL_READINESS_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_GENUINE_DEMO_SESSION_PREPARATION_OPERATIONAL_READINESS_REPORT.md`

Identity verified after writing with `Get-FileHash -Algorithm SHA256` and
`Length`; the digest is intentionally not embedded so the copies remain
byte-identical. It is recorded in the session transcript.

---

## 18. Byte-identity confirmation

Both copies were compared after writing: same SHA-256 and same byte size in SAT
and MambaFX.

---

## 19. Final stop

Stopped. No proposal submitted; no contract purchased; execution not enabled;
autonomous trading not started; no further stage begun. Awaiting separate
explicit authorization for any genuine DEMO proposal or purchase testing — and,
first, operator authentication through the existing DTrader interface.
