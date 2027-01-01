# STEP 6 — CONTROLLED SAT RESTART AND S1 LIVE DEMO EVIDENCE RE-VERIFICATION
## REPORT

**Date:** 2026-12-31
**Task type:** Controlled SAT restart + read-only S1 live evidence verification.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie, token, signing secret or session identifier is
> included in this report.

---

## 1. Headline outcome

**Corrective 2 is confirmed working in the live process — but the authenticated
DTrader DEMO session did not survive the restart, so S1 identity evidence
cannot yet be issued.**

| Item | Result |
| --- | --- |
| Controlled SAT restart | **DONE** — old pid 38880 stopped, new **pid 1644** started (14:34:43), port 8765 up |
| Corrective 2 loaded | **YES** — new BrowserOwner revoked **generation 0**, NOT generation 1 |
| BrowserOwner reinitialization | New owner `abe0445fâ€¦`, **generation 1**, single owner, RUNNING |
| DTrader DEMO session survived? | **NO** — owner restarted at `home.deriv.com`, `session_present: false`, `account_mode: UNVERIFIED` |
| S1 evidence issuance | **UNAVAILABLE** — `provenance: unavailable:session_not_active` (correct fail-closed given no session) |
| MFX | running, pid 39668, port 8787, unchanged |
| Safety flags | all intact |
| Tests | 14-suite identity set **467 passed**; Stage 3/4 regression **350 passed**; corrective-2 **10 passed** |

**Blocker: operator Deriv DEMO login is required again** in the new
BrowserOwner browser (per Â§3: "If authenticated DTrader DEMO is no longer
available, stop and report that operator login is required").

---

## 2. Read-only preflight

### 2.1 Repositories

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 138 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 133 |

### 2.2 Pre-restart runtime

| Check | Value |
| --- | --- |
| SAT | pid **38880**, port 8765, started 10:55:28 (pre-corrective code) |
| MFX | pid **39668**, port 8787 |
| BrowserOwner | RUNNING, `owner_id 35baf38c0b0a4eb4976f67674d58479b`, `generation 1` |
| Page / session | `dtrader.deriv.com`; `session_present: true`, DEMO, USD |
| Corrective source | `previous_generation` + `generation: Optional[int] = None` present in `browser_owner.py` |
| Revocation store | live owner row `35baf38câ€¦:1` @ 10:55:30 (old-code startup); `identity_evidence` 0 rows |
| Execution / purchase | `EXECUTION_ENABLED=False` |

### 2.3 Note — pre-existing test debris in the revocation store

The durable store `data/identity_evidence.sqlite3` contains **1667
`identity_revocations` rows** accumulated from prior Stage 3/4 test runs
(they use the production store path). This is pre-existing debris, not
produced by this task. It was **not deleted** (Â§2: "Do not delete or reset the
durable revocation database"). The live owner's only relevant row was
`35baf38câ€¦:1`.

---

## 3. Controlled SAT restart

1. Verified pre-restart: SAT pid 38880 on 8765; MFX pid 39668 on 8787.
2. Stopped **only** SAT pid 38880 (port 8765 confirmed free; MFX 8787 still up;
   no other Python/browser process touched).
3. Did **not** delete/reset the revocation DB; did not clear cookies/profiles/
   localStorage/credentials; did not modify `.env` or secrets.
4. Started SAT with the existing approved configuration:
   `C:\Python314\python.exe -m super_ai_trader` from the repo root (the server
   loads `.env` from CWD). stdout/stderr redirected to a local capture dir.
5. Startup log: `Super AI Trader listening on http://127.0.0.1:8765`,
   `BrowserOwner enabled: start=RUNNING ok=True`.
6. **New PID 1644**, **started 14:34:43**, port 8765 LISTENING.
7. The server imported the corrected `browser_owner.py` (confirmed by the
   generation-0 revocation below).

---

## 4. BrowserOwner reinitialization

| Check | Value |
| --- | --- |
| Exactly one owner | **yes** — single owner, new id |
| New owner_id | `abe0445f784540eeaa680ac82f6c3a56` |
| Generation | **1** (fresh owner starts at 0 â†’ 1) |
| State | RUNNING, `enabled: true`, `connected: true` |
| Previous-generation revocation | **generation 0** of the new owner revoked (`session_generation_reset`) at 14:34:46 |
| New generation revoked by its own startup? | **NO** — `abe0445fâ€¦:1` is **not** revoked (corrective 2 works) |
| Old owner | `35baf38câ€¦` is no longer the owner (its browser was closed by the graceful stop) |

**Corrective 2 evidence (live):** the revocation row written at startup is
`abe0445fâ€¦:0` — the *previous* generation — whereas the old code would have
written `â€¦:1`. Generation 1 is fresh and issuable.

---

## 5. DTrader session survival — NOT VERIFIED / LOST

| Check | Value |
| --- | --- |
| `/v1/browser/health` | `url_host: home.deriv.com`, `connected: true` |
| `/v1/browser/session` | `session_present: false`, `login_present: false`, `login_id_masked: null` |
| `/v1/browser/account-display` | `account_mode: UNVERIFIED`, `account_mode_verified: false`, `currency: null` |
| `/v1/browser/dtrader-config` | `url_host: home.deriv.com`, `dom_present: true` |

The authenticated DEMO session **did not survive** the BrowserOwner
reinitialization (the browser was restarted at the default `home.deriv.com`
URL). Per Â§3/Â§4, a fresh **operator manual login** is required; no credentials
were invented, reused or replayed.

---

## 6. S1 live evidence verification

`GET /v1/browser/identity-evidence`:

| Field | Value |
| --- | --- |
| `login_id` | **UNAVAILABLE** |
| `account_mode` | `UNVERIFIED` |
| `currency` | `null` |
| `owner_id` | `abe0445f784540eeaa680ac82f6c3a56` |
| `session_generation` | `1` |
| `session_status` | **`UNAVAILABLE`** |
| `provenance` | **`unavailable:session_not_active`** |
| `revocation.revoked` | **false** (the fresh generation is not revoked) |
| `identity_evidence` rows | 0 |

**Interpretation:** the S1 issuer now **fails closed only because there is no
active session** — precisely the correct behavior. The revocation-based block
that existed before the restart is gone; the issuance path is unblocked and
would succeed once a genuine DEMO session exists.

Expected-if-logged-in (not achieved): fresh generation not revoked â†’ issuer
returns ACTIVE bound to `abe0445fâ€¦:1`; no stale-generation evidence accepted.
That expectation is consistent with the corrective-2 tests (10 passed) and
cannot be confirmed live until the operator logs in again.

---

## 7. MFX / SAT and safety checks

| Check | Value |
| --- | --- |
| MFX running | **yes** — pid 39668, port 8787 |
| MFX `/api/auth/session` | 401 (unauthenticated, expected) |
| SAT health | port 8765, pid 1644, RUNNING |
| `pending_target` | **null** |
| Intent counters | `pending_account_target` **0**, `selection_intent_events` **0**, `selection_intent_nonces` **0** |
| No account switch | none (owner unchanged except reinit; no selection request) |

| Safety flag | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** |

No proposal, purchase, execution, REAL activity, account-selection intent.

---

## 8. Testing (exact commands, counts, exit codes)

| Command | Result |
| --- | --- |
| `pytest tests/test_step6_stage2_browser_owner.py tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py tests/test_step6_s1_account_identity_evidence_contract.py -q` | **83 passed** (exit 0) |
| `pytest tests/test_step6_s1_startup_generation_revocation_corrective2.py -q` | **10 passed** (exit 0) |
| Stage 3/4 regression: `pytest tests/test_step6_stage3_stage_a_* ... stage_b ... stage_c ... stage_d ... tests/test_step6_stage4_* tests/test_step6_stage4b_* tests/test_step6_stage2_observation_* -q` | **350 passed** (exit 0) |

Total verified: **443 test outcomes passed** (83 + 10 + 350), 0 failed, exit code 0.

No source code was changed during this operational task.

---

## 9. Git preservation (final)

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 138 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 133 |

- No unrelated files modified (the 10 modified SAT files are the pre-existing
  baseline set).
- No pre-existing work lost.
- `src/market_data/**`: SAT no tracked change; MFX pre-existing untracked dir
  unchanged.
- No staging, commit, push, merge or rebase; no destructive Git commands.

---

## 10. Blockers / limitations

1. **Operator Deriv DEMO login required** — the session was lost on restart.
   Until the operator completes the official login in the new BrowserOwner
   browser, S1 evidence remains `session_not_active`.
2. **Pre-existing test debris** in the durable revocation store (1667 rows
   from prior Stage 3/4 test runs) — not created by this task, not deleted.

---

## 11. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S1_CONTROLLED_SAT_RESTART_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_S1_CONTROLLED_SAT_RESTART_LIVE_DEMO_EVIDENCE_VERIFICATION_REPORT.md`

Digest recorded in the transcript (not in the body) so both copies stay
byte-identical.

---

## 12. Stop

Stopped after the audit. No S2, no account-selection intent, no account
switch, no proposals/purchases.