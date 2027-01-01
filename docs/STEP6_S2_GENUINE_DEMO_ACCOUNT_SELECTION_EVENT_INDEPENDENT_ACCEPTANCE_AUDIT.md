# STEP 6 — S2 GENUINE OPERATOR DEMO ACCOUNT-SELECTION EVENT
## INDEPENDENT ACCEPTANCE AUDIT

**Date:** 2026-12-31
**Audit type:** Strictly read-only, independent of the implementation report.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No secret, signature, setup token, password or session token is included
> in this report.**

---

## 1. Formal verdict

### **C — REJECTED**

**Blockers:**

| ID | Blocker | Class | Where |
| --- | --- | --- | --- |
| **B-1** | Fresh MFX login cannot be completed. The MFX application-identity account store is empty (0 accounts) and the one-time first-run setup token is unrecoverable and expired. `GET /api/auth/session` → 401; `POST /api/auth/login` → 401 `invalid_credentials`. No supported local login/setup UI exists other than the `/api/auth/*` API guarded by the one-time setup token. | **Operational / authorization boundary** | §3 of the authorization |
| **B-2** | No current authenticated DTrader DEMO observation exists. The single BrowserOwner is RUNNING on `home.deriv.com` (home dashboard, not DTrader) and the live DOM+API evidence path reports `session_not_active` → `session_present: false`, `account_mode: UNVERIFIED`, `login_id: UNAVAILABLE`, `currency: null`. The §4 MFX-vs-DTrader target match precondition therefore cannot be established. | **Operational / external session** | §4 of the authorization |

Because both conditions are §8 fail-closed STOP conditions and were reached
*before* the genuine operator event, no S2 acceptance is possible. The audit
rejects acceptance **as of this run** — not because anything went wrong, but
because the required prerequisites were absent and the procedure correctly
stopped rather than fabricating an event.

**No fabrication, no bypass, no retry and no unauthorized remediation occurred.**
The verdict is **C** for *this* S2 attempt; it does not imply any code defect in
the accepted P4/B2/S1/Stage 3/4B implementations, all of which the audit finds
sound.

---

## 2. Independent verification method

The audit did not rely on the implementation report. Each claim was re-derived
from first-hand read-only evidence: `git` state, live HTTP probes against
127.0.0.1:8765 (Bearer-authenticated, from `.env` without displaying the token)
and 127.0.0.1:8787, and read-only SQLite copies of the SAT intent store and the
MFX auth database. No file was modified except writing this audit report and
the implementation report. No browser navigation, click, credential entry or
POST to the Stage A endpoint was performed by the auditor.

---

## 3. Genuine operator event evidence — NONE

| Claim in report | Independent verification | Result |
| --- | --- | --- |
| Operator event occurred | SAT `pending_account_target` rows = **0**; `selection_intent_events` = **0**; `selection_intent_nonces` = **0** | **CONFIRMED: no event** |
| MFX emitter invoked | No row touched, no request exercised | **CONFIRMED: not invoked** |
| SAT received signed intent | Intent store empty; `/v1/browser/account-selection-status` → `pending_target: null` | **CONFIRMED: not received** |
| No manual/synthetic POST | Auditor issued no POST; existing state pre-dates the session (store mtime 2026-12-23 12:51) | **CONFIRMED** |

Per §6, HTTP success or transport delivery is not acceptance; here neither
delivery nor acceptance exists. The required target equality
(`pending_target.login_id == observed_dtrader.login_id`, `mode == DEMO`,
`currency == observed_dtrader.currency`) is **not satisfiable** — it was never
reached, and no fabricated values were substituted.

---

## 4. Production event path — verified in source, not exercised

The accepted production path exists and was inspected read-only:

- `mambafx/src/trading/gridSessionAuth.js`: `gridSelectAccountFromPicker`
  calls `_gridEmitAccountSelectionIntent(sel.value)`; the emitter derives
  `{account_id, account_type, currency}` from the loaded account list and
  POSTs to `BACKEND_URL + "/api/sat/account-selection-intent"` via
  `mfxAuthFetch` (session + CSRF).
- `mambafx/server.js`: `/api/sat/*` is behind the session+CSRF gate; the
  whitelist includes `/api/sat/account-selection-intent`.
- `mambafx/src/integration/satProxy.js`: `handleAccountSelectionIntent` →
  `_p4ValidateTarget` (strict 3-field) → `_p4IntSecret` (fail-closed 503) →
  12-field intent with fresh `event_id`/`nonce`/server time/`event_seq` →
  `_p4SignIntent` (canonical JSON + HMAC-SHA256) → POST
  `SAT /v1/browser/account-selection-intent` with Bearer.
- `super_ai_trader/server.py`: `POST /v1/browser/account-selection-intent` →
  `ingest_account_selection_intent` (Bearer + HMAC).
- `super_ai_trader/account_selection_intent.py`: `AccountSelectionIntentProcessor`
  validates schema → signature → freshness/skew → `resolve_and_record`
  (single BEGIN IMMEDIATE transaction: nonce replay, event_id conflict,
  ordering) → durable `pending_account_target`.

**Result: path verified structurally; not exercised.** No evidence of any
invocation during this run.

---

## 5. HMAC validation — not exercised (source sound)

The HMAC contract was verified in source (`canonical_json` sorted/compact,
HMAC-SHA256 hex; `verify_intent_signature` over the exact received payload).
The offline P4/B2 suites (20 passed) confirm JS↔Python canonical-HMAC
interoperability. No live signature was produced or verified in this run
because no intent was sent. **Not a failure; simply not reached.**

---

## 6. SAT durable acceptance — NONE

- `pending_target`: **null**
- `sync_status`: `NOT_APPLICABLE`, `sync_confirmed: false`
- `browser_switched: false`, `execution_authorized: false`,
  `purchase_capability: false`
- Persistence store: 0 rows in all three tables.

No durable acceptance exists. The audit confirms the absence of a false
`accepted` acknowledgement.

---

## 7. Exact account target comparison — NOT SATISFIABLE

| Field | `pending_target` | Observed DTrader |
| --- | --- | --- |
| `login_id` | — (null) | `UNAVAILABLE` |
| `mode` | — | `UNVERIFIED` |
| `currency` | — | `null` |

No strict-type comparison can be made. The comparison service independently
reports `comparison_result: NO_TARGET`, `stability_result: INSUFFICIENT`,
`freshness_status: UNKNOWN`, `reason: no_accepted_target`.

The audit also independently re-checked the DTrader observation:

| Observation | Value |
| --- | --- |
| `/v1/browser/health` | `state: RUNNING`, `connected: true`, `page_open: true`, `url_host: home.deriv.com`, `engine: firefox` |
| `/v1/browser/session` | `session_present: false`, `login_present: false`, `login_id_masked: null` |
| `/v1/browser/account-display` | `account_mode: UNVERIFIED`, `account_mode_verified: false`, `currency: null` |
| `/v1/browser/identity-evidence` | `login_id: UNAVAILABLE`, `session_status: UNAVAILABLE`, `provenance: unavailable:session_not_active`, `revocation.revoked: true` |

A read-only inspection of the Firefox profile found stale DTrader localStorage
(a `DOT…` demo login id, currency `USD`) that the accepted evidence path does
**not** treat as an active session. The audit agrees this must not be promoted
to an observation.

---

## 8. Readiness result — not run

No readiness workflow was executed because no durable intent exists.
`account-sync-status` independently reports: `sync_state: SELECTION_INTERRUPTED`,
`intent_accepted: false`, `observation_match: NO_TARGET`,
`selection_current_valid: false`, `selection_state: DISABLED`,
`interrupted_operation_count: 38` (pre-existing recovery state),
`recovery_attempts: 160`.

The accepted policy meaning is intact: MATCHED/assumed consistency is not
authoritative identity. `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`,
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. No REAL readiness is claimed.

---

## 9. No account switch or execution activity — CONFIRMED

| Check | Independent evidence |
| --- | --- |
| No browser navigation / account switch | BrowserOwner state events only `STOPPED→STARTING→RUNNING`; `browser_switched: false`; `navigation_result: null` in sync status |
| No execution activity | `data/executions.sqlite3` latest `created_at` = **2026-12-15T19:18:08Z** (predates this session); all rows `VALIDATED` / `NOT_EXECUTED`; no new rows |
| No proposal / purchase | No proposal or purchase endpoint invoked; no purchase capability minted |
| `EXECUTION_ENABLED = False` | runtime import confirmed |
| `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` | runtime import confirmed |
| `TARGET_IS_VERIFIED_IDENTITY = False` | all live payloads `false` |
| `EXECUTION_AUTHORIZED = False` | all live payloads `false` |
| `PURCHASE_CAPABILITY = False` | all live payloads `false` |
| `src/market_data/**` | SAT: no tracked change; MFX: pre-existing untracked dir unchanged |

---

## 10. Repository preservation — CONFIRMED

| Repo | Branch | HEAD | Staged | Modified | Untracked (start → now) |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 127 → 128 (+1 report) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 123 → 124 (+1 report) |

HEAD unchanged. Tracked-modified sets unchanged. No destructive Git command
observed. The only new files are the two byte-identical S2 reports.

---

## 11. P4 accepted evidence — independently verified

| Artifact | SHA-256 | Bytes | Status |
| --- | --- | --- | --- |
| P4 implementation report (both repos) | `7E1DC2B73095A31983105CF24277E0D0721A6DEEA5CFB3570C572A3BEE21006C` | 10 456 | **MATCH** |
| P4 independent audit (both repos) | `A99D07E98B6C5AF62E385995197696E41D150BD57E17A8D6BC80CD0A5B070C36` | 5 975 | **MATCH** |

Implementation-report SHA-256 prefix `7E1DC2B7` matches; audit SHA-256 matches
exactly.

---

## 12. Offline tests — independently reviewed

The implementation report records: 170 passed (Stage A intent/S1/BrowserOwner/
assumed-consistency), 263 passed (Stage 3B–3D/identity/sync/worker-desktop),
160 passed (authorization/step2/B1 GUI gate), 20 passed (MFX P4/B2 node tests),
plus 1 failure in a broad sweep
(`test_recovery_integration.py::test_startup_never_arms_authorization`) caused
by the live BrowserOwner holding the single-owner mutex
(`browser_owner_already_active`).

The audit confirms this failure is expected fail-closed single-owner behavior
while the operational BrowserOwner is running — not a regression and not in the
S2 event path. Offline results are not operator-event evidence.

---

## 13. Verdict rationale

**Why C, not B:** a conditional acceptance would imply the event path is
verified and only remediation remains. Here the verification was never reached
— the prerequisites for the genuine operator event are absent (§3 login
blocked, §4 DTrader observation unavailable). Per §12, *"If B or C, explain the
blockers and STOP."*

**What is sound:** the accepted P4 signing implementation, the B2 production
emitter path, the S1 identity-evidence contract, the Stage 3A–3D request and
recovery mechanics, the assumed-account-consistency policy and the safety
invariants all check out at source and in offline tests. The audit finds **no**
code defect.

**What remains to resume S2 (operator action):**
1. Run/complete a fresh MFX first-run setup using the one-time setup token
   printed to the MFX server console on its restart (30-minute validity) —
   requires a restart to mint a new token, which is outside this authorization.
2. Establish a genuine authenticated **DEMO** DTrader session in the existing
   single BrowserOwner (on DTrader, not the home dashboard) through the
   supported interface.
3. Re-run the S2 authorization from the pre-event target verification (§4).

---

## 14. Stop

**STOPPED after the independent audit. Verdict C — REJECTED (blocked at §3 and
§4).** No genuine operator event was performed; no intent generated, signed,
delivered or persisted; no account switched; no proposal, purchase, execution
activation, autonomous trading or REAL activity. A successful S2 outcome would
authorize no subsequent execution stage — and none occurred here.

---

## 15. SHA-256 and byte counts

This audit report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_EVENT_INDEPENDENT_ACCEPTANCE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_EVENT_INDEPENDENT_ACCEPTANCE_AUDIT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA-256` and
`Length`). The digest is recorded in the transcript and not embedded in the
body, so the two copies stay byte-identical.

---

### Appendix — S2 operational verification report identity (audited artifact)

| Location | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_EVENT_OPERATIONAL_VERIFICATION_REPORT.md` | `576F67BA55777BC32E999D87276076EF6E0293EA65F50D104783AB17BAA6B67C` | 18 120 |
| MambaFX `docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_EVENT_OPERATIONAL_VERIFICATION_REPORT.md` | `576F67BA55777BC32E999D87276076EF6E0293EA65F50D104783AB17BAA6B67C` | 18 120 |

Byte-identical across both repositories (verified).