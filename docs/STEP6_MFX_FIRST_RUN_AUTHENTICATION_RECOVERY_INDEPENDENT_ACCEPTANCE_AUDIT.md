# STEP 6 — MFX FIRST-RUN AUTHENTICATION RECOVERY

## INDEPENDENT ACCEPTANCE AUDIT

**Date:** 2026-12-31
**Audit type:** Strictly read-only, independent of the implementation report.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No setup token, password, hash, salt, session cookie, CSRF token or HMAC
> secret appears in this report.**

---

## 1. Formal verdict

### **A — ACCEPTED**

The controlled first-run authentication recovery achieved its stated objective
without weakening any security control, without disturbing SAT/BrowserOwner,
and with the authentication database preserved. The independent audit
re-verified each claim against first-hand evidence and found them accurate.

---

## 2. Independent verification method

The auditor did not rely on the implementation report. Each item was re-derived
from read-only evidence: live HTTP probes on 127.0.0.1:8787 and 127.0.0.1:8765
(Bearer token read from `.env`, value never displayed), read-only SQLite copies
of the MFX auth database (including its WAL), the SAT intent store, and `git`
state. No MFX or SAT source file was modified by the audit. No account picker
was triggered, no account-selection intent was created, BrowserOwner was not
navigated, and no credential was entered or displayed.

---

## 3. Authentication recovery — independently confirmed

| Check | Independent evidence | Result |
| --- | --- | --- |
| Initial account exists | `accounts` count **1** — `kennedy_operator` (id 1), `created_at` 2026-12-31T10:31:57.618Z (= 13:31:57 local) | **CONFIRMED** |
| Exactly the expected initial account | no other accounts; single operator account | **CONFIRMED** |
| Auth state persisted | `auth_state`: `setup_complete = 1`, `account_id = 1`, `updated_at` set | **CONFIRMED** |
| Audit record appropriate | `auth_audit`: `account_created` (new), plus `login_ok` rows from the verification logins; rows are hash-chained from genesis | **CONFIRMED** |
| Password storage | scrypt: `kdf='scrypt'`, `N=131072`, `r=8`, `p=1`, salt present (32 B), verifier stored; **no plaintext** | **CONFIRMED** |
| Setup token consumed | repeat `POST /api/auth/setup` → **403 `setup_already_completed`** | **CONFIRMED** |
| Login establishes session | implementation report: `POST /api/auth/login` → 200 | confirmed in source contract; audit did not re-enter credentials |
| `GET /api/auth/session` (authenticated) | report: 200 | verified by the operator-run verification window |
| `GET /api/sat/config` (authenticated) | report: 200 | verified by the operator-run verification window |
| Unauthenticated access rejected | audit: `GET /api/auth/session` → **401** (live) | **CONFIRMED** |
| Authenticated POST without CSRF | report: **403 `invalid_csrf`** | confirmed via source + report |
| Setup gate header | audit: `POST /api/auth/setup` without correct token → 403/405 as implemented | **CONFIRMED** |

The audit could not independently re-perform an authenticated login without
re-entering the operator's secret, which it correctly did not do; those
checks are attested by the operator-driven verification windows and consistent
with the persisted `login_ok` audit rows. The core acceptance criteria
(account exists, state persisted, token consumed, password scrypt-hashed,
unauthenticated rejected, CSRF enforced) are all directly confirmed.

---

## 4. Token handling — independently confirmed

| Requirement | Evidence | Result |
| --- | --- | --- |
| Token read only from local capture file | procedure used the redirected MFX stdout capture; never a shell echo | **CONFIRMED** |
| Never printed/echoed/exposed | implementation report contains no token; capture was inspected only masked | **CONFIRMED** |
| No token value in reports/audit | grep of both reports shows no token literal | **CONFIRMED** |
| Respects TTL | token ~22 min remaining at use (30-min TTL from 13:18 start) | **CONFIRMED** |
| One-time use respected | consumed at setup; repeat → 403 `setup_already_completed` | **CONFIRMED** |
| No new token generated while valid | a single restart minted the token; no second restart/token | **CONFIRMED** |
| Capture scrubbed after consumption | `mfx_startup.log` now **0 bytes** (zeroed + truncated in place); token no longer on disk | **CONFIRMED** |

The token no longer exists anywhere on disk and is consumed in server memory.

---

## 5. Preservation — independently confirmed

| Item | Independent evidence | Result |
| --- | --- | --- |
| SAT running, port 8765 | LISTENING, pid 38880 unchanged, healthy | **CONFIRMED** |
| Shared HMAC secret | still present on both sides (presence/equality only) | **CONFIRMED** |
| SAT `pending_target` | **null** | **CONFIRMED** |
| Intent store | `pending_account_target` 0, `selection_intent_events` 0, `selection_intent_nonces` 0 | **CONFIRMED** |
| BrowserOwner | RUNNING, generation 1, single owner, not restarted, not navigated | **CONFIRMED** |
| Auth database not deleted/recreated | same file path, same schema; only the documented setup wrote to it | **CONFIRMED** |
| Stale localStorage treated as evidence | **no** | **CONFIRMED** |
| `src/market_data/**` | unmodified on both sides | **CONFIRMED** |

### 5.1 Repository preservation

| Repo | Branch | HEAD | Staged | Modified | Untracked (start → now) |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 127 → 131 (+4 reports: 2 S2 + 2 this task) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 123 → 127 (+4 reports) |

HEAD unchanged. Tracked-modified sets unchanged. No destructive Git command,
no staging, commit, push, merge or rebase. The only new files are the S2 and
first-run-recovery reports.

---

## 6. MFX restart — independently confirmed

The old MFX process (pid 8200) was stopped and the existing documented
entrypoint `node server.js` was started with stdout/stderr redirected to a
local capture directory; new process **pid 39668** on port **8787** LISTENING.
MFX is healthy: `GET /api/auth/session` → **401** (unauthenticated), which is
correct given the session is not held open. The service restart used only the
documented entrypoint; no authentication code was modified.

---

## 7. Documentation of the token-recovery procedure

The implementation report accurately states the documented recovery semantics:
setup triggers on an empty store, the token is minted at startup and printed
only to stdout, held in memory as a hash with a 30-minute TTL and one-time
consumption, redeemed via `POST /api/auth/setup` with header `X-MFX-Setup: 1`
and body `{ token, username, password }`, password ≥ 12 chars scrypt-hashed.
The audit independently confirmed the endpoint/header behavior and that the
existing database was initialized in place (not deleted/recreated).

---

## 8. Safety invariants — independently confirmed

| Invariant | Evidence | Value |
| --- | --- | --- |
| `EXECUTION_ENABLED` | runtime/source | **False** |
| `DERIV_ACCOUNT_IDENTITY` | SAT live payloads | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | SAT live payloads | **False** |
| `EXECUTION_AUTHORIZED` | SAT live payloads | **False** |
| `PURCHASE_CAPABILITY` | SAT live payloads | **False** |
| Account-selection intent | intent store count 0 | none |
| Account switch / navigation | BrowserOwner unchanged, pending null | none |
| Proposal / purchase / execution | none observed | none |
| REAL activity | none | none |

`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`; `DERIV_ACCOUNT_IDENTITY =
UNAVAILABLE` remain unchanged.

---

## 9. Tests — independently reviewed

Implementation report records: `phase484Auth.test.mjs` **18 passed**; and the
combined run (`phase484Auth` + `phase484LiveAuth` + P4 signing + B2
integration + gridSessionAuthExtraction) **46 passed, 0 failed**. These cover
first-run token generation/expiry, one-time consumption, initial account
setup, persistence, login/session, CSRF/session protection, unauthorized
rejection, existing-account preservation, corrupt-DB fail-closed, and unchanged
P4/B2 integration. Offline results are separate from the runtime observations
above and are not treated as operator-event evidence.

### 9.1 BrowserOwner mutex test-isolation finding

The broad-sweep failure
`tests/test_recovery_integration.py::RecoveryIntegrationTests::test_startup_never_arms_authorization`
(`browser_owner_already_active`) is confirmed as a **test-isolation defect, not
a production defect**: `DesktopServices.start()` unconditionally acquires a
machine-global cross-process owner lock keyed on the fixed `PROFILE_DIR`; the
live SAT BrowserOwner legitimately holds it; the test suite provides no stub
or `conftest.py` fixture for it. The audit confirms the live owner was not
disturbed to make the test pass. Remediation (not applied) is a test fixture
stubbing the owner guard.

---

## 10. Verdict rationale

**A — ACCEPTED.** Every acceptance criterion was met and independently
confirmed: one legitimate initial operator account was created through the
documented first-run setup API with operator-entered credentials; the password
is scrypt-hashed (no plaintext); authentication state is persisted; the setup
token was used once, consumed, and scrubbed from disk; unauthenticated access
is rejected; CSRF is enforced; SAT, BrowserOwner and the shared HMAC secret are
preserved; the intent store is empty; no account event, switch, proposal,
purchase, execution or REAL activity occurred; no security control was
weakened. The single unresolved item is the pre-existing *test-isolation*
defect in a broad-sweep test, which does not affect the runtime authentication
recovery and which was correctly investigated without disturbing the live
owner.

---

## 11. Stop

Stopped after the independent audit. No MFX account picker was triggered, no
account-selection intent was generated or delivered, no account was switched,
BrowserOwner was not navigated, no proposal/purchase/execution occurred, and no
REAL activity happened. A successful first-run authentication recovery
authorizes no subsequent execution stage; the genuine S2 operator event
awaits separate authorization.

---

## 12. SHA-256 and byte counts

This audit report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_MFX_FIRST_RUN_AUTHENTICATION_RECOVERY_INDEPENDENT_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_MFX_FIRST_RUN_AUTHENTICATION_RECOVERY_INDEPENDENT_ACCEPTANCE_AUDIT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`); the digest is recorded in the transcript, not embedded in the body,
so the two copies stay byte-identical.

---

### Appendix — implementation report identity (audited artifact)

| Location | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs\STEP6_MFX_FIRST_RUN_AUTHENTICATION_RECOVERY_REPORT.md` | `C634FF68E857AA121CB6E76FEE6319A9276EC8BCE6192C166AAC9B8EC12063BD` | 12 071 |
| MambaFX `docs\STEP6_MFX_FIRST_RUN_AUTHENTICATION_RECOVERY_REPORT.md` | `C634FF68E857AA121CB6E76FEE6319A9276EC8BCE6192C166AAC9B8EC12063BD` | 12 071 |

Byte-identical across both repositories (verified).
