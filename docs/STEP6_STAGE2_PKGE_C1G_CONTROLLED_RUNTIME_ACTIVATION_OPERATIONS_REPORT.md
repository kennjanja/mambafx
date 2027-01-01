# STEP 6 — STAGE 2 — PKG-E C1-G
# CONTROLLED RUNTIME ACTIVATION AND LIVE IDENTITY-EVIDENCE VERIFICATION
# OPERATIONS REPORT

- Date (UTC): 2026-12-31
- Scope: C1-G only (operational; no source, test, `.env`, Git or account changes)
- Baseline: C1-D A / C1-CV A / C1-B A
- Verdict: see §12; independent audit: `STEP6_STAGE2_PKGE_C1G_INDEPENDENT_RUNTIME_ACCEPTANCE_AUDIT.md`

---

## 1. OBJECTIVE AND BASELINE

Activate the accepted C1-B (SAT) and C1-D (MambaFX) dedicated identity-evidence
credential integration at runtime:

1. Load `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` into SAT.
2. Load the same credential into MambaFX.
3. Enable the MambaFX identity-evidence feature (`MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`).
4. Verify authenticated SAT retrieval.
5. Verify MambaFX validation/classification.
6. Confirm no execution/purchase authority.
7. Preserve the BrowserOwner DEMO session if possible.
8. Stop; no account switch, no trading operation.

No credential was generated, rotated, revoked, displayed, copied or modified.
Both `.env` files were not modified.

## 2. STAGE A — READ-ONLY PRE-ACTIVATION AUDIT

### 2.1 Repository state (confirmed against accepted baseline)

| | Branch | HEAD | modified | untracked | staged |
|---|---|---|---|---|---|
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 10 | 294 | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 37 | 227 | 0 |

Branches and HEADs match the accepted baseline exactly. Untracked counts later
grew by 2 in each repo only because the C1-D reports were written (baseline
audit was before C1-D deliverables existed).

- C1-D deliverable hashes re-confirmed byte-identical across both repos
  (`…B9EC4E6A…` implementation / `…FAE16EEB…` audit), matching the accepted baseline.
- MFX `server.js` SHA-256 `BF19E19D…BF0186` and C1-D test `D540EC16…68BB1C` match the
  C1-D report exactly → **no unexpected source change since C1-D acceptance**.
- SAT `server.py` unchanged since acceptance; no SAT source change.

### 2.2 Environment files (values never printed)

| | Definitions of `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | Format | Identical across both | Git-ignored | Tracked |
|---|---|---|---|---|---|
| SAT `.env` | 1 | 128-hex, valid | yes | yes | no |
| MFX `.env` | 1 | 128-hex, valid | yes | yes | no |

- Value fingerprint (SHA-256 prefix of value only, not the value): reported by
  C1-CV as `BFA29895…4427686` — unchanged; verified identical in both files.
- `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` was NOT defined in either `.env`.
- Both `.env` mtime `2026-12-31T19:45:59.763Z` — unchanged throughout C1-G.

### 2.3 Runtime before C1-G

| Component | PID | Port | Started (UTC) | Health |
|---|---|---|---|---|
| SAT | 30520 | 8765 | 2026-12-31T19:43Z | 200 `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}` |
| MambaFX | 24820 | 8787 | 2026-12-31T19:59Z | up; `/api/auth/session` → 401 (unauthenticated) |

**Both processes predate the provisioning (`.env` written 19:45:59Z) and the C1-D
source change (server.js 21:21:45Z); SAT 30520 also predates C1-B. It was
confirmed empirically:** on the old SAT process the **global** `SUPER_AI_TRADER_TOKEN`
was still **accepted (200)** by `/v1/browser/identity-evidence` — i.e. the running
process had not loaded the C1-B dedicated-auth implementation and credential.

### 2.4 BrowserOwner state BEFORE restart (recorded)

| Field | Value |
|---|---|
| Owner ID | `91f791df…93` |
| Generation | 1 |
| Session present | **false** |
| Login present | **false** |
| Page open | **false** (browser connected, on `dtrader.deriv.com`) |
| Account mode / currency observation | UNVERIFIED |
| DTrader DEMO session authenticated | **NO** |

The BrowserOwner session was **absent before C1-G started anything** (the
browser tab had closed earlier). The last persisted identity evidence row dates
to 2026-12-31T17:27Z (pre-provisioning).

### 2.5 Source / configuration inspection

- SAT has the C1-B dedicated-token auth (`server.py` `authorized_identity_evidence`
  used only by `GET /v1/browser/identity-evidence`, 401 for wrong/absent token,
  403 non-loopback, 405 non-GET).
- MFX has the C1-D implementation (only resolver reads `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`;
  no fallback; fail-closed; no capability added).
- No purchase capability introduced; SAT remains sole execution authority.
- No change needed to source or configuration → Stage A gate passed after the
  runtime determination of §4.3.

## 3. TIMELINE (UTC, 2026-12-31)

| Time | Action |
|---|---|
| 21:41Z | Stage A audit complete |
| 21:43:31Z | Stop SAT PID 30520 (only that PID) |
| 21:43:48Z | Start SAT (new PID 38068), health OK |
| 21:44Z | SAT credential-scope checks passed; BrowserOwner session observed **PRESENT** again |
| 21:45Z | Stop MFX PID 24820 |
| 21:45:52Z | Start MFX (PID 31536), health OK; token absent from logs |
| 21:46:45Z | Stop MFX 31536; start MFX (PID 27604) at 21:46:52Z with `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` in process env |
| 21:48–21:56Z | Stage E checks (SAT direct + MFX route auth) |
| 22:00Z | Final state captured; reports written |

(Precise start/stop timestamps are in the process creation times and capture
logs listed in §10.)

## 4. STAGE B — CONTROLLED SAT RESTART

- Old PID **30520** stopped via `Stop-Process -Id 30520 -Force` (only that PID;
  no unrelated Python processes touched). Port 8765 freed.
- Started with the established mechanism: `python -m super_ai_trader`,
  cwd `C:\Users\Administrator\super-ai-trader`, logs captured to
  `.data\sat_restart_capture\sat_startup_c1g.log` / `.err.log` (0 bytes; SAT logs
  to its own logger).
- New PID **38068**, port **8765**, `/health` → `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}`.
- Credential loaded (confirmed via the process environment: `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`
  present, length 128 — value not shown; `SUPER_AI_TRADER_TOKEN` present for its own routes).
- No token value in any startup log.

### 4.1 SAT endpoint authentication result (new process)

| Call | Result |
|---|---|
| `GET /v1/browser/identity-evidence` + dedicated token | **200** (accepted) |
| `GET /v1/browser/identity-evidence` + global `SUPER_AI_TRADER_TOKEN` | **401** (rejected) |
| `GET /v1/browser/identity-evidence` + `MAMBAFX_API_TOKEN` | **401** (rejected) |
| `GET /v1/browser/identity-evidence` no token | **401** (rejected) |
| `GET /v1/browser/status` + global token | 200 (global auth still works) |
| `GET /v1/browser/session` + global token | 200 (global auth still works) |
| `GET /v1/browser/status` + dedicated token | **401** |
| `GET /v1/browser/session` + dedicated token | **401** |
| `POST /v1/instructions` + dedicated token | **401** |
| `POST /v1/executions` + dedicated token | **401** |

→ Dedicated credential remains restricted to the identity-evidence endpoint;
global SAT auth still works on its existing routes.

### 4.2 BrowserOwner after SAT restart

The BrowserOwner session **recovered** (the persistent browser profile reopened
the `dtrader.deriv.com` page on restart, same as the earlier S1 controlled
restart):

| Field | After restart |
|---|---|
| Owner ID | `91f791df…93` |
| Generation | 1 |
| Session present | **true** |
| Login present | **true** |
| Page open | **true** (dtrader.deriv.com) |
| Account mode | DEMO (`is_virtual: true`), currency USD |
| DTrader DEMO authenticated | **YES** |

Honest note: the session was **already lost before C1-G** (§2.4) and was
**restored by the restart** — it was not "preserved continuously". It is now
authenticated.

## 5. STAGE C — CONTROLLED MAMBAFX RESTART

- Old PID 24820 stopped (`Stop-Process -Id 24820 -Force`, only that PID;
  SAT 38068 not touched).
- Started `node server.js`, cwd `C:\Users\Administrator\mambafx`, logs captured
  to `.data\mfx_restart_capture\`.
- Intermediate PID 31536 (flag not yet enabled) — health OK.
- Final active PID **27604**, port **8787**, launched with
  `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` in the **process environment only**.
- MFX stdout/stderr logs contain **no** credential value (checked by substring match).
- MFX auth configuration/database **not** touched, not reset: `%LOCALAPPDATA%\MambaFX\auth.sqlite`
  still has 1 operator account (`kennedy_operator`), unchanged.
- No OAuth/account-selection settings changed.
- SAT was **not** restarted again in Stage C/D.
- RT env of PID 27604: `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`, `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`
  present (len 128), `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1` (pre-existing), no
  `SUPER_AI_TRADER_TOKEN`, no `EXECUTION_ENABLED`, no `REAL_ENABLED`.

## 6. STAGE D — FEATURE ACTIVATION

- Only `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` was enabled.
- Mechanism: process-scoped environment variable on the MFX launcher (the
  established safe runtime mechanism documented in `docs\PHASE12_INSTRUCTION_ONLY.md`:
  `$env:...
  =1` before launch). **No `.env` or persistent configuration file was modified.**
- Confirmed on the running MFX process (PID 27604) env block: flag `=1`.
- Not enabled: account-selection automation, execution, purchase, REAL, unrelated features.
- `EXECUTION_ENABLED` absent, `REAL_ENABLED` absent; SAT `/health` → `execution_enabled:false`.

## 7. STAGE E — LIVE IDENTITY-EVIDENCE VERIFICATION

### 7.1 What was verified live

**SAT endpoint (direct, using the dedicated credential from the `.env`):**

`GET /v1/browser/identity-evidence` → **200**, valid signed evidence:

| Evidence field | Value |
|---|---|
| `schema_version` | as issued |
| `provider` | DERIV |
| `login_id` | DOT90361816 |
| `account_mode` | DEMO |
| `is_virtual` | true |
| `currency` | USD |
| `session_status` | ACTIVE |
| `stable_observation_count` | 2 (two stable independent observations) |
| `observation_seq` | 25 |
| `observed_at` / `expires_at` | issued ~now / expires +~30s (fresh) |
| `provenance` | browser live account API |
| `signature` | present (HMAC; verified in MFX unit/integration tests, not re-derived here) |

The evidence is genuine SAT-signed observation evidence; it is **observation
evidence, not authoritative Deriv identity attestation** — `DERIV_ACCOUNT_IDENTITY`
stays UNAVAILABLE per `DERIV-AUTH-ACCOUNT-BINDING-001` (OPEN / EXTERNAL).

**BrowserOwner DEMO session:** authenticated and healthy after restart (§4.2).

### 7.2 MFX authenticated route — limitation

The MFX `GET /api/browser/identity` route is **session-protected**:

```
GET http://127.0.0.1:8787/api/browser/identity  (no session)  ->  401
GET http://127.0.0.1:8787/api/auth/session      (no session)  ->  401 authenticated:false
```

MFX sessions are **in-memory only** and were revoked by the Stage C restart
(inherent to the required restart). No `mfx_session` cookie exists in the
browser profile and no plaintext operator password is available (the operator
account is `kennedy_operator`; password is held by the operator). Logging in or
creating/resetting accounts is prohibited in C1-G.

Therefore the **full browser → MFX → SAT round trip was NOT exercised live** in
this mission. The MFX-route leg requires an operator to sign in to the MFX UI
at `http://127.0.0.1:8787/` (or to supply an existing authenticated session).

### 7.3 Route CSRF/session checks (without a session)

- Missing session → 401 (session protection enforced).
- CSRF (`x-mfx-csrf` / `x-mfx-sat-csrf`) unchanged by C1-G (no source change).
- Instruction proxy / account-selection routes unchanged (no source change).

## 8. SECURITY / EXECUTION BOUNDARIES (verified)

| Check | Result |
|---|---|
| SAT `execution_enabled` | **false** (`/health`) |
| REAL | disabled; no `REAL_ENABLED` in either env |
| `EXECUTION_ENABLED` | absent in both envs / both process envs |
| Execution authorisation | SAT `execution_enabled:false`; PREPARE/READY non-execution |
| MFX purchase capability | none; identity response flags false in tests; no purchase route |
| Dedicated credential on `/v1/instructions` | **401** (rejected) |
| Dedicated credential on `/v1/executions` | **401** (rejected) |
| Dedicated credential on account-selection routes | rejected (401) — route auth unchanged |
| Dedicated credential on other `/v1/browser/*` | **401** (rejected) |
| `MAMBAFX_API_TOKEN` | still only for source instructions; not accepted on identity-evidence |
| `SUPER_AI_TRADER_TOKEN` | not provisioned to MFX for this integration; not used by MFX resolver |
| UNCERTAIN auto-retry | none (no code change) |
| Stake ownership / caps | unchanged (no change) |

## 9. CREDENTIAL ISOLATION EVIDENCE

- Dedicated token value is **absent** from:
  - MFX stdout/stderr logs for both restarts (substring match = 0);
  - SAT startup logs (0 bytes);
  - the `/api/browser/identity` 401 response (no body token);
  - all C1-G report text.
- The MFX process env holds the token (len 128, value not shown); SAT holds the same value.
- The token is never returned to browser-side code (C1-D source + tests).

## 10. CHANGE INVENTORY AND GIT PRESERVATION

**Source/config changes: NONE.** No source file, test, `.env`, Git branch/HEAD,
or OAuth/account-selection/strategy configuration was modified. Git was not
staged/committed/pushed/merged/rebased.

**New operational artifacts (runtime capture logs only, untracked, non-secret):**

| File | Purpose |
|---|---|
| `super-ai-trader\.data\sat_restart_capture\sat_startup_c1g.log` / `.err.log` | SAT restart capture (0 bytes) |
| `mambafx\.data\mfx_restart_capture\mfx_startup_c1g*.log` / `.err.log` | MFX restart capture (token-free) |
| `super-ai-trader\docs\STEP6_STAGE2_PKGE_C1G_CONTROLLED_RUNTIME_ACTIVATION_OPERATIONS_REPORT.md` | this report |
| `super-ai-trader\docs\STEP6_STAGE2_PKGE_C1G_INDEPENDENT_RUNTIME_ACCEPTANCE_AUDIT.md` | audit |
| `mambafx\docs\…` (same two files, byte-identical) | mirrored |

Final git state:
- SAT `step3-sat-contract-compatibility` / `639da7ef…` modified 10, untracked 296, staged 0
- MFX `step2-mambafx-orchestrator-integration` / `50a700b0…` modified 37, untracked 229, staged 0
  (untracked growth = the four C1-G deliverable/capture files above)

## 11. FINAL RUNTIME STATE

| Component | PID | Port | Started | Health |
|---|---|---|---|---|
| SAT | **38068** (was 30520) | 8765 | 2026-12-31T21:43Z | `/health` ok, `execution_enabled:false` |
| MambaFX | **27604** (was 24820) | 8787 | 2026-12-31T21:47Z | up; session endpoint 401; flag enabled |
| BrowserOwner | owner `91f791df…93`, gen 1 | — | session present=true, login=true, DEMO |

## 12. LIMITATIONS AND REMAINING BLOCKERS

1. **MFX authenticated browser route not exercised live** — no authenticated MFX
   application session exists after the required MFX restart (in-memory sessions
   revoked; operator password held by operator). Requires the operator to sign
   in to `http://127.0.0.1:8787/` to complete the end-to-end route verification.
2. The BrowserOwner session was absent before C1-G and was **restored** (not
   continuously preserved) by the SAT restart via the persistent profile.
3. `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN / EXTERNAL**; `DERIV_ACCOUNT_IDENTITY`
   stays UNAVAILABLE. The identity-evidence result is observation evidence only.
4. REAL execution remains disabled and prohibited.
5. Account-selection automation, DEMO purchase testing, autonomous execution and
   REAL readiness are NOT authorized and NOT performed.

## 13. FORMAL VERDICT (operator)

**B — PARTIALLY VERIFIED** (subject to the independent audit, which carries the
authoritative verdict).

Stages A–D are complete and verified live. Stage E SAT-side and BrowserOwner
continuity are verified live. The MFX authenticated-route leg of Stage E is
verified only as session-protected (401) and awaits an operator sign-in.

---

*End of C1-G operations report.*
