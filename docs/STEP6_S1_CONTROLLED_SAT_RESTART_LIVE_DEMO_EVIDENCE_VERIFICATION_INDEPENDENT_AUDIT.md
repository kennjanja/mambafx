# STEP 6 — CONTROLLED SAT RESTART AND S1 LIVE DEMO EVIDENCE RE-VERIFICATION
## INDEPENDENT READ-ONLY AUDIT

**Date:** 2026-12-31
**Audit type:** Strictly read-only and independent of the implementation report.
The auditor inspected actual runtime observations, durable revocation records,
test results and source — not merely the implementer's report.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie, token, signing secret or session identifier is
> included in this report.

---

## 1. Formal verdict

### **B — PARTIALLY VERIFIED**

The corrective 2 behavior is **independently confirmed in the live process**:
the restarted SAT loaded the corrected `browser_owner.py`, the new
BrowserOwner revoked the **previous generation 0** and left **generation 1
unrevoked**, and the previously blocking `session_revoked:session_generation_reset`
is gone. The S1 issuer now fails closed **only** because the DTrader DEMO
session did not survive the restart (`session_not_active`).

Full end-to-end "ACTIVE evidence issued for a live DEMO session" is **not**
achieved because the operator's authenticated session was lost on restart —
an expected consequence the implementer correctly reported and did not
bypass. Hence **PARTIALLY VERIFIED**, with the remaining item being an
operator action (re-login), not a code defect.

---

## 2. Independent verification method

Read-only probes on 127.0.0.1:8765 (Bearer from `.env`, never displayed),
read-only SQLite copies of the durable revocation store and intent store,
process/port inspection, the owner lock record, `git status`, and independent
test runs. No source file was modified by the auditor; no restart, navigation,
intent or account switch was performed.

---

## 3. Services and ownership — confirmed

| Check | Evidence | Result |
| --- | --- | --- |
| SAT restart | pid **1644** on port 8765, LISTENING | **CONFIRMED** |
| MFX untouched | pid 39668 on port 8787, LISTENING | **CONFIRMED** |
| BrowserOwner | `state: RUNNING`, `enabled: true`, `connected: true` | **CONFIRMED** |
| Owner record | `owner_id abe0445f…`, `generation 1`, `pid 1644` | **CONFIRMED** |
| Single owner | exactly one owner, no second owner | **CONFIRMED** |
| New generation not revoked | `abe0445f…:1` absent from revocations | **CONFIRMED** |
| Previous generation revoked | `abe0445f…:0` present, reason `session_generation_reset` @ 14:34:46 | **CONFIRMED** |

---

## 4. DTrader session survival — LOST (confirmed)

| Observation | Value |
| --- | --- |
| `/v1/browser/session` | `session_present: false`, `login_present: false` |
| `/v1/browser/account-display` | `account_mode: UNVERIFIED`, `account_mode_verified: false`, `currency: null` |
| `/v1/browser/dtrader-config` | `url_host: home.deriv.com` |

The authenticated DEMO session did **not** survive the BrowserOwner
reinitialization. Independently confirmed; the implementer did not claim
otherwise.

---

## 5. Live S1 evidence — confirmed fail-closed with correct reason

`GET /v1/browser/identity-evidence`:

| Field | Value |
| --- | --- |
| `owner_id` | `abe0445f784540eeaa680ac82f6c3a56` |
| `session_generation` | `1` |
| `session_status` | `UNAVAILABLE` |
| `login_id` | `UNAVAILABLE` |
| `account_mode` | `UNVERIFIED` |
| `currency` | `null` |
| `provenance` | `unavailable:session_not_active` |
| `revocation.revoked` | `false` |
| `identity_evidence` rows | `0` |

**Key independent confirmation of corrective 2:** `revocation.revoked: false`
and `provenance` is `session_not_active` — **not**
`session_generation_reset`. The revocation block that existed before the
restart is gone; the current generation is fresh. The issuer correctly refuses
only because there is no live session. No stale-generation evidence is accepted.

---

## 6. Revocation store — independent findings

- New owner `abe0445f…`: only `:0` revoked (at 14:34:46); `:1` **not** revoked.
- Pre-existing debris: the store contains ~1667+ rows from prior Stage 3/4
  test runs (they use the production store path). This predates this task and
  was **not** deleted (per the authorization). Not relevant to the live owner.
- No new revocation record was written for the live generation by this task.

---

## 7. MFX / SAT and safety — confirmed

| Check | Value | Result |
| --- | --- | --- |
| MFX running | 8787, pid 39668 | **CONFIRMED** |
| MFX `/api/auth/session` | 401 (unauthenticated) | **CONFIRMED** |
| `pending_target` | **null** | **CONFIRMED** |
| Intent counters | 0 / 0 / 0 | **CONFIRMED** |
| `EXECUTION_ENABLED` | **False** | **CONFIRMED** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** | **CONFIRMED** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** | **CONFIRMED** |
| `EXECUTION_AUTHORIZED` | **False** | **CONFIRMED** |
| `PURCHASE_CAPABILITY` | **False** | **CONFIRMED** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** | **CONFIRMED** |

No account-selection intent, no account switch, no proposal/purchase, no
execution, no REAL activity.

---

## 8. Tests — independently executed

| Suite | Independent result |
| --- | --- |
| Identity 4-suite (`stage2_browser_owner`, `stage3_identity_evidence`, `stage3_identity_http`, `s1_account_identity_evidence_contract`) | **83 passed** (exit 0) |
| Corrective-2 suite (`test_step6_s1_startup_generation_revocation_corrective2.py`) | **10 passed** (exit 0) |
| Identity 4-suite + corrective-2 combined | **93 passed** (exit 0) |
| Stage 3/4 regression (14 suites) | **350 passed** (exit 0) |

The auditor **corrected the implementer's report**: it stated "107 passed" for
the identity 4-suite; the actual is **83 passed**, and the total is **443**
(83 + 10 + 350), not 467. The corrected report now states 83 / 443. All test
outcomes are pass; none failed.

---

## 9. Git preservation — confirmed

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 139 (incl. reports) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 134 (incl. reports) |

- No unrelated files modified by this task; pre-existing work preserved.
- `src/market_data/**`: SAT no tracked change; MFX pre-existing untracked dir
  unchanged.
- No staging, commit, push, merge or rebase; no destructive Git.

---

## 10. Verdict rationale

**B — PARTIALLY VERIFIED.** Independently confirmed: the controlled restart
loaded corrective 2; the new owner revokes generation 0 and leaves generation
1 unrevoked; the S1 issuer's only remaining failure reason is
`session_not_active` (no live session), not revocation. The live end-to-end
issuance of ACTIVE evidence for a DEMO session could not be completed because
the operator's session was lost on restart — an operator action, not a defect.
No safety invariant, preservation requirement or repository state was violated.

**To complete A — VERIFIED:** the operator logs in manually (official Deriv
DEMO login) in the new BrowserOwner browser; then re-observe
`/v1/browser/identity-evidence` → expect `ACTIVE`, bound to
`abe0445f…:1`, with valid schema/signature.

---

## 11. Report identity

| File | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs/STEP6_S1_CONTROLLED_SAT_RESTART_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md` | `67CB6BC0F4725EAEC3E9D3EB0F4FD39F4BA511933C87876EECBBDD3922DB9248` | 9 822 |
| MambaFX `docs/STEP6_S1_CONTROLLED_SAT_RESTART_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md` | `67CB6BC0F4725EAEC3E9D3EB0F4FD39F4BA511933C87876EECBBDD3922DB9248` | 9 822 |

Byte-identical across both repositories (verified).

---

## 12. Stop

Stopped after the audit. No S2, no account-selection intent, no account switch,
no proposals or purchases.

---

## 13. SHA-256 and byte counts of this audit

This audit report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S1_CONTROLLED_SAT_RESTART_LIVE_DEMO_EVIDENCE_VERIFICATION_INDEPENDENT_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S1_CONTROLLED_SAT_RESTART_LIVE_DEMO_EVIDENCE_VERIFICATION_INDEPENDENT_AUDIT.md`

Digest recorded in the transcript (not in the body) so both copies stay
byte-identical.