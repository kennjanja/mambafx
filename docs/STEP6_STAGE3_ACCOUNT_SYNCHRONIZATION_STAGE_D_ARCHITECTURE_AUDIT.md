# STEP 6 — STAGE 3 ACCOUNT SYNCHRONIZATION
## STAGE 3D — RECOVERY AND OPERATIONAL HARDENING
### ARCHITECTURE AUDIT — STRICTLY READ-ONLY

**Date:** 2026-12-30
**Type:** strictly READ-ONLY architecture audit. No source, test, configuration, dependency,
database or accepted report was modified.
**Repos audited:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 0. Verdict and authorization status

**Finding: the accepted account-selection architecture CAN be made to recover safely and
deterministically. A narrow, additive recovery/hardening layer is the correct design.**

**IMPORTANT STATUS (recorded faithfully):** Stage 3D has already been implemented and
independently accepted in the current tree, and its focused test suite passes (44 tests). This
document is the requested *architecture audit*, produced strictly read-only against the current
repository state. Where the audit is asked to "propose" recovery rules/states, it documents the
behaviour the existing, accepted implementation provides, mapping each requirement to concrete
code and constants.

**RECOMMENDED IMPLEMENTATION AUTHORIZATION STATUS: NOT GRANTED BY THIS DOCUMENT.** This is an
audit only. Step 6 Stage 4 MUST NOT begin. No identity or trading capability is created by
Stage 3D.

Accepted baseline preserved (verified):
- Stage A — Account Selection Intent: ACCEPTED.
- Stage A Corrective 1 — Atomic Concurrency: ACCEPTED.
- Stage B — Observation-Only Comparison: ACCEPTED.
- Stage C — BrowserOwner Exact Account Selection: ACCEPTED (verdict A).

Verified repository state:
- SAT: branch `step3-sat-contract-compatibility`, HEAD `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`.
- MambaFX: branch `step2-mambafx-orchestrator-integration`, HEAD `50a700b014e96a36346b319676c1262824340c06`.

---

## 1. Existing architecture findings

- **Stage A** (`account_selection_intent.py`) — durable, atomic (`BEGIN IMMEDIATE`) latest
  accepted target + replay/nonce/ordering protection. This is the single authority for the
  latest accepted target and is unchanged by Stage 3D.
- **Stage B** (`account_selection_comparison.py`) — stateless/derived, read-only comparison;
  requires two distinct, fresh, same-generation BrowserOwner observations before MATCHED;
  fail-closed on stale/disconnected/unstable/mismatch.
- **Stage C** (`account_selection.py`, `browser.py`, `browser_owner.py`,
  `account_selector_compat.py`, `server.py`) — bounded, feature-gated (default OFF),
  single-flight BrowserOwner exact 3-field account selection; success is only
  `SELECTED_UNVERIFIED` via Stage B two-observation `MATCHED`.
- **Stage 3D** (`account_selection_recovery.py` + hooks in `account_selection.py` +
  `recover_on_startup()` wiring in `server.py`) — additive durable operation-state store and
  idempotent recovery coordinator.

---

## 2. Current durable-state model

`account_selection_recovery.py` defines an additive, backward-compatible SQLite store
(`OperationStateStore`) in a dedicated database (`data/account_selection_recovery.sqlite3`,
or an injected path), synchronous (`PRAGMA synchronous=FULL`, `busy_timeout=30000`). It never
alters the Stage A tables.

Persisted fields available now (per operation record, masked where sensitive):
- `op_id` (selection request id, uuid hex)
- `event_id`, `source_generation`, `event_seq` (Stage A target identity/ordering)
- `account_id_masked` (masked), `account_type`, `currency`
- `owner_id`, `session_generation` (BrowserOwner identity/generation)
- `state` (`IN_PROGRESS`/`COMPLETED`/`FAILED`/`SUPERSEDED`/`INTERRUPTED`/`ABANDONED`)
- `reason`, `browser_switched`
- `started_at_ms`, `updated_at_ms`, `completed_at_ms`

Also persisted: `account_selection_recovery_log` (interrupted_count, recovery_attempts,
last_recovery_at_ms, last_recovery_outcome).

**Gap analysis vs the audit's desired field list:** the following are available in-memory or
derivable but are NOT all persisted per-op:
- observation sequence / final comparison outcome (kept in memory/Stage B per-request record,
  not per durable op row);
- an explicit "selection attempt phase" (queued vs clicked vs verifying) — the durable row
  captures start/terminal only;
- a two-stable-observation confirmation flag at op level.
These are non-blocking for safe recovery because recovery never restores success from a durable
row — it always re-derives current state from fresh observations + Stage B. Any future additive
columns must be nullable / `CREATE TABLE IF NOT EXISTS`-compatible to preserve the accepted
Stage A/B/C contracts.

---

## 3. Crash / restart analysis

What survives:
- **SAT process restart:** Stage A target DB (durable), Stage 3D operation records (durable,
  synchronous). Any `IN_PROGRESS` op is marked `INTERRUPTED` by `recover_on_startup()` — never
  promoted to success.
- **BrowserOwner thread failure / process restart / browser restart:** BrowserOwner `owner_id`
  is fixed per owner process and `generation` is incremented on each `start()`; stale identity
  evidence for the old generation is durably revoked. A generation change invalidates prior
  success/observation freshness.
- **Browser disconnect / page reload / session expiry:** health monitor flips to `DEGRADED`;
  `is_browser_connected()` gates selection and comparison (`DISCONNECTED`).
- **SQLite interruption:** `BEGIN IMMEDIATE` + `synchronous=FULL` (Stage A) and synchronous
  writes (3D) fail closed; recovery store errors return `RECOVERY_ERROR` without breaking
  startup.
- **Host shutdown:** durable rows persist; interrupted ops are reconciled on next start.

Recovery distinguishes the required states through the durable op state + fresh observation:
1. **Request never started** → no op row; latest target drives NO_TARGET / reconciliation.
2. **Accepted but not started** → no `IN_PROGRESS` op; idle/resting state.
3. **Selection started** → durable `IN_PROGRESS` op.
4. **Selection may have completed but confirmation interrupted** → `IN_PROGRESS` → on restart
   `INTERRUPTED` (never success); reconciled only via fresh observations.
5. **Two stable observations confirmed target** → `COMPLETED` (only if a fresh match occurred
   before crash); after restart a previous success is NOT restored — must re-observe.
6. **Newer target superseded old** → old op `SUPERSEDED`; durable latest target is authority.

**Safe recovery outcome:** never auto-replay an uncertain browser interaction; mark
`INTERRUPTED`; reconcile via fresh observations; a recovered request never silently overrides
a newer accepted target.

---

## 4. Single-flight and concurrency analysis

- **BrowserOwner instance:** `BrowserOwner._selection_in_flight` guarded by `_lock`
  (check-and-set) → one browser navigation at a time → second request `operation_in_flight`.
- **SAT server:** `AccountSelectionService._in_flight` (atomic `Event` under `_lock`) rejects
  concurrent service requests. (Known low-severity non-blocking OBS-1: service-level
  check-then-set is not itself atomic, but the BrowserOwner guard is atomic and enforces the
  invariant.)
- **Process restart:** cross-process Windows named mutex (`CrossProcessOwnership`,
  `MFX_BrowserOwner_`) enforces exactly one browser owner per profile; a restarted owner gets a
  new `generation`, invalidating stale operations.
- **Multiple service requests / rapid MambaFX target changes:** Stage A's durable latest target
  + `_is_newer_key` ordering + supersession re-checks (before, during, after navigation) ensure
  stale requests cannot execute; recovery re-reads the durable latest target and refuses to
  override it.
- **Race assessment:** no path was found that allows two concurrent browser-selection
  operations or a stale request to execute. Required guarantees: atomic single-flight (present
  at BrowserOwner + cross-process mutex), durable target authority (Stage A atomic SQLite
  untouched), and no auto-retry of uncertain selections (cooldown + no retry loop).

---

## 5. Uncertain-outcome recovery rules

Fail-closed handling (verified in code) for:
- **Disconnect after click** → `BROWSER_DISCONNECTED` (no success).
- **Click returns but observation fails** → verification fails closed → `UNSTABLE_OBSERVATION`
  / `FAILED` (never success).
- **First observation matches, second differs** → `UNSTABLE_OBSERVATION` (stability reset).
- **Selector missing/incompatible** → `TARGET_UNAVAILABLE` with compatibility status; blocked.
- **Account id matches but currency/type differs** → `ACCOUNT_MISMATCH`/`TARGET_UNAVAILABLE`;
  exact 3-field required.
- **Newer target during selection** → `SUPERSEDED`.
- **BrowserOwner generation changes** → identity evidence invalidated; observation unstable.
- **Crash before confirmation** → op `IN_PROGRESS` → `INTERRUPTED` on recovery; never success.

**No automatic retry of an uncertain selection:** there is no retry loop; a cooldown prevents
immediate re-run of the same unreachable target on the same `(owner, generation, target)`.
Reconciliation uses fresh observations + a clearly defined request state; uncertainty is never
interpreted as successful synchronization.

---

## 6. Selector compatibility analysis

`account_selector_compat.py` (`SUPPORTED_SELECTOR_VERSION = "dt_account_selector_v1"`) and the
read-only DOM probe in `browser.py` handle:
- Missing selector → `SELECTOR_MISSING` / `TARGET_UNAVAILABLE` (`selector_not_found`).
- Changed data attributes / incomplete per-item fields → `INCOMPLETE_FIELDS`.
- Changed UI version → `UNSUPPORTED_CHANGED_VERSION` (reported version mismatch).
- Unknown/malformed structure → `UNSUPPORTED_UNKNOWN_STRUCTURE`.
- Ambiguous entries → separate Stage C `AMBIGUOUS_SELECTION` (not a compat issue; noted by
  test 25).
- DTrader host restriction → `_is_smarttrader_host`; non-DTrader host fails closed.
All incompatibilities **block selection** (fail closed); no replacement selector is invented
and no live browser inspection was performed in this audit.

---

## 7. Manual and rapid account-switch handling

- **Manual DTrader change:** detected through the health/observation path (account/currency
  change, page reload) → `DEGRADED`/observation mismatch; comparator resets stability. Recorded
  by test 33 (`manual_account_change_invalidates_previous_status`).
- **MambaFX OAuth target change during an operation:** durable Stage A latest target changes →
  `_is_newer_key` + supersession → current selection `SUPERSEDED`.
- **Several rapid target changes:** newest accepted target authoritative; older ones rejected.
- **Out-of-order old signals:** Stage A ordering (per generation, event_seq monotonic) rejects
  stale/out-of-order; durable latest is authority.
- **Duplicate signals after restart:** Stage A event-id idempotency + nonce replay protection
  preserve; duplicate delivery is DUPLICATE, not re-accepted.
- **Account change without accepted intent:** no target authority; comparison reports
  NO_TARGET / mismatch; never loops account switching.

No stale request overrides the newest accepted target; no auto-switching loop (cooldown).

---

## 8. Proposed operational state machine

The existing vocabulary (Stage C `AccountSelectionService`) plus Stage 3D observability covers
the requested operational states by mapping:

| Requested operational state | Existing mapping |
| --- | --- |
| TARGET_PENDING / no accepted target | `TARGET_UNAVAILABLE` (no_accepted_target) / `NO_TARGET` (Stage B) |
| SELECTION_QUEUED / in progress | `VALIDATING_TARGET` / `WAITING_FOR_BROWSER` / `SELECTING_ACCOUNT` |
| SELECTION_IN_PROGRESS | `SELECTING_ACCOUNT` / `VERIFYING_SELECTION` |
| SELECTION_UNCONFIRMED | `UNSTABLE_OBSERVATION` / `FAILED` / `TIMEOUT` |
| OBSERVATION_MATCHED | `SELECTED_UNVERIFIED` (observation match only, `observation_match=MATCHED`) |
| SELECTOR_INCOMPATIBLE | `TARGET_UNAVAILABLE` + `selector_compatibility` (`UNSUPPORTED_*`/`INCOMPLETE_FIELDS`) |
| BROWSER_DISCONNECTED | `BROWSER_DISCONNECTED` |
| OWNER_RESTARTED | generation change → observation freshness invalidated; op `INTERRUPTED` |
| TARGET_SUPERSEDED | `SUPERSEDED` |
| RECONCILIATION_REQUIRED | `recovery_status` `INTERRUPTED_MARKED`/`INTERRUPTED_RECONCILED` + `selection_current_valid=false` |
| SELECTION_FAILED | `FAILED` / `ACCOUNT_MISMATCH` / `AMBIGUOUS_SELECTION` / `TIMEOUT` |

**No `ACCOUNT_SYNCHRONIZED` or `DERIV_ACCOUNT_IDENTITY_VERIFIED` labels are used.** Statuses are
bounded and non-sensitive: masked login id, no tokens/secrets, no full browser state.

---

## 9. Test plan (existing focused suite + coverage)

Existing Stage 3D suite: `tests/test_step6_stage3_stage_d_recovery_hardening.py` — **44 tests
passing** (exit 0), covering:
restart at each selection state (no pending target, valid target, during selection →
INTERRUPTED, after navigation before verification not success, after success preserved),
idempotent repeated recovery, corrupted/incomplete op state, DB migration compatibility,
persistence failure fail-closed, stale target after restart, owner crash, disconnect,
reconnect requires fresh observations, process-restart generation change, page reload
unstable, session-generation change, shutdown during selection, late completion from previous
generation, duplicate recovery requests, concurrent recovery + new intent, selector
compatibility (supported/unknown/changed version/missing/incomplete/ambiguous), selector
timeout, no unsafe fallback, old target cannot overwrite new, interrupted cannot become
success without verification, disconnected/stale observations cannot report current match,
manual account change invalidates status, no infinite selection loop, bounded status, no
secrets in diagnostics, identity remains UNAVAILABLE, external dependency remains OPEN,
SAT DISARMED, REAL disabled, no purchase/proposal/execution capability, and Stage A/B/C
regression guards.

**No live account switching or trading was performed.**

---

## 10. Dependency assessment

**Existing dependencies are sufficient. No new dependency is required.**
- Existing persistence: `sqlite3` (Stage A DB + Stage 3D additive DB), synchronous writes.
- Existing locking: `threading.RLock`/`Event` + cross-process Windows named mutex.
- Existing browser lifecycle: `DerivBrowser` owner thread + `BrowserOwner` state machine and
  health monitor.
- No justified dependency change; nothing installed during this audit.

---

## 11. Risks and unresolved blockers

- **Structural (external):** `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
  `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`. Recovery/observability is not identity
  verification.
- **External UI contract:** DTrader selector anchor/attributes/version; mitigated by fail-closed
  compat gate, not eliminated.
- **Durability granularity:** 3D persists start/terminal states, not an intermediate per-click
  phase or per-op final comparison outcome; safe because recovery never promotes without fresh
  observations. Additive columns are possible without breaking accepted contracts.
- **Service single-flight non-atomicity (OBS-1):** low severity, non-blocking; BrowserOwner
  atomic guard enforces the invariant.
- No critical or high-severity blocker identified.

---

## 12. Recommended implementation sequence

Stage 3D is already implemented and accepted in the tree; for the record the sequence that
should be maintained is:
1. Read-only architecture audit (this document).
2. Minimal additive implementation: `account_selection_recovery.py` (durable op store +
   `RecoveryCoordinator`), hooks in `account_selection.py` (`_record_op_start`/
   `_record_op_terminal`/`recover_on_startup`/`reconcile_current`), read-only recovery status
   route in `server.py`.
3. Focused Stage 3D tests (44).
4. Stage A/B/C regression.
5. Preservation + safety-boundary verification.
6. Independent read-only acceptance audit (already completed: verdict A).

**This audit does NOT re-authorize implementation and does NOT authorize Step 6 Stage 4.**

---

## 13. Explicit authorization status

- **Stage 3D implementation authorization: NOT GRANTED by this audit.**
- **Stage 3D implementation status: already implemented and independently accepted in the
  current tree — preserved, not modified by this audit.**
- **Step 6 Stage 4: OUT OF SCOPE — must NOT begin.**

Preserved final status:
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- No authoritative account synchronization claim
- MambaFX existing OAuth only; no second Deriv connection; BrowserOwner sole browser owner;
  SAT sole execution authority; no frontend/strategy browser-control
- No auto-retry of uncertain selections; no REAL activation; no genuine DEMO purchase
- `src/market_data/**` unchanged
- SAT DISARMED

---

## 14. Preservation and report hashes

- No source, test, config, dependency, database or accepted report modified by this audit.
- `src/market_data/**` unchanged in both repos.
- No staging, commit, push, merge or rebase; temporary read-only copies removed.
- Both copies of this audit report verified byte-identical by
  `Get-FileHash -Algorithm SHA256` and file length; SHA-256 and byte size recorded in the final
  STOP summary (consistent with prior reports to avoid a hash-in-own-body circularity).
