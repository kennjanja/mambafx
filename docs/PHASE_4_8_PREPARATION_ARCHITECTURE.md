# Phase 4.8 - Preparation-Only Foundation (Category 1)

> **PREPARATION READY != EXECUTION AUTHORIZED**
> **PREPARATION READY != PURCHASE PERMISSION**
> **PHASE 4.8 DOES NOT ENABLE TRADING**

Phase 4.8 implements **Category 1 (preparation-only)** functionality as native
Node.js modules inside MambaFX. It introduces **no** purchase capability, **no**
Playwright/Chromium, **no** Deriv interaction, and **no** changes to the
privileged execution subsystem (`src/execution/`).

---

## 1. Architecture

```text
src/preparation/
  contracts/
    contractRegistry.mjs        - canonical families/types/limits/allow-lists (pure data)
    contractNormalizer.mjs      - aliases -> canonical, family/direction validation
  models/
    instructionSchema.mjs       - instruction validation + normalization (+ fingerprint)
    preparationRecord.mjs       - preparation states + transition rules + invariants
  fingerprint/
    configurationFingerprint.mjs- deterministic SHA-256 config binding
  readiness/
    readinessVerifier.mjs       - readiness interface + MOCK implementation
  persistence/
    preparationRepository.mjs   - node:sqlite persistence (own DB file)
  scheduler/
    preparationScheduler.mjs    - single serialized FIFO preparation queue
  manager/
    preparationManager.mjs      - orchestration (no purchase/authority)
  api/
    preparationRoutes.mjs       - standalone preparation-only request handler (NOT wired)
  index.mjs                     - barrel (exports no authority)
```

### Absolute import boundary (verified by tests)

No module under `src/preparation/` imports or references:

- `src/execution/executionSafety.mjs`, `authorizationPolicy.mjs`, or any
  grant/capability/lock/controller;
- Playwright / Chromium / Puppeteer;
- any purchase adapter or legacy purchase pathway;
- any WebSocket `buy`/`proposal` send.

The preparation subsystem receives no ExecutionSafety instance, no grant, no
single-use capability, no submission lock, no execution-controller reference,
and no browser purchase handle.

---

## 2. Contract normalization

Canonical vocabulary:

| Family | Canonical types |
|---|---|
| `DIGITS` | `DIGIT_MATCH`, `DIGIT_DIFFERS`, `DIGIT_OVER`, `DIGIT_UNDER`, `DIGIT_EVEN`, `DIGIT_ODD` |
| `UP_DOWN` | `RISE_FALL` |
| `HIGH_LOW` | `HIGH_LOW_TICKS` |

Aliases (explicit, documented):

| Input | Canonical | Notes |
|---|---|---|
| `DIGITMATCH` | `DIGIT_MATCH` | legacy producer spelling |
| `DIGITDIFFER`, `DIGIT_DIFFER` | `DIGIT_DIFFERS` | `DIGIT_DIFFER` is a documented legacy alias |
| `DIGITOVER` | `DIGIT_OVER` | legacy producer spelling |
| `DIGITUNDER` | `DIGIT_UNDER` | legacy producer spelling |
| `CALL` | `RISE_FALL` + direction `RISE` | |
| `PUT` | `RISE_FALL` + direction `FALL` | |
| `HIGH` | `HIGH_LOW_TICKS` + direction `HIGH` | preserves `selected_tick` |
| `LOW` | `HIGH_LOW_TICKS` + direction `LOW` | preserves `selected_tick` |

Unknown or ambiguous values are **rejected**; a declared `contract_family` that
disagrees with the type's family is rejected (`family_type_mismatch`). Producers
are **not** modified in Phase 4.8.

---

## 3. Instruction validation

Required: `instruction_id`, `strategy_id`, `symbol`, `contract_type`, `duration`,
`duration_unit`, `stake`, `currency`, `account_mode`, `created_at`.
Optional/conditional: `direction` (required for RISE_FALL/HIGH_LOW_TICKS),
`barrier` (required for DIGIT_MATCH/DIFFERS/OVER/UNDER, forbidden otherwise,
0-9), `selected_tick` (required for HIGH_LOW_TICKS, 1-5), `expires_at`,
`idempotency_key`.

- Unknown fields are rejected (no silent reinterpretation).
- Symbol must match `SYMBOL_RE` (Volatility indices).
- `stake` > 0, finite, within `LIMITS`; `duration` integer within `LIMITS`.
- `currency` must be in `SUPPORTED_CURRENCIES` (`USD`).
- `account_mode` must be `DEMO` or `REAL` (REAL is representable so it can be
  recorded and refused; it never yields READY).
- Invalid timestamps rejected; expired instructions rejected.
- The original instruction is preserved under `.original` for audit.

---

## 4. Fingerprint rules

`computeConfigurationFingerprint` produces a SHA-256 hex digest over the
material fields (`MATERIAL_FIELDS`): `strategy_id`, `symbol`,
`contract_family`, `contract_type`, `direction`, `barrier`, `selected_tick`,
`duration`, `duration_unit`, `stake`, `currency`, `account_mode`.

Canonical serialization:
1. Only material fields participate.
2. Keys emitted sorted (property order irrelevant).
3. `undefined` omitted; `null` emitted as `null`.
4. Numbers normalised (`-0` -> `0`, integers canonical, 12-decimal rounding).
5. Case-insensitive fields upper-cased; `strategy_id` case-sensitive.
6. Transient values (timestamps, ids, generation) excluded.

The fingerprint is an **integrity/binding identifier, not an authorization token**.

---

## 5. Preparation lifecycle

States (closed set, no execution states):
`RECEIVED -> VALIDATING -> QUEUED -> PREPARING -> READY | NOT_READY | FAILED`,
plus `EXPIRED`, `CANCELLED`, `STALE`. `READY` may move to `STALE`/`EXPIRED`/
`CANCELLED`/`NOT_READY`; `STALE` may be re-queued. `NOT_READY`, `EXPIRED`,
`CANCELLED`, `FAILED` are terminal.

Explicit distinctions: record exists / instruction validated / preparation
queued / preparation completed / readiness verified / readiness currently valid.

`READY` means only that a verifier confirmed the requested preparation
conditions. It does not mean armed, authorized, or eligible for purchase.

---

## 6. Persistence

`PreparationRepository` opens its **own** `node:sqlite` database file (WAL,
`synchronous=FULL`, `busy_timeout`) with an additive `preparations` table. It
never opens or alters the execution database or journal.

Supports: create/retrieve by `preparation_id`, latest by `instruction_id`,
idempotency lookup, history (`listRecent`, `listByStrategy`), generation
tracking (`createNextGeneration`), status updates, cancellation, expiry.

**Restart invalidation:** `invalidateReadyOnRestart()` transitions any persisted
`READY` record to `STALE`. A persisted READY record is never treated as current
readiness and never authorizes execution.

---

## 7. Scheduler

`PreparationScheduler`: one preparation operation at a time, deterministic FIFO
ordering, observable status (`getStatus()`), expiry check before processing,
cancellation of pending jobs, failure isolation. It runs an injected `runJob`
handler (mock in Phase 4.8) and has **no** purchase method or browser adapter.

---

## 8. Manager

`PreparationManager`: validate -> normalize -> fingerprint -> create/find
record -> assign generation -> enqueue -> (mock) readiness -> update status.
Idempotent for identical configuration; increments generation for changed
configuration under the same `instruction_id`. Structured failure results.
No purchase capability, no ExecutionSafety call, no grant, no Playwright.

---

## 9. API (not wired into server.js)

`createPreparationRouter(manager)` is a pure request handler exposing
preparation endpoints only: submit request, get status, history, cancel,
scheduler status. It contains **no** execution or purchase endpoint.

**Integration blocker (reported, not bypassed):** the existing local server
exposes routes without application authentication (CORS `*`). Wiring this API
into `server.js` would cross the security boundary, so the router is delivered
standalone and unwired pending an authenticated application surface.

---

## 10. Mock-only readiness

`MOCK_READINESS_ONLY - NOT VERIFIED AGAINST DTRADER`

The readiness verifier compares an "observed" snapshot against the normalized
instruction across 13 checks (symbol, family, type, direction, barrier,
selected_tick, duration, stake, currency, account_mode, expiry, generation,
fingerprint). A mocked READY result does **not** prove DTrader is configured.

---

## 11. Explicitly deferred (Category 2 / Category 3)

- Playwright dependency / Chromium lifecycle.
- DTrader form preparation and real DOM research.
- Browser DEMO verification.
- Execution intake / controller / purchase adapter / click.
- Operator-session / arming subsystem.
- Legacy purchase-pathway migration and Worker `/ws/otp` scope change.
- Dashboard integration and controlled DEMO validation.
---

## 12. Phase 4.8.1 - Lifecycle integration and contract audit

### Application startup integration
`server.js` now initializes the preparation subsystem **before** `listen()`
accepts requests:

1. resolve `MAMBAFX_PREPARATION_DB` (default `<MAMBAFX_DATA_DIR or .local>/preparation.sqlite`);
2. `initializePreparationSubsystem({ dbPath })` opens the preparation DB once,
   applies WAL + `synchronous=FULL` + `busy_timeout`, applies the additive schema,
   and runs **restart invalidation** (persisted `READY` -> `STALE`);
3. the manager is only exposed after invalidation completes;
4. a `[preparation] initialized: <bool> (restart_invalidated=<n>)` line is
   logged inside the `listen()` callback.

**Fail-closed:** if initialization fails, `global.__mfxPreparation` is `null`
and preparation requests are refused; there is **no** silent in-memory fallback.
The execution subsystem and its database/journal are untouched.

### Shutdown
`SIGINT`/`SIGTERM` call the async shutdown: the preparation manager stops
accepting work (`preparation_manager_closed`), the scheduler cancels all
**PENDING** jobs deterministically (`scheduler_shutdown`), an already-RUNNING
preparation job is allowed to finish (it never purchases), and the preparation
database is closed. Close is idempotent. No background process is introduced.

### Contract direction / selected tick
- Bare `RISE_FALL` and bare `HIGH_LOW_TICKS` are **rejected** without an
  explicit direction (`direction_required`); no inferred trading direction.
- `CALL`/`RISE` -> `RISE_FALL` + `RISE`; `PUT`/`FALL` -> `RISE_FALL` + `FALL`;
  `HIGH` -> `HIGH_LOW_TICKS` + `HIGH`; `LOW` -> `HIGH_LOW_TICKS` + `LOW`.
- `selected_tick` is required and validated (integer 1-5) for `HIGH_LOW_TICKS`,
  rejected for other families, preserved through normalization and included in
  the fingerprint.
- Digit barriers validated 0-9; required for MATCH/DIFFERS/OVER/UNDER; forbidden
  for EVEN/ODD and non-digit families.

### Fingerprint
Material fields include direction and selected_tick; property-order
independent, numeric-normalized, null vs undefined distinct, transient values
excluded; stable across persistence round-trip. Integrity/binding only.

### Idempotency and generation
Identical duplicate -> `duplicate_identical` (same record); conflicting
configuration under the same `instruction_id` -> new generation; different
`strategy_id` does not share a preparation; concurrent identical submissions
resolve to one record.

### Scheduler shutdown
`shutdown(reason)` sets `_shuttingDown`, cancels all pending jobs, refuses new
enqueues (`PreparationSchedulerShutdownError`), allows the running job to finish;
`waitForRunning()` waits for it. `getStatus()` reports `shutting_down`.

### API authentication status
The preparation router remains **unwired** from `server.js`: the existing local
server has no application authentication (CORS `*`). Wiring it would cross the
security boundary. A real authenticated application surface is a separate
blocker; the router exposes preparation endpoints only and no execution/purchase
endpoint.

### Remaining limitations
- Readiness remains **MOCK_READINESS_ONLY - NOT VERIFIED AGAINST DTRADER**.
- The preparation router is not exposed over HTTP pending authentication.
- No Playwright/Chromium, no Deriv interaction, no purchase capability.
