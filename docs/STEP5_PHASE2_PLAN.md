# STEP 5 — PHASE 2: TEST ARCHITECTURE AND IMPLEMENTATION PLAN

Built on Phase 1 evidence. No source modified yet.

## 0. Hard reality established in Phase 1 (drives the design)

- Genuine DEMO **purchase** end-to-end is BLOCKED in the unified app because:
  1. production shell -> `resolveProductionReadinessVerifier()` = UNAVAILABLE
     (no READY, so no SAT submission);
  2. the execution driver (operator/auto-execution) is NOT hosted by the unified
     app (SAT HTTP server only ingests; driver lives in the SAT desktop GUI);
  3. no live authenticated Deriv DEMO session / server-side DEMO evidence.
- Capability registry: only `HIGH_LOW/HIGH_LOW_TICKS` is VERIFIED
  (auto-executable); `UP_DOWN/RISE_FALL` and `DIGITS/DIGIT_MATCH` are
  `IMPLEMENTED_MOCKS_ONLY` (never auto-executable).
- Authoritative DEMO identity (`account_evidence.account_mode_evidence`,
  `execution._live_account_mode_evidence`) exists and is fail-closed but only
  runs on a live Playwright browser thread.

Therefore STEP 5 delivers:
- **A. Cross-repo SIMULATED end-to-end lifecycle harness** for all three
  families, driving the real unified shell + real SAT server up to
  instruction ingestion and back through signed feedback, with the purchase
  boundary represented by an explicitly-labelled **simulated executor** (never
  labelled genuine DEMO).
- **B. A server-side, authoritative DEMO account-verification boundary** that
  reports **UNAVAILABLE** (fail-closed) when no authoritative evidence source
  exists — NOT a fabricated verifier — plus a bounded **test-session
  authorization** object that can only ever confirm a *verified DEMO* identity
  and can never promote to REAL.
- **C. Failure/recovery coverage** for the full scenario matrix, using the
  existing simulated execution/recovery services.
- **D. Genuine DEMO purchase: BLOCKED** — no live session performed; no fake
  evidence; documented as the remaining blocker.

## 1. Test architecture (layers)

| Layer | Location | Boundary | Labelled |
|---|---|---|---|
| L1 Unit | existing SAT/MFX unit suites | pure logic | n/a |
| L2 Component integration | existing | single module + fakes | simulated |
| L3 Cross-repository integration | `tests/integration/step5_*.test.mjs` (MFX) + `tests/test_step5_*.py` (SAT) | real MXF server + real SAT server over loopback | simulated |
| L4 Simulated end-to-end | `tests/integration/step5E2eSimulated.test.mjs` | full lifecycle, **purchase via SimulatedDemPurchaseExecutor** | simulated (explicit) |
| L5 Genuine DEMO account | BLOCKED | requires live browser + hosted driver + READY | BLOCKED |

Rule: every artifact carries `evidence_kind` in
{`unit`,`simulated`,`offline`,`genuine_demo`}. A simulated adapter MUST stamp
`evidence_kind: "simulated"` and `genuine_demo: false`. No code path may
relabel.

## 2. DEMO verification architecture (authoritative, fail-closed, no fabrication)

Design (server-side, SAT):

- A `DemoAccountVerifier` protocol with a single authoritative method that
  returns an evidence dict equivalent to
  `account_evidence.account_mode_evidence(...)` output:
  `{ source, account_mode, account_mode_verified, api_account_mode,
     api_login_id_present, active_login_id_present, login_id_matches,
     api_account_currency, url_account_mode, dom_account_mode }`.
- Rules (reusing existing `verified_demo_evidence`): DEMO only when
  `account_mode=="DEMO" && account_mode_verified && dom=="DEMO" &&
  api=="DEMO" && login_id_matches`. REAL always wins; anything else → refuse.
- Currency check: `api_account_currency == expected_currency`.
- Freshness: evidence carries an acquisition timestamp; reject if older than a
  bounded TTL; require two stable consecutive observations with the same
  login id before authorizing (switch detection).
- **Unavailable state:** a default `NoEvidenceDemoAccountVerifier` returns
  `account_mode: "UNAVAILABLE"` → `verified_demo_evidence == False` → any
  purchase is refused. This is the explicit blocked state (no Playwright, no
  live session) — NOT a fake "DEMO".
- **Test-session authorization:** a bounded, expiring, revocable
  `TestSessionAuthorization` { session_id, login_id, currency, issued_at,
  expires_at, revoked, evidence_kind:"genuine_demo" } that can only be minted
  from a *verified DEMO* evidence object, is single-account, and never encodes
  REAL. It is a predicate, never an execution authority.

These are new, additive modules; they do NOT weaken or replace existing gates.

## 3. End-to-end lifecycle architecture (simulated purchase boundary)

```
MAMBAFX PREDICTION (strategy output, stake owned by strategy)
 -> CANONICAL INSTRUCTION (strategy adapter)
 -> PREPARATION (PreparationManager, mock verifier in test mode)
 -> READY (test-mode readiness verifier ONLY; production stays UNAVAILABLE)
 -> SAT INGESTION (POST /v1/instructions; validated, execution_status=NOT_EXECUTED)
 -> PROPOSAL (SAT proposal record; simulated)
 -> DURABLE PROPOSAL ID (persisted before any purchase)
 -> IMMUTABLE PURCHASE BINDING (proposal_id <-> instruction_id, hash)
 -> SIMULATED DEMO PURCHASE (SimulatedDemPurchaseExecutor; labelled simulated)
 -> CONTRACT VERIFICATION (contract_id from simulated response)
 -> MONITORING
 -> SETTLEMENT
 -> AUTHENTICATED FEEDBACK (HMAC-signed; replay-protected)
 -> MAMBAFX LIFECYCLE DISPLAY (/api/unified/lifecycle; session-gated)
```

Each boundary: input, output, durable record, failure handling defined in the
harness; `evidence_kind="simulated"`.

## 4. Contract-family architecture

- **UP_DOWN / RISE_FALL**: RISE & FALL; CALL/PUT normalized; fingerprint
  includes family/type/direction; simulated proposal+purchase+settle.
- **DIGITS / DIGIT_MATCH**: target_digit 0–9 (loop all 10); exactly 1 tick;
  canonical `parameters.target_digit`; digit-sensitive fingerprint; duplicate
  protection; simulated lifecycle. (Registry says mock-only → never
  auto-executed; harness keeps purchase simulated.)
- **HIGH_LOW / HIGH_LOW_TICKS**: HIGH & LOW; selected_tick 1–5; 5 ticks;
  proposal+purchase binding; simulated lifecycle.

## 5. Failure / recovery scenario matrix

Validated by simulated executor + existing recovery services:
account missing / REAL / switched / currency-mismatch / stale; preparation
expired; fingerprint mismatch; duplicate instruction; duplicate proposal id;
conflicting proposal response; purchase timeout; UNCERTAIN (never auto-retried);
missing contract id; contract id mismatch; monitoring interruption; settlement
interruption; feedback bad signature; feedback replay; supervisor crash; app
restart; DB recovery.

## 6. Evidence & acceptance

- Test IDs: `S5-<layer>-<family>-<nn>`.
- Evidence: JSON per test with ids (preparation_id, instruction_id,
  idempotency_key, fingerprint, proposal_id, purchase_id?, contract_id?,
  lifecycle transitions, settlement, feedback verification, recovery outcome),
  `evidence_kind`, `genuine_demo:false`, redacted logs (no secrets/PII).
- Result classes: PASS/FAIL/SKIP/BLOCKED.
- Regression commands: SAT `pytest`; MFX per-suite `node --test`.
- Acceptance: all simulated layers PASS; genuine DEMO remains BLOCKED and is
  reported as such (not as success).

## 7. Proposed changes (repository / file / purpose / safety / tests / rollback)

New, additive only; pre-edit SHA-256 backups preserved.

### SAT (`C:\Users\Administrator\super-ai-trader`)
- `super_ai_trader/demo_account_verification.py` — NEW: authoritative
  DEMO-verification protocol + `NoEvidenceDemoAccountVerifier` (UNAVAILABLE) +
  `verified_demo_evidence` reuse + `TestSessionAuthorization`. Safety: fail-closed,
  REAL wins, bounded TTL, single-account. Tests: `tests/test_step5_demo_account_verification.py`.
- `super_ai_trader/simulated_demo_executor.py` — NEW: `SimulatedDemPurchaseExecutor`
  producing proposal→purchase→contract→monitoring→settlement records and signed
  feedback payloads, ALWAYS `evidence_kind="simulated"`. Safety: cannot touch
  Playwright/deriv; not wired into auto_execution. Tests:
  `tests/test_step5_simulated_lifecycle.py`.
- Tests for family matrix + failure/recovery on the simulator
  (`tests/test_step5_family_matrix.py`, `tests/test_step5_failure_recovery.py`).
- Rollback: delete the new files (no existing file changed).

### MambaFX (`C:\Users\Administrator\mambafx`)
- `tests/integration/step5E2eSimulated.test.mjs` — NEW: runs unified shell in a
  test mode (mock readiness verifier) + real SAT server (or simulated SAT when
  Python unavailable), drives prediction→preparation→READY→SAT ingest→
  simulated purchase→feedback→`/api/unified/lifecycle`; asserts `evidence_kind`
  simulated, REAL never enabled, one execution authority, UNCERTAIN non-retry.
- `tests/integration/step5LegacyIsolation.test.mjs` — NEW: re-assert legacy
  fences hold under STEP 5 (no new purchase path).
- No changes to `server.js`/`index.html`/`src/**` unless a narrowly justified
  test hook is required (documented before applying).
- Rollback: delete new test files.

### Dependencies
- None added. No Playwright install/use.

**PHASE 2 GATE: PASSED (architecture + plan documented and checked against Phase 1).**
