# STEP 6 — S2 GENUINE OPERATOR DEMO ACCOUNT-SELECTION EVENT
## OPERATIONAL VERIFICATION REPORT

**Date:** 2026-12-31
**Scope:** Attempted S2 operational verification of a genuine DEMO
account-selection event through the existing MFX account picker.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No secret, signature material, setup token, password or session token is
> included in this report.**
>
> **OUTCOME: FAIL-CLOSED — STOPPED BEFORE THE OPERATOR EVENT.**
> Two independent fail-closed conditions blocked the procedure at §3 and §4 of
> the authorization. No operator event was performed, no intent was generated or
> delivered, no account was switched, and no execution path was touched.

---

## 1. Baseline and preservation evidence

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 127 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 123 |

The SAT repository's tracked-modified set is unchanged from the P4/S2
operational baselines (same 10 files: `account_evidence.py`,
`auto_execution.py`, `browser.py`, `desktop.py`, `gui/services.py`,
`lifecycle.py`, `server.py`, `step2_contract.py`, `store.py`,
`tests/test_step2_preparation_contract.py` — 1316 insertions, 7 deletions).
The MFX tracked-modified set is likewise unchanged (same 37 files).

No destructive Git command was used (no `reset`, `clean`, `checkout`,
`restore`, `stash`). Nothing was staged, committed, pushed, merged or rebased.

### 1.1 Runtime baseline

| Component | Evidence |
| --- | --- |
| SAT process | `python.exe -m super_ai_trader`, pid **38880**, started 2026-12-31 10:55:28 |
| SAT port 8765 | **LISTENING** (127.0.0.1) |
| MFX process | `node.exe server.js`, pid **8200**, started 2026-12-31 12:27:39 |
| MFX port 8787 | **LISTENING** (127.0.0.1) |
| MFX playwright driver | node pid **38348** (spawned by SAT, started 10:55:36) |

### 1.2 Environment configuration presence (values never displayed)

| File | Keys present (names only) |
| --- | --- |
| SAT `.env` | `ACCOUNT_SELECTION_INTENT_SECRET`, `DERIV_BROWSER`, `DERIV_URL`, `MAMBAFX_API_TOKEN`, `MAMBAFX_BROWSER_OWNER_ENABLED`, `MAMBAFX_INSTRUCTION_INGEST_ENABLED`, `SUPER_AI_TRADER_HOST`, `SUPER_AI_TRADER_PORT`, `SUPER_AI_TRADER_TOKEN` |
| MFX `.env` | `ACCOUNT_SELECTION_INTENT_SECRET`, `MAMBAFX_API_TOKEN`, `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED`, `MAMBAFX_PROXY_HOST`, `MAMBAFX_PROXY_PORT`, `SUPER_AI_TRADER_ALLOWED_HOSTS`, `SUPER_AI_TRADER_BASE_URL`, `SUPER_AI_TRADER_TIMEOUT_MS` |

Presence only was checked; no value was printed, logged or written to a report.
`ACCOUNT_SELECTION_INTENT_SECRET` was never read into a variable displayed
anywhere in this session.

Relevant non-secret configuration values: `DERIV_BROWSER=firefox`,
`DERIV_URL=https://home.deriv.com/dashboard/home`,
`MAMBAFX_BROWSER_OWNER_ENABLED=1`, `SUPER_AI_TRADER_HOST=127.0.0.1`,
`SUPER_AI_TRADER_PORT=8765`.

### 1.3 Accepted P4 evidence verification

| Artifact | SHA-256 | Expected | Result |
| --- | --- | --- | --- |
| `docs/STEP6_P4_SERVER_SIDE_ACCOUNT_SELECTION_INTENT_SIGNING_CORRECTIVE_IMPLEMENTATION_REPORT.md` | `7E1DC2B73095A31983105CF24277E0D0721A6DEEA5CFB3570C572A3BEE21006C` (10 456 bytes) | prefix `7E1DC2B7…` | **MATCH** |
| `docs/STEP6_P4_SERVER_SIDE_ACCOUNT_SELECTION_INTENT_SIGNING_INDEPENDENT_ACCEPTANCE_AUDIT.md` | `A99D07E98B6C5AF62E385995197696E41D150BD57E17A8D6BC80CD0A5B070C36` (5 975 bytes) | exact | **MATCH** |

The implementation hash prefix recorded in the P4 report matches the full
digest on disk. Both artifacts are present in both repositories.

---

## 2. Blocking finding A — fresh MFX login is not achievable (STOP, §3)

The MFX server was restarted at 2026-12-31 12:27:39 with a **new in-memory
authentication state** and **no persisted account**.

Evidence (read-only probes against the MFX application interface):

| Probe | Result |
| --- | --- |
| `GET http://127.0.0.1:8787/api/auth/session` | **401** `{"ok":false,"authenticated":false}` |
| `GET http://127.0.0.1:8787/api/sat/config` (session-gated) | **401** |
| `POST http://127.0.0.1:8787/api/auth/setup` without `X-MFX-Setup: 1` | **403** `missing_setup_header` (gate works; no credentials supplied) |
| `POST http://127.0.0.1:8787/api/auth/login` with a placeholder credential | **401** `invalid_credentials` |
| `C:\Users\Administrator\AppData\Local\MambaFX\auth.sqlite` | `accounts` count **0**; `auth_state` empty; `auth_audit` empty |

Source-level confirmation of the intended flow (`mambafx/src/auth/service.mjs`,
`router.mjs`, `server.js:715-722`):

- First-run setup uses a **one-time bootstrap token generated at startup**,
  printed **only to the local terminal**, stored **only as a hash in memory**,
  valid **30 minutes**, and consumed atomically.
- The console output of the restarted MFX process (pid 8200) is **not
  recoverable**: the writing process has no attached console file and its
  parent shell (pid 13528) has exited. No log file contains the token.
- The 30-minute window from the 12:27:39 restart expired before this session
  began.
- There is no MFX web login/setup UI in `index.html`; the MFX application
  identity is established only via the `/api/auth/*` router API.

**Conclusion (blocking):** the fresh login required by §3 cannot be completed
through any supported local application interface without the one-time setup
token, which is unrecoverable and expired. Re-running the setup flow would
require restarting the MFX server to mint a new token, which is outside the
authorization. Per §3: *"If login or session establishment fails, STOP and
report the issue."*

---

## 3. Blocking finding B — no authenticated DTrader DEMO observation (§4)

Independently of the MFX login block, the existing BrowserOwner is **not**
observing an authenticated DTrader account, so the §4 pre-event target
comparison cannot be satisfied.

| SAT BrowserOwner observation (bearer-authenticated, read-only) | Value |
| --- | --- |
| `/v1/browser/health` | `state: RUNNING`, `connected: true`, `page_open: true`, `url_host: home.deriv.com`, `engine: firefox` |
| `/v1/browser/status` | `owner_id: 35baf38c0b0a4eb4976f67674d58479b`, `generation: 1`, `enabled: true`, `read_only: true`, `purchase_capability: false` |
| `/v1/browser/session` | `session_present: false`, `login_present: false`, `login_id_masked: null` |
| `/v1/browser/account-display` | `account_mode: UNVERIFIED`, `account_mode_verified: false`, `currency: null`, `login_id_masked: null` |
| `/v1/browser/dtrader-config` | `url_host: home.deriv.com`, `trade_type: null`, `dom_present: true` |
| `/v1/browser/identity-evidence` | `login_id: UNAVAILABLE`, `account_mode: UNVERIFIED`, `currency: null`, `provenance: unavailable:session_not_active`, `session_status: UNAVAILABLE`, `revocation.revoked: true` |

The BrowserOwner page is on the Deriv **home dashboard**, not on the DTrader
trade interface, and the live DOM+API evidence path reports
`session_not_active`. `observe_account_identity()` / the S1 issuer therefore
fail closed to a signed `UNAVAILABLE` record.

A read-only inspection of the Firefox profile (`cookies.sqlite`,
localStorage `https+++dtrader.deriv.com`) shows stale DTrader storage
(`active_loginid` → a `DOT…` DEMO login id, currency `USD`) that the live
BrowserOwner evidence path does **not** treat as an active session. Per the
accepted contract, localStorage/DOM leftovers are **not** authoritative
identity and must not be promoted to an observation. No account switch,
navigation, or credential action was performed to try to remedy this.

**Conclusion (blocking):** there is no current, fresh, authenticated DTrader
DEMO observation to compare against the MFX picker selection. Per §4: *"If the
current MFX and DTrader accounts do not match, STOP."* (Here the DTrader side
is `UNVERIFIED/UNAVAILABLE`, so no match can be established.)

### 3.1 Additional pre-event observations

| Check | Result |
| --- | --- |
| Stage A pending target before event | `pending_target: null` |
| `pending_account_target` rows in `data/account_selection_intent.sqlite3` | **0** |
| `selection_intent_events` rows | **0** |
| `selection_intent_nonces` rows | **0** |
| `sync_state` | `SELECTION_INTERRUPTED` |
| `observing match` | `observation_match: NO_TARGET` |
| `comparison_result` | `NO_TARGET` / `reason: no_accepted_target` |
| `interrupted_operation_count` | **37** at baseline, **38** after the session (pre-existing recovery state, unrelated to this run) |
| `selection_state` | `DISABLED`, `selection_enabled: false` |
| BrowserOwner single-owner | `generation: 1`, state events only `STOPPED→STARTING→RUNNING`; single owner id |

No pending target existed from a previous event — that part of §4 is satisfied,
but the MFX/DTrader account match precondition is not.

---

## 4. Genuine operator event — NOT PERFORMED

| Step | Status |
| --- | --- |
| A. Operator event occurred | **NOT PERFORMED** (blocked at §3/§4) |
| B. MFX browser emitter invoked | **NO** |
| C. MFX server accepted request | **NO** |
| D. Server generated signed intent | **NO** |
| E. SAT received the signed intent | **NO** |
| F. SAT verified HMAC | **NOT EXERCISED** |
| G. SAT freshness/nonce/sequence/replay | **NOT EXERCISED** (store still empty) |
| H. SAT durably persisted `pending_target` | **NO** — store has 0 rows |
| I. SAT acknowledgement | **NOT APPLICABLE** |

The production path
(`MFX picker → gridSelectAccountFromPicker → _gridEmitAccountSelectionIntent →
POST /api/sat/account-selection-intent → satProxy.handleAccountSelectionIntent
→ _p4ValidateTarget → _p4IntSecret → 12-field intent → _p4SignIntent →
POST SAT /v1/browser/account-selection-intent → AccountSelectionIntentProcessor
→ PendingTargetStore`) was **not** invoked. No event was fabricated,
programmatically triggered, replayed or manually posted.

No intent secret was read, no signature was produced, and no HTTP request was
sent to the Stage A endpoint in this session. (An unauthenticated GET probe of
`/api/sat/config` and `/api/sat/account-selection-intent` returned 401, as
expected; no POST was attempted.)

---

## 5. Exact target comparison — NOT POSSIBLE

| Field | `pending_target` | Observed DTrader |
| --- | --- | --- |
| `login_id` | — (no target) | `UNAVAILABLE` |
| `mode` | — | `UNVERIFIED` |
| `currency` | — | `null` |

No strict-type comparison can be made because neither side has a value. The
demand that
`pending_target.login_id == observed_dtrader.login_id`,
`pending_target.mode == DEMO` and
`pending_target.currency == observed_dtrader.currency` is therefore
**UNSATISFIED**, but not violated: it was never reached.

---

## 6. Consistency and readiness — not run

The observational policy and readiness workflow are only meaningful after a
durable intent acceptance. With `pending_target: null` the accepted services
report:

| Surface | Result |
| --- | --- |
| `account-selection-comparison` | `comparison_result: NO_TARGET`, `stability_result: INSUFFICIENT`, `freshness_status: UNKNOWN`, `reason: no_accepted_target` |
| `account-sync-status` | `sync_state: SELECTION_INTERRUPTED`, `intent_accepted: false`, `observation_match: NO_TARGET`, `selection_current_valid: false` |
| `identity-evidence` | `session_status: UNAVAILABLE`, `provenance: unavailable:session_not_active` |

The accepted policy meaning is preserved unchanged:

- MATCHED / assumed consistency is **not** authoritative Deriv identity
  attestation.
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- No REAL readiness is claimed.

---

## 7. Fail-closed conditions encountered

| § | Condition | Encountered | Action |
| --- | --- | --- | --- |
| 3 | MFX login failure / missing session | **YES** — no setup token, 401 on session | STOP |
| 4 | Account mismatch (MFX vs DTrader) | **YES** — DTrader `UNVERIFIED/UNAVAILABLE` | STOP |
| 4 | BrowserOwner unavailable | No — RUNNING, connected, single owner |
| 4 | Non-DEMO account | Not reached |
| 6 | Memory of HMAC/replay | Not reached |
| 8 | Persistence failure | Not reached (store empty) |
| 9 | Unexpected navigation / execution path | **None** — no navigation, no execution path |

Per §8, *"Do not retry uncertain event delivery automatically"* — no delivery
was attempted, so nothing was retried. No second event was fabricated.

---

## 8. Safety invariants (verified)

| Invariant | Evidence |
| --- | --- |
| `EXECUTION_ENABLED = False` | imported at runtime: `execution.EXECUTION_ENABLED == False` |
| `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` | imported at runtime: `account_selection.DERIV_ACCOUNT_IDENTITY == "UNAVAILABLE"` |
| `TARGET_IS_VERIFIED_IDENTITY = False` | reported `false` by all live SAT payloads |
| `EXECUTION_AUTHORIZED = False` | reported `false` by all live SAT payloads |
| `PURCHASE_CAPABILITY = False` | reported `false` by all live SAT payloads |
| REAL execution | prohibited, not attempted |
| Account switching | none |
| DEMO/REAL switching | none |
| Proposals / purchases | none |
| Execution dispatch / purchase capability minting | none |
| Autonomous trading | none |
| Stake / strategy behavior | unchanged |
| Second OAuth integration / second Deriv connection | none |
| `src/market_data/**` | SAT: no tracked change; MFX: pre-existing untracked directory unchanged |

---

## 9. Offline tests and exact outcomes

> Offline regression suites (synthetic fixtures). **Not** genuine operator,
> DEMO, or runtime evidence.

| Command | Result |
| --- | --- |
| `pytest tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_stage3_stage_a_account_selection_intent_http.py tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py tests/test_step6_s1_account_identity_evidence_contract.py tests/test_step6_stage2_browser_owner.py tests/test_step6_stage2_observation_endpoints.py tests/test_step6_stage2_observation_http.py tests/test_step6_stage4b_assumed_account_consistency.py -q` | **170 passed** in 14.64 s |
| `pytest tests/test_step6_stage3_stage_b_account_selection_comparison.py tests/test_step6_stage3_stage_c_account_selection.py tests/test_step6_stage3_stage_c_account_selection_http.py tests/test_step6_stage3_stage_c_dtrader_selector.py tests/test_step6_stage3_stage_d_recovery_hardening.py tests/test_step6_stage3_stage_d_recovery_http.py tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py tests/test_step6_stage4_account_sync_orchestration.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | **263 passed** in 40.10 s |
| `pytest tests/test_authorization.py tests/test_step2_preparation_contract.py tests/test_step6_b1_production_gui_gate.py -q` | **160 passed** in 10.07 s |
| `pytest tests/ -q -k "isolation or real or authorization or worker_desktop"` (broad sweep) | **185 passed, 1 failed** |
| `node --test tests/integration/step6P4ServerSideIntentSigning.test.mjs tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` (MFX) | **20 passed, 0 failed** |

**The single broad-sweep failure** is
`tests/test_recovery_integration.py::RecoveryIntegrationTests::test_startup_never_arms_authorization`,
which raises `ServiceStateError: browser_owner_already_active` because the live
SAT BrowserOwner (pid 38880) holds the cross-process browser profile mutex.
This is the accepted fail-closed single-owner guard behaving correctly under a
live owner — **not** a code regression and **not** a safety failure. It is an
environment-contention artifact of running the suite while the operational
BrowserOwner is active. The same test does not exercise anything in the S2
event path.

Offline suites exercise contracts; they do **not** constitute genuine operator
or authenticated DEMO observation evidence, and no offline result was used as
proof of an operator event.

---

## 10. Remaining external identity-binding limitations

Unchanged and unresolved:

| ID | Status |
| --- | --- |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| Authoritative Deriv identity attestation | unavailable |

`MATCHED` or assumed consistency is an observation outcome only, never
authoritative identity. No S2 outcome authorizes a subsequent execution stage.

---

## 11. What is required to resume S2 (for the operator)

1. **MFX application identity** — complete a fresh first-run setup/login on the
   MFX application interface, which requires the one-time setup token printed
   to the MFX server console on its restart (valid 30 minutes). A fresh restart
   of the MFX server mints a new token; the current token is unrecoverable.
2. **Authenticated DEMO DTrader session** — establish (or restore) a genuine
   authenticated DEMO session in the existing single BrowserOwner, on DTrader
   (not the home dashboard), via the existing supported interface.
3. Then re-run the S2 authorization from the pre-event target verification.

Neither step was performed here. No credential, cookie or session manipulation
was attempted.

---

## 12. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_EVENT_OPERATIONAL_VERIFICATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_EVENT_OPERATIONAL_VERIFICATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`). The digest is recorded in the transcript and not embedded in the
body, so the two copies stay byte-identical.

---

## 13. Stop condition

**STOPPED at §3 (MFX login) and §4 (DTrader DEMO observation).**
No operator event was performed. No intent was generated, signed, delivered or
persisted. No account was switched. No proposal, purchase, execution
activation, autonomous trading or REAL activity occurred. Independent
acceptance audit follows.