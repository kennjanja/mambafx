# STEP 6 — S2 OPERATIONAL PREREQUISITE PROVISIONING AND RECOVERY REPORT

**Date:** 2026-12-31
**Scope:** provision P1 (intent HMAC secret), start P2 (existing SAT server),
verify P3 (MFX session/path readiness), stop at the operator-event boundary.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No secret value is included in this report.** Only presence, length and
> an in-memory equality check are recorded.

---

## 1. Baseline and preservation evidence

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 117 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 114 |

Pre-flight runtime: MFX server up (pid 32152, port 62664); SAT **not** running
(8765 free); no python server process. All pre-existing modified/untracked
files preserved; no destructive Git operation; nothing staged/committed/pushed.

---

## 2. P1 — HMAC secret provisioning (status: PROVISIONED, not displayed)

| Check | Result |
| --- | --- |
| Variable name | `ACCOUNT_SELECTION_INTENT_SECRET` |
| Existed before | **No** in either environment (verified both `.env` files) |
| Generation | one locally generated cryptographically secure random value (`secrets.token_hex(32)` → 64 hex chars) |
| Length | ≥32 (64) ✓ |
| Hardcoded in source | **No** |
| Written to Git-tracked files | **No** — appended to SAT `.env` and MFX `.env` (both untracked config) |
| Same value in both environments | **Yes** — verified by in-memory equality check, value never printed |
| Existing keys preserved | **Yes** — append-only; SAT `.env` original keys intact (checked first/last lines and key list) |
| File permissions | best-effort restricted (`chmod` 0600 — may be a no-op on Windows) |
| Reused unrelated credential | **No** |

**No value was displayed, logged, written to a report or transmitted.**

---

## 3. P2 — SAT server start and health evidence

| Check | Result |
| --- | --- |
| Startup mechanism | existing package entrypoint `python -m super_ai_trader` (no parallel server) |
| Port 8765 available before start | **Yes** (no listener) |
| Existing instance running before start | **No** |
| Started | **Yes** — pid 38880 |
| Port 8765 listening | **Yes** |
| `GET /v1/health` | **404** (no such route) |
| `GET /v1/browser/account-selection-status` | **200** — payload: `pending_target: null`, `sync_status: NOT_APPLICABLE`, `deriv_account_identity: UNAVAILABLE`, `execution_authorized: false`, `purchase_capability: false` |
| `GET /v1/browser/account-selection-intent` | **404** (route is POST-only — expected) |
| `POST /v1/browser/account-selection-intent` with `{}` | **400** (validation rejected) |
| Auth loaded (bearer) | **Yes** — the above required the SAT bearer token |
| HMAC configuration loaded | **Yes** — intent secret now resolves (length ≥32) in the SAT process |
| Execution enabled | **No** |

**No proposal or purchase endpoint was invoked; no test purchase created.**

---

## 4. Stage A endpoint availability — and a NEW blocking finding

The Stage A intent endpoint is registered and enforcing validation. However,
**an empirical probe showed the current MambaFX→SAT intent path cannot satisfy
it**:

| Probe | Result |
| --- | --- |
| `POST /v1/browser/account-selection-intent` with `{"account_id","account_type","currency"}` (exactly what `_gridEmitAccountSelectionIntent` sends) | **400** — rejected |
| SAT required body (source) | a **signed** intent: `signal_type`, `event_id`, `source_generation`, `event_seq`, `issued_at_ms`, `account_id`, `account_type`, `currency`, `nonce`, `signature` (HMAC-SHA256 over the canonical payload) |

**Finding (call it P4):** the MambaFX browser emitter posts only the three
target fields; `satProxy.handleAccountSelectionIntent` forwards the body
**unchanged** without signing; and no MambaFX production module computes an
HMAC signature. **Therefore a genuine operator picker event would currently be
rejected by SAT with 400.**

The intent secret is now provisioned on both sides, so a signing step *could*
work — but no signing code exists in the MFX production path. `satProxy` holds
the shared secret in `process.env` but does not use it to sign. The signing
helper exists only in `accountSelectionIntent.mjs`, which is not invoked by
production code.

**This is a code gap (not a config gap), and fixing it is not in this
authorization's scope** (this task authorizes secret provisioning, server start
and verification — not implementing new signing behaviour).

The endpoint remained fail-closed: `pending_target` is still `null` after the
probe.

---

## 5. MFX session and route readiness (P3)

| Check | Result |
| --- | --- |
| MFX server running | **Yes** — pid 32152, port 62664 |
| Account-selection intent route registered in server whitelist | **Yes** (`/api/sat/account-selection-intent`) |
| `satProxy` handler present (`ACCOUNT_SELECTION_INTENT_PATH`, `handleAccountSelectionIntent`) | **Yes** |
| account picker served (`gridAcctPick`, `onchange="gridSelectAccountFromPicker()"`) | **Yes** (root `index.html`) |
| `window.gridSelectAccountFromPicker` global exposure | **Yes** |
| `_gridEmitAccountSelectionIntent` wired to the picker | **Yes** |
| CSRF / local-session gate | **Enforced** — `GET /api/sat/config` returned **401** without an operator session |
| Bearer forwarding to SAT preserved | **Yes** |
| SAT acknowledgement distinguishes delivery vs acceptance | **Yes** — `accepted` requires SAT `ok === true` |
| Existing MFX process picked up the new secret | **No** — MFX reads `.env` at startup (server.js:25); the running process (pid 32152) started before the secret existed. A restart would be needed for it to see the secret. |

---

## 6. Operator event boundary

## **OPERATOR_ACTION_REQUIRED = TRUE**

The infrastructure is verified, but **two things must happen before a genuine
operator event can succeed**:

1. **The operator performs a genuine selection** in the existing MFX account
   picker for the intended already-selected DEMO account (no account switch
   required). No synthetic event was created and the picker was not clicked on
   the operator's behalf.
2. **P4 must be resolved first** (see §4): the MFX production path does not
   sign the intent, so SAT would reject the genuine event with 400. This needs a
   separate corrective authorization.

Until both are addressed, S2 acceptance cannot complete.

---

## 7. Tests and exact outcomes (offline — not runtime evidence)

| Command | Result |
| --- | --- |
| `node --test --test-timeout=20000 tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` | **9 passed** |
| `python -m pytest tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_s1_account_identity_evidence_contract.py tests/test_step6_stage2_browser_owner.py tests/test_step6_stage4b_assumed_account_consistency.py tests/test_authorization.py tests/test_step2_preparation_contract.py -q` | **273 passed in 17.15 s** |

**Runtime observations (not tests):** SAT healthy on 8765; intent endpoint
live and reject-validating; `pending_target` null; MFX on 62664 session-gated.

No synthetic intent was used as proof of operator-event success.

---

## 8. Execution and REAL safety invariants (verified)

- `EXECUTION_ENABLED = False` ✓
- `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"` ✓
- `TARGET_IS_VERIFIED_IDENTITY = False` ✓
- `EXECUTION_AUTHORIZED = False` ✓
- `PURCHASE_CAPABILITY = False` ✓
- REAL execution prohibited ✓
- No account switch; no DEMO/REAL change ✓
- No credential/cookie refresh; no secret exposed ✓
- No second OAuth integration / Deriv connection ✓
- No proposal; no purchase ✓
- `src/market_data/**` unchanged (tracked diff = 0) ✓

---

## 9. Remaining blockers

| ID | Blocker | Type | Needed |
| --- | --- | --- | --- |
| **P4** | MambaFX production path does not HMAC-sign the intent → SAT rejects (`400`); signature helper exists but is not wired into production | **code gap** | separate corrective authorization (sign in `satProxy` or emit the full signed intent from the browser module) |
| **P3** | No genuine operator selection event yet | operator action | operator selects in the existing MFX picker |
| — | MFX process must be restarted to see the newly provisioned secret | operational | restart under appropriate authorization |
| — | `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` | external | unchanged; even a completed S2 would not resolve this |

---

## 10. SHA-256 and byte counts

This report is authored byte-identically in:
- `C:\Users\Administrator\mambafx\docs\STEP6_S2_OPERATIONAL_PREREQUISITE_PROVISIONING_AND_RECOVERY_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S2_OPERATIONAL_PREREQUISITE_PROVISIONING_AND_RECOVERY_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA256` and `Length`);
digest not embedded so the copies stay byte-identical (recorded in transcript).

---

## 11. Stop condition

Stopped after infrastructure verification. No synthetic intent generated; no
operator account-selection event performed; no account switch; no proposal or
purchase; no execution activated. Awaiting the operator's genuine MFX
account-picker event — and resolution of P4 under separate authorization.