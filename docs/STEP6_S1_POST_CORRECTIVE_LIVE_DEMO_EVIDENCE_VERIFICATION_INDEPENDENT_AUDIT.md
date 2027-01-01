# STEP 6 â€” S1 POST-CORRECTIVE LIVE DEMO EVIDENCE VERIFICATION
## INDEPENDENT READ-ONLY AUDIT

**Date:** 2026-12-31
**Audit type:** Strictly read-only, independent of the verification report.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie, token, signing secret or session identifier is
> included in this report.

---

## 1. Formal verdict

### **C â€” FAILED** (live verification not achieved)

The corrective-2 source exists, but the **live SAT process has not loaded it**,
so the corrective is **not** in effect in the running system. The live
identity-evidence observation still returns `UNAVAILABLE` for the live
generation. This is an expected consequence of "no restart" under the
authorization â€” the verification cannot succeed in the current live process.

Blockers:
1. The running SAT server (pid 38880, started 10:55:28) loaded
   `browser_owner.py` before corrective-2 (source edited 14:14:14). Python keeps
   the loaded module; the live issuer still uses old behavior.
2. The durable revocation row `35baf38câ€¦:1` (written 10:55:30, at old-code
   startup) is still present and still blocks issuance.

---

## 2. Independent verification method

Read-only probes: ports/processes (`Get-NetTCPConnection`, `Get-Process`),
live SAT endpoints on 127.0.0.1:8765 (Bearer from `.env`, never displayed),
read-only SQLite copies of `data/identity_evidence.sqlite3`,
`data/account_selection_intent.sqlite3` and the MFX auth DB, the
`mfx_browser_owner.lock` record, file mtimes, and `git status`/`rev-parse`.
No source file was modified; no restart; no navigation; no intent.

---

## 3. Services â€” confirmed

| Check | Evidence | Result |
| --- | --- | --- |
| SAT 8765 | LISTENING, pid 38880, `StartTime 10:55:28` | **CONFIRMED** |
| MFX 8787 | LISTENING, pid 39668 | **CONFIRMED** |
| BrowserOwner | `state: RUNNING`, `connected: true`, `page_open: true` | **CONFIRMED** |
| Owner / generation | `owner_id 35baf38câ€¦`, `generation 1` | **CONFIRMED** |
| Ownership record | `owner_id 35baf38câ€¦`, `generation 1`, `pid 38880`, `started_at 1798703730.4628892` | **CONFIRMED** |
| Second BrowserOwner | none | **CONFIRMED** |

---

## 4. Revocation store â€” confirmed

Read-only copy of `data/identity_evidence.sqlite3`:

| Subject | Reason | Revoked at |
| --- | --- | --- |
| `35baf38c0b0a4eb4976f67674d58479b:1` (active generation) | `session_generation_reset` | **10:55:30** |

- `identity_evidence` rows: 0; anchors: 0.
- No new revocation record was created by this verification.
- The revocation at 10:55:30 coincides with the 10:55:28 old-code startup,
  confirming it was written by the **pre-corrective** code.

---

## 5. Live identity-evidence â€” confirmed `UNAVAILABLE`

`GET /v1/browser/identity-evidence` â†’ `login_id: UNAVAILABLE`,
`account_mode: UNVERIFIED`, `currency: null`, `owner_id 35baf38câ€¦`,
`session_generation: 1`, `session_status: UNAVAILABLE`,
`provenance: unavailable:session_revoked:session_generation_reset`,
`revocation.revoked: true`, signature all-zero (UNAVAILABLE placeholder).

Supporting (non-evidence) surfaces: `/v1/browser/account-display` â†’
`account_mode: DEMO`, `account_mode_verified: true`, `currency: USD`,
`login_id_masked: null`; `/v1/browser/dtrader-config` â†’ `dtrader.deriv.com`.
The producer is available and **fails closed** (correct behavior given the
revoked generation).

---

## 6. MFX / SAT observation state â€” confirmed

| Check | Value | Result |
| --- | --- | --- |
| MFX `/api/auth/session` | 401 (unauthenticated) | **CONFIRMED** |
| MFX accounts | 1 (`kennedy_operator`), `setup_complete: true`, 0 failed attempts, no lock | **CONFIRMED** |
| SAT `pending_target` | **null** | **CONFIRMED** |
| Intent counters | 0 / 0 / 0 | **CONFIRMED** |
| `account-sync-status` | `SELECTION_INTERRUPTED`, `intent_accepted: false` | **CONFIRMED** |
| Recovery status | consistent; `deriv_account_identity: UNAVAILABLE` | **CONFIRMED** |

---

## 7. Safety flags â€” confirmed

| Flag | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN â€” EXTERNAL** |

No intent created/submitted; no account switch; no proposal/purchase; no
execution; no REAL activity.

---

## 8. Git / repository preservation â€” confirmed

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 138 (incl. reports) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 133 (incl. reports) |

- No source files modified by this verification.
- `src/market_data/**` untouched.
- No destructive Git; nothing staged/committed/pushed/merged/rebased.
- Two new byte-identical reports added (verification report + this audit).
- The audit corrected the verification report's untracked figure (135 â†’ 136,
  the pre-report value) â€” a documentation correction, not a source change.

---

## 9. Report identity

| File | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs/STEP6_S1_POST_CORRECTIVE_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md` | `AA7EF35778908487D252F6DC573C0FA1B656115EF7909DE005316A19F397D999` | 9 904 |
| MambaFX `docs/STEP6_S1_POST_CORRECTIVE_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md` | `AA7EF35778908487D252F6DC573C0FA1B656115EF7909DE005316A19F397D999` | 9 904 |

Byte-identical across both repositories (verified).

---

## 10. Verdict rationale

**C â€” FAILED** for the *live* verification objective: the corrective is not
loaded in the running process, so live evidence issuance remains blocked. The
verification report is accurate about this and about what *did* pass (services,
session health, DEMO/USD, safety, preservation). No defect in the report, only
an unmet objective due to the no-restart constraint.

**To achieve live verification (needs separate authorization):** restart SAT so
it loads corrective-2 `browser_owner.py`, then re-observe
`/v1/browser/identity-evidence`. Expected: previous generation 1 revoked,
fresh generation 2 issued evidence (bound to generation 2).

---

## 11. Stop

Stopped after the audit. No S2, no account-selection intent, no restart.

---

## 12. SHA-256 and byte counts

This audit report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S1_POST_CORRECTIVE_LIVE_DEMO_EVIDENCE_VERIFICATION_INDEPENDENT_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S1_POST_CORRECTIVE_LIVE_DEMO_EVIDENCE_VERIFICATION_INDEPENDENT_AUDIT.md`

Digest recorded in the transcript (not in the body) so both copies stay
byte-identical.