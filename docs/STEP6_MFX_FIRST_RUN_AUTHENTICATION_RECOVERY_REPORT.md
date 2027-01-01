# STEP 6 — MFX FIRST-RUN AUTHENTICATION RECOVERY
## CONTROLLED OPERATIONAL CORRECTION — IMPLEMENTATION REPORT

**Date:** 2026-12-31
**Scope:** Restoration of the MFX application's first-run local authentication
state (initial operator account) so that a future, separately authorized S2
genuine operator event can be attempted.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No setup token, password, password hash, salt, session cookie, CSRF token
> or HMAC secret material appears in this report.**

---

## 1. Baseline and preservation evidence

### 1.1 Repositories

| Repo | Branch | HEAD | Staged | Modified | Untracked (before → after) |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 127 → 129 (+2 S2 reports) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 123 → 125 (+2 S2 reports) |

HEAD and the tracked-modified sets are unchanged from the pre-session baseline.
No destructive Git command was used (no `reset`, `clean`, `checkout`,
`restore`, `stash`). Nothing was staged, committed, pushed, merged or rebased.
`src/market_data/**` was not modified on either side (SAT: no tracked change;
MFX: pre-existing untracked directory unchanged).

### 1.2 Runtime baseline (preflight)

| Component | Pre-flight value |
| --- | --- |
| MFX process | `node.exe server.js`, pid **8200**, started 2026-12-31 12:27:39 |
| MFX port 8787 | LISTENING (127.0.0.1) |
| SAT process | `python.exe -m super_ai_trader`, pid **38880**, started 10:55:28 |
| SAT port 8765 | LISTENING (127.0.0.1), healthy |
| BrowserOwner | RUNNING, `generation: 1`, single owner — **not touched** |
| Auth DB | `C:\Users\Administrator\AppData\Local\MambaFX\auth.sqlite` — schema present, `accounts` 0, `auth_state` empty, `auth_audit` empty |
| Shared HMAC secret | present on both sides; equal; value never displayed |
| SAT `pending_target` | **null** (`sync_state: SELECTION_INTERRUPTED`) |

### 1.3 Preservation of the authentication database

The existing authentication database was **not deleted, recreated, truncated
or overwritten**. It was already schema-initialized and empty (0 accounts), so
recovery required only the documented first-run setup path. The accepted
phase-4.8.4 suite includes a test asserting that a *corrupt* auth database
fails closed rather than being recreated empty (`corrupt auth database fails
closed (no empty recreate)`) — so deletion is explicitly not the recovery
mechanism, and it was not used.

---

## 2. First-run token recovery procedure

### 2.1 Documented first-run setup semantics (from source)

| Aspect | Established behavior |
| --- | --- |
| Trigger | `svc.setup(...)` / `hasAccount() === false`; auth store empty → first-run setup open |
| Setup token generation | `randomToken()` from `node:crypto` (`randomBytes`), minted at server startup |
| Token emission | printed **only to the MFX process stdout** (local terminal), never to a file, API or log by the application |
| Token storage | in server memory only; only the SHA-256 hash is held |
| TTL | **30 minutes** from startup |
| One-time use | consumed atomically (`_consumeSetupToken`); after success every further attempt → `403 setup_already_completed` |
| Supported endpoint | `POST /api/auth/setup` |
| Required header | `X-MFX-Setup: 1` (gate before any other handling) |
| Request body | `{ "token": ..., "username": ..., "password": ... }` |
| Credential policy | username non-empty (trimmed); password **≥ 12 characters** (`MIN_PASSWORD_LENGTH = 12`), scrypt-hashed |
| Authenticated session | cookie session + CSRF for state-changing calls |

No setup route was invented and no security control was weakened.

### 2.2 Controlled restart (only the existing MFX service)

Gap: the previous MFX process's startup output (pid 8200) was unrecoverable —
its parent shell had exited and no capture existed, and the 30-minute window
from the 12:27:39 start had expired. Therefore a controlled restart was
performed, as authorized:

1. Confirmed existing process pid 8200 and port 8787 LISTENING.
2. Stopped pid 8200; confirmed port 8787 free.
3. Started the existing documented entrypoint `node server.js` in
   `C:\Users\Administrator\mambafx` with **stdout/stderr redirected to a local
   capture directory** (never to the terminal transcript):
   - `C:\Users\Administrator\super-ai-trader\.data\mfx_restart_capture\mfx_startup.log`
4. New process pid **39668**; port **8787** LISTENING.

### 2.3 Token handling

- The setup token was read **only from the local capture file** into a
  PowerShell variable; its value was never printed, echoed, logged, written to
  a report, or transmitted through SAT or Deriv.
- Only its length/hash-shape was ever inspected. The line was only ever
  rendered with long alphanumeric runs masked.
- The token was used once, followed by confirmed consumption
  (`setup_already_completed`), after which the capture files were removed /
  the process-owned handles released.
- No additional token was generated while the existing one was valid.

Post-restart contract check before any setup: `GET /api/auth/session` → **401**;
`POST /api/auth/setup` without the `X-MFX-Setup` header → **403
`missing_setup_header`**.

---

## 3. Setup API contract used (as implemented)

```
POST http://127.0.0.1:8787/api/auth/setup
X-MFX-Setup: 1
Content-Type: application/json

{ "token": "<setup token>", "username": "<operator username>", "password": "<operator password>" }
```

---

## 4. Account setup result (no credentials)

Credentials were entered **personally by the operator** through secure
interactive PowerShell prompts (`Read-Host` for the username,
`Read-Host -AsSecureString` for the password, converted to plaintext only
transiently in memory for the HTTP body and then cleared). They were never
placed in command-line arguments, scripts, environment variables, logs, shell
history or this report, and were not transmitted through SAT or Deriv.

| Result | Value |
| --- | --- |
| HTTP response | **200** (success) |
| Account created | **1** — `kennedy_operator` (id 1), `created_at` 2026-12-31 13:31:57 |
| Authentication state persisted | **yes** — `auth_state.setup_complete = 1` |
| Audit record | `account_created` recorded |
| Password storage | existing scrypt implementation — `kdf = scrypt`, `N = 131072`, `r = 8`, `p = 1`, separate salt (`salt` len 32 B), verifier stored; plaintext never stored |
| Setup token consumed | **yes** — subsequent `POST /api/auth/setup` → **403 `setup_already_completed`** |

---

## 5. Authentication and session verification

| Check | Result |
| --- | --- |
| Account records | **1** operator account (`kennedy_operator`) |
| `auth_state` | `setup_complete = 1` |
| Password storage | scrypt (N=131072, r=8, p=1) with salt; no plaintext |
| Token consumed | **403 `setup_already_completed`** on repeat |
| `POST /api/auth/login` | **200** (valid credentials) |
| `GET /api/auth/session` (authenticated) | **200** |
| `GET /api/sat/config` (authenticated) | **200** |
| `GET /api/auth/session` (unauthenticated) | **401** |
| Authenticated POST without CSRF | **403 `invalid_csrf`** |
| Repeated setup attempt | **403 `setup_already_completed`** |
| Auth audit after verification | `account_created`, `login_ok` (×2 from the two verification logins) |

No credentials, hashes, cookies or tokens were displayed at any point. The
verification logins were followed by a logout attempt; the session was
subsequently confirmed **401** (unauthenticated).

Authentication, CSRF, session and authorization controls were not weakened.
No application source was modified.

---

## 6. SAT and BrowserOwner preservation

| Item | Status |
| --- | --- |
| SAT running | **yes** — unchanged pid 38880, port 8765 LISTENING, healthy |
| Shared HMAC secret | still configured on both sides (presence/equality only, value not displayed) |
| SAT `pending_target` | **null** |
| Account-selection intent created | **no** — store still 0 rows in all three tables |
| BrowserOwner restarted | **no** |
| BrowserOwner navigated | **no** |
| Stale localStorage / cached account IDs promoted | **no** — not treated as DTrader evidence |

---

## 7. Testing and exact results

> Offline regression suites — separate from the runtime observations above.

| Command | Result |
| --- | --- |
| MFX `node --test tests/auth/phase484Auth.test.mjs` | **18 passed** |
| MFX `node --test tests/auth/phase484Auth.test.mjs tests/auth/phase484LiveAuth.test.mjs tests/integration/step6P4ServerSideIntentSigning.test.mjs tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs tests/refactor/gridSessionAuthExtraction.test.mjs` | **46 passed, 0 failed** |

These include: first-run token generation/expiry, one-time token consumption,
initial account setup, authentication persistence, login and session
establishment, CSRF/session protection, unauthorized-access rejection,
existing-account preservation, corrupt-database fail-closed behavior, and the
P4 server-side intent signing + B2 account-selection integration suites
remaining green and unchanged.

### 7.1 Broad-sweep mutex failure investigation

`tests/test_recovery_integration.py::RecoveryIntegrationTests::test_startup_never_arms_authorization`
fails with `browser_owner_already_active` when run against the live
environment. Investigation (read-only, no live owner disturbed):

- `DesktopServices.start()` calls `acquire_external_owner_guard()`
  **unconditionally**.
- The guard uses a **machine-global** cross-process lock keyed on the fixed
  `PROFILE_DIR`.
- The operational SAT BrowserOwner (pid 38880) legitimately holds that lock.
  Therefore **every** `DesktopServices.start()` in that test class fails while
  the live server is running — including the test that constructs a
  `_NoBrowser()` browser stub.
- The test suite never patches the owner guard, and `tests/` contains no
  `conftest.py` autouse fixture that stubs it for unit-level DesktopServices
  tests.

**Finding: a test-isolation defect, not a production or safety defect.** The
fail-closed guard is behaving correctly. Per §6, the live mutex was **not**
terminated or stolen to force the test to pass. Recommended remediation (not
applied): add an autouse fixture that patches the owner guard for the
DesktopServices unit tests (or make the guard path injectable), so the suite is
independent of machine-global runtime state.

---

## 8. Safety invariants

| Invariant | Value / evidence |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |
| Account-selection intent | none created |
| Account switch | none |
| Proposal / purchase | none |
| Execution dispatch | none |
| REAL activity | none |
| `src/market_data/**` | unmodified |

`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`; `DERIV_ACCOUNT_IDENTITY =
UNAVAILABLE` remain unchanged. This recovery does not authorize any
account-selection event, account switch, proposal, purchase or execution.

---

## 9. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_MFX_FIRST_RUN_AUTHENTICATION_RECOVERY_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_MFX_FIRST_RUN_AUTHENTICATION_RECOVERY_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`); the digest is recorded in the transcript, not embedded in the body,
so the two copies stay byte-identical.

---

## 10. Stop condition

Stopped after account setup and verification. No MFX account picker was
triggered, no account-selection intent was generated or delivered, no account
was switched, BrowserOwner was not navigated, no proposal/purchase/execution
occurred, and no REAL activity happened. Independent acceptance audit follows.