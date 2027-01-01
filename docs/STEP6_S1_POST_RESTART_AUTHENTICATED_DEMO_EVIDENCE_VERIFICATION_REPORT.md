# STEP 6 — STAGE 1 — POST-RESTART AUTHENTICATED DEMO EVIDENCE VERIFICATION
## VERIFICATION REPORT
**Date:** 2026-12-31
**Verification window:** 2026-12-31 15:06:33 – 15:10:16 local (UTC+3)
**Task type:** Strictly read-only observation, validation and focused testing.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
> No credential, cookie, token, signing secret, OTP or session identifier is
> included in this report.
---
## 1. Headline outcome — **PARTIALLY VERIFIED: DTrader DEMO session IS present, but signed identity evidence CANNOT be issued (signing secret unavailable)**

The operator's BrowserOwner-managed DTrader DEMO session is **now visible**:
`session_present: true`, page host `dtrader.deriv.com`, `account_mode: DEMO`
(`account_mode_verified: true`), `currency: USD`, owner `abe0445f…`, generation 1.
All safety invariants hold and no intent/switch/proposal/purchase/execution occurred.

However, `GET /v1/browser/identity-evidence` **cannot issue ACTIVE evidence**
because the SAT process does not have the configured HMAC signing secret
`DERIV_IDENTITY_EVIDENCE_SECRET`. The issuer fails closed and returns an
UNSIGNED `UNAVAILABLE` record with `provenance:
unavailable:signing_secret_unavailable` and `revocation: {revoked: true,
reason: signing_secret_unavailable}`. Per the task instruction ("If evidence
cannot be obtained through the existing production path, report the exact reason
and stop"), **no evidence was manufactured, inserted or repaired, no signer
secret was configured, and nothing was restarted.**

| Expected-success criterion | Actual | Result |
| --- | --- | --- |
| `owner_id = abe0445f…` | `abe0445f784540eeaa680ac82f6c3a56` | **PASS** |
| generation = 1 | `1` | **PASS** |
| session present | `session_present: true` | **PASS** |
| login present | **`login_present: false`, `login_id_masked: null`** | **NOT OBSERVED** |
| DTrader host (not home.deriv.com) | `/v1/browser/dtrader-config` → `url_host: dtrader.deriv.com` | **PASS**; `/v1/browser/health` → `url_host: home.deriv.com` (**INCONSISTENT**) |
| account mode DEMO | `account_mode: DEMO`, `account_mode_verified: true` | **PASS** |
| currency valid | `USD` | **PASS** |
| login id consistent across observations | unavailable (`login_id_masked: null`; evidence `login_id: UNAVAILABLE`) | **NOT OBSERVED** |
| no conflicting identity observations | no two conflicting identities observed; absence, not conflict | **PASS (vacuously)** |
| evidence `ACTIVE` | **`UNAVAILABLE`** (`unavailable:signing_secret_unavailable`) | **FAIL** |
| evidence bound to owner + gen 1 | `abe0445f…`, `session_generation: 1` | **PASS (binding only)** |
| evidence fresh / not expired | `observed_at_ms` current, TTL 30 000 ms, fresh at check | **PASS (UNAVAILABLE record)** |
| schema validation | `validate_evidence_schema` → `(True, "ok")` | **PASS** |
| signature verification | all-zero 64-char placeholder; `verify_evidence_signature` → `False`; secret absent | **FAIL** |
| not UNSIGNED/all-zero | **all-zero UNSIGNED placeholder** | **FAIL** |
| provenance genuine | `unavailable:signing_secret_unavailable` (fail-closed) | **N/A (not ACTIVE)** |
| generation 1 not revoked | no revocation row for `abe0445f…:1` | **PASS** |
| generation 0 remains revoked | `abe0445f…:0` `session_generation_reset` @ 14:34:46.506 | **PASS** |
| no stale-generation evidence accepted | none present (evidence table 0 rows) | **PASS** |

**Blocker:** `DERIV_IDENTITY_EVIDENCE_SECRET` is not configured in the running
SAT process (persisted `.env` has no such key; SAT `evidence_secret()` length =
0). This is the documented fail-closed posture
(`STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md` item 6). Whether the
session's `login_present: false` / `login_id_masked: null` and the
`health` vs `dtrader-config` host disagreement are transient observation
inconsistencies during the DTrader SPA load could not be established because
the verification is strictly read-only.

---
## 2. Scope and authorization
Strictly read-only verification of the existing BrowserOwner-managed DTrader
browser session and its account identity evidence. Permitted: read-only
endpoint queries, read-only SQLite copies, approved validators, focused
existing tests, Git status. Not performed: no restart of SAT / BrowserOwner /
MambaFX or any process; no new browser or BrowserOwner session; no account,
mode or currency change; no ACCOUNT_SELECTION_INTENT; no proposal/purchase;
no execution or REAL enablement; no source/config/database/record modification;
no destructive Git operations; no cleaning of historical test debris.

---
## 3. Process and BrowserOwner identity (observed 15:06:33)
| Item | Value |
| --- | --- |
| SAT process | pid **1644** `"C:\Python314\python.exe" -m super_ai_trader` (started 14:34:45) |
| SAT port | 127.0.0.1:**8765** LISTEN |
| MambaFX process | pid **39668** `"C:\Program Files\nodejs\node.exe" server.js` (started 13:18:14) |
| MambaFX port | 127.0.0.1:**8787** LISTEN |
| BrowserOwner browser | pid 13928 (child of 5924) Playwright Firefox, `-profile …\.data\deriv-browser-profile` (started 14:34:48) |
| `owner_id` (all endpoints) | `abe0445f784540eeaa680ac82f6c3a56` |
| `generation` (all endpoints) | **1** |
| `/v1/browser/status` | `state: RUNNING`, `enabled: true`, `connected: true`, `engine: firefox`, `read_only: true`, `purchase_capability: false`, `last_error: null`, `started_at: 1798716886.50` |
No process was restarted or added; the owner and generation are unchanged from
the known baseline (SAT pid 1644 / port 8765, MFX pid 39668 / port 8787,
owner `abe0445f…`, generation 1).

---
## 4. Browser session and DTrader host observations
`GET /v1/browser/session` (three samples at ~15:06:43, 15:06:53, 15:06:55,
`seq` 977, 986, 991, 996):
```json
{"owner_id": "abe0445f784540eeaa680ac82f6c3a56", "generation": 1, "seq": 977,
 "session_present": true, "login_present": false, "login_id_masked": null,
 "observed_at": 1798718803.45}
```
- `session_present: true` (consistent across all samples).
- **`login_present: false` and `login_id_masked: null`** (consistent across all
  samples) — the session is present but no login identifier is reported by the
  session observation.
- Freshness: `observed_at` current at each sample.

Host observations:
| Endpoint | `url_host` | Note |
| --- | --- | --- |
| `/v1/browser/dtrader-config` | **`dtrader.deriv.com`** | `dom_present: true`, `trade_type: null` — genuine DTrader domain, NOT home.deriv.com |
| `/v1/browser/health` | `home.deriv.com` | `state: RUNNING`, `connected: true`, `page_open: true` |
The two observations disagree on `url_host` at the same time (`health` reports
the start/login host; `dtrader-config` reports the DTrader host). Recorded as an
observation inconsistency; not modified or re-observed with state changes.

---
## 5. DEMO / account display observations
`GET /v1/browser/account-display` (three samples, `seq` 979, 988, 993):
```json
{"owner_id": "abe0445f784540eeaa680ac82f6c3a56", "generation": 1, "seq": 979,
 "account_mode": "DEMO", "account_mode_verified": true, "currency": "USD",
 "login_id_masked": null, "observed_at": 1798718804.27}
```
- Account display identifies **DEMO** with `account_mode_verified: true`.
- Currency **USD** (valid, consistent across samples).
- `login_id_masked: null` — no login id is displayed; login id is **not present**
  in any available endpoint response (`session` and `account-display` both null;
  evidence `login_id: UNAVAILABLE`). No conflicting identity was observed; the
  identifier is simply absent.

---
## 6. Identity evidence verification (actual evidence from the existing implementation)
`GET /v1/browser/identity-evidence` (samples at ~15:06:44 / 15:06:58 /
15:07:19):
```json
{
  "schema_version": "mfx.deriv.account_identity.evidence.v1",
  "provider": "DERIV",
  "evidence_id": "33ff98afce7c4685affdb977c837b059",
  "login_id": "UNAVAILABLE",
  "account_mode": "UNVERIFIED",
  "is_virtual": null,
  "currency": null,
  "owner_id": "abe0445f784540eeaa680ac82f6c3a56",
  "session_generation": 1,
  "observation_seq": 980,
  "observed_at_ms": 1798718804902,
  "expires_at_ms": 1798718834902,
  "stable_observation_count": 0,
  "provenance": "unavailable:signing_secret_unavailable",
  "session_status": "UNAVAILABLE",
  "revocation": {"revoked": true, "reason": "signing_secret_unavailable"},
  "signature": "0000000000000000000000000000000000000000000000000000000000000000"
}
```
| Check | Result |
| --- | --- |
| Evidence status is `ACTIVE` | **NO — `UNAVAILABLE`** |
| Belongs to current owner + generation 1 | **YES** (`abe0445f…`, `session_generation: 1`) |
| Fresh and not expired | **YES** (observed 1798718804902, expires +30 000 ms; fresh at check) |
| `validate_evidence_schema` | **`(True, "ok")`** |
| `verify_evidence_signature` (existing configured verifier) | **`False`** — secret absent (len 0); placeholder signature |
| NOT UNSIGNED / all-zero | **NO — it is the all-zero 64-char UNSIGNED placeholder** |
| Provenance genuine / consistent with running BrowserOwner | **N/A** — fail-closed `unavailable:signing_secret_unavailable`; owner/generation bound correctly |
| Generation 1 not revoked | **YES** (no revocation row for `abe0445f…:1`) |
| Generation 0 remains revoked | **YES** (`abe0445f…:0`, `session_generation_reset`, 14:34:46.506) |
| No stale-generation evidence accepted | **YES** — `identity_evidence` table has 0 rows |

**Exact reason evidence cannot be obtained through the production path:**
`IdentityEvidenceIssuer.issue()` (super_ai_trader/account_identity_evidence.py
line 718–720) checks `evidence_secret()`; it is empty (the `DERIV_IDENTITY_EVIDENCE_SECRET`
key is absent from `.env` and the SAT process environment), so it returns
`_bad("signing_secret_unavailable")` → an UNSIGNED `UNAVAILABLE` record. No
evidence was manufactured, inserted or repaired; no replacement evidence was
issued manually; no signer secret was configured.

**Not established (explicit):** ACTIVE observational evidence is **not**
authoritative Deriv identity attestation. `DERIV-AUTH-ACCOUNT-BINDING-001`
remains **OPEN — EXTERNAL**. No claim is made that the MambaFX OAuth identity
and BrowserOwner DTrader identity are cryptographically bound.

---
## 7. Revocation store (read-only copy in %TEMP%; original untouched)
`data/identity_evidence.sqlite3`:
| Subject | Reason | Revoked at (local) | Status |
| --- | --- | --- | --- |
| `abe0445f…:0` | `session_generation_reset` | 2026-12-31 14:34:46.506 | **revoked** |
| `abe0445f…:1` | — | — | **NOT revoked** |
- Only one revocation row exists for this owner (generation-0 reset).
- `identity_evidence` rows: **0**; `identity_observation_anchors` rows: **0**.
- `identity_revocations` total **1878** rows — pre-existing session-scope test
  debris from prior Stage 3/4 suites; not modified, not deleted.

---
## 8. Safety and state verification
| Flag / check | Value | Result |
| --- | --- | --- |
| `EXECUTION_ENABLED` | **False** (SAT `/health`: `execution_enabled: false`) | **CONFIRMED** |
| `REAL_ENABLED` | **False** (no REAL evidence; account_mode DEMO only; REAL disabled posture) | **CONFIRMED** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** (account-selection-status `deriv_account_identity: UNAVAILABLE`) | **CONFIRMED** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** | **CONFIRMED** |
| `EXECUTION_AUTHORIZED` | **False** | **CONFIRMED** |
| `PURCHASE_CAPABILITY` | **False** (status + account-selection-status) | **CONFIRMED** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** | **CONFIRMED** |
| Account-selection intent created | **NO** — `pending_account_target` 0, `selection_intent_events` 0, `selection_intent_nonces` 0; `pending_target: null` | **CONFIRMED** |
| Account switch initiated | **NO** — `browser_switched: false`, `sync_status: NOT_APPLICABLE`, `sync_confirmed: false` | **CONFIRMED** |
| Proposal requested | **NO** | **CONFIRMED (no proposal path invoked)** |
| Purchase submitted | **NO** (`purchase_capability: false`, `read_only: true`) | **CONFIRMED** |
| Contract execution occurred | **NO** | **CONFIRMED** |
| REAL activity occurred | **NO** (account_mode DEMO; REAL disabled) | **CONFIRMED** |
Historical test debris in the databases was **not** cleaned or modified.

---
## 9. Focused regression tests (exact commands, exit codes)
All run from `C:\Users\Administrator\super-ai-trader` with the project venv
(`…\.venv\Scripts\python.exe -m pytest … -q --no-header -p no:cacheprovider`);
suites use mocks and ephemeral ports (`127.0.0.1:0`), no live Deriv interaction.

**Suite 1 — BrowserOwner session/evidence + S1 contract + Corrective 2**
(15:08:47 → 15:08:57 local)
```
pytest tests/test_step6_stage2_browser_owner.py \
       tests/test_step6_stage2_observation_endpoints.py \
       tests/test_step6_stage2_observation_http.py \
       tests/test_step6_stage3_identity_evidence.py \
       tests/test_step6_stage3_identity_http.py \
       tests/test_step6_s1_account_identity_evidence_contract.py \
       tests/test_step6_s1_startup_generation_revocation_corrective2.py \
       -q --no-header -p no:cacheprovider
```
→ **105 passed in 8.26 s**, **exit code 0**, 0 failed.

**Suite 2 — Stage 3/4 account identity, selection, synchronization, Stage 4b
assumed-account-consistency**
(15:09:01 → 15:09:42 local)
```
pytest tests/test_step6_stage3_stage_a_account_selection_intent.py \
       tests/test_step6_stage3_stage_a_account_selection_intent_http.py \
       tests/test_step6_stage3_stage_b_account_selection_comparison.py \
       tests/test_step6_stage3_stage_c_account_selection.py \
       tests/test_step6_stage3_stage_c_account_selection_http.py \
       tests/test_step6_stage3_stage_c_dtrader_selector.py \
       tests/test_step6_stage4_account_sync_orchestration.py \
       tests/test_step6_stage4b_assumed_account_consistency.py \
       tests/test_step6_stage4b_worker_desktop_integration.py \
       -q --no-header -p no:cacheprovider
```
→ **277 passed in 39.77 s**, **exit code 0**, 0 failed.

**Suite 3 — Stage 3 crosslang, recovery hardening, GUI gate, boundary adapters**
(15:09:54 → 15:10:04 local)
```
pytest tests/test_step6_stage3_crosslang.py \
       tests/test_step6_stage3_stage_d_recovery_hardening.py \
       tests/test_step6_stage3_stage_d_recovery_http.py \
       tests/test_step6_b1_production_gui_gate.py \
       tests/test_step6_touch_boundary_adapters.py \
       -q --no-header -p no:cacheprovider
```
→ **94 passed in 8.51 s**, **exit code 0**, 0 failed.

**Total: 476 passed, 0 failed, all exit code 0.** No test or source file was
changed. Environmental limitation: none of these suites exercise the live
Deriv endpoint (by design).

---
## 10. Git and file preservation (observed 15:10:16)
| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 142 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 137 |
- Branch, HEAD, modified and untracked counts are identical to the pre-verification
  state recorded at the previous verification (SAT 10 M / 142 untracked; MFX 37
  M / 137 untracked). No difference before vs after this verification.
- Every existing modified and untracked file preserved; no destructive Git; no
  staging, commit, push, merge or rebase.
- `src/market_data/**`: SAT no tracked change; MFX pre-existing untracked
  `?? src/market_data/` unchanged.
- This verification replaced only the two existing report files in each
  repository (`docs/STEP6_S1_POST_RESTART_AUTHENTICATED_DEMO_EVIDENCE_VERIFICATION_REPORT.md`
  and `…_INDEPENDENT_AUDIT.md`), which were already untracked as of the previous
  verification.

---
## 11. Remaining external identity-binding limitation
- Signed ACTIVE evidence could not be produced because `DERIV_IDENTITY_EVIDENCE_SECRET`
  is not configured in SAT (and not in MFX `.env`). The issuer/verifier remain
  fail-closed by design.
- ACTIVE observational evidence is **not** authoritative Deriv identity
  attestation. `DERIV-AUTH-ACCOUNT-BINDING-001` stays **OPEN — EXTERNAL**; the
  MambaFX OAuth identity and BrowserOwner DTrader identity are **not**
  cryptographically bound.
- `DERIV_ACCOUNT_IDENTITY` remains **UNAVAILABLE**; `TARGET_IS_VERIFIED_IDENTITY`
  remains **False**.
- Login ID was not observable in any read-only endpoint (`login_present: false`,
  `login_id_masked: null`, evidence `login_id: UNAVAILABLE`).

---
## 12. Explicit statement
**No trading action was performed.** No proposal, purchase, contract execution,
account-selection intent, account switch, execution enablement or REAL activity
occurred during this verification. The verification was strictly read-only.

---
## 13. Stop
The expected authenticated signed DEMO evidence is not available (evidence
`UNAVAILABLE`, signing secret missing). Per the stop conditions, the
verification stopped here: nothing was restarted, no recovery or account switch
was attempted, and Stage 2 was not started.