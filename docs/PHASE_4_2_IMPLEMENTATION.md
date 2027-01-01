# Phase 4.2 — Native Execution Safety Integration and Hardening

Repository: `C:\Users\Administrator\mambafx`
Branch: `phase12-single-execution-authority` (unchanged)
Status: **Phase 4.2 implementation complete; awaiting Phase 4.3 verification.**

This phase wires the Phase 4 execution-safety foundation (authorization,
deduplication, submission lock, SQLite persistence, append-only journal,
recovery, UNCERTAIN, reconciliation) into the MambaFX startup/shutdown lifecycle
and hardens the specific gaps found in the Phase 4.1 audit (C1–C6). **No
trading, purchase, Playwright, or prediction change was made.** Startup remains
DISARMED; REAL stays rejected; production persistence stays DISABLED unless
explicitly enabled.

---

## 1. Executive summary

Implemented C1–C6:
- **C1 (startup recovery barrier):** new `src/execution/executionSafety.mjs`
  (single owner of the safety subsystem) + `src/execution/lifecycle/serverStartup.mjs`
  + `server.js` wiring; a fail-closed recovery barrier runs at startup and
  establishes execution readiness only when all critical checks pass.
- **C2 (trusted operator authorization):** the `AuthorizationPolicy` now
  requires a **registered, unforgeable trust token** for
  `authorizeOperatorApproval` (default-on fail-closed). Only the trusted
  `ExecutionSafety` layer registers/uses the token via an `OperatorControl`.
  The policy object is private (never exported to general modules/frontend).
- **C3 (single-instance):** `src/execution/lifecycle/singleInstance.mjs` — Windows
  **named pipe** (auto-released by the OS on crash; no stale lock, no PID reuse
  hazard) + non-Windows O_EXCL lock-file fallback.
- **C4 (cross-process journal lock):** `src/execution/journal/executionJournal.mjs`
  — the no-op lock is replaced by a real cross-process **named-pipe journal lock**
  (`JournalProcessLock`) with `appendAsync` / `readAllAsync` / `withProcessLock`;
  sequence-gap/duplicate detection added to `integrityStatus()`.
- **C5 (submission-lock ownership):** `src/execution/deduplication/submissionLock.mjs`
  — unforgeable ownership token + `verifyOwnership(handle)`; `permitsSubmission`
  and `markDispatched` in `ExecutionSafety` require valid lock ownership.
- **C6 (tests):** 32 new Phase 4.2 tests; existing tests preserved (one
  operator-approval test **strengthened** to assert the new trust gap refusal).

---

## 2. Phase 4.1 findings addressed

| Finding | Status | Evidence |
|---|---|---|
| C1 Startup recovery not wired | Implemented | `executionSafety.mjs`, `lifecycle/serverStartup.mjs`, `server.js` |
| C2 Operator approval unrestricted | Implemented | `authorizationPolicy.mjs` trusted-token; `ExecutionSafety.authorizeOperatorApproval` |
| C3 No single-instance | Implemented | `lifecycle/singleInstance.mjs` (named pipe / lock file) |
| C4 No cross-process journal lock | Implemented | `journal/executionJournal.mjs` `JournalProcessLock` |
| C5 Submission-lock ownership advisory | Implemented | `deduplication/submissionLock.mjs` `verifyOwnership`; enforced in `ExecutionSafety` |
| C6 Inconsistent test scope docs | Addressed | §14 below (exact commands + scope) |

---

## 3. Files created

- `src/execution/executionSafety.mjs` — the single execution-safety owner (policy, dedup, repository, journal, lock, readiness, trusted operator control).
- `src/execution/lifecycle/singleInstance.mjs` — single-instance guard (Windows named pipe / lock-file fallback).
- `src/execution/lifecycle/executionStartup.mjs` — `startExecutionSubsystem` helper (used by tests/ref).
- `src/execution/lifecycle/serverStartup.mjs` — `bootstrapExecutionSubsystem` / `getExecutionReadiness` / `shutdownExecutionSubsystem`.
- `tests/execution/phase42StartupBarrier.test.mjs` (7 tests)
- `tests/execution/phase42OperatorControl.test.mjs` (8 tests)
- `tests/execution/phase42Concurrency.test.mjs` (13 tests)
- `tests/execution/phase42SubmissionOwnership.test.mjs` (4 tests)
- `docs/PHASE_4_2_IMPLEMENTATION.md` (this file)

## 4. Files modified

- `server.js` — readiness route (`GET /api/execution/readiness`), bootstrap of the execution subsystem before `listen`, shutdown hooks release the guard.
- `src/execution/authorization/authorizationPolicy.mjs` — trusted operator-control token requirement for `authorizeOperatorApproval` (default-on), `registerTrustedOperatorToken`.
- `src/execution/journal/executionJournal.mjs` — cross-process `JournalProcessLock`, `appendAsync`/`readAllAsync`/`withProcessLock`, sequence-gap/duplicate integrity detection.
- `src/execution/deduplication/submissionLock.mjs` — ownership token + `verifyOwnership(handle)`.
- `tests/execution/phase4Authorization.test.mjs` — the two operator-approval tests were **strengthened** (untrusted direct call must be refused; trusted token succeeds; forged token refused). No assertion was weakened.

No protected module (`src/trading/dashboardAuto.js`, `mtf/src/charts/socket.js`,
`src/bazu/engine.js`, `rise-fall-dashboard.html`) was touched. No prediction code
was touched. The original SAT repository was not touched.

---

## 5. Startup sequence (C1)

`server.js` (CJS) spawns the handler, then dynamically imports
`src/execution/lifecycle/serverStartup.mjs` and calls
`bootstrapExecutionSubsystem({ persistence })` before `__mfxServer.listen(...)`:

1. **Single-instance guard** (only when persistence is configured) is acquired first.
2. **ExecutionSafety** is constructed (one `AuthorizationPolicy`, one
   `ExecutionDeduplicator`, one `ExecutionRepository`, one `ExecutionJournal`,
   one `SubmissionLock`).
3. The **AuthorizationPolicy** `load()` runs → ALWAYS `DISARMED`.
4. Journal **integrity is checked** under the cross-process journal lock.
5. **`recoverOnStartup()`** runs under the same lock.
6. Recovery findings are evaluated.
7. **Readiness** is set `READY` only if every critical check passes; otherwise `NOT_READY` with a reason.
8. Authorization remains DISARMED (never auto-armed).

### Recovery barrier design
`ExecutionSafety.initializeAndRecover()` fails closed (`ready=false`) for:
`journal_corrupt`, a journal **sequence gap/duplicate** (now detected in
`integrityStatus`), `journal_store_inconsistent` (journal/store state mismatch),
`unresolved_uncertain` (any UNCERTAIN attempt), `persistence_init_failed`
(DB/journal open failure), `journal_lock_or_integrity_error`, and any thrown
exception. In every failure case `ready=false`, the reason is set, and
authorization/instruction acceptance is blocked. A failure only blocks the
execution subsystem; it does **not** disable market-data/prediction (the server
keeps serving).

### Startup state answers
- Execution DB opened at startup? Only when persistence is **explicitly enabled** (`MAMBAFX_EXECUTION_PERSISTENCE=1` + db/journal paths). Default: **DISABLED** (no DB created).
- Journal validated at startup? Yes, when persistence is enabled (under the journal lock).
- `recoverOnStartup()` called? **Yes**, via `ExecutionSafety.initializeAndRecover()`.
- Recovery completes before any execution intake? Yes — the server only exposes a read-only readiness route; no execution intake route exists yet.
- Journal corrupt / DB unavailable / mismatch / UNCERTAIN / exception? → `NOT_READY` fail-closed (§ above).
- MambaFX DISARMED after restart? Yes (`AuthorizationPolicy.load()` always DISARMED).
- Fail-closed readiness state? Yes (`EXECUTION_READINESS.NOT_READY` + reason; `GET /api/execution/readiness`).
- Market data/prediction continues while execution unavailable? Yes.

**Note:** production persistence is intentionally disabled by default
(`persistence_not_configured` → readiness `DISABLED`). Enabling it requires an
explicit, approved path decision (`MAMBAFX_EXECUTION_PERSISTENCE=1`,
`MAMBAFX_EXECUTION_DB`, `MAMBAFX_EXECUTION_JOURNAL`).

---

## 6. Operator authorization trust boundary (C2)

- `AuthorizationPolicy.authorizeOperatorApproval(instruction, capabilityFactory, now, accountMode, trustedToken)` now **requires** a `trustedToken` that was registered via `registerTrustedOperatorToken(token)` (a `WeakSet`). Default `requireTrustedControl = true` (fail closed). An untrusted/forged token → `null`.
- The policy object is created and held **privately** inside `ExecutionSafety` (`this._policy`); it is **never exported** to general modules and never sent to the frontend.
- `ExecutionSafety.authorizeOperatorApproval(instruction, operatorControl, ...)` requires an `OperatorControl` instance (unforgeable token in a private `WeakSet`) and passes that token to the policy. Any other caller (null, `{}`, object with `_presentToken`, string) is refused.
- The capability factory is **always** `this.deduplicator.authorizeAttempt(instructionId)` — an untrusted caller cannot inject an arbitrary factory.
- DEMO-only, expiry-bound, single-use, generation-bound, memory-only, restart DISARMED, disarm invalidates grants (unchanged from Phase 4).
- **Frontend cannot invoke authorization:** there is no HTTP route for approval; the frontend receives neither the policy object, the capability factory, nor any capability. (There is intentionally **no** user-facing approval endpoint in Phase 4.2.)

### Remaining requirement before a user-facing approval workflow
A **trusted operator-identity mechanism** (authenticated operator-control
route/control, e.g. an authenticated local server control with session
authorization) is still required before a user-facing approval button can be
enabled. Until then `OperatorControl` is created only by the trusted backend
layer; no browser code can mint a grant.

---

## 7. Deduplicator binding

The only capability factory used by `ExecutionSafety` (both
`authorizeOperatorApproval` and `authorizeAutonomous`) is
`(id) => this.deduplicator.authorizeAttempt(id)`. So a grant can never bypass
deduplication, idempotency or UNCERTAIN-state restrictions
(`phase42OperatorControl` tests: UNCERTAIN instructions cannot be authorized).

---

## 8. Single-instance mechanism (C3)

`src/execution/lifecycle/singleInstance.mjs` — `SingleInstanceGuard`:
- **Windows:** binds an exclusive **named pipe** `\\.\pipe\MambaFX-SingleInstance-<hash(key)>`. A second process fails `listen` with `EADDRINUSE` → `SingleInstanceError(code='already_running')` → fail closed. On release (or process death/crash) the OS frees the name — **no stale lock, no PID reuse hazard**.
- **Non-Windows / tests:** O_EXCL lock file (`openSync(path,'wx')`), removed on release; never auto-removed based on a PID.
- Scope key is the **execution persistence path** (`exec:<dbPath>`) when persistence is enabled; when persistence is **DISABLED** (default) there is no shared store, so the guard is not applied (keeps the app/tests independent).
- `server.js` exits with a clear diagnostic if the guard says `already_running`.

Limitations: the named-pipe mechanism is Windows-native and implemented via
`net.createServer().listen('\\\\.\\pipe\\...')` (not a Win32 `CreateMutex`); it
is per-user/session as Windows named pipes are. Documented in §15.

---

## 9. Cross-process journal-lock mechanism (C4)

`JournalProcessLock` inside `src/execution/journal/executionJournal.mjs`:
- **Windows:** binds an exclusive **named pipe** `\\.\pipe\MambaFX-JournalLock-<hash(dir)>` for the duration of one journal operation; released afterwards; auto-released by the OS on process death (crash-safe, no stale lock file).
- **Non-Windows / tests:** O_EXCL lock file per journal directory.
- `appendAsync(...)` / `readAllAsync(...)` / `withProcessLock(fn)` hold the lock for the whole operation; concurrent in-process callers are queued (async mutex), and another process is excluded by the pipe.
- Append-only semantics, gap-free sequence, fsync, strict `readAll`, corruption detection, recovery semantics are preserved.
- `integrityStatus()` now also reports `journal_sequence_gap` / `duplicate_journal_sequence`.
- SQLite WAL/`BEGIN IMMEDIATE`/`busy_timeout` untouched (and not treated as a substitute for journal locking).

Stale-lock handling: named pipe ownership is released by the OS atomically with
process death; we never remove a lock based on a PID. On the lock-file fallback
(non-Windows), a stale lock file **fails closed** (documented limitation).

---

## 10. Submission-lock ownership enforcement (C5)

`SubmissionLock.acquire()` returns a handle (ownership token). `verifyOwnership(handle)`
is true **only** for the exact live owner; false after release, for stale handles
from a prior acquisition, and for forged objects. `ExecutionSafety.permitsSubmission(grant, lockHandle, now)`
and `markDispatched(grant, lockHandle)` require `submissionLock.verifyOwnership(lockHandle) === true`.
FIFO order, safe release in `finally`, acquire timeout, double-release no-op
are preserved.

---

## 11. Failure and fail-closed behavior

- Single-instance unavailable → readiness `NOT_READY`, server exits with diagnostic.
- Journal corrupt / invalid sequence / mismatch / UNCERTAIN / DB init failure / exception → `NOT_READY` (fail closed; execution blocked, market-data continues).
- Untrusted operator control / forged token → `null` grant (refusal).
- No lock ownership → `permitsSubmission`/`markDispatched` return false.
- Untrusted capability factory cannot be injected (always the deduplicator).
- Journal lock held by another process → operation fails/queues (never interleaves).

---

## 12. Persistence-path behavior

Production persistence stays **DISABLED** unless the operator sets
`MAMBAFX_EXECUTION_PERSISTENCE=1` together with `MAMBAFX_EXECUTION_DB` and
`MAMBAFX_EXECUTION_JOURNAL`. No production DB/journal was created or initialized
in Phase 4.2; all tests use isolated `mkdtempSync` temp dirs. The proposed
production path remains `%APPDATA%\MambaFX\execution\` (requires explicit
approval before init).

---

## 13. Test commands and results

| Command | Result |
|---|---|
| `node --test tests/execution/*.test.mjs` | **134 / 134 pass / 0 fail** (102 Phase 4 + 32 Phase 4.2) |
| `node --test tests/integration/derivMarketDataService.test.mjs tests/integration/phase3MarketDataMigration.test.mjs` | **34 / 34 / 0** |
| `node --test tests/integration/*.test.mjs` | **181 / 181 / 0** |
| Broad suite (below) | see §14 |

Phase 4.2 new tests: `phase42StartupBarrier` (7), `phase42OperatorControl` (8),
`phase42Concurrency` (13), `phase42SubmissionOwnership` (4).

---

## 14. Exact broad-suite command and scope (C6)

```
node --test tests/integration/*.test.mjs tests/ldpe/*.test.mjs tests/trading/*.test.mjs \
  tests/analysis/*.test.mjs tests/bazu/*.test.mjs tests/consec/*.test.mjs \
  tests/super-mathes/*.test.mjs tests/modules/*.test.mjs
```
Scope: 8 directories, **excluding `tests/execution`** (the Phase 4/4.2 tests are
reported separately). Before Phase 4.2 this yielded 1051/1047/4; the 4 known
failures (`tradeSignalTickSample` ×2, `riseFallDashboard` ×1, `signalLog` ×1)
are unchanged (pre-existing, also fail at HEAD). Phase 4.2 adds no new failures.

*(Historically the Phase 3 "870" figure was the same 7 non-integration
directories; the difference was scope, not new tests — see §14 of the Phase 4.1
audit.)*

---

## 15. Remaining limitations

- No authenticated operator-identity UI/route yet — operator approval is reachable only via the trusted backend `OperatorControl`; a user-facing approval workflow needs a separately authorized authenticated control.
- Named-pipe instance/journal locks are Windows-native `net` pipes (not a Win32 mutex); non-Windows falls back to an O_EXCL lock file that **fails closed** on a stale lock.
- Submission-lock ownership is enforced in `ExecutionSafety`; a future controller must go through `ExecutionSafety` (not call the policy directly).
- Production persistence path/backup/restore is a documented decision only (not activated).
- Protected modules (`dashboardAuto`, `mtf socket`, `bazu`, `rise-fall-dashboard`) remain out of scope (separate authorization).

---

## 16. No purchase/trading activity

Confirmed: no Deriv proposal/buy/sell sent; no contract purchased; no DEMO/REAL
trade executed; no Playwright automation; purchase gate closed; REAL rejected;
no Kenderiv; no SAT repo changes; no prediction changes; no protected-module
changes; no production DB/journal changed; no credential/browser-profile
changes; no commit/branch change.

---

## 17. Phase 4.3 verification requirements

Phase 4.3 should independently verify:
1. Startup barrier: `server.js` bootstraps the subsystem before `listen`; recovery failure → `NOT_READY` (fail closed); startup disabled by default without persistence config.
2. Operator trust: direct `authorizeOperatorApproval` without a registered token returns `null`; only `ExecutionSafety` + `OperatorControl` mint grants; policy object not exported to frontend.
3. Single-instance: two processes on the same execution persistence → second fails closed; guard released on shutdown.
4. Journal cross-process lock: two processes cannot append conflicting sequence numbers; recovery and append do not race; corruption is detected.
5. Submission-lock ownership: `permitsSubmission`/`markDispatched` require valid ownership.
6. Regression: execution 134/134, integration 181/181, Phase 2/3 34/34, broad 1051/1047 with the same 4 pre-existing failures.
7. Safety: no purchase, no Playwright, protected modules untouched.
