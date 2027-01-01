# Phase 4.5.1 - Authoritative Execution Boundary Hardening

Repository: `C:\Users\Administrator\mambafx`
Branch: `phase12-single-execution-authority` (unchanged - no commits)
HEAD before implementation: `1e333c8a0ae22bf60f5c23a97891b81f006e4f10`
Status: **Phase 4.5.1 implementation complete; awaiting independent verification.**

This phase hardens the Phase 4/4.4 authoritative execution boundary only. It does
not enable REAL execution, does not implement operator approval, does not implement
Playwright or Deriv proposal/buy/sell operations, does not introduce global
maximum-stake or daily-loss limits, and does not modify protected prediction,
feature, dashboard, trading or chart modules. Startup remains DISARMED; operator
approval remains permanently disabled.

---

## 1. Original vulnerabilities addressed

| # | Vulnerability | Location before Phase 4.5.1 |
|---|---|---|
| V1 | The authoritative `AuthorizationPolicy` was reachable as a public property `safety._policy`. Any module holding the `ExecutionSafety` instance could call `_policy.arm()`, mint grants via `_policy.authorize(...)`, or mutate policy state. | `src/execution/executionSafety.mjs` (`this._policy`) |
| V2 | `ExecutionSafety` exposed live mutable internals on public properties: `submissionLock`, `deduplicator`, `repository`, `journal`, plus the `_policy` object. | `src/execution/executionSafety.mjs` constructor |
| V3 | `AuthorizationPolicy.setOwnershipVerifier()` was a public setter. Any caller with a policy reference could replace the ownership verifier with one that accepts forged handles, or install one on an independently constructed policy. | `src/execution/authorization/authorizationPolicy.mjs` |
| V4 | Grants were validated structurally (`grant.instruction_id`, `grant.generation`, `grant.expires_at`, identity against `_grants` map). An independently constructed policy could mint a grant object and present it to the authoritative subsystem; two policies sharing a lock could accept each other's grants in the absence of policy provenance. | `src/execution/authorization/authorizationPolicy.mjs` (`permitsSubmission`, `markDispatched`, `consume`) |
| V5 | `bootstrapExecutionSubsystem()` returned live `safety` and `guard` references alongside the readiness fields, handing execution authority to every server-side caller. | `src/execution/lifecycle/serverStartup.mjs` |
| V6 | `server.js` read `__mfxExecState.safety.getStatus()` directly, coupling the server to a live safety reference. | `server.js` |
| V7 | The barrel `src/execution/index.mjs` must never become an authority surface; the hardening verifies it exports no policy, control facade or provenance helper. | `src/execution/index.mjs` |

None of these enabled a purchase by themselves, but V1-V5 defeated the "single
authoritative execution boundary" invariant that Phase 4.4 established: a module
with access to the safety object could reach the policy or replace its ownership
check. Phase 4.5.1 closes them.

---

## 2. Chosen ownership and encapsulation architecture

### 2.1 `ExecutionSafety` (`src/execution/executionSafety.mjs`)

All execution-critical state is now held in genuine JavaScript **private fields**
(`#...`), not underscore properties:

- `#dbPath`, `#journalDir`, `#authStatePath`, `#accountModeChecker`, `#forceFallbackLock`
- `#journal`, `#repository`, `#deduplicator`
- `#submissionLock` (the ONE authoritative `SubmissionLock`)
- `#policyControl` (the closure-bound privileged facade for the policy)
- `#ready`, `#readinessReason`, `#recovery`, `#initialized`

There is **no `_policy` property** and no public getter for any internal. The
instance is `Object.freeze(this)` in the constructor, so no caller can replace a
method on the instance (e.g. `safety.arm = () => true`) or inject shadowing own
properties. `Object.keys(safety)` and `Object.getOwnPropertyNames(safety)` are
empty; `getStatus()` returns only primitives (no object references).

### 2.2 `AuthorizationPolicy` (`src/execution/authorization/authorizationPolicy.mjs`)

The policy's mutable state (`state`, `generation`, `armedAt`, `armedBy`, `grants`,
`dispatched`, `minted`, `bootId`) and its helpers live in **constructor closure
variables**. A single frozen *private facade* (`privateFacade`) closes over them
and is stored only in a module-level `WeakMap` keyed by the policy instance. The
policy's public methods delegate to the active control resolved from that WeakMap.

An **owner-only hand-off** (`handOffPrivilegedControl(policy)`, exported from the
module but NOT from the barrel) is called by `ExecutionSafety` immediately after
construction:

1. removes the private facade from the WeakMap (so it can be handed off exactly
   once),
2. marks the instance as handed-off (`_HANDED_OFF`),
3. replaces the policy's public privileged methods with a **fail-closed facade**
   (`FAIL_CLOSED_HANDOFF`): `arm()` -> `false`, `authorize()` -> `null`,
   `permitsSubmission()` -> `false`, `state` -> `DISARMED`, etc.

After hand-off the policy instance left behind cannot mint, arm or admit anything.
The only live control facade is the closure held by `ExecutionSafety` in
`#policyControl`. The hand-off helper is not exported from the barrel.

### 2.3 Protected execution internals

`SubmissionLock` remains its own module, but the instance owned by
`ExecutionSafety` is private (`#submissionLock`) and is bound to the policy at
construction (see section 4). `ExecutionDeduplicator`, `ExecutionRepository` and
`ExecutionJournal` are private fields as well; the only remaining public
deduplicator surface is the read-only `isConsumed(instructionId)` query.

---

## 3. Bootstrap API changes (`src/execution/lifecycle/serverStartup.mjs`)

`bootstrapExecutionSubsystem(opts)` now returns an **immutable, sanitized
readiness snapshot only** (`Object.freeze`). Permitted fields:

- `ok` (boolean)
- `readiness` (`READY` | `NOT_READY` | `DISABLED`)
- `reason` (string | null)
- `error` (string | null - sanitized message only, on startup exception; always present as a key, null on the happy path)
- `recovery` (frozen sanitized summary or null):
  `ready`, `reason`, `journal_clean`, `instruction_count`, `uncertain_count`,
  `finding_count`, `retry_authorized` (always `false`)

It does **not** return live `safety`, `guard`, policy, lock, deduplicator,
repository, database, journal, mutable state or any authority-bearing reference.
The live safety instance and single-instance guard are held in module-private
closure variables (`liveState`) and are reachable only through:

- `getExecutionReadiness()` - read-only readiness snapshot
  (`{ readiness, reason, safety: <primitive-only getStatus() | null> }`), frozen;
- `shutdownExecutionSubsystem()` - closes the repository and releases the guard.

`server.js` was updated to obtain readiness through `getExecutionReadiness()`
instead of reading `__mfxExecState.safety.getStatus()`; it never touches execution
internals. Verified live: server starts, `/api/execution/readiness` returns
`200 {"ok":true,"readiness":"DISABLED","reason":"persistence_not_configured","safety":null}`.

`startExecutionSubsystem()` in `executionStartup.mjs` is unchanged in behaviour
and remains a separate utility.

---

## 4. Construction-time lock binding

`AuthorizationPolicy` now accepts `submissionLock` in its constructor options and
binds ownership to that exact instance:

- If `submissionLock` is supplied, it must expose `verifyOwnership(handle)`;
  otherwise construction throws `AuthorizationError`.
- If omitted, the policy fails closed: every `permitsSubmission()` /
  `markDispatched()` returns `false` because `ownsSubmissionLock()` has no bound
  lock.
- `setOwnershipVerifier()` was **removed completely** (no method, no property).
  There is no install/override path.

`ExecutionSafety.initializeAndRecover()` constructs the policy with
`submissionLock: this.#submissionLock`, so the authoritative policy and the
authoritative lock are bound at creation and cannot be re-pointed.

Ownership is checked on **every** relevant operation (`permitsSubmission`,
`markDispatched`) using `submissionLock.verifyOwnership(lockHandle) === true`
inside a `try/catch` that fails closed. The check is combined with provenance,
capability, expiry, DEMO, generation, fingerprint and consumption checks.

---

## 5. Grant provenance design

A module-private `WeakMap` (`GRANT_PROVENANCE`) maps each `AuthorizationPolicy`
instance to a private `WeakSet` of grants it minted. When `authorize()` mints a
grant:

1. the frozen grant object is added to that policy's private `WeakSet`;
2. its internal fields (including the wrapped `capability` and a `consumed` flag)
   are stored in a separate private `WeakMap` (`GRANT_INTERNALS`) keyed by the
   grant, so the capability is not reachable as a public grant property.

Every validation operation (`permitsSubmission`, `markDispatched`, `consume`,
`isDispatchedGrant`) first checks `provenance.has(grant)`. A grant is accepted
**only if it is the exact object identity minted by this policy instance** -
structural lookalikes, shallow copies, reconstructed objects and grants minted by
another policy (even one sharing the same lock) are rejected.

Combined checks on `permitsSubmission(grant, lockHandle, now)`:

1. provenance (`WeakSet.has`) - rejects foreign, forged, copied, reconstructed grants;
2. internals present;
3. live ownership of the construction-bound lock (`verifyOwnership === true`);
4. `mode !== 'operator'` (operator approval is never minted; fail closed);
5. policy is `ARMED`;
6. `generation` matches current generation (rejects stale grants after disarm/re-arm);
7. not expired (`now < expires_at`, capped at `MAX_GRANT_TTL_MS`);
8. not consumed;
9. the grant is still the outstanding grant for its instruction id (identity).

`markDispatched` applies the same provenance + ownership + mode + generation +
armed + consumed + outstanding checks. `consume` applies provenance + instruction
id + fingerprint + consumed + outstanding checks and invokes the wrapped
capability exactly once. A race between validation and the dispatch-state
transition cannot occur outside the authoritative submission lock because
`ExecutionSafety.permitsSubmission()` / `markDispatched()` require a live handle
from `#submissionLock`, which is only valid while the caller holds that lock.

Operator approval remains permanently fail-closed:

- `isOperatorApprovalEnabled()` returns `false`;
- `ExecutionSafety.arm()` returns `false`;
- `ExecutionSafety.authorizeOperatorApproval()` returns `null`;
- `AuthorizationPolicy.authorizeOperatorApproval()` returns `null` and journals
  `operator_approval_disabled`;
- there is no test-only, environment-variable or HTTP bypass.

---

## 6. Barrel exports (`src/execution/index.mjs`)

The barrel exports no new authority-bearing surface. It does **not** export:

- `AuthorizationPolicy` (the authoritative policy class),
- `handOffPrivilegedControl` (the owner-only control hand-off),
- `isAuthoritativeGrant` (the provenance query),
- any internal control facade or symbol.

It retains only safe constants, value/state helpers, the persistence/journal/
deduplication/recovery primitives, and the narrow `ExecutionSafety` /
`createExecutionSafety` / `READINESS` / `isOperatorApprovalEnabled` interface
already present in Phase 4.4.1.

---

## 7. Attack tests and results

Dedicated suite: `tests/execution/phase451AttackBoundary.test.mjs` (15 tests,
covering all 14 categories plus one supporting static check). All tests drive
real public interfaces and the authoritative subsystem; static source searches
support but do not replace behavioural tests.

| # | Attack category | How it is tested | Result |
|---|---|---|---|
| 1 | `safety._policy` inaccessible | `safety._policy`, `' _policy' in safety`, descriptor, `Object.keys/getOwnPropertyNames(safety)` all empty; no public getters for lock/dedup/repo/journal/guard/recovery/state; `getStatus()` returns primitives only | PASS |
| 2 | Callers cannot mutate authoritative policy | Attempts to assign `_policy`, `policy`, `submissionLock`, `arm`; instance is frozen; state stays DISARMED, `arm()` returns false, `authorizeAutonomous()` returns null | PASS |
| 3 | `setOwnershipVerifier()` absent | Absent from `ExecutionSafety`, `AuthorizationPolicy`, safety module namespace and barrel; policy-level `'setOwnershipVerifier' in p === false` | PASS |
| 4 | Bootstrap exposes readiness only | Snapshot frozen; keys limited to `ok/readiness/reason/error/recovery`; no `safety/guard/policy/lock/...`; JSON-serializable; `getExecutionReadiness()` primitive-only; module namespace has no policy class | PASS |
| 5 | Foreign synthetic grants rejected | Grant minted by policy A presented to policy B sharing the same lock and to the live `ExecutionSafety`; `permitsSubmission`, `markDispatched`, `consume` all false; A still accepts its own grant | PASS |
| 6 | Forged grants rejected | Spread copy, frozen spread, reconstructed-from-fields object, object with `capability: () => true`, null/primitives - all rejected by `permitsSubmission`, `markDispatched`, `consume` under a live handle; genuine grant still passes | PASS |
| 7 | Copied grants rejected | Shallow `Object.assign` copy rejected; a pre-consume copy remains rejected after the genuine grant is consumed; fresh grant unaffected | PASS |
| 8 | Foreign grant rejected with genuine live lock handle | Two policies share one `SubmissionLock`; a genuine live handle is acquired and `verifyOwnership` confirmed true, yet policy B rejects A's grant in all three operations | PASS |
| 9 | Generation mismatch rejected | Grant rejected after `disarm()` and after re-`arm()` (generation advanced); `consume` also false | PASS |
| 10 | Grant reuse rejected | Consume once returns true; second `permitsSubmission`/`markDispatched`/`consume` all false; re-mint for same instruction refused | PASS |
| 11 | Wrong instruction fingerprint rejected | `consume` with altered fingerprint or `'deadbeef'` returns false and leaves grant intact; structural copy with wrong fingerprint rejected; genuine grant passes | PASS |
| 12 | REAL-mode grants rejected | Checker `'REAL'` mints nothing; declared `account_mode: 'REAL'` with DEMO checker mints nothing; live `ExecutionSafety` with REAL checker refuses arm/autonomous/operator grants | PASS |
| 13 | Missing/forged/foreign/released lock handles rejected | Missing/null/undefined, forged objects (`{}`, `{_active:true}`, `{_lock, _active}`, `Object.create(null)`, primitives, function), foreign live handle, own released handle, stale handle after re-acquire - all rejected; live own handle accepted | PASS |
| 14 | Startup/restart DISARMED, approval disabled, no grant, readiness accurate | First boot and restart (after planting forged ARMED evidence) both DISARMED, generation 0, `isOperatorApprovalEnabled()` false, `arm()` false, no grant; bootstrap snapshot frozen/READY; shutdown -> NOT_READY `not_bootstrapped` | PASS |

Supporting static check: authoritative sources contain no public `this._policy`
or `setOwnershipVerifier` in code, and the barrel does not export
`AuthorizationPolicy`, `handOffPrivilegedControl`, `isAuthoritativeGrant` or
`_PRIVILEGED`.

Updated existing tests (assertions strengthened, not weakened):

- `tests/execution/phase4Authorization.test.mjs` - constructs policies with a
  construction-bound `SubmissionLock`, acquires live handles via `withLock`.
- `tests/execution/phase44C5Ownership.test.mjs` - asserts
  `setOwnershipVerifier` absent, lockless policy fails closed, foreign-policy
  provenance rejected, `ExecutionSafety` internals unreachable.
- `tests/execution/phase42SubmissionOwnership.test.mjs` - exercises the public
  safety interface with fabricated/stale/foreign handles; asserts lock is not
  reachable.
- `tests/execution/phase441C2SelfAuthorization.test.mjs` - source markers updated
  (`setOwnershipVerifier` must be absent; `this._policy` must be absent;
  `#policyControl` and `handOffPrivilegedControl` present).
- `tests/execution/phase44FailureInjection.test.mjs` - bootstrap snapshot shape
  (`safety`/`guard` undefined, frozen, exact key set).

---

## 8. Regression results

| Command | Result |
|---|---|
| `node --test tests/execution/*.test.mjs` | **192 tests, 192 pass, 0 fail** (177 pre-existing execution tests + 15 new attack tests) |
| `node --test tests/integration/derivMarketDataService.test.mjs tests/integration/phase3MarketDataMigration.test.mjs` (Phase 2/3 suite) | **34 tests, 34 pass, 0 fail** (matches historical count) |
| `node --test tests/integration/*.test.mjs` | **181 tests, 181 pass, 0 fail** (matches historical count) |
| Broader suite (all `tests/**/*.test.mjs` excluding `tests/analysis` which times out on fixture replay) | **1471 tests, 1469 pass, 2 fail** |

The 2 broad-suite failures are pre-existing and unrelated to this phase:

1. `tests/bazu/signalLog.test.mjs` - "committed sample artifacts are explicitly
   synthetic..." - manifest hash mismatch (`signals.ndjson` hash differs from the
   committed manifest). Protected bazu module and fixture data were not touched.
2. `tests/trading/riseFallDashboard.test.mjs` - "opening loads the dashboard
   once..." - jsdom `classList.remove is not a function`. Protected dashboard
   module was not touched.

Neither file was modified in this phase; both are outside `src/execution` and
`server.js`. The historical baseline documented in Phase 4.4 was "broad 1051/1047
with same 4"; this run's totals differ because the repository gained the Phase 2/3
market-data and execution suites since then. The two failures above are
environment/fixture failures independent of execution hardening.

---

## 9. Remaining limitations

1. **Operator approval is permanently disabled.** There is no verified human
   authentication or operator-session mechanism in MambaFX, so `arm()`,
   `authorizeOperatorApproval()` and `isOperatorApprovalEnabled()` remain
   fail-closed. A separately authorized authentication architecture is required
   before any operator-armed execution can be considered.
2. **No REAL execution.** REAL account mode is rejected throughout; only DEMO
   authorization paths exist and startup is DISARMED.
3. **No purchase path.** This phase does not implement Playwright, Deriv
   proposal/buy/sell, or any order dispatch. `ExecutionSafety` exposes no dispatch
   method that contacts Deriv.
4. **Policy hand-off is one-way per instance.** `handOffPrivilegedControl()`
   permanently disables the policy's public methods. The policy class itself is
   still importable directly for unit tests (as before), but an independently
   constructed policy cannot mint a grant accepted by the authoritative subsystem
   because grant provenance is bound to the exact policy instance and ownership is
   bound to the exact lock.
5. **WeakSet provenance relies on object identity.** A grant that is dropped and
   garbage-collected cannot be replayed; a retained grant object is still subject
   to generation/expiry/consumption checks.
6. **The broad-suite fixture failures** (bazu manifest hash, jsdom dashboard)
   remain outside this phase's scope and were not addressed.

---

## 10. Confirmation: operator approval remains disabled

- `isOperatorApprovalEnabled()` returns `false` (verified by attack test 14 and
  the Phase 4.4.1 C2 suite).
- `ExecutionSafety.arm()` returns `false`.
- `ExecutionSafety.authorizeOperatorApproval()` returns `null`.
- `AuthorizationPolicy.authorizeOperatorApproval()` returns `null` and journals
  `operator_approval_disabled`.
- No test-only, environment-variable or HTTP bypass was introduced.
- No REAL execution, Playwright, or Deriv purchase/proposal/buy/sell operation was
  added or executed.

---

## 11. Files changed in Phase 4.5.1

- `src/execution/authorization/authorizationPolicy.mjs`
- `src/execution/executionSafety.mjs`
- `src/execution/lifecycle/serverStartup.mjs`
- `src/execution/index.mjs`
- `server.js` (readiness accessor only)
- `tests/execution/phase4Authorization.test.mjs`
- `tests/execution/phase44C5Ownership.test.mjs`
- `tests/execution/phase42SubmissionOwnership.test.mjs`
- `tests/execution/phase441C2SelfAuthorization.test.mjs`
- `tests/execution/phase44FailureInjection.test.mjs`
- `tests/execution/phase451AttackBoundary.test.mjs` (new)
- `docs/PHASE_4_5_1_IMPLEMENTATION.md` (new)

No commits were made. No branch change. The original SAT repository
(`C:\Users\Administrator\super-ai-trader`) was not modified. Protected MambaFX
prediction, feature, dashboard, trading and chart modules were not modified.
Uncommitted Phase 4.4.1 work was preserved.
