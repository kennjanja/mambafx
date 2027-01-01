# STEP 6 â€” AUTHENTICATED DEMO DTRADER SESSION ESTABLISHMENT
## POST-LOGIN OBSERVATIONAL VERIFICATION REPORT

**Date:** 2026-12-31
**Scope:** Post-login observational verification of the operator's DTrader DEMO
session through the existing single BrowserOwner; MFX/SAT preservation.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No password, token, cookie, session identifier or shared secret appears in
> this report. Account identifiers are masked.**

---

## 1. Operational outcome

| Priority item | Outcome |
| --- | --- |
| 1. BrowserOwner RUNNING, same owner + generation | **PASS** â€” RUNNING, `owner_id 35baf38câ€¦`, `generation 1`, single-owner mutex retained |
| 2. Firefox on official DTrader | **PASS** â€” `/v1/browser/dtrader-config` â†’ `dtrader.deriv.com`, window *"Trade | Deriv"* |
| 3. Authenticated session present + fresh | **PASS** â€” `session_present: true` (observed_at fresh) |
| 4. Login ID / DEMO / currency via accepted S1 path | **FAIL** â€” S1 producer returns `UNAVAILABLE` (durable startup revocation) |
| 5. DOM and API evidence consistency | **PARTIAL** â€” `account_mode: DEMO`, `account_mode_verified: true`, `currency: USD`; login id not exposed on these surfaces (§4.1) |
| 6. MFX authenticated session + P4 config | **PASS** â€” account intact, secret present both sides, unchanged |
| 7. SAT health, `pending_target=null`, zero new intents | **PASS** â€” intent DB 0 / 0 / 0 |
| 8. Observational consistency + readiness checks | **RUN** â€” `NO_TARGET` (no accepted Stage A target), `intent_accepted: false`, `identity_available: false` |
| 9. Safety invariants | **PASS** â€” all preserved (see Â§8) |

**Outcome: BLOCKED at priority 4 â€” the accepted S1 identity-evidence producer
fails closed for the current BrowserOwner generation.** The DEMO session itself
is real and verified; the producer cannot issue evidence for it. Per Â§5 of the
authorization this is a STOP condition.

---

## 2. Preservation / baseline

### 2.1 Repositories

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 133 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 129 |

The untracked counts (133/129) equal the previous session's 131/127 plus the two
reports added last session (preparation report + independent audit). No
destructive Git command; nothing staged, committed, pushed, merged or rebased;
`src/market_data/**` unmodified; the two prior reports are intact and still
byte-identical (`0AF38FA9â€¦` prep, `56D71136â€¦` audit).

### 2.2 Runtime

| Component | Value |
| --- | --- |
| SAT | pid 38880, port 8765 LISTENING, healthy |
| MFX | pid 39668, port 8787 LISTENING |
| BrowserOwner | RUNNING, `owner_id 35baf38c0b0a4eb4976f67674d58479b`, `generation 1`, `started_at 1798703730.4628892` (unchanged) |
| Firefox (owner) | `engine: firefox`, `profile_dir_name: deriv-browser-profile` |

---

## 3. BrowserOwner health and ownership (priority 1â€“2)

| Check | Value |
| --- | --- |
| State | `RUNNING` |
| `enabled` / `connected` | `true` / `true` |
| Owner id | `35baf38c0b0a4eb4976f67674d58479b` â€” same as pre-login baseline |
| Generation | `1` â€” unchanged (no restart, no new generation) |
| Single-owner mutex | retained by the existing owner; no second owner; not stolen or released |
| `read_only` / `purchase_capability` | `true` / `false` |
| Page host (`dtrader-config`) | **`dtrader.deriv.com`** â€” official DTrader |
| Page host (`health`) | `home.deriv.com` â€” stale cached field (see Â§7) |

---

## 4. Operator authentication outcome and active session evidence (priority 3â€“5)

The operator confirmed the official Deriv DEMO login was completed manually in
the existing BrowserOwner Firefox window. No credentials were collected,
inspected or automated.

### 4.1 Accepted DOM+API observation path (exact payload values)

`/v1/browser/session`:

| Field | Value |
| --- | --- |
| `owner_id` | `35baf38c0b0a4eb4976f67674d58479b` |
| `generation` | `1` |
| `seq` | 5870 |
| `session_present` | **true** |
| `login_present` | false |
| `login_id_masked` | null |
| `observed_at` | 1798715360.59 (fresh) |

`/v1/browser/account-display`:

| Field | Value |
| --- | --- |
| `account_mode` | **DEMO** |
| `account_mode_verified` | **true** |
| `currency` | **USD** |
| `login_id_masked` | null |
| `account_displayed` | true |

`/v1/browser/dtrader-config`: `url_host = dtrader.deriv.com`,
`trade_type = null`, `dom_present = true`.

**Observations, stated exactly as returned:** the DOM+API evidence path
verifies **DEMO** mode and **USD** currency. The active login id is **not**
exposed on these surfaces — `login_id_masked` is null on both `session` and
`account-display`. The account identifier is only surfaced by the S1
identity-evidence producer, which is revoked (§4.2), so **no login id is
reported here**. Per §4-§5 the account-mode/currency evidence is accepted from
the DOM+API path, but the S1 producer (the accepted path for login id) is
unavailable.

Stale localStorage used as evidence: **no**.

### 4.2 S1 identity-evidence producer â€” **BLOCKED**

`/v1/browser/identity-evidence` returns:

| Field | Value |
| --- | --- |
| `login_id` | `UNAVAILABLE` |
| `account_mode` | `UNVERIFIED` |
| `currency` | `null` |
| `session_status` | `UNAVAILABLE` |
| `provenance` | `unavailable:session_revoked:session_generation_reset` |
| `revocation.revoked` | true |
| `revocation.reason` | `session_revoked:session_generation_reset` |
| `revocation.revoked_at_ms` | 2026-12-31 10:55:30Z |
| `stable_observation_count` | 0 |
| `identity_evidence` rows | **0** |

#### Root cause (verified in source and durable store)

`browser_owner.py` `start()`:

```
self._generation += 1                      # 0 -> 1  (line 357)
...
self._revoke_identity_evidence("session_generation_reset")   # line 362
...
def _revoke_identity_evidence(self, reason):
    get_identity_store().revoke_session(self._owner_id, self._generation, reason)  # line 309
```

The revocation is keyed on `(self._owner_id, self._generation)` â€” the **new**
generation 1 â€” not the previous generation 0. The durable store
`data/identity_evidence.sqlite3` `identity_revocations` contains
`subject = 35baf38c0b0a4eb4976f67674d58479b:1`, `reason =
session_generation_reset`, revoked at **10:55:30Z** (server start, before any
session existed).

`AccountIdentityEvidenceIssuer.issue()` checks `is_session_revoked(owner_id,
session_generation)` and returns `_bad("session_revoked:session_generation_reset")`
**before** any observation is recorded. Therefore the current generation can
never receive ACTIVE evidence.

---

## 5. MFX authentication and P4 configuration (priority 6)

| Check | Value |
| --- | --- |
| Accounts | **1** (`kennedy_operator`) |
| `setup_complete` | true |
| Password storage | scrypt, N=131072, r=8, p=1, keyLen=64, salt present |
| `failed_attempts` / `locked_until` | 0 / none |
| P4 secret (`ACCOUNT_SELECTION_INTENT_SECRET`) | present on both sides, equal, unchanged (value never displayed) |

No account created; no auth configuration changed.

---

## 6. SAT health, pending_target, intent store (priority 7)

| Check | Value |
| --- | --- |
| SAT healthy | port 8765, pid 38880 |
| `pending_target` | **null** |
| `pending_account_target` rows | **0** |
| `selection_intent_events` rows | **0** |
| `selection_intent_nonces` rows | **0** |
| New intent accepted | **no** |

---

## 7. Readiness / consistency and secondary observation

- `account-selection-comparison` â†’ `comparison_result: NO_TARGET`
  (no accepted Stage A target exists â€” expected, the S2 event has not happened).
- `account-sync-status` â†’ `sync_state: SELECTION_INTERRUPTED`,
  `intent_accepted: false`, `identity_available: false`.
- `account-selection-recovery-status` â†’ consistent, `deriv_account_identity:
  UNAVAILABLE`.
- `/v1/browser/health` `url_host` lags as `home.deriv.com` while
  `/v1/browser/dtrader-config` reads the live `dtrader.deriv.com`; health
  `url_host` is a cached field.

---

## 8. Safety invariants (priority 9)

| Invariant | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |

No account picker, no intent, no account switch, no DEMO/REAL change, no
proposal/purchase, no execution, no REAL activity. BrowserOwner not navigated
away from DTrader; `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN â€” EXTERNAL` preserved.

---

## 9. Tests (offline, separate from the runtime observations)

Command:

```
pytest tests/test_step6_stage2_browser_owner.py \
       tests/test_step6_stage2_observation_endpoints.py \
       tests/test_step6_stage2_observation_http.py \
       tests/test_step6_stage3_identity_evidence.py \
       tests/test_step6_stage3_identity_http.py \
       tests/test_step6_s1_account_identity_evidence_contract.py \
       tests/test_step6_stage4b_assumed_account_consistency.py \
       tests/test_step6_stage3_stage_b_account_selection_comparison.py \
       tests/test_step6_stage4_account_sync_orchestration.py \
       -q --no-header -p no:cacheprovider
```

Result: **216 passed**.

The suite does not cover the startup-revocation ordering defect (no test
asserts that a newly started generation is not pre-revoked), so the passing
suite does not contradict the observed S1 failure.

---

## 10. STOP condition and remediation

Per Â§5: *"If session evidence is unavailable, malformed, stale or
contradictory, STOP."* The accepted S1 producer returns `UNAVAILABLE`, so the
evidence path is unavailable.

**Remediation (not applied â€” observational only):** in
`DerivBrowserOwner.start()`, capture the previous generation before incrementing
and revoke `(owner_id, previous_generation)` instead of the new one, so the
fresh generation starts unrevoked.

Stop after the independent audit. A successful session preparation does not
authorize S2.

---

## 11. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_AUTHENTICATED_DEMO_DTRADER_SESSION_PREPARATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_AUTHENTICATED_DEMO_DTRADER_SESSION_PREPARATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`); the digest is recorded in the transcript, not embedded in the body,
so the two copies stay byte-identical.