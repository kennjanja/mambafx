# STEP 6 — STAGE 5: GENUINE DEMO READINESS AUDIT
## Read-Only Architecture, Dependency and Readiness Audit — MambaFX + Super AI Trader

**Audit type:** Strictly read-only readiness audit (no implementation, no execution
enablement, no session authentication, no authorization, no trade).
**Scope:** Establish whether genuine DEMO readiness exists and, if not, the exact
blockers and required remediation. Stage 5 remediation was NOT begun.

---

## 1. Executive verdict

**GENUINE DEMO READINESS: NOT ESTABLISHED — BLOCKED.**

The unified operational orchestration is in place and sound (Stage 4 accepted,
verdict A), and the safety/execution-safety architecture is fail-closed
(SAT DISARMED, `EXECUTION_ENABLED=False`, REAL disabled, no `TestSessionAuthorization`).
However, **genuine DEMO readiness is not established**, because the single
authoritative external dependency is unresolved:

- `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

No independent mechanism currently proves that the active DTrader browser
session is authenticated to the exact intended Deriv account **and** that the
account is DEMO. All identity/readiness evidence available today is
browser-session-scoped and page-self-asserted, and all end-to-end evidence is
`evidence_kind = simulated` (`genuine_demo = false`). The production readiness
verifier does not exist (the default verifier is a fail-closed
`NoEvidenceDemoAccountVerifier`; any mock verifier is test-only).

**No genuine DEMO purchase was performed or is authorized. SAT remains DISARMED.**

---

## 2. Preservation baseline

### SAT (`C:\Users\Administrator\super-ai-trader`)
- Branch `step3-sat-contract-compatibility`, HEAD `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` — matches accepted reference.
- Staged: none. Modified tracked: 8 (pre-existing set). Untracked: 91 (this audit added only docs/STEP6_STAGE5_GENUINE_DEMO_READINESS_AUDIT.md).
- Accepted Stage 4 reports present and unchanged: 4A `0486C05A…` (17,544 B), 4B `CC234585…` (5,285 B), 4D `48A11022…` (12,666 B).
- Protected critical files unchanged by this audit: `demo_account_verification.py` `ead195a6…`, `account_evidence.py` `8559ebfe…`, `readiness.py` `8d9177ad…`, `authorization.py` `33d52729…`, `execution.py` `fedb66b5…`, `account_identity_evidence.py` `f7d17768…`, `account_sync_orchestrator.py` `ab1fd6a7…`.

### MambaFX (`C:\Users\Administrator\mambafx`)
- Branch `step2-mambafx-orchestrator-integration`, HEAD `50a700b014e96a36346b319676c1262824340c06` — matches accepted reference.
- Staged: none. Modified tracked: 36. Untracked: 89 (this audit added only docs/STEP6_STAGE5_GENUINE_DEMO_READINESS_AUDIT.md). `src/market_data/**` diff empty.

No forbidden Git operation was used; no application source, test or configuration
was modified during this audit; no live browser navigation or Deriv authentication
experiment was run.

---

## 3. Architecture and dependency map (inspected)

### 3.1 Unified application & operational orchestration
- **MambaFX**: `satSupervisor.mjs` (one supervised SAT child, state machine
  DISABLED/STARTING/AVAILABLE/UNAVAILABLE/STOPPED/STOPPING, health loop, bounded
  start/stop, `execution_authorized:false`), `browserOwnerSupervisor.mjs`
  (status-only), `browserOwnerClient.mjs` (GET-only loopback client),
  `accountSelectionIntent.mjs` (HMAC-signed intent emitter),
  `accountSyncOrchestrator.mjs` (Stage 4 read-only monitor + projection,
  fail-closed on capability claims, explicit identity-unavailable).
- **SAT**: `server.py` (startup: Store → optional BrowserOwner → Stage 3D
  recovery → serve; loopback-only bearer-auth endpoints), `browser_owner.py`
  (single owner per profile via OS mutex, owner-thread dispatch, generation
  bump, health monitor), `account_selection_intent.py` (HMAC + atomic SQLite
  acceptance + replay/ordering), `account_selection.py`
  (single-flight selection service + observability + recovery hooks),
  `account_selection_comparison.py` (two-observation comparison, 30 s/5 s),
  `account_selection_recovery.py` (durable op store + idempotent recovery),
  `account_selector_compat.py` (selector versioning), `account_sync_orchestrator.py`
  (Stage 4 read-only sync status).
- **Finding:** the app can reliably identify the *intended* account, navigate
  DTrader (Stage 3C, feature-gated, fail-closed), observe the resulting browser
  account, and report synchronization **without misrepresenting these as
  authoritative identity** — every payload preserves
  `deriv_account_identity="UNAVAILABLE"`, `comparison_is_identity_verification=false`,
  `target_is_verified_identity=false`, `execution_authorized=false`,
  `purchase_capability=false`, `account_binding_status="OPEN — EXTERNAL"`.

### 3.2 Dependency inventory
Python 3.14.6, stdlib `sqlite3`, Playwright 1.65.3 (existing), Node.js (existing
MambaFX runtime), existing HMAC/bearer/service auth, existing BrowserOwner
loopback channel, existing MambaFX OAuth-authenticated account source, existing
test infrastructure (pytest, `node --test`, 123 SAT test modules). No dependency
install/upgrade required or performed.

---

## 4. Current genuine DEMO readiness

The chain `ACCOUNT_SELECTION_INTENT → VALIDATION → DURABLE_ACCEPTANCE →
SELECTION → OBSERVATION → COMPARISON → STATUS → FEEDBACK` is operationally
wired and tested (Stage 4 verdict A; 2444 SAT tests, 13+15+34 MambaFX tests).
The **execution-safety** half is fail-closed and demonstrably disarmed. The
**identity + readiness-verifier** half is the blocker:

- `demo_account_verification.py` ships a fail-closed
  `NoEvidenceDemoAccountVerifier` whose `verify()` returns
  `account_mode=UNVERIFIED / verified=False` (no evidence ⇒ unavailable).
- A mock verifier exists only for tests and is refused in production wiring.
- STEP 5 acceptance evidence is `evidence_kind = simulated`, `genuine_demo = false`.

**Conclusion:** the system is *safe* and *operationally coordinated*, but it is
not *genuinely DEMO-ready*, because there is no production readiness verifier and
no authoritative identity binding.

---

## 5. Authoritative identity-binding assessment (`DERIV-AUTH-ACCOUNT-BINDING-001`)

**Status: OPEN — EXTERNAL.** Re-inspected the existing evidence sources:

| Source | Origin | Auth context | Account id | DEMO/REAL | Freshness | Integrity | Replay protection | Bound to active browser session? | Independent Node/SAT verification | Remaining trust assumption |
|---|---|---|---|---|---|---|---|---|---|---|
| `execution._live_account_mode_evidence` (DOM + `_LIVE_ACCOUNT_API_JS`) | Browser page: `localStorage.active_loginid` + `fetch('https://api-core.deriv.com/cfd/v1/options/accounts', {credentials:'include'})` | Browser session cookie (in-page) | From API record keyed by `active_loginid` | `account_type` (demo/real) from API record | At observation time | Read inside the browser page | None cryptographic | Same page/session (self-asserted) | **No** — value produced inside the page and returned to SAT as data; SAT cannot independently attest it | Assumes the page/JS context and `localStorage` are not tampered with and the cookie session belongs to the intended account |
| BrowserOwner `observe_account_identity` | Wraps the above | BrowserOwner session | login id | mode | Stage B window | Unsigned observation | None | Same owner generation | **No** | Same as above |
| Stage 3 `account_identity_evidence` (HMAC-signed) | SAT signs the BrowserOwner observation | SAT HMAC key | login id | mode | signed timestamp | HMAC integrity of the *record* | SAT-level | Owner id + generation | SAT verifies its own signature | Proves SAT produced the record, **not** that Deriv independently attests the account |
| MambaFX OAuth account enumeration | MambaFX OAuth/account source | OAuth token | account list | mode per account | at enumeration | provider-returned | n/a | **No** — enumeration does not prove which account is active in the browser | MambaFX | OAuth enumeration ≠ active browser account |
| `/ws/otp` / trade-scoped WebSocket URL | Deriv | session/OTP | n/a | n/a | short-lived | n/a | n/a | **No** | n/a | An OTP/WS URL proves a token, not account identity |

**Assessment:** none of the existing sources independently and securely
establishes that the active DTrader browser session is authenticated to the
**exact intended** Deriv account **and** that the account is DEMO. The strongest
current evidence (the in-page API fetch) is browser-session-scoped and
self-asserted; the HMAC-signed record proves SAT produced the observation, not
that Deriv attests the account. OAuth enumeration does not prove the active
browser account; a browser label or `localStorage` value alone is not
authoritative; an OTP/WS URL does not prove account identity.

**Therefore `DERIV-AUTH-ACCOUNT-BINDING-001` stays OPEN — EXTERNAL** and
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 6. Production readiness verifier assessment

- **Interface/boundary exists** (`demo_account_verification.py`: a verifier
  abstraction; `account_evidence.py`: an evidence judge requiring
  `account_mode_verified` + DOM/API agreement + login-id match; fail-closed).
- **Production verifier: ABSENT.** Default wiring uses
  `NoEvidenceDemoAccountVerifier` → `UNVERIFIED`. No live, genuine production
  verifier is implemented or wired.
- **Mock verifier:** test-only; refused in production wiring (fail-closed).
- **Capability issuance/validation:** `authorization.py` (`AuthorizationPolicy`
  DISARMED default; `AuthorizationGrant` non-serialisable; operator grants
  single-use; arm/disarm generation; persisted ARMED treated as untrusted
  evidence, `load()` always DISARMED). No forged/serialized/copied capability is
  accepted; disarm invalidates outstanding grants; production is fail-closed.
- **Test-only mock isolation:** mock verifier is not reachable from production
  code paths.
- **Exact requirements for a genuine production verifier (not implemented):**
  an independently verifiable, cryptographically bound proof that the active
  browser session is authenticated to the exact intended Deriv account and that
  the account is DEMO, with: (a) an origin/source that Deriv (or an authorized
  party) attests and that SAT/Node can verify **without** trusting page JS or
  `localStorage`; (b) freshness; (c) replay/substitution protection bound to the
  BrowserOwner session generation and the intended target; (d) account-switch
  detection; (e) key custody for any signature; (f) fail-closed on unavailability.
  This is the same open external dependency as Section 5.

---

## 7. Browser and DTrader evidence assessment

- DTrader host validation (`dtrader.deriv.com` / `dsmarttrader.deriv.com`),
  selector compatibility versioning (`dt_account_selector_v1`, fail-closed),
  exact 3-field match (login id + mode + currency), delayed DOM confirmation, no
  blind click/fallback, single BrowserOwner, owner-thread-only, feature-gated
  default OFF, single-flight — all inspected and intact (Stage 3C/3D).
- Browser evidence is **UI/DOM + in-page API observation only**; it is explicitly
  *not* treated as authoritative Deriv identity. Preparation evidence provenance
  is preserved separately; proposal and purchase boundaries remain separate.
- No live browser navigation or Deriv authentication was run during this audit.

---

## 8. Three-family compatibility assessment

- `UP_DOWN` / `RISE_FALL`, `DIGITS` / `DIGIT_MATCH`, `HIGH_LOW` /
  `HIGH_LOW_TICKS` are all represented in `contract_identity.py` /
  `contract_runtime.py` with strict family/type consistency and validation.
- Per the accepted STEP 5 record: `UP_DOWN`/`DIGITS` are mock-verified only;
  `HIGH_LOW` is not execution-authorized. **None has genuine DEMO end-to-end
  evidence.**

---

## 9. Execution safety assessment

- `authorization.AuthorizationPolicy`: DISARMED by default; `load()` always
  returns DISARMED; persisted ARMED is untrusted evidence; grants
  non-serialisable; operator grants single-use; generation invalidates grants;
  atomic disarm-vs-dispatch.
- `execution.EXECUTION_ENABLED = False`; REAL disabled.
- `auto_execution.py` preserves `UNCERTAIN` and prohibits retry.
- Contract monitoring (`contract_monitor.py`), settlement (`settlement.py`),
  reconciliation (`reconciliation.py`), journal durability (`journal.py`,
  `journal_proof.py`), lifecycle feedback all exist.
- **Conditions that would have to be met before a genuine DEMO session could
  ever be separately authorized:** (1) a genuine production readiness verifier
  with authoritative DEMO account identity bound to the active browser session
  (Section 5/6); (2) fresh, stable, exact-match browser observations; (3)
  verified preparation evidence for the chosen family; (4) an explicit,
  separately-authorized operator arm/approval path; (5) all existing safety
  gates satisfied. None of (1) exists today. Execution was not armed.

---

## 10. Simulated-versus-genuine evidence comparison

| Category | What was demonstrated | Evidence kind |
|---|---|---|
| Simulated tests | STEP 5 corrective suites + SAT/MambaFX test suites (2444 SAT tests; MambaFX suites) | **simulated** |
| Test-only mock verification | Mock readiness/verifier used in tests only; refused in production | **mock (test-only)** |
| Browser-only observation | Stage 2/3 BrowserOwner DOM+API observation (in-page, self-asserted) | **browser-only** |
| Genuine authenticated DEMO account evidence | Not established | **NOT DEMONSTRATED** |
| Genuine DTrader preparation | Not demonstrated live | **NOT DEMONSTRATED** |
| Genuine proposal | Not demonstrated | **NOT DEMONSTRATED** |
| Genuine purchase | Not demonstrated (not authorized) | **NOT DEMONSTRATED** |
| Genuine monitoring & settlement | Not demonstrated live | **NOT DEMONSTRATED** |

Simulated testing must not be described as genuine DEMO testing. All existing
end-to-end evidence is `evidence_kind = simulated`, `genuine_demo = false`.

---

## 11. Readiness matrix

| Requirement | Current implementation | Evidence inspected | Status | Missing proof or dependency |
|---|---|---|---|---|
| Unified application stability | MambaFX unified app + supervisors | `satSupervisor.mjs`, `browserOwnerSupervisor.mjs`, `accountSyncOrchestrator.mjs` | VERIFIED | — |
| SAT supervisor | One supervised SAT child, health loop, bounded start/stop | `satSupervisor.mjs` | VERIFIED | — |
| Account synchronization (Stage 3A–4) | Intent→selection→observation→comparison→status→feedback; read-only sync status | `account_selection*.py`, `account_sync_orchestrator.py`, `accountSyncOrchestrator.mjs` | VERIFIED | — |
| Exact browser/account binding | In-page DOM+API observation, self-asserted; HMAC record proves SAT produced it | `execution._live_account_mode_evidence`, `account_identity_evidence.py` | PARTIALLY VERIFIED | Independent cryptographic binding to the exact intended account |
| Authoritative DEMO identity | `NoEvidenceDemoAccountVerifier` → UNVERIFIED | `demo_account_verification.py`, `account_evidence.py` | BLOCKED | `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL |
| Production readiness verifier | Absent (default no-evidence; mock test-only) | `demo_account_verification.py`, `readiness.py` | UNAVAILABLE | Genuine verifier implementation + authoritative identity source |
| Preparation evidence | Preparation lifecycle + evidence provenance; fingerprint binding | `preparation*`, `step2_contract.py`, `journal_proof.py` | PARTIALLY VERIFIED | Genuine DEMO-verified evidence run |
| Three contract-family compatibility | All 3 families represented + validated | `contract_identity.py`, `contract_runtime.py` | VERIFIED (representation) / NOT TESTED (genuine DEMO) | Genuine DEMO per-family evidence |
| Proposal validation | Proposal spec + validation; no live proposal | `purchase_spec.py`, `auto_execution.py` | PARTIALLY VERIFIED | Genuine DEMO proposal not run |
| Purchase boundary | Immutable proposal→purchase binding, identity/journal | `auto_execution.py`, `journal.py` | PARTIALLY VERIFIED | Genuine DEMO purchase not authorized/run |
| Execution authorization | Policy DISARMED default; single-use grants; fail-closed | `authorization.py` | VERIFIED (fail-closed) | Operator arm only after readiness |
| Contract monitoring | Monitor implementation present | `contract_monitor.py`, `monitor.py` | PARTIALLY VERIFIED | Live monitoring not demonstrated |
| Settlement | Settlement implementation present | `settlement.py`, `reconciliation.py` | PARTIALLY VERIFIED | Live settlement not demonstrated |
| Recovery and reconciliation | Durable op store, idempotent recovery, Stage 4 orchestration | `account_selection_recovery.py`, `reconciliation.py` | VERIFIED | — |
| HMAC feedback | Signed feedback with skew + replay store | `feedback.py`, `feedbackReceiver.mjs` | VERIFIED | — |
| Operational observability | Stage 4 sync status, observability, recovery-status endpoint | `account_sync_orchestrator.py`, `server.py` | VERIFIED | — |
| Genuine DEMO end-to-end test capability | Not present | STEP 5 reports (all simulated) | BLOCKED | Genuine DEMO account evidence + authorized live run |

---

## 12. Exact blockers and external dependencies

| # | Blocker | Why it blocks genuine DEMO | Owner | Internal/External | Evidence needed to close | Independent test to close |
|---|---|---|---|---|---|---|
| B1 | `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL | No independent proof that the active browser session is authenticated to the exact intended Deriv account + DEMO | Deriv (external) + SAT/MambaFX integration | **External** (external attestation) with internal integration | A Deriv-attested, SAT/Node-verifiable proof binding the browser session to the exact account + DEMO, with freshness, replay/substitution protection, and key custody | A SAT-side verifier that rejects tampered/copied/stale/replayed/substituted proofs and accepts only a fresh, session-generation-bound, exact-account DEMO proof |
| B2 | No production readiness verifier | Readiness cannot be asserted; default verifier is fail-closed UNVERIFIED | SAT | Internal (blocked by B1) | Genuine verifier consuming B1 proof + fresh Stage B observations | Tests proving fail-closed on missing/forged/stale/mismatched evidence, and success only on valid genuine proof |
| B3 | All E2E evidence simulated | Cannot claim genuine DEMO | SAT/MambaFX | Internal (blocked by B1/B2) | An authorized, genuine DEMO run producing `evidence_kind=genuine_demo` | Authorized live DEMO smoke under operator control, never auto-retried |
| B4 | HIGH_LOW not execution-authorized; UP_DOWN/DIGITS mock-only | Family coverage not genuine-DEMO verified | SAT | Internal (blocked by B1/B2) | Genuine per-family verification | Per-family genuine DEMO tests |
| B5 | Operator authorization path (arm) | Even with readiness, arming requires explicit operator action | SAT/operator | Internal/policy | Explicit separate authorization | Authorization gate tests (single-use, generation-bound, disarm) |

---

## 13. Required remediation in dependency order

1. **B1 (external, first):** obtain an authoritative, independently verifiable
   Deriv account-identity binding for the active browser session (exact account +
   DEMO), with freshness/replay/substitution/account-switch protection and key
   custody. Until then `DERIV-AUTH-ACCOUNT-BINDING-001` stays OPEN and
   `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
2. **B2:** implement the genuine production readiness verifier over B1's proof +
   fresh Stage B observations (fail-closed; mock stays test-only).
3. **B3:** perform an authorized genuine DEMO end-to-end run under explicit
   operator control (no auto-retry of UNCERTAIN).
4. **B4:** per-family genuine DEMO verification for all three families.
5. **B5:** explicit operator arm/approval for the authorized DEMO session only.

Each step depends on the previous; none may be skipped or mocked.

---

## 14. Proposed implementation stages (for separate authorization)

| Stage | Objective | Test gate | Acceptance gate |
|---|---|---|---|
| 5A | Authoritative identity-binding integration (consume B1 proof; verifier interface) | Rejects tampered/copied/stale/replayed/substituted/wrong-account/REAL proofs; accepts only fresh session-bound exact DEMO proof | Independent audit A; `DERIV-AUTH-ACCOUNT-BINDING-001` only closed if every proof requirement is demonstrated |
| 5B | Genuine production readiness verifier (fail-closed; mock isolated) | Fail-closed matrix + success-only-on-genuine tests | Independent audit A; production wiring uses genuine verifier only |
| 5C | Authorized genuine DEMO end-to-end run (operator-controlled) | Live DEMO run produces `evidence_kind=genuine_demo`; UNCERTAIN not retried | Independent audit A; genuine DEMO evidence recorded (still DISARMED outside the authorized run) |
| 5D | Per-family genuine DEMO verification (UP_DOWN, DIGITS, HIGH_LOW) | Per-family genuine DEMO tests | Independent audit A |

No stage may enable REAL trading, fabricate a verifier, or weaken safety gates.

---

## 15. Security and safety assessment

- Every inspected payload preserves `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`,
  `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`, `comparison_is_identity_verification=false`,
  `target_is_verified_identity=false`, `execution_authorized=false`,
  `purchase_capability=false`, `account_binding_status="OPEN — EXTERNAL"`.
- SAT DISARMED; `EXECUTION_ENABLED=False`; REAL disabled; no
  `TestSessionAuthorization`; no mock verifier in production; UNCERTAIN not
  retried; no second Deriv connection/OAuth/BrowserOwner; market data unchanged.
- Account-selection/synchronization never treated as authoritative identity or
  execution authority.

---

## 16. Test evidence inspected

- SAT: 123 test modules; Stage 4 suite (22), Stage 2/3 regression (255), full
  suite (2444 passed per accepted Stage 4 audit). STEP 5 acceptance reports
  (Phase 4/5, corrective) present; all E2E evidence `simulated`, `genuine_demo=false`.
- MambaFX: `accountSyncOrchestrator` (13), Stage A/B + BrowserOwner client (15),
  market-data boundary (34) — all pass per accepted Stage 4 audit.
- No test was modified or newly run to alter verdicts during this audit (audit is
  read-only); no live DEMO test exists.

---

## 17. Explicit scope exclusions (this audit)

No implementation; no execution enablement; no session authentication; no
authorization; no proposal/purchase/trade; no dependency install/config change;
no resolution or pretended resolution of `DERIV-AUTH-ACCOUNT-BINDING-001`; no
production readiness evidence; no `TestSessionAuthorization`; no Stage 5
remediation; no Stage 6.

---

## 18. Final recommendation

**Genuine DEMO readiness is NOT established; the audit recommends keeping
`DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL and `DERIV_ACCOUNT_IDENTITY =
UNAVAILABLE`.** The architecture is safe, fail-closed and operationally
coordinated, but cannot legitimately claim genuine DEMO readiness without an
authoritative identity-binding proof (B1) and a genuine production readiness
verifier (B2).

**Recommended next authorization:** approve **Stage 5A** (authoritative
identity-binding integration) only after the external party provides an
independently verifiable binding proof; do **not** authorize execution arming,
genuine DEMO purchases, or REAL trading.

**STOP.** Audit complete. No implementation. No arming. No genuine DEMO or REAL
trade. No subsequent stage. Await the user's explicit review and separate
implementation authorization.
