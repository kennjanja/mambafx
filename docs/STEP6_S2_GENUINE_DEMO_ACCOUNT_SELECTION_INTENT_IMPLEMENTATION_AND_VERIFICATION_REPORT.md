# STEP 6 — S2 GENUINE DEMO ACCOUNT-SELECTION INTENT
## IMPLEMENTATION AND VERIFICATION REPORT

**Date:** 2026-12-31
**Scope:** S2 — genuine DEMO account-selection intent.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie value, token, HMAC secret or other secret is included
> in this report. Only configuration KEY NAMES, hosts, lengths and state are
> recorded.

---

## 0. Outcome summary (read this first)

**S2 could NOT be executed end-to-end in this environment.** The production
event path exists and is intact (verified in source and by tests), but two
operational prerequisites are absent and **not authorized to be created**:

| # | Missing prerequisite | Evidence |
| --- | --- | --- |
| **P1** | `ACCOUNT_SELECTION_INTENT_SECRET` (the shared HMAC secret that signs and validates the Stage A intent, ≥32 chars) is **not configured** in `.env` | `.env` key list contains no such key; `intent_secret()` resolves to length 0 |
| **P2** | **SAT is not running** (`SUPER_AI_TRADER_PORT` 8765 not listening; no python/server process) — so an intent could not be accepted/persisted | port scan: 8765 not listening |
| **P3** | No **genuine operator selection event** has occurred in the running MFX application (the session-gated `/api/sat/config` returned 401 without an operator session); a fabricated or replayed event is explicitly prohibited | §4 of the authorization; verified 401 |

Consequently: **no intent was constructed, sent, acknowledged, persisted,
matched or evaluated.** Per the authorization ("If that cannot be done safely,
STOP and report that a genuine operator selection event is required. Do not
synthesize or replay a fabricated event"), the workflow was stopped at this
boundary. No account switch, no proposal, no purchase, no execution activation.

---

## 1. Repository baseline and preservation evidence

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 117 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 114 |

Prior S1 evidence verified in both repositories before work:

| Document | SHA-256 | Result |
| --- | --- | --- |
| `STEP6_S1_ACCOUNT_IDENTITY_EVIDENCE_CONTRACT_CORRECTIVE_IMPLEMENTATION_REPORT.md` | `A66F773691DD15B0F5C5973E1A7C9DAB1F6A70998555026922AA1CDACB872591` | MATCH |
| `STEP6_S1_ACCOUNT_IDENTITY_EVIDENCE_CONTRACT_INDEPENDENT_ACCEPTANCE_AUDIT.md` | `37CB63950494608DD46529443DB68FAF84F88B26E60933BA764B64BF5F3F03F8` | MATCH |

No destructive Git operation; nothing staged/committed/pushed/merged/rebased.
All pre-existing modified and untracked files preserved.

Current safety flags (verified): `EXECUTION_ENABLED = False`;
`DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`; `TARGET_IS_VERIFIED_IDENTITY =
False`; `EXECUTION_AUTHORIZED = False`; `PURCHASE_CAPABILITY = False`.
`MAMBAFX_BROWSER_OWNER_ENABLED=1` present in SAT `.env` (from the prior
authorized stage) — left unchanged.

---

## 2. Production event path (traced in source)

```
[MFX account picker <select id="gridAcctPick"
     onchange="gridSelectAccountFromPicker()">]        <- served index.html
  -> gridSessionAuth.js : gridSelectAccountFromPicker()
       -> _gridEmitAccountSelectionIntent(sel.value)
            -> gridAccounts lookup {account_id, account_type, currency}
            -> _gridIntentModeFor(acct)  virtual->demo / real / null
            -> mfxAuthFetch POST /api/sat/account-selection-intent
  -> server.js : /api/sat/* whitelist + session/CSRF gate
  -> satProxy.js : handleAccountSelectionIntent(req,res)
       -> _checkLocal (local + x-mfx-sat-csrf)
       -> body must be intent_type === 'ACCOUNT_SELECTION_INTENT'
       -> forward UNCHANGED to SAT with Authorization: Bearer <MAMBAFX token>
  -> SAT /v1/browser/account-selection-intent
       -> account_selection_intent.AccountSelectionIntentProcessor
       -> HMAC signature + freshness + replay + exact fields
       -> durable PendingTargetStore -> pending_target
```

**Verified production wiring:**
- The served root `index.html` contains the picker `onchange` binding and loads
  `src/trading/gridSessionAuth.js`.
- `window.gridSelectAccountFromPicker = gridSelectAccountFromPicker` (module
  line 295) — so the HTML `onchange` resolves the global.
- `satProxy.js` has `ACCOUNT_SELECTION_INTENT_PATH` and
  `handleAccountSelectionIntent`; `server.js` routes
  `/api/sat/account-selection-intent`.
- SAT `account_selection_intent.py` has `AccountSelectionIntentProcessor` and
  `PendingTargetStore` with HMAC validation, freshness, replay and durable
  persistence.

No parallel implementation was created; no account identifier was invented; no
browser observation was substituted for the MFX-selected account.

---

## 3. Actual operator event evidence

**None.** No Stage A account-selection event was observed or generated:
- The running MFX server (pid 32152, port 62664) is session-gated:
  `GET /api/sat/config` without an operator session → **401**. The operator
  session cookie lives in the operator's browser, which this run did not
  control.
- The MFX account picker requires an actual user selection action; the
  authorization explicitly forbids synthesizing or replaying a fabricated event
  and forbids switching the account to create one.
- Therefore no intent was constructed from a fabricated target.

**Reported state per stage:** Intent constructed = **NO**; intent sent = **NO**;
SAT acknowledged = **NO**; durably accepted = **NO**; matched = **NO**.

---

## 4. Exact account target fields

Because no operator event occurred, **no target fields exist to record**:
`pending_target` is `None`; `sync_status` is `NOT_APPLICABLE`;
`deriv_account_identity` is `UNAVAILABLE`. No value was invented or derived from
browser observation.

---

## 5. BrowserOwner comparison / consistency / readiness

- BrowserOwner: `state STOPPED`, `connected False`, `enabled False` in this
  process (it was not started by this run — starting it was not authorized in
  this stage).
- Consistency policy `check_consistency(prepared={'account_type':'DEMO'})` →
  **`REJECTED` / `prepared_preparation_id_malformed`** (fail closed).
- Readiness: not run (no intent, no live observation) — **`NOT_READY`**.
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` — unchanged.

---

## 6. Exact tests and outcomes

| Command | Result | Kind |
| --- | --- | --- |
| `node --test --test-timeout=20000 tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` (MambaFX) | **9 passed**, 0 failed | offline |
| `python -m pytest tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_s1_account_identity_evidence_contract.py tests/test_step6_stage2_browser_owner.py tests/test_step6_stage4b_assumed_account_consistency.py -q` (SAT) | **133 passed** | offline |

These are **offline/software** tests. They are **not** genuine DEMO evidence and
do not prove an operator event occurred.

**Not run:** any genuine intent delivery, any live SAT acceptance, any
authenticated-session observation in this stage (all blocked by P1–P3).

---

## 7. Safety invariants (verified)

- `EXECUTION_ENABLED = False` ✓
- `TARGET_IS_VERIFIED_IDENTITY = False` ✓
- `EXECUTION_AUTHORIZED = False` ✓
- `PURCHASE_CAPABILITY = False` ✓
- REAL execution prohibited ✓
- No account switch; no DEMO/REAL mode change ✓
- No credential/cookie refresh; no secret requested or exposed ✓
- No second OAuth integration; no second Deriv connection ✓
- No proposal; no purchase; no execution dispatch ✓
- `src/market_data/**` unchanged ✓
- No consistency/readiness gate bypassed ✓

---

## 8. Remaining external identity-binding limitations

- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL` (unchanged).
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` (unchanged).
- Even when S2 completes, a successful intent delivery/acceptance does **not**
  establish authoritative Deriv identity: it records selection intent and
  provenance only. HMAC is integrity, not identity attestation; `MATCHED` is
  observation agreement only.
- Residual risks R1/R8/R9 remain unmitigated; R11 partially reduced only.

---

## 9. Blocker resolution needed before S2 can proceed

| Blocker | Resolution (requires separate authorization) |
| --- | --- |
| **P1** `ACCOUNT_SELECTION_INTENT_SECRET` absent | Provision the shared ≥32-char HMAC secret in both SAT `.env` and the MFX runtime config (same value, server-side only) |
| **P2** SAT not running | Start the existing SAT server (existing `run_server` entrypoint) under the existing config |
| **P3** no operator selection event | Operator performs a genuine selection in the existing MFX picker while logged in (existing session), or an authorized procedure that triggers the genuine event without switching the underlying Deriv account |

No secret was created, no server was started, and no event was synthesized by
this run.

---

## 10. SHA-256 and byte counts

This report is authored byte-identically in:
- `C:\Users\Administrator\mambafx\docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_INTENT_IMPLEMENTATION_AND_VERIFICATION_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S2_GENUINE_DEMO_ACCOUNT_SELECTION_INTENT_IMPLEMENTATION_AND_VERIFICATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA256` and `Length`);
the digest is not embedded so the copies stay byte-identical (recorded in the
transcript).

---

## 11. Next step

Independent, strictly read-only acceptance audit. This report does not
self-certify acceptance. It reports a **blocked S2** (prerequisites P1–P3 not
authorized to create).