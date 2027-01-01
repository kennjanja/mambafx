# Phase 4.8.4 - Local Authentication Implementation (Stages A-H)

> Application identity only. Authentication is NOT execution authorization.
> A successful login never arms ExecutionSafety, grants execution, or enables trading.

---

## 1. Architecture

```
src/auth/
  crypto.mjs        - scrypt hashing (N=131072,r=8,p=1,maxmem=256MB), timingSafeEqual, tokens
  store.mjs         - auth.sqlite (WAL, synchronous=FULL, busy_timeout), accounts/state/audit
  sessions.mjs      - in-memory sessions (only SHA-256 hash stored), CSRF tokens, expiry
  ratelimit.mjs     - per-account failure tracking, global auth request limit, progressive delay
  service.mjs       - setup (one-time token), login, logout, session, password change
  httpSecurity.mjs  - Host allowlist, Origin allowlist, cookie build/parse, bounded JSON body
  router.mjs        - pure auth HTTP router + requireAuth helper
  lifecycle.mjs     - open auth DB, build service (fail-closed)
  appInstance.mjs   - application-wide single-instance guard (reuses SingleInstanceGuard)
```

`server.js` integration:
- **Application single-instance lock** acquired (await `guard.acquire()`) **before** opening the
  preparation DB and before `listen()`. Reuses `src/execution/lifecycle/singleInstance.mjs`
  with an application key (`mambafx-app:<normalized data dir>`) — a separate key from the
  execution store's own guard.
- **Auth subsystem** initialized before `listen()`; fail-closed (`global.__mfxAuth = null`).
- **Loopback-only bind**: refuses any `MAMBAFX_PROXY_HOST` other than `127.0.0.1`/`localhost`/`::1`.
- **Host/Origin validation** on every request when auth HTTP helpers are loaded; invalid Host or
  disallowed Origin -> 403. CORS is defense-in-depth, never authentication.
- **Wildcard CORS removed**; OPTIONS echoes only an allowed origin.
- **Protected routes** `/api/execution/*`, `/api/phase8/*`, `/api/sat/*` require a valid session;
  POST also requires the session-bound CSRF header `X-MFX-CSRF`.
- Shutdown closes auth (sessions revoked), closes preparation, releases the app instance lock.

---

## 2. Threat model (implemented controls)

| Threat | Mitigation |
|---|---|
| Malicious local website | Origin allowlist; session cookie HttpOnly+SameSite=Strict; auth required; CSRF header |
| DNS rebinding | Host-header allowlist (127.0.0.1/localhost/::1 for the port); Origin check |
| Session theft | HttpOnly cookie; in-memory store; rotation on login; idle+absolute expiry; revoke-all on password change |
| CSRF | Per-session server-side CSRF token in `X-MFX-CSRF`; Origin validated independently; timing-safe compare |
| Brute force | scrypt cost; per-account failure counter + temporary `locked_until` (5 min, expires — not permanent); global auth limit; 429 |
| Memory exhaustion via scrypt | bounded concurrent scrypt (max 4); explicit maxmem |
| Setup hijack while DB empty | one-time high-entropy setup token printed ONLY to terminal, stored only as hash, atomic single-use, expires (30 min), disabled after account creation, requires `X-MFX-Setup: 1` header + Host/Origin |
| Corrupt auth DB | `PRAGMA integrity_check`; fail closed (never silently recreate as empty) |
| Accidental remote bind | non-loopback bind refused |
| Two instances on same DB | application-wide single-instance lock + `UNIQUE(instruction_id, generation)` on preparations |

---

## 3. First-run administrator setup procedure (PowerShell)

Start the application (loopback, default port):

```powershell
cd C:\Users\Administrator\mambafx
node server.js
```

On first run the terminal prints a one-time setup token (shown once, valid 30 minutes):

```
[auth] FIRST-RUN SETUP REQUIRED
[auth] One-time setup token (valid 30 minutes, shown once):
[auth]   <TOKEN>
```

Complete setup (replace `<TOKEN>` and choose your own username/password, min 12 chars):

```powershell
$body = @{ token = '<TOKEN>'; username = 'admin'; password = 'your-long-password-here' } | ConvertTo-Json
Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/auth/setup' -Method Post `
  -ContentType 'application/json' -Headers @{ 'X-MFX-Setup' = '1' } -Body $body
```

Setup is now permanently disabled; the token is invalidated.

## 4. Login and logout

```powershell
$login = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/auth/login' -Method Post `
  -ContentType 'application/json' -Body (@{ username='admin'; password='your-long-password-here' } | ConvertTo-Json) `
  -SessionVariable sess
$csrf = $login.csrfToken

# Authenticated call (cookie auto-sent via -WebSession)
Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/execution/readiness' -WebSession $sess

# Logout
Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/auth/logout' -Method Post -WebSession $sess
```

## 5. Password change

Requires an authenticated session and current password; revokes ALL sessions.

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/auth/password' -Method Post -WebSession $sess `
  -ContentType 'application/json' -Headers @{ 'X-MFX-CSRF' = $csrf } `
  -Body (@{ currentPassword='your-long-password-here'; newPassword='another-long-password' } | ConvertTo-Json)
```

## 6. Session expiration and restart behavior

- Session tokens: 32 random bytes; only SHA-256 hash stored in memory.
- Idle timeout 30 min; absolute lifetime 12 h (configurable).
- Sessions are **in memory only** — **every application restart requires login again**.
- Cookie: `mfx_session`, `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age=43200`.

## 7. Manual administrator recovery

If the administrator password is lost, there is no external IdP/reset. The operator
recovers by stopping the app and deleting the dedicated auth database, then restarting:
the app enters first-run setup again (new terminal setup token). **This is a deliberate,
local, operator-controlled action.** Deleting `.local/auth.sqlite` (and `-wal`/`-shm`)
is the documented recovery. Do not do this while the app is running.

## 8. Database location and permissions

- `.local/auth.sqlite` (override with `MAMBAFX_AUTH_DB`), WAL + synchronous=FULL + busy_timeout.
- `.local/` is excluded from Git (`.gitignore`).
- Best-effort `chmod 0600` on the auth DB. Windows ACL is inherited from the user profile.

## 9. Supported browser behavior

Cookie is `HttpOnly; SameSite=Strict; Path=/; Max-Age=...` (no `Secure`, because the app is
served over plain `http://127.0.0.1`). Verify in the supported Windows browsers that the
cookie is sent on same-origin requests; `Secure` on loopback HTTP is intentionally omitted.

## 10. Security limitations

- Readiness remains **MOCK_READINESS_ONLY - NOT VERIFIED AGAINST DTRADER**.
- Session store is in memory (single process); restart forces login.
- Authentication is application identity only; **execution remains DISARMED**.
- Preparation router is still unwired.

## 11. Test results

See the Phase 4.8.4 final acceptance report for exact counts (auth 29, preparation 84,
execution 192, integration 181; total 486 passing).

## 12. Explicitly excluded features

Playwright/Chromium, DTrader automation, Deriv purchases, preparation router wiring (Stage I),
execution authorization/grants, REAL/DEMO trading, Worker `/ws/otp` changes, legacy pathway
migration, external identity providers, multi-user/remote access.
---

## Phase 4.8.4.2 - Static server security remediation

### F1 - Static asset allowlist (server.js + src/auth/staticAssets.mjs)
The static handler no longer serves arbitrary files from the repository. It uses
`resolveStaticAsset(ROOT, path)` which requires: safe path (no traversal, no
encoded/double-encoded traversal, no absolute/drive paths, no NUL), an explicit
allowlist (`index.html` plus browser-side extensions under `src/`, `mtf/src/`,
`research/src/`, `research/integration/`), and resolved containment inside ROOT.
`.git`, `.local`, `src/auth`, `src/execution`, `src/preparation`, `src/integration`,
`src/market_data`, `tests`, `docs`, `server.js`, `*.sqlite*`, `.env`, `.gitignore`
are refused (404). Directory listings are not produced.

### F1 - Database location moved outside the repository (src/auth/dataPaths.mjs)
Default data dir is now `%LOCALAPPDATA%\MambaFX` (env `MAMBAFX_DATA_DIR` /
`MAMBAFX_AUTH_DB` / `MAMBAFX_PREPARATION_DB` overrides still honoured). Legacy
in-repo `.local/auth.sqlite` / `.local/preparation.sqlite` are **copied** (never
deleted or overwritten) to the new location after a verified copy (size + PRAGMA
integrity_check) and switch only on success; any ambiguity/corruption fails closed.
No fresh administrator is created because the path changed.

### F2 - Path containment
`isContained(root, candidate)` compares against `root + path.sep` (directory
boundary), so sibling directories sharing the `mambafx` prefix are rejected, as are
`..`, encoded traversal, backslash traversal, mixed separators and absolute paths.

### F3 - Concurrent setup
Test `phase4842Security.test.mjs` runs two concurrent `setup()` calls with the same
token: exactly one succeeds, exactly one account row exists, token cannot be reused,
setup remains disableable.

### F4 - Logout CSRF
`/api/auth/logout` now requires the authenticated session-bound `X-MFX-CSRF` header
(401 without session, 403 with missing/invalid CSRF, 200 + session revoked on valid).

### Remaining limitations
Readiness remains MOCK_READINESS_ONLY. 4 pre-existing broad-suite failures
(tradeSignalTickSample x2, signalLog x1, riseFallDashboard x1) are unrelated.

---

## Phase 4.8.4.4 - Startup ordering and Windows ACL hardening

### Startup order (server.js)
1. Acquire the application-wide single-instance lock (reuses the existing
   `SingleInstanceGuard` via `src/auth/appInstance.mjs`; acquired FIRST).
2. Resolve data paths (`%LOCALAPPDATA%\MambaFX`).
3. Ensure data directory exists.
4. Apply/verify restrictive Windows ACL on the data directory.
5. Safe legacy database migration (copy-then-verify; legacy preserved).
6. Apply/verify ACL on DB files (new files inherit the hardened dir ACL).
7. Initialize authentication DB.
8. Initialize preparation DB (restart invalidation).
9. Execution subsystem bootstrap (readiness only; DISARMED).
10. HTTP listen (loopback only).

On any failure after the lock is acquired: close partial resources, release
the lock exactly once, and exit (fail-closed).

### Windows ACL (src/auth/windowsAcl.mjs)
- Uses `icacls` via `execFileSync` with an argument array (no shell string).
- Directory: `/inheritance:r /grant:r <user>:(OI)(CI)F /grant:r SYSTEM:(OI)(CI)F /grant:r Administrators:(OI)(CI)F`
  — removes inherited ACEs (other local users) while keeping the current
  user, SYSTEM and Administrators; verified by re-reading the ACL.
- New `auth.sqlite`/`preparation.sqlite` (and -wal/-shm) inherit it.
- Non-Windows: reported as `ACL_ENFORCEMENT_UNAVAILABLE` (never claimed).
- Status values: `ACL_ENFORCED_AND_VERIFIED`, `ACL_EXISTING_ACCEPTED`,
  `ACL_ENFORCEMENT_UNAVAILABLE`, `ACL_ENFORCEMENT_FAILED`.
- `chmod` in store.mjs is POSIX-only and is NOT Windows ACL enforcement.

### Recovery
If the data directory ACL is mis-set, an operator can restore access with
`icacls <dir> /grant <user>:(OI)(CI)F`. The auth DB can be reset by an explicit
operator deletion of `.local/auth.sqlite`/`%LOCALAPPDATA%\MambaFX\auth.sqlite`
(re-runs first-run setup).
