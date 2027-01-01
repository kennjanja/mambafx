# Phase 4.9 - Application Integration (Preparation API, Recovery, Adapter, Mock Guard, Persistence, Shutdown)

**Status:** implemented, tested, awaiting independent review.
**Scope:** `server.js` wiring, `src/preparation/api/preparationRoutes.mjs`,
`src/preparation/readiness/productionReadinessGuard.mjs`, `src/preparation/lifecycle/preparationLifecycle.mjs`,
`src/integration/preparationInstructionAdapter.mjs`, `tests/integration/phase49*.test.mjs`.
**Boundaries preserved:** no execution/purchase pathway enabled; startup remains DISARMED;
no grants minted or armed; READY remains configuration_verified_only_not_execution_authorized;
UNCERTAIN never auto-retried; no Deriv purchase, Playwright or DTrader browser execution.

## 1. Workstreams

### A - Authenticated Preparation API
`server.js` mounts the existing `createPreparationRouter(manager)` under `/api/preparation`:
health, requests (create), requests/:id, history, scheduler, cancel. Reached only after the
authentication gate (session cookie -> 401, CSRF on POST -> 403) and fail-closed Host/Origin
validation. `publicSanitize` strips fencing_token, lease_owner_id, lease_acquired_at,
lease_expires_at, owner_id, job, ctx, abortSignal from responses. Oversized bodies (>16KB),
malformed JSON and invalid instructions get controlled 4xx. No execution/purchase endpoint.

### B - Startup orphan recovery
Startup initializes the preparation subsystem with `recoverOrphans: true` and awaits recovery
before listen(). Recovery only claims active rows whose lease is missing/expired (a valid live
lease is never stolen), issues a new fencing token (a stale owner can never publish READY), never
authorizes/activates execution, and fails closed via the startup cleanup path.

### C - Strategy-to-Preparation instruction adapter
`preparationInstructionAdapter.mjs`: single normalization boundary from strategy predictions to a
preparation instruction (configuration only), validated through the existing schema and contract
normalizer. Digit families, RISE_FALL (CALL->RISE, PUT->FALL), HIGH_LOW_TICKS (requires
selected_tick, never invented), legacy aliases; contradictory contract/direction and digit
contracts with a direction rejected; missing/malformed/past expiry rejected; deterministic
instruction ID (no random/time values); `submitStrategyPrediction` delegates to
`manager.requestPreparation` and never authorizes.

**Integration status (explicit):** the adapter is implemented and tested **in isolation**. It is
**NOT connected to a production strategy producer** — no scheduler, server route or strategy
calls `adaptStrategyPrediction`/`submitStrategyPrediction`. Only its own test file imports it.

### D - Production mock-readiness protection
`resolveProductionReadinessVerifier({ readinessVerifier, mockInjection, mode })`:
- production (default in server.js): mock verifier REFUSED (readiness_verifier_mock_forbidden);
  missing verifier reported UNAVAILABLE (readiness_verifier_unavailable) and never reports ready;
  mock evidence cannot publish READY.
- test: a mock verifier is accepted only via an explicit one-shot
  `createTestMockVerifierInjection()` capability passed as `mockInjection`; no environment variable
  can turn production into a mock-accepting runtime.

**Production readiness verifier status (explicit):** no real DTrader readiness verifier exists in
this milestone. Production therefore reports the verifier **UNAVAILABLE**
(`readiness_verifier_unavailable`); every production preparation ends `NOT_READY`.
**Preparation cannot reach READY through mock evidence** — mock evidence is refused in
production (`readiness_verifier_mock_forbidden` / `mock_evidence_in_production_mode`).

### E - Execution persistence initialization WITHOUT activation
Canonical execution persistence is initialized under `paths.dataDir` without any account-mode
checker. Persistence is not activation: infrastructure may report READY while execution stays
DISARMED; `safety.arm()` returns false; no grant can be minted; REAL is refused;
`shutdownExecutionSubsystem()` releases resources and resets live state.

### F - Graceful application shutdown
Idempotent async `__mfxShutdown()` with a bounded deadline (`__MFX_SHUTDOWN_TIMEOUT_MS = 30000`),
single in-flight promise, no premature `process.exit(0)`. Triggered by SIGINT/SIGTERM; repeated
signals do not start multiple sequences. Once shutdown starts, requests still reaching the
listener are rejected with 503 `shutting_down`. Stages: HTTP server close awaited; preparation
subsystem cancels queued work (`process_shutdown`) and closes; execution subsystem shutdown;
auth resources released; lock released by owner. Does not retry UNCERTAIN and preserves the
journal (no uncertain->success conversion). Exposed as `global.__mfxShutdown`.

## 2. Files
| Path | Change |
| --- | --- |
| `server.js` | Phase 4.9 wiring (A, B, D, E, F); auth gate/host-origin hardening retained |
| `src/preparation/api/preparationRoutes.mjs` | 4.9 path aliases; `publicSanitize` response boundary |
| `src/preparation/readiness/productionReadinessGuard.mjs` | new - production mock-readiness protection |
| `src/integration/preparationInstructionAdapter.mjs` | new - strategy->instruction adapter |
| `src/preparation/lifecycle/preparationLifecycle.mjs` | `recoverOrphans:true` startup recovery support |
| `tests/integration/phase49PreparationApi.test.mjs` | A1-A9 |
| `tests/integration/phase49PreparationRecovery.test.mjs` | B1-B6 |
| `tests/integration/phase49StrategyAdapter.test.mjs` | C1-C13 |
| `tests/integration/phase49MockVerifierSafety.test.mjs` | D1-D7 |
| `tests/integration/phase49ExecutionPersistence.test.mjs` | E1-E4 |
| `tests/integration/phase49Shutdown.test.mjs` | F1-F7 |

## 3. Test results (repo root C:\Users\Administrator\mambafx)
| Command | Result |
| --- | --- |
| `node --test tests/integration/phase49*.test.mjs` | 46 pass / 0 fail |
| `node --test tests/preparation/*.test.mjs` | 238 pass / 0 fail |
| `node --test tests/auth/*.test.mjs` | 81 pass / 0 fail |
| `node --test tests/execution/*.test.mjs` | 192 pass / 0 fail |

Known unrelated baseline failures (unchanged): two missing reports/trade-signal-ticks-r100.json
fixtures, reports/samples/manifest.json SHA-256 mismatch, riseFallDashboard classList.remove()
mock, intermittent Windows tests/ldpe/evaluation-collector.test.mjs temp-dir cleanup.

## 4. Remaining limitations / not implemented
- No real DTrader readiness verifier exists yet (Phase 4.10); production reports the verifier
  UNAVAILABLE and no preparation can reach READY in production.
- Startup telemetry/observability beyond existing logs is out of scope.
- No change to strategy algorithms, market data, execution authority or Deriv integration.

## Phase 4.9.1 - Targeted corrections (audit follow-up)

Scoped correction of the three MEDIUM findings from the Phase 4.9 independent audit. No execution
authority, arming, grant, purchase authorization, Playwright, BrowserOwner or DTrader verifier was
introduced. Phase 4.10 remains outstanding and unauthorized.

- **M-1 (shutdown cancellation stage).** Removed the `preparation_cancel_queued` stage that called
  non-existent `cancelQueued` / `cancelQueuedPreparations`. Shutdown now relies on the verified
  `preparation.close('process_shutdown')` + scheduler `shutdown()` (which cancels pending jobs and
  awaits the running job) and marks the subsystem shutting down so no new work can begin.
- **M-2 (unhandled rejection).** Replaced the empty `process.on('unhandledRejection', () => {})`
  with a redacted logger that prints only a short code/name (never the message/stack or request
  content). Rejections are no longer silently suppressed.
- **M-3 (benign claim_lost).** Startup recovery no longer treats the benign race-loss outcome
  `claim_lost` as fatal. Only genuine `recovery_error` results fail startup closed. Fencing-token
  and live-lease guarantees are unchanged: only the single claimer issues a new token and a stale
  owner can never publish READY.
- **L-1.** Production `/api/preparation/health` and `/scheduler` no longer present the development
  mock banner; in production mode the banner is `PRODUCTION_READINESS - DTRADER VERIFIER UNAVAILABLE`.
- **L-2.** Startup cleanup now closes execution persistence (`shutdownExecutionSubsystem`) if the
  execution bootstrap had already completed before a later startup stage failed.
- **L-3.** Shutdown `http_close` fallback timer is `clearTimeout`-ed when close resolves and `unref`-ed.
- **L-4.** Shutdown order now closes the HTTP listener first (`http_close`) before DB resources
  (`preparation_close`, `execution_shutdown`, `auth_close`) so no new request can reach closing
  databases; new requests are still rejected by the `__mfxShuttingDown` gate.

Also documented explicitly above: the strategy adapter is isolated and not wired to a production
producer; production reports the readiness verifier UNAVAILABLE; mock evidence cannot publish READY.
## Phase 4.9.2 - Post-correction verification (no code changes)
Re-ran the Phase 4.9 test surface after the 4.9.1 corrections. No source, test or boundary change was
made in this pass; `server.js` and `src/preparation/**` are unchanged from 4.9.1.
| Command (repo root C:\Users\Administrator\mambafx) | Result |
| --- | --- |
| `node --test tests/preparation/*.test.mjs` | 238 pass / 0 fail |
| `node --test tests/integration/phase49*.test.mjs` | 46 pass / 0 fail (A1-A9, B1-B6, C1-C13, D1-D7, E1-E4, F1-F7) |
Note on running the server-spawning Phase 4.9 tests: `A*` and `F*` boot the real `server.js` on a
free loopback port. When a parent runner enforces a short stdout/stderr pipe limit (e.g. Node's
`--test` capture when piped through a shell wrapper) the child can block on pipe back-pressure and
the run appears to hang; redirecting output to a file or a console with sufficient buffer lets all
46 tests complete in ~35 s. This is a test-harness/pipe artefact, not a product defect.
Phase 4.10 (real DTrader readiness verifier) remains outstanding and unauthorized; production
still reports the readiness verifier UNAVAILABLE and no preparation can reach READY in production.

## Phase 4.9.4 - Post-correction re-verification (2026-12-19, no code changes)
Re-ran the full Phase 4.9 test surface on the current working tree after the 4.9.3 corrections. No source,
test or boundary change was made in this pass.

| Command (repo root C:\Users\Administrator\mambafx) | Result |
| --- | --- |
| `node --test tests/preparation/*.test.mjs tests/integration/phase49*.test.mjs` | 295 pass / 0 fail (249 preparation + 46 Phase 4.9 integration; 0 fail) |

Output archived at `.local/p49-rerun-1219.txt`. 
Phase 4.10 (real DTrader readiness verifier) remains outstanding and unauthorized; production still reports
the readiness verifier UNAVAILABLE and no preparation can reach READY in production.
