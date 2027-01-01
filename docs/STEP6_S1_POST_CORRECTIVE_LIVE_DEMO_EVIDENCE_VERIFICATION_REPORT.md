# STEP 6 â€” S1 POST-CORRECTIVE LIVE DEMO EVIDENCE VERIFICATION
## REPORT

**Date:** 2026-12-31
**Verification type:** Read-only inspection and observational verification only.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie, token, signing secret or session identifier is included
> in this report.

---

## 1. Headline outcome â€” **BLOCKED / NOT VERIFIED IN THE LIVE PROCESS**

The corrective-2 fix **is present in the source** and was verified by tests
last step, but the **currently running SAT server (pid 38880, started
2026-12-31 10:55:28) is still executing the pre-corrective code that was loaded
at startup**. The corrective-2 source edit landed at **14:14:14**, ~3h19m after
the process began. Python modules are loaded once at import, so the live issuer
still applies the old (revocation-at-birth) behavior.

Consequently the live S1 identity-evidence observation still returns
`UNAVAILABLE` with `session_revoked:session_generation_reset`, because the
durable revocation row for the **live owner generation 1** (written at 10:55:30,
i.e. before the fix existed) is still present and the running issuer still
consults it.

**No restart was performed** per the authorization ("Do not restart SAT or
MambaFX. Do not restart, stop, reconnect or replace BrowserOwner"). A fresh
SAT restart would be required to exercise the corrective in the live process â€”
that is outside this authorization and is the **single blocker**.

---

## 2. Operational environment / timestamp

- Observed at 2026-12-31 ~14:19 local.
- SAT: `python -m super_ai_trader`, pid **38880**, `StartTime 10:55:28`, port
  **8765** LISTENING.
- MFX: `node server.js`, pid **39668**, port **8787** LISTENING.
- Browser: existing Firefox (owner profile), single BrowserOwner.
- `browser_owner.py` mtime **14:14:14**; `__pycache__/browser_owner.cpython-314.pyc`
  mtime **14:14:40** (compiled after the edit).

### 2.1 Commands / endpoints inspected (read-only)

```
GET  http://127.0.0.1:8765/v1/browser/status
GET  http://127.0.0.1:8765/v1/browser/health
GET  http://127.0.0.1:8765/v1/browser/session
GET  http://127.0.0.1:8765/v1/browser/account-display
GET  http://127.0.0.1:8765/v1/browser/dtrader-config
GET  http://127.0.0.1:8765/v1/browser/identity-evidence
GET  http://127.0.0.1:8765/v1/browser/account-selection-status
GET  http://127.0.0.1:8765/v1/browser/account-selection-comparison
GET  http://127.0.0.1:8765/v1/browser/account-sync-status
GET  http://127.0.0.1:8765/v1/browser/account-selection-recovery-status
GET  http://127.0.0.1:8787/api/auth/session
Get-NetTCPConnection -LocalPort 8765,8787
Get-Process -Id 38880
read-only SQLite copies: data/identity_evidence.sqlite3,
    data/account_selection_intent.sqlite3, %LOCALAPPDATA%/MambaFX/auth.sqlite
git status / rev-parse (both repos)
```
(Bearer token read from `.env` into a local variable; never displayed.)

---

## 3. Services and ownership

| Check | Value |
| --- | --- |
| SAT port 8765 | LISTENING, pid 38880, `StartTime 10:55:28` |
| MFX port 8787 | LISTENING, pid 39668 |
| BrowserOwner state | **RUNNING**, `connected: true`, `page_open: true`, `enabled: true` |
| `owner_id` | `35baf38c0b0a4eb4976f67674d58479b` |
| `generation` | **1** |
| Ownership record (`mfx_browser_owner.lock`) | `owner_id 35baf38câ€¦`, `generation 1`, `pid 38880`, `started_at 1798703730.4628892` |
| Second BrowserOwner | **none** (single owner, pid 38880) |
| DTrader page | `dtrader.deriv.com` (`dtrader-config.url_host`, `dom_present: true`) |

---

## 4. S1 generation revocation â€” revocation store findings

Read-only copy of `data/identity_evidence.sqlite3`:

| Subject | Reason | Revoked at |
| --- | --- | --- |
| `35baf38c0b0a4eb4976f67674d58479b:1` (live owner, **active generation**) | `session_generation_reset` | **2026-12-31 10:55:30** |

- `identity_evidence` rows: **0**
- `identity_observation_anchors`: empty
- No new revocation record was created by this verification (read-only; the
  read-only copy was taken from disk and not written back).

**Interpretation:** the live active generation 1 **is revoked**, and it was
revoked at 10:55:30 â€” the moment the pre-corrective server started (10:55:28).
That is exactly the defect signature. The corrective-2 code (which would
revoke generation 0, not generation 1) is **not** what wrote this row, because
it did not exist yet at 10:55:30.

---

## 5. Live identity-evidence observation

`GET /v1/browser/identity-evidence`:

| Field | Value |
| --- | --- |
| `evidence_id` | `3d9a342a2bea4476a6ef8d057685bbce` |
| `login_id` | **UNAVAILABLE** |
| `account_mode` | `UNVERIFIED` |
| `currency` | `null` |
| `owner_id` | `35baf38c0b0a4eb4976f67674d58479b` |
| `session_generation` | `1` |
| `observation_seq` | 6375 |
| `observed_at_ms` | 1798716362181 (fresh) |
| `expires_at_ms` | 1798716392181 |
| `stable_observation_count` | 0 |
| `provenance` | **`unavailable:session_revoked:session_generation_reset`** |
| `session_status` | **`UNAVAILABLE`** |
| `revocation` | `{ revoked: true, reason: "session_revoked:session_generation_reset" }` |
| `signature` | all-zero (unsigned `UNAVAILABLE` record) |

- **Evidence producer availability:** the producer ran and returned a signed
  `UNAVAILABLE` record â€” it is *available* but **fails closed** because the
  active generation is revoked. It refused to assert an identity.
- **Schema/signature validation:** the `UNAVAILABLE` record is schema-valid;
  its signature is the all-zero placeholder by design for `UNAVAILABLE`.

### 5.1 Supporting observation (non-evidence surfaces)

| Surface | Value |
| --- | --- |
| `/v1/browser/session` | `session_present: true`, `login_present: false`, `login_id_masked: null`, `generation 1`, `observed_at` fresh |
| `/v1/browser/account-display` | `account_mode: DEMO`, `account_mode_verified: true`, `currency: USD`, `login_id_masked: null` |
| `/v1/browser/dtrader-config` | `url_host: dtrader.deriv.com`, `dom_present: true` |

The DOM+API path confirms DEMO + USD; the login id is only surfaced by the S1
producer (which is blocked). As before, the account id is **not** reported
here.

---

## 6. MFX / SAT observation state

| Check | Value |
| --- | --- |
| MFX auth health | `GET /api/auth/session` â†’ 401 (unauthenticated, expected) |
| MFX accounts | **1** (`kennedy_operator`), `setup_complete: true` |
| MFX failed attempts / lock | 0 / none |
| SAT health | port 8765, pid 38880, `state: RUNNING` |
| `pending_target` | **null** (`sync_status: NOT_APPLICABLE`, `sync_confirmed: false`) |
| Intent counters | `pending_account_target` **0**, `selection_intent_events` **0**, `selection_intent_nonces` **0** |
| Account-sync state | `sync_state: SELECTION_INTERRUPTED`, `intent_accepted: false`, no new intent |
| Recovery status | consistent; `deriv_account_identity: UNAVAILABLE` |

No intent was created or submitted.

---

## 7. Safety flags

| Flag | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN â€” EXTERNAL** |

No account-selection intent, no account switch, no proposal, no purchase, no
execution, no REAL activity. A successful S1 observation is observational
evidence only, not authoritative Deriv identity attestation.

---

## 8. Git / repository preservation

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 136 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 131 |

- **No source files were modified** during this verification (read-only).
- `src/market_data/**` untouched (SAT: no tracked change; MFX: pre-existing
  untracked dir, unchanged).
- No destructive Git; nothing staged, committed, pushed, merged or rebased.

---

## 9. Limitations and blockers

1. **Blocker â€” the live SAT process predates the corrective-2 edit.** The
   running server loaded `browser_owner.py` at 10:55:28; the corrective landed
   at 14:14:14. The live issuer therefore still applies the old behavior and
   the durable revocation row for generation 1 (written at 10:55:30) blocks
   issuance.
2. **Cannot verify in the live process without a restart**, which this
   authorization prohibits.
3. **What was verified successfully:** the corrective-2 source is in place;
   the offline regression suite (10 tests, 443-test surrounding suite) passed
   last step; the live DEMO session is healthy (RUNNING, DEMO, USD, DTrader);
   services are up; SAFETY flags intact; no intent exists; repositories are
   preserved.

**Required to complete live verification (needs separate authorization):**
restart SAT so it loads the corrective-2 `browser_owner.py`, then re-observe
`/v1/browser/identity-evidence`. (A restart is expected to re-revoke generation
1 as the "previous" generation and start a fresh generation 2 â€” the owner would
then be generation 2 and evidence would be bound to generation 2, consistent
with corrective-2.)

---

## 10. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S1_POST_CORRECTIVE_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S1_POST_CORRECTIVE_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`); the digest is recorded in the transcript, not embedded in the body,
so the two copies stay byte-identical.

---

## 11. Stop

Stopped after the report and independent audit. No S2, no account-selection
intent.