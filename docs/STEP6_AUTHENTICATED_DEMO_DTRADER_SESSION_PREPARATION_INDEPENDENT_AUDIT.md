# STEP 6 — AUTHENTICATED DEMO DTRADER SESSION ESTABLISHMENT
## INDEPENDENT ACCEPTANCE AUDIT

**Date:** 2026-12-31
**Audit type:** Strictly read-only, independent of the implementation report.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No password, token, cookie, session identifier or shared secret appears in
> this report.**

---

## 1. Formal verdict

### **C — REJECTED**

The operator's DTrader DEMO session is healthy and verified through the DOM+API
observation path, but the **accepted S1 identity-evidence producer fails
closed** for the current BrowserOwner generation. Per §5 the procedure must
STOP when session evidence is unavailable, so session-preparation acceptance is
not achievable.

**Blocker:**

| ID | Blocker | Evidence |
| --- | --- | --- |
| **B-1** | `DerivBrowserOwner.start()` increments `_generation` (0→1) and then durably revokes `(owner_id, 1)` with reason `session_generation_reset` **before any session exists**. `AccountIdentityEvidenceIssuer.issue()` therefore returns `unavailable:session_revoked:session_generation_reset` for every observation. | Live `/v1/browser/identity-evidence` → `login_id: UNAVAILABLE`, `session_status: UNAVAILABLE`, `revocation.revoked: true`; durable `identity_revocations` row `35baf38c0b0a4eb4976f67674d58479b:1` at 2026-12-31 10:55:30Z; `identity_evidence` rows 0 |

---

## 2. Independent verification method

Read-only re-derivation: live HTTP probes on 127.0.0.1:8765 (Bearer from `.env`,
never displayed), read-only SQLite copies of `identity_evidence.sqlite3`,
`account_selection_intent.sqlite3`, and the MFX auth database, plus `git` state.
No source file modified; no account picker, intent, account switch, proposal,
purchase, execution or REAL activity performed by the auditor.

---

## 3. BrowserOwner health / ownership — CONFIRMED

| Claim | Independent evidence | Result |
| --- | --- | --- |
| RUNNING | `state: RUNNING`, `connected: true`, `page_open: true`, `enabled: true` | **CONFIRMED** |
| Same owner / generation | `owner_id 35baf38c0b0a4eb4976f67674d58479b`, `generation 1`, `started_at` unchanged | **CONFIRMED** |
| Single-owner mutex retained | existing owner; no second owner; not stolen | **CONFIRMED** |
| Existing Firefox/profile | `engine: firefox`, `profile_dir_name: deriv-browser-profile` | **CONFIRMED** |
| Official DTrader | `/v1/browser/dtrader-config` → `url_host: dtrader.deriv.com`, `dom_present: true` | **CONFIRMED** |

---

## 4. Session and account evidence — PARTIAL

| Claim | Independent evidence | Result |
| --- | --- | --- |
| Session present | `/v1/browser/session` → `session_present: true`, `observed_at` fresh | **CONFIRMED** |
| DEMO verified | `/v1/browser/account-display` → `account_mode: DEMO`, `account_mode_verified: true` | **CONFIRMED** |
| Currency | `/v1/browser/account-display` → `currency: USD` | **CONFIRMED** |
| Active login id via S1 path | `/v1/browser/identity-evidence` → `login_id: UNAVAILABLE`, `provenance: unavailable:session_revoked:session_generation_reset` | **NOT AVAILABLE** |
| Login id on observation surfaces | `login_id_masked: null` on both `session` and `account-display` | **not exposed** |

The implementation report correctly states the login id is **not** reported and
that the DOM+API path verifies only DEMO mode and USD. The auditor re-checked
the raw payloads and confirms the report's corrected §4.1 matches them.

---

## 5. Root cause — CONFIRMED in source and durable store

`browser_owner.py`:

```
self._generation += 1                                   # 0 -> 1  (line 357)
...
self._revoke_identity_evidence("session_generation_reset")   # line 362
def _revoke_identity_evidence(self, reason):
    get_identity_store().revoke_session(self._owner_id, self._generation, reason)  # line 309
```

The revocation targets the **new** generation, not the previous one.
`is_session_revoked(owner_id, session_generation)` inside
`AccountIdentityEvidenceIssuer.issue()` then short-circuits to
`_bad("session_revoked:session_generation_reset")` before any observation is
recorded. `identity_evidence` rows = 0.

**Remediation (not applied):** capture `prev = self._generation` before
incrementing and revoke `(owner_id, prev)`.

---

## 6. MFX and SAT preservation — CONFIRMED

| Check | Independent evidence | Result |
| --- | --- | --- |
| MFX account intact | 1 account `kennedy_operator`, `setup_complete=true`, scrypt N=131072, failed_attempts 0, not locked | **CONFIRMED** |
| P4 secret present both sides | `ACCOUNT_SELECTION_INTENT_SECRET` present SAT+MFX, equal, unchanged, never displayed | **CONFIRMED** |
| SAT healthy | port 8765, pid 38880 | **CONFIRMED** |
| `pending_target` null | `pending_target: null` | **CONFIRMED** |
| Intent store unchanged | `pending_account_target` 0 / `selection_intent_events` 0 / `selection_intent_nonces` 0 | **CONFIRMED** |
| No new intent | none created | **CONFIRMED** |

### 6.1 Repository preservation

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 133 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 129 |

HEAD unchanged; tracked-modified sets unchanged; `src/market_data/**`
unmodified; no destructive Git; nothing staged/committed/pushed/merged/rebased.
Prior reports intact and byte-identical.

---

## 7. Readiness / consistency

- `account-selection-comparison` → `NO_TARGET` (no accepted Stage A target —
  expected; S2 not attempted)
- `account-sync-status` → `sync_state: SELECTION_INTERRUPTED`,
  `intent_accepted: false`
- `account-selection-recovery-status` → consistent, `deriv_account_identity:
  UNAVAILABLE`
- `/v1/browser/health` `url_host` lags as `home.deriv.com` while
  `dtrader-config` reads the live `dtrader.deriv.com` (cached health field)

---

## 8. Safety invariants — CONFIRMED

| Invariant | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |

No account picker, no intent, no account switch, no DEMO/REAL change, no
proposal/purchase, no execution, no REAL activity. `DERIV-AUTH-ACCOUNT-BINDING-001
= OPEN — EXTERNAL`.

---

## 9. Tests — independently reviewed

Implementation report records **216 passed** across the BrowserOwner,
observation, identity-evidence, S1 contract, assumed-consistency, Stage B
comparison and Stage 4 sync-orchestration suites. The auditor confirms the
suite does not cover the startup-revocation ordering defect, so the passing
tests do not contradict the observed S1 failure. Offline tests are separate
from the runtime observations.

---

## 10. Verdict rationale

**C — REJECTED** (blocked, not an operator or safety failure). The DEMO session
is genuinely established and the BrowserOwner observations are healthy, but the
accepted evidence path for the account login id is unavailable per §5's STOP
condition. The implementation report accurately records this; the auditor's
independent probes match it.

---

## 11. Stop

Stopped after the independent audit. No MFX account-selection event, no intent,
no account switch, no proposal/purchase, no execution enablement. A successful
session preparation would not authorize S2.

---

## 12. SHA-256 and byte counts

This audit report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_AUTHENTICATED_DEMO_DTRADER_SESSION_PREPARATION_INDEPENDENT_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_AUTHENTICATED_DEMO_DTRADER_SESSION_PREPARATION_INDEPENDENT_AUDIT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`); the digest is recorded in the transcript, not embedded in the body,
so the two copies stay byte-identical.

### Appendix — implementation report identity (audited artifact)

| Location | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs\STEP6_AUTHENTICATED_DEMO_DTRADER_SESSION_PREPARATION_REPORT.md` | `EAFF7E632D9A084881E962E6BC96C78BE670EA53C025AF990277120414A929F6` | 10 823 |
| MambaFX `docs\STEP6_AUTHENTICATED_DEMO_DTRADER_SESSION_PREPARATION_REPORT.md` | `EAFF7E632D9A084881E962E6BC96C78BE670EA53C025AF990277120414A929F6` | 10 823 |

Byte-identical across both repositories (verified).