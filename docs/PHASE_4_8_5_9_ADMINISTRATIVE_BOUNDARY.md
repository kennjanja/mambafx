# Phase 4.8.5.9 — Administrative Mutation Boundary Hardening

**Status:** implemented, tested, awaiting independent read-only audit.
**Scope:** preparation subsystem only (`src/preparation/**`, `tests/preparation/**`, this doc).
**Basis:** the two LOW findings accepted in the Phase 4.8.5.8 independent audit of Phase 4.8.5.7.

---

## 1. LOW-1 — administrative READY publication closed

### Allow-list

Patch 4.8.5.9 adds an explicit, exported administrative transition allow-list in
`src/preparation/persistence/preparationRepository.mjs`:

```js
ADMINISTRATIVE_TRANSITIONS = { READY: ['STALE'] }
ADMIN_FORBIDDEN_TARGETS = ['READY','NOT_READY','FAILED','RECEIVED','VALIDATING','QUEUED','PREPARING']
```

- `adminUpdateStatus(id, to, opts)` now:
  - refuses any `readiness_evidence` option with a typed
    `PreparationRecordError('administrative_evidence_forbidden')`;
  - refuses every target outside `ADMINISTRATIVE_TRANSITIONS` for the current status
    (including READY / NOT_READY / FAILED) with
    `PreparationRecordError('administrative_transition_forbidden')` **before** any write;
  - preserves an identical-target idempotent no-op;
  - never touches `fencing_token`, lease owner or lease expiry, and never writes
    `readiness_evidence_json`.
- `adminExpireRecord` and `adminCancelNonTerminal` also refuse any
  `readiness_evidence` option (`administrative_evidence_forbidden`).
- The legacy aliases remain documented administrative aliases and forward to the
  admin methods, so `updateStatus(.., 'READY')`, `expireRecord`, `cancelActiveOrReady`
  likewise cannot publish READY or write evidence.

### READY publication remains owner-only

READY is produced only by the owner-fenced `updateStatusFenced(id, 'READY', { fencing_token,
readiness_evidence })` path (after a real verifier run). `expireIfOwned`, `renewLease`,
`releaseLease`, `resetPreparingToQueued` remain token-fenced and unchanged.

### Preserved legitimate behaviour

- READY → STALE via `markStale` / administrative invalidation.
- Restart invalidation (`invalidateReadyOnRestart`, direct SQL `WHERE status='READY'`).
- Non-terminal administrative cancellation (`cancelPreparation` → `adminCancelNonTerminal`).
- Administrative expiry of non-terminal records (`adminExpireRecord`).
- Terminal states remain terminal under every administrative method and alias.
- Administrative methods never take ownership (lease is cleared to NULL on terminal
  cancel/expiry, never transferred).

### Evidence integrity

Administrative methods cannot write readiness evidence, change the configuration
fingerprint, the normalized instruction (symbol/stake/contract/account_mode) or the fencing
token. Owner-fenced evidence publication (verifier-produced) still persists unchanged.

## 2. LOW-2 — strengthened source-level mutation guard

The shared scanner is `tests/preparation/_mutationScanner.mjs` (tokenizer, no dependencies):

- strips comments (line and block) and recognises string / template literals so text inside
  them is never treated as an identifier;
- detects any identifier use of the prohibited aliases
  `updateStatus`, `expireRecord`, `cancelActiveOrReady` (covers direct property calls,
  destructuring, aliasing, `.bind`, imports, re-exports), and bracket-notation access
  (`repo['updateStatus'](...)`, `repo["expireRecord"](...)`, template-literal bracket);
- scans identifier usage inside template `${...}` expressions;
- never flags approved explicit admin calls (`adminUpdateStatus`, `adminExpireRecord`,
  `adminCancelNonTerminal`, `updateStatusFenced`, `expireIfOwned`).

Used by both `phase4857ExpiryAndFencing.test.mjs` (replacing the earlier regex scan) and the
new `phase4859AdministrativeBoundary.test.mjs`, which includes positive/negative fixtures for
direct, destructured, aliased, bound, bracket, string-literal bracket, import/re-export,
comments, strings, template expressions and approved admin calls.

## 3. Public interface

`src/preparation/index.mjs` still exports `PreparationRepository` (required by lifecycle/tests).
A documentation note now states its `admin*` methods are trusted internal primitives, not an
authenticated operator interface; no remote operator surface exists; and they cannot publish
READY. A test asserts the barrel-exported class refuses administrative READY publication.

## 4. Tests

New: `tests/preparation/phase4859AdministrativeBoundary.test.mjs` (22 tests, temporary SQLite
databases). Existing preparation tests were minimally updated to reflect the narrowed
administrative path (generic ALLOWED_TRANSITIONS table exercised via the owner-fenced path).

| Command | Result |
|---|---|
| `node --test tests/preparation/*.test.mjs` | 238 pass / 0 fail |
| `node --test tests/auth/*.test.mjs` | 81 / 0 |
| `node --test tests/execution/*.test.mjs` | 192 / 0 |
| `node --test tests/integration/*.test.mjs` | 181 / 0 |
| `node --test tests/*/*.test.mjs` | broad — see final report |

Known unrelated baseline failures unchanged (two missing `reports/trade-signal-ticks-r100.json`
fixtures, `reports/samples/manifest.json` SHA-256 mismatch, `riseFallDashboard` `classList.remove()`
mock, intermittent Windows `tests/ldpe/evaluation-collector.test.mjs` temp-dir cleanup).

## 5. Boundaries

No change to `src/execution/**`, `src/market_data/**`, auth/ACL, `server.js`, strategy, market
data, browser/execution modules, Deriv integration, router wiring. READY = configuration
verified only; startup DISARMED; UNCERTAIN not auto-retried; no grants/arming/purchase.
