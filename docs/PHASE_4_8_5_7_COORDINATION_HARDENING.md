# Phase 4.8.5.7 — Preparation Expiry Consistency and Complete Fencing Hardening

**Status:** implemented, tested, awaiting independent review.
**Scope:** preparation subsystem only (`src/preparation/**`, `tests/preparation/**`, this doc).
**Basis:** the three defects identified by the independent Phase 4.8.5.6 audit
(F-A HIGH, F-B MEDIUM, F-C MEDIUM).

---

## 1. F-A — queued expiry now persists EXPIRED

**Defect (audit):** the scheduler `_drain()` pre-run expiry path resolved a queued job as
expired *without any database write*; the record stayed `QUEUED` with its owner/lease, and a
later submission joined the stale active record.

**Correction:**

- `PreparationScheduler` constructor accepts an optional `expireJob` callback.
  `_drain()` on an expired queued job now delegates to `expireJob(job, { now })` and marks the
  job `RUNNING` while the callback settles (so later jobs keep FIFO ordering after it).
- `PreparationManager` supplies `expireJob: (job) => this._expireQueuedJob(job)`, which
  persists `QUEUED → EXPIRED` through the **owner-fenced** `repository.expireIfOwned(id,
  { fencing_token })` using the job's fencing token.
- The scheduler never invents or mutates preparation state. The callback's outcome is reported
  faithfully:
  - `expired === true` → job `EXPIRED`, promise resolves with a structured expired marker;
  - `cancelled === true` → job `CANCELLED`;
  - ownership lost / already terminal / could not persist → resolves with an
    `ownership_lost` / non-expired marker (no false successful-transition claim);
  - callback throws → job `FAILED` (promise rejects); never reported as expired.
- A bare scheduler with no `expireJob` keeps the legacy in-memory expiry (documented; unused by
  the manager).

**Tests (`tests/preparation/phase4857ExpiryAndFencing.test.mjs`):** queued job expiring behind a
blocking job → persisted `EXPIRED`, verifier calls for the expired job = 0, controlled
`expired` disposition, lease cleared, no active record left; re-preparation creates generation 2
and preserves the expired generation; a stale queued job cannot expire a newer owner's record;
repeated expiry handling is idempotent; the scheduler continues with later valid jobs; a
cancel-vs-queued-expiry race keeps `CANCELLED`; an expiry-callback throw is not reported as a
successful expiry.

## 2. F-B — expiry takes precedence over verifier failure

**Defect (audit):** in `_executePreparationJob()` the verifier-error branch ran before the
post-verification expiry check, so an instruction whose deadline passed and whose verifier
rejected before the cooperative expiry timer tick was persisted `FAILED` instead of `EXPIRED`.

**Correction:** after the verifier settles, the manager first re-reads the authoritative
persisted state and evaluates expiry **before** processing verifier success or failure:

1. persisted `CANCELLED` → remains CANCELLED (result discarded);
2. persisted expired or `expires_at <= now` → `expireIfOwned` (fenced); EXPIRED persisted, late
   verifier success *and* failure discarded;
3. ownership lost → no mutation of the newer owner's state (`ownership_lost`);
4. only when still valid, owned and `PREPARING`: verifier throw → `FAILED`, verifier success →
   `READY` / `NOT_READY`.

The ordering is identical on the success and failure paths. A legacy compatibility path in
`_expireOwnedOrLegacy()` allows a token-less unit-level job on a token-less record to expire via
the administrative method; it can never touch a record that carries an owner token.

**Tests:** expired deadline + immediate verifier reject → EXPIRED; expired + verifier resolves
ready → EXPIRED with no readiness evidence; expired + verifier hangs → cooperative expiry
resolves EXPIRED; reject before expiry → FAILED; cancel before reject → CANCELLED; ownership
transferred before verifier rejects → stale owner cannot change state (`ownership_lost`).

## 3. F-C — complete fencing contract

### Mutation inventory (pre-4.8.5.7 audit)

| Repository method | Caller | Classification | Token-fenced before | After |
|---|---|---|---|---|
| `updateStatusFenced` | manager owner paths | OWNER | yes | yes |
| `renewLease` / `releaseLease` | manager | OWNER | yes | yes |
| `resetPreparingToQueued` | recovery | OWNER (recovery) | yes | yes |
| `claimOrphanedActive` | recovery | OWNER-acquisition | **n/a** (issues new token) | unchanged |
| `expireRecord` (owner callers) | manager pre/post-verify, recovery | OWNER | **NO** | `expireIfOwned` (fenced) for owner paths; `adminExpireRecord` alias for administrative |
| `updateStatus` | legacy `markStale`, tests | ADMINISTRATIVE | **NO** | `adminUpdateStatus` (explicit) |
| `cancelActiveOrReady` | `cancelPreparation` | ADMINISTRATIVE | **NO** | `adminCancelNonTerminal` (explicit) |
| `markStale` | manager | ADMINISTRATIVE (READY record, lease released) | **NO** | uses `adminUpdateStatus` |

### Two explicit categories

#### Owner-controlled mutations (require the current fencing token)
- READY / NOT_READY / FAILED publication — `updateStatusFenced`
- Owner-triggered expiry — `expireIfOwned` (new)
- Lease renewal / release — `renewLease` / `releaseLease`
- PREPARING recovery reset — `resetPreparingToQueued`
- Owner-triggered stale state — via `updateStatusFenced`

Each is conditioned on `(preparation_id, status = observed, fencing_token = token)` inside one
`BEGIN IMMEDIATE` transaction via `withBusyRetryAsync`. A wrong token returns
`{ ok:false, reason:'ownership_lost' }` and the newer owner's record is untouched.

#### Administrative / operator-controlled mutations (NOT owner writes)
- `adminCancelNonTerminal(preparation_id, opts)` — cancellation of a non-terminal record
  (cancels pending jobs and aborts a running verifier in the manager). Preserves terminal rules;
  idempotent; cannot overwrite an existing terminal state. **Sanctioned caller:** the manager's
  operator-facing `cancelPreparation()` only. No remote API/UI is wired in this phase.
- `adminExpireRecord(preparation_id, opts)` — explicit expiry of an ACTIVE/READY record
  (expired orphan recovery, administrative expiry).
- `adminUpdateStatus(preparation_id, status, opts)` — restart invalidation
  (`invalidateReadyOnRestart`, READY → STALE) and administrative invalidation (`markStale`).

`expireRecord`, `cancelActiveOrReady` and `updateStatus` remain as documented **administrative
aliases** (legacy names) that forward to the explicit `admin*` methods. They are retained for
existing transition-table tests and administrative maintenance and must not be used for
owner-safe writes. No administrative operation mints grants, arms, authorizes trading, or
bypasses execution safety.

### Source-level guard
A test scans every `src/preparation/**` module except the repository and fails if production code
calls a bare `.updateStatus(`, `.expireRecord(` or `.cancelActiveOrReady(`.

**Tests:** wrong token cannot publish READY/NOT_READY/FAILED, cannot expire, cannot mark stale,
cannot renew/release; correct token can; administrative cancel preserves terminal rules and is
idempotent; normal manager cancellation, orphan recovery and restart invalidation remain
functional; the source-level audit passes.

## 4. Architectural boundaries (unchanged)

No change to `src/execution/**`, `src/market_data/**`, auth/ACL, `server.js` wiring, strategy
algorithms, market-data behaviour or purchase pathways. Preparation remains configuration
verification only; `READY` = `configuration_verified_only_not_execution_authorized`; startup
remains DISARMED; UNCERTAIN is not auto-retried. No Playwright, no Deriv purchase, no grants, no
arming, no remote API.

## 5. Test results

| Command | Result | Exit |
|---|---|---|
| `node --test tests/preparation/*.test.mjs` | 216 pass / 0 fail (195 existing + 21 new) | 0 |
| `node --test tests/auth/*.test.mjs` | 81 / 0 | 0 |
| `node --test tests/execution/*.test.mjs` | 192 / 0 | 0 |
| `node --test tests/integration/*.test.mjs` | 181 / 0 | 0 |
| `node --test tests/*/*.test.mjs` | 2480 tests, 2476 pass, 4 known failures | 1 |

The four broad-suite failures are the previously known unrelated ones (two missing
`reports/trade-signal-ticks-r100.json` fixtures, `reports/samples/manifest.json` hash mismatch,
`riseFallDashboard` `classList.remove()` mock).

## 6. Remaining limitations

- Lease TTL is wall-clock; a process suspended beyond TTL can be claimed, but fencing blocks
  stale writes (verified).
- `recoverOrphans` startup recovery remains opt-in.
- Administrative operations are not authorized beyond the manager's operator-facing
  `cancelPreparation()`/`markStale()`/`invalidateReadyOnRestart()` API in this phase (no remote
  operator surface is wired — out of scope).
- Out of scope and not started: Phase 4.8.5.8, 4.8.6, Stage I.
