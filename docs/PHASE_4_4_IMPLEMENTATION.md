# Phase 4.4 — Security Remediation and Hardening

Repository: `C:\Users\Administrator\mambafx`
Branch: `phase12-single-execution-authority` (unchanged)
HEAD before: `1e333c8` (unchanged — no commits)
Status: **Phase 4.4 implementation complete; awaiting Phase 4.5 verification.**

This phase remediates the Phase 4.3 independent-audit findings (C2, C5, C4, C3, C1,
plus missing failure-injection tests). **No trading, purchase, Playwright, or
prediction change was made.** Startup is DISARMED; REAL is rejected; production
persistence is DISABLED by default.

---

## 1. Executive summary

- **C2 (critical) — self-authorization vulnerability CLOSED; authenticated operator identity still ABSENT.** The publicly-constructible `OperatorControl` class and the public trust-token registration path were **removed**. Operator approval now requires a **verified authenticated operator identity** from an installed `OperatorAuthenticator`. **No concrete authenticator exists in MambaFX**, so operator approval is **disabled by default** (always refuses). C2 is **PARTIAL** until genuine authenticated operator identity is supplied.
- **C5 — submission-lock ownership enforced at the policy boundary.** `AuthorizationPolicy.permitsSubmission` / `markDispatched` now require a live ownership handle verified through the real `SubmissionLock`; a direct policy call can no longer bypass the lock. The barrel no longer exports `AuthorizationPolicy`.
- **C4 — bounded cross-process journal lock retry/backoff.** `JournalProcessLock` now retries only genuine contention (`EADDRINUSE`/`EEXIST`) with exponential backoff up to a real `timeoutMs`; permanent errors propagate immediately. A 2-process stress test now completes all 40/40 appends with a clean gap-free journal (previously 13/50).
- **C3 — Windows path normalization.** New `normalizePersistPath`/`normalizeScopeKey` normalize case, separators, `.`/`..`, and relative paths before deriving the single-instance lock key; equivalent paths produce the same pipe identity.
- **C1 — startup logging corrected.** The orphaned pre-startup "server running" log lines in `server.js` were removed; the running message (and an execution readiness line) is printed only inside the `listen()` success callback.
- **Failure-injection tests added** for recovery exception and single-instance bootstrap failure.

---

## 2. Phase 4.3 findings addressed

| Finding | Severity | Status | Evidence |
|---|---|---|---|
| C2 operator trust boundary | Critical | **PARTIAL** (self-authorization closed; authenticated identity still absent) | `executionSafety.mjs`, `authorizationPolicy.mjs`, `index.mjs`, `phase44C2AuthorizationBoundary.test.mjs` |
| C5 submission-lock ownership | Moderate | **Implemented** | `authorizationPolicy.mjs` `setOwnershipVerifier`/`_ownsSubmissionLock`; `index.mjs`; `phase44C5Ownership.test.mjs` |
| C4 journal contention | Moderate | **Implemented** | `executionJournal.mjs` `_tryAcquireOnce`/`_acquireCrossProcess` retry; `phase44C4JournalRetry.test.mjs` |
| C3 path normalization | Minor | **Implemented** | `singleInstance.mjs` `normalizePersistPath`/`normalizeScopeKey`; `serverStartup.mjs`; `phase44C3PathNormalization.test.mjs` |
| C1 startup logging | Cosmetic | **Implemented** | `server.js` |
| Missing failure-injection tests | Important | **Implemented** | `phase44FailureInjection.test.mjs` |

---

## 3. C2 — remediation and authenticated-identity status

### 3.1 Vulnerability removed
- `export class OperatorControl` and `export function isTrustedOperatorToken` were **deleted** from `executionSafety.mjs`. No public class or factory can mint a trusted operator token by import/construction.
- `AuthorizationPolicy.registerTrustedOperatorToken` and the `_trustedTokens` WeakSet were **removed**. There is no public trust-token registration path.
- The barrel `src/execution/index.mjs` no longer exports `AuthorizationPolicy`, `OperatorControl`, or any token-registration function.
- `new OperatorControl('any-module')` no longer exists; the previously demonstrated exploit is closed (verified by `phase44C2AuthorizationBoundary`.

### 3.2 New model (superseded by Phase 4.4.1)
> **Phase 4.4.1 update.** The Phase 4.4 `installOperatorAuthenticator()` export was itself a self-authorization path (any module could install `{ verify: () => ({ operatorId: 'fake' }) }`) and has been **removed entirely**. There is no authenticator-install/registration/replacement API, no module-private authenticator state, and no `setOperatorIdentityVerifier` hook. `isOperatorApprovalEnabled()` unconditionally returns `false`; `ExecutionSafety.arm()` and `authorizeOperatorApproval()` unconditionally fail closed; `AuthorizationPolicy.authorizeOperatorApproval()` unconditionally returns `null`. Operator approval is DISABLED pending a separately authorized authentication architecture.

Operator approval (`ExecutionSafety.authorizeOperatorApproval(instruction, operatorProof, now, accountMode)`) is **disabled**:
- no authenticator installation function exists (public or internal);
- `isOperatorApprovalEnabled()` is always `false`;
- `arm()` always returns `false` and the policy remains DISARMED;
- no caller-supplied callback, role or identity object can establish operator identity.

### 3.3 Authenticated human operator identity — NOT PRESENT
MambaFX has **no authenticated operator-identity mechanism** (inspected `server.js` — only the read-only readiness route and the SAT proxy; no session/user/auth/operator identity). Per the Phase 4.4 instruction, no weak substitute was invented. **No frontend button, static token, hardcoded password, `isAdmin` flag, or unauthenticated endpoint** was introduced. A genuine authenticated operator-control design (owned by a separately authorized phase) is required before user-facing authorization can be enabled.

### 3.4 Preserved grant protections
DEMO-only, REAL rejection, expiry, fingerprint binding, single-use, disarm invalidation, restart DISARMED, deduplicator-backed capability (`deduplicator.authorizeAttempt` always), UNCERTAIN non-retry, no frontend access — all preserved and tested.

---

## 4. C5 — ownership enforcement at the authoritative boundary

- `AuthorizationPolicy.permitsSubmission(grant, lockHandle, now)` and `markDispatched(grant, lockHandle)` now require a live ownership handle verified by an installed `_ownershipVerifier` (installed only by `ExecutionSafety` with the real `SubmissionLock.verifyOwnership`). Without verifier or valid handle they fail closed (`false` / no-op).
- `ExecutionSafety` passes the handle through (`permitsSubmission(grant, lockHandle, now)`; `markDispatched(grant, lockHandle)`).
- A direct policy-level call without a handle, with a forged handle, a handle from another lock, or a released handle is rejected.
- The barrel no longer re-exports `AuthorizationPolicy` (the bypass surface is closed); `AuthorizationPolicy` is still importable directly for internal use/tests but its dispatch methods now enforce ownership.

---

## 5. C4 — journal retry/backoff

`JournalProcessLock` (`src/execution/journal/executionJournal.mjs`):
- `_tryAcquireOnce()` rejects with an error flagged `.contended = true` **only** for `EADDRINUSE` (Windows named pipe held) or `EEXIST` (fallback lock file held). All other failures (permission, invalid path, etc.) are permanent.
- `_acquireCrossProcess()` retries only `.contended` errors, exponential backoff (`retryBaseMs` default 10ms → `retryMaxMs` default 200ms), bounded by a real deadline (`timeoutMs` default 15000ms, configurable via `ExecutionJournal` options `lockTimeoutMs`/`retryBaseMs`/`retryMaxMs`), then throws `journal lock acquisition timed out …`.
- Mutual exclusion is unchanged (named pipe / lock file). Cross-process 2×20 append stress: **40/40 succeeded**, sequences 1–40 unique, journal clean.

---

## 6. C3 — Windows path normalization

`src/execution/lifecycle/singleInstance.mjs`:
- `normalizePersistPath(input, baseDir)` resolves relative paths against baseDir, normalizes `/` and `\`, resolves `.`/`..`, lower-cases on win32 (case-insensitive), returns `''` for invalid/empty.
- `normalizeScopeKey(key)` normalizes the path part of an `exec:<path>` key.
- `pipeNameFor` hashes the normalized key → equivalent Windows paths give the same pipe identity; distinct directories stay distinct.
- `serverStartup.mjs` resolves the persistence paths (`pathResolve`) before building the guard key.
- No credentials/paths logged (only hashed pipe names).

---

## 7. C1 — startup logging

`server.js`: removed the orphaned pre-startup `console.log('Mamba FX static server running…')` lines that fired at module load. The "server running" message and an `[execution] readiness: <READY|NOT_READY|DISABLED>` line are printed **only inside the `listen()` success callback**. A startup failure never prints a false success; readiness is reported separately (so DISABLED/NOT_READY is not confused with server availability).

---

## 8. New failure-injection tests

- `tests/execution/phase44FailureInjection.test.mjs`:
  - **recovery exception / corrupt journal** → bootstrap not READY, DISARMED, no approval.
  - **single-instance acquisition failure via `bootstrapExecutionSubsystem()`** → readiness `NOT_READY`, reason `single_instance_unavailable`, no safety subsystem exposed, guard/persistence not left ready.

---

## 9. Files created / modified

**Created:**
- `tests/execution/phase44C2AuthorizationBoundary.test.mjs`
- `tests/execution/phase44C5Ownership.test.mjs`
- `tests/execution/phase44C4JournalRetry.test.mjs`
- `tests/execution/phase44C3PathNormalization.test.mjs`
- `tests/execution/phase44FailureInjection.test.mjs`
- `docs/PHASE_4_4_IMPLEMENTATION.md` (this file)

**Modified:**
- `src/execution/executionSafety.mjs` — removed exported `OperatorControl`; authenticated-identity gate; ownership verifier install; `permitsSubmission`/`markDispatched` pass handle.
- `src/execution/authorization/authorizationPolicy.mjs` — removed trust-token registration; `setOperatorIdentityVerifier`; `setOwnershipVerifier`; ownership enforced in `permitsSubmission`/`markDispatched`.
- `src/execution/index.mjs` — removed `AuthorizationPolicy`/`OperatorControl` exports.
- `src/execution/journal/executionJournal.mjs` — bounded retry/backoff journal lock.
- `src/execution/lifecycle/singleInstance.mjs` — path normalization.
- `src/execution/lifecycle/serverStartup.mjs` — pathResolve for persistence.
- `server.js` — startup logging correction.
- `tests/execution/phase4Authorization.test.mjs`, `phase42OperatorControl.test.mjs`, `phase42StartupBarrier.test.mjs`, `phase42SubmissionOwnership.test.mjs` — updated to the Phase 4.4 trust model (operator approval disabled by default / verified identity; policy-level permits require a lock handle). No assertion weakened; the removed `isTrustedOperatorToken` test covered a now-deleted insecure API.

**Deleted:** none.

---

## 10. Test commands and results

| Command | Result |
|---|---|
| `node --test tests/execution/*.test.mjs` | **161 / 161 / 0** |
| `node --test tests/integration/derivMarketDataService.test.mjs tests/integration/phase3MarketDataMigration.test.mjs` | **34 / 34 / 0** |
| `node --test tests/integration/*.test.mjs` | **181 / 181 / 0** |
| Broad suite (8 dirs, excl. execution) | **1051 / 1047 / 4** (same 4 pre-existing: tradeSignalTickSample ×2, riseFallDashboard ×1, signalLog ×1) |

Additional: 2-process journal stress → 40/40 appends, clean journal.

---

## 11. Remaining limitations

- **C2 PARTIAL:** no genuine authenticated human operator-identity mechanism exists in MambaFX; operator approval remains **disabled**. A separately authorized authenticated operator-control design is required.
- Named-pipe locks are Windows `net` pipes (not a Win32 mutex); non-Windows fallback lock file fails closed on stale lock.
- Protected modules / production persistence remain out of scope (DISABLED by default).

---

## 12. Safety confirmations

No Deriv proposal/buy/sell; no contract purchased; no DEMO/REAL trade; no Playwright;
purchase gate closed; REAL disabled; no Kenderiv; SAT repo unchanged; prediction
untouched; protected modules untouched; no production DB/journal; no credentials/
browser profile changed; no commit/push/merge/branch switch.

---

## 13. Phase 4.5 verification requirements

Independently verify: C2 (no public OperatorControl/token path; approval disabled without authenticator; no frontend access), C5 (policy-level ownership), C4 (retry/backoff + 2-process stress), C3 (path normalization), C1 (logging after listen), failure-injection tests, regression baselines (exec 161/161, P23 34/34, int 181/181, broad 1051/1047 with same 4), and no purchase/Playwright/protected changes.
