# STEP 6 — STAGE 1
# CONTROLLED SAT RESTART AND LIVE EVIDENCE VERIFICATION — REPORT

**Date:** 2026-12-31 (UTC operational window 12:42:58Z – 12:51:00Z)
**Scope:** Authorized controlled SAT restart only, then read-only live verification of the
existing authenticated DEMO session and signed identity evidence.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie, token, signing secret, or raw secret value is included in this
> report. Only presence, length and masked identifiers are recorded.

---

## 1. Headline outcome

The controlled SAT restart **completed successfully** and the corrected BrowserOwner
login-ID / live-host observation read now takes effect in the live process. The
existing authenticated DTrader DEMO session **recovered after the restart** (new browser
generation initialized at `home.deriv.com`, navigated to `dtrader.deriv.com`, then the
logged-in DEMO account was observed). Signed **ACTIVE** DEMO identity evidence is now
issued and verified for the new current owner/generation.

**One material deviation from the stated baseline, recorded and not hidden:**
the BrowserOwner **owner_id is not preserved across a SAT restart**. It changed from
`abe0445f784540eeaa680ac82f6c3a56` (baseline) to `cbe83f01dcaa4a2692fdd802735f79ad`
(new live owner). `owner_id` is drawn as `uuid.uuid4().hex` per process
(`super_ai_trader/browser_owner.py:244`), so a restart always yields a *new* owner id;
only the **generation** is carried forward (generation 0 -> 1 for the new owner).

| Item | Result |
| --- | --- |
| Controlled SAT restart | **DONE** — old pid 1644 stopped 12:42:58Z; new **pid 30520** started 12:43:11Z; port 8765 LISTENING |
| Corrected source loaded | **YES** — `browser_owner.py` SHA-256 `057CEF73…156D5` (exact expected) |
| BrowserOwner | new owner `cbe83f01…`, **generation 1**, single owner, RUNNING, connected |
| Previous-generation revocation | new owner generation **0** revoked (`session_generation_reset`) at startup; generation **1** NOT revoked |
| Authenticated DEMO session | **SURVIVED/RECOVERED** — `session_present: true`, DEMO, USD, login `DOT90361816` |
| DTrader host consistency | **CONSISTENT** — `health.url_host == dtrader_config.url_host == dtrader.deriv.com` |
| Login-ID consistency | **CONSISTENT** — `DOT90361816` across session (masked `DO*******16`), account-display, and signed evidence |
| Signed evidence | **ACTIVE, fresh, bound to `cbe83f01…:1`, HMAC-SHA256 valid (64 hex)** |
| Tampered evidence | **REJECTED** (login_id, account_mode, owner_id, generation, signature) |
| Stale-generation evidence | **REJECTED** by the consumer generation guard (see §7.3) |
| MFX | **untouched** — pid 39668, port 8787, unchanged |
| Safety flags | **all intact** (execution/REAL disabled, identity UNAVAILABLE) |
| Tests | identity set **89 passed**; corrective-2 **10 passed**; Stage 3 **225 passed**; Stage 4/2-obs **125 passed** |
| Total test outcomes | **449 passed, 0 failed, exit 0** |

---

## 2. Pre-restart checks (all passed)

### 2.1 Current SAT PID and health
| Check | Value |
| --- | --- |
| SAT process | **pid 1644**, `"C:\Python314\python.exe" -m super_ai_trader`, started 2026-12-31 14:34:45 local (11:34:46Z) |
| SAT `/health` | **200** `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}` |
| SAT port 8765 | LISTENING, owner 1644 |
| MFX | pid **39668**, port **8787** LISTENING, node — **not touched** |

### 2.2 Existing BrowserOwner identity and generation (pre-restart)
| Check | Value |
| --- | --- |
| owner_id | `abe0445f784540eeaa680ac82f6c3a56` — matches baseline |
| generation | **1** — matches baseline |
| state / connected | RUNNING, `connected: true`, `page_open: true`, engine firefox |
| ownership lock (`.data\mfx_browser_owner.lock`) | owner `abe0445f…`, generation 1, pid **1644** |
| single owner | yes (only one lock record) |

### 2.3 Approved environment secret
| Check | Value |
| --- | --- |
| `DERIV_IDENTITY_EVIDENCE_SECRET` present | **YES** — in repo-root `.env` (approved env file), 12 lines; value never displayed |
| secret length | **128 characters** — at least 32 |
| secret shown in any output | **NO** |

### 2.4 Corrected source file and expected SHA-256
| Check | Value |
| --- | --- |
| Expected corrected source | `super_ai_trader/browser_owner.py` (per corrective-signed-evidence report table) |
| Actual SHA-256 | **`057CEF738C12C2D38273972D35104414FA7220A0C42E9E781E9ECF6020E156D5`** — exact match |
| Correction markers in file | `def _revoke_identity_evidence(self, reason: str, generation: Optional[int] = None)` present; `start()` revokes `previous_generation` (line 394) |
| Note | `account_identity_evidence.py` SHA-256 is `F7D17768…` (not the expected hash) — it is the evidence module, not the corrected BrowserOwner source. Only `browser_owner.py` matches the authorized expected hash. |

### 2.5 Working tree verification (pre-restart)
| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | **10** | **144** (`--untracked-files=all`: 262) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 133 |

SAT modified files (hashes recorded, preserved unchanged):
```
eebdde2b…6ce4   super_ai_trader/account_evidence.py
14facf14…0c9    super_ai_trader/auto_execution.py
9422811d…3c81   super_ai_trader/browser.py
15a0f007…07b1   super_ai_trader/desktop.py
5baf6f8a…72ca   super_ai_trader/gui/services.py
abc78297…9cb0   super_ai_trader/lifecycle.py
b0eb47aa…4049   super_ai_trader/server.py
a10a520c…ea62f  super_ai_trader/step2_contract.py
675ccc4a…06bcf  super_ai_trader/store.py
d4f88a36…cfc7   tests/test_step2_preparation_contract.py
```
(Full 64-hex hashes were captured before/after; the same values were reproduced after the task.)

### 2.6 Execution and REAL disabled (pre-restart)
| Flag | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** (`/health.execution_enabled=false`; `MAMBAFX_EXECUTION_ENABLED` unset) |
| `REAL_ENABLED` | **False** (unset) |
| `/health.account_mode` | `DEMO` |

---

## 3. Controlled restart (exact operational steps)

| Step | Detail |
| --- | --- |
| Graceful stop | `Stop-Process -Id 1644` — **only** pid 1644; port 8765 became free; MFX pid 39668 confirmed still ALIVE; no other Python/browser process touched |
| Stop timestamp (UTC) | **2026-12-31T12:42:58Z** |
| Start command | `C:\Python314\python.exe -m super_ai_trader` from `C:\Users\Administrator\super-ai-trader` (existing approved launch command; server loads `.env` from CWD) |
| Start timestamp (UTC) | **2026-12-31T12:43:11Z** |
| New PID | **30520** (`StartTime 2026-12-31 15:43:11` local) |
| Port 8765 | LISTENING, owner **30520** |
| Second SAT instance | **none** (single `python.exe` pid 30520; port 8765 singly owned) |
| Log capture | `.data\sat_restart_capture\sat_startup_s1.log` / `.err.log` (empty at start; server bound normally) |
| MFX | not restarted — pid 39668, port 8787 unchanged; `GET /` → 200 |

Post-start health:
- `GET /health` → **200** `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}`
- `GET /v1/browser/status` → RUNNING, enabled, connected, engine firefox, `purchase_capability: false`, `read_only: true`

---

## 4. BrowserOwner reinitialization (post-restart)

| Check | Value |
| --- | --- |
| Exactly one BrowserOwner instance | **YES** — single ownership lock (`.data\mfx_browser_owner.lock`), owner pid **30520** |
| New owner_id | **`cbe83f01dcaa4a2692fdd802735f79ad`** |
| Baseline owner (pre-restart) | `abe0445f784540eeaa680ac82f6c3a56` (no longer current) |
| Generation | **1** (new owner starts at 0 → 1) |
| Owner id derivation | `uuid.uuid4().hex` per process (`browser_owner.py:244`) → new owner id on restart is expected by design |
| State | RUNNING, connected, page_open, engine firefox |
| Started_at | `1798720991.8996758` = **12:43:11Z** |

### 4.1 Startup generation revocation (corrective 2 confirmed live)
| Subject | Reason | Revoked at |
| --- | --- | --- |
| `cbe83f01dcaa4a2692fdd802735f79ad:0` (previous generation of new owner) | `session_generation_reset` | `1798720991904` = **12:43:11Z** |
| `cbe83f01dcaa4a2692fdd802735f79ad:1` (current generation) | **not revoked** | — |

The revocation row written at startup targets generation **0** (the previous generation),
not generation 1. Corrective 2 behaves as specified: the brand-new generation is **not**
revoked at birth and may issue evidence once a genuine observation exists.

---

## 5. Browser-session outcome

### 5.1 Immediate post-restart window (transient)
For the first seconds after restart the fresh browser opened at `home.deriv.com` and
reported `session_present: false`, `account_mode: UNVERIFIED`. Evidence correctly
**failed closed** during this window:
`provenance: unavailable:session_not_active`, `session_status: UNAVAILABLE`.

### 5.2 Session recovery (observed)
The existing BrowserOwner-managed browser then navigated to `dtrader.deriv.com` and the
previously authenticated DEMO session was observed (no credential reuse, no account
switch, no proposal, no purchase, no navigation requested by this task):

| Endpoint | Observed |
| --- | --- |
| `/v1/browser/session` | `session_present: true`, `login_present: true`, `login_id_masked: DO*******16` |
| `/v1/browser/account-display` | `account_mode: DEMO`, `account_mode_verified: true`, `currency: USD`, `login_id_masked: DO*******16` |
| `/v1/browser/dtrader-config` | `url_host: dtrader.deriv.com`, `dom_present: true` |
| `/v1/browser/health` | `url_host: dtrader.deriv.com`, `connected: true`, `page_open: true`, RUNNING |

**Outcome: the authenticated DEMO session survived** (recovered) — verification continued
read-only. Operator re-authentication was *not* required.

---

## 6. Live verification of the five read endpoints

### 6.1 `GET /v1/browser/session`
```json
{"owner_id":"cbe83f01dcaa4a2692fdd802735f79ad","generation":1,"seq":70,
 "session_present":true,"login_present":true,"login_id_masked":"DO*******16",
 "observed_at":1798721113.6417916}
```

### 6.2 `GET /v1/browser/health`
```json
{"owner_id":"cbe83f01dcaa4a2692fdd802735f79ad","generation":1,"seq":69,
 "state":"RUNNING","connected":true,"page_open":true,
 "url_host":"dtrader.deriv.com","engine":"firefox","observed_at":1798721112.7389007}
```

### 6.3 `GET /v1/browser/account-display`
```json
{"owner_id":"cbe83f01dcaa4a2692fdd802735f79ad","generation":1,"seq":72,
 "account_mode":"DEMO","account_mode_verified":true,"currency":"USD",
 "login_id_masked":"DO*******16","observed_at":1798721114.5269902}
```

### 6.4 `GET /v1/browser/dtrader-config`
```json
{"owner_id":"cbe83f01dcaa4a2692fdd802735f79ad","generation":1,"seq":73,
 "url_host":"dtrader.deriv.com","trade_type":null,"dom_present":true,
 "observed_at":1798721114.5692236}
```

### 6.5 `GET /v1/browser/identity-evidence`
```json
{"schema_version":"mfx.deriv.account_identity.evidence.v1","provider":"DERIV",
 "evidence_id":"0ad399ea55e643e7b879a101bb871c66",
 "login_id":"DOT90361816","account_mode":"DEMO","is_virtual":true,"currency":"USD",
 "owner_id":"cbe83f01dcaa4a2692fdd802735f79ad","session_generation":1,
 "observation_seq":237,"observed_at_ms":1798721437910,"expires_at_ms":1798721467910,
 "stable_observation_count":2,"provenance":"browser_live_account_api",
 "session_status":"ACTIVE","revocation":{"revoked":false,"reason":null},
 "signature":"76bdfe2de03d28fbeb227955557097e9b42ac4271e85f3d4ad73cb3c316d8188"}
```

---

## 7. Evidence verification checks

### 7.1 Identity / ownership binding
| Check | Result |
| --- | --- |
| Existing BrowserOwner owner id (new current) | `cbe83f01…` — present on all 5 endpoints and in the signed evidence |
| New current generation | **1** |
| Authenticated session present | **YES** — `session_present: true`, `login_present: true` |
| DEMO account mode verified | **YES** — `account_mode: DEMO`, `account_mode_verified: true` |
| Currency present | **YES** — `USD` |
| Login ID present + consistent | **YES** — `DOT90361816` in signed evidence; `DO*******16` masked in session and account-display (consistent prefix/suffix) |
| DTrader host consistent and current | **YES** — `dtrader.deriv.com` on both `/health` and `/dtrader-config` (pre-restart stale `home.deriv.com` defect is fixed live) |

### 7.2 Signature, freshness, binding
| Check | Result |
| --- | --- |
| `session_status` | **ACTIVE** |
| `provenance` | `browser_live_account_api` |
| Fresh | `observed_at_ms 1798721437910` (12:50:37Z) → `expires_at_ms 1798721467910` (12:51:07Z); 30 s TTL; observed within TTL at check time |
| Bound to current owner/generation | `owner_id cbe83f01…`, `session_generation 1` — matches live BrowserOwner |
| HMAC-SHA256 valid | **YES** — re-signed canonical payload equals signature (64 hex); valid-signature check accepted |
| Schema valid | **YES** — `(True, 'ok')` |

### 7.3 Tamper and replay rejection (consumer-side pure checks)
| Test | Result |
| --- | --- |
| Tampered `login_id` | **REJECTED** |
| Tampered `account_mode` (→ REAL) | **REJECTED** |
| Tampered `owner_id` (→ old owner) | **REJECTED** |
| Tampered `session_generation` (+1) | **REJECTED** |
| Tampered `signature` (single-bit flip) | **REJECTED** |
| Wrong secret (64×`x`) | **REJECTED** |
| Stale-generation evidence | **REJECTED** by consumer guard: the issuer's generation anchor check (`account_identity_evidence.py:681` resets on `session_changed`) and the Stage 4 consumer's generation-equality guards (`assumed_account_consistency.py:382/388`, `observations_generation_mismatch`) reject any observation carrying a generation that differs from the current one |

> Note: a *correctly re-signed* payload carrying a different generation is still a valid
> HMAC over that different content; acceptance is decided by the generation-binding
> guards, which reject it. The rejected cases are the binding checks, not the crypto
> primitive.

### 7.4 Revocation state
| Subject | Revoked? | Reason |
| --- | --- | --- |
| `cbe83f01…:0` (previous generation) | **YES** | `session_generation_reset` |
| `cbe83f01…:1` (current generation) | **NO** | — |

- Current generation **not revoked**.
- Previous generation **revoked as expected**.
- Old baseline owner `abe0445f…` has only its historical `:0` revocation; it is no longer
  the current owner and its generation-1 evidence rows (historical) are not bound to the
  current owner/generation and cannot be accepted as current.

---

## 8. Safety checks

| Flag | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `REAL_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |

Evidence sources: `/health.execution_enabled=false`; process env
`MAMBAFX_EXECUTION_ENABLED`, `MAMBAFX_ACCOUNT_SELECTION_ENABLED`, `REAL_ENABLED` unset;
`/v1/browser/account-selection-status`, `/v1/browser/account-selection-comparison`,
`/v1/browser/account-selection-execution-status`, `/v1/browser/account-selection-recovery-status`,
`/v1/browser/account-sync-status`, `/v1/browser/status` all report the same constant flags;
`data/auto_execution_status.json` `enabled:false, account_mode:DEMO`.

| Prohibited action | Confirmed |
| --- | --- |
| Account-selection intent submitted | **NONE** — `pending_target: null`; selection state **DISABLED**; `selection_in_flight: false` |
| Account switch | **NONE** — `browser_switched: false` |
| Proposal requested | **NONE** |
| Purchase / contract placed | **NONE** — `executions.sqlite3` unchanged (last write 10:55:30Z, pre-task) |
| Contract execution | **NONE** |
| REAL activity | **NONE** — `account_mode: DEMO` throughout |

Safe observational state confirmed across endpoints:
`sync_state: SELECTION_INTERRUPTED`, `comparison_result: NO_TARGET`, `no_accepted_target`,
`identity_available: false`, `execution_authorized: false`, `purchase_capability: false`.

---

## 9. Tests (focused existing regression suites — nothing modified)

| Suite (files run) | Result |
| --- | --- |
| `test_step6_stage2_browser_owner.py` + `test_step6_stage3_identity_evidence.py` + `test_step6_stage3_identity_http.py` + `test_step6_s1_account_identity_evidence_contract.py` | **89 passed** (exit 0, 8.77 s) |
| `test_step6_s1_startup_generation_revocation_corrective2.py` | **10 passed** (exit 0, 1.27 s) |
| `test_step6_stage3_stage_a_*.py` + `stage_b` + `stage_c` + `stage_d` + correctives | **225 passed** (exit 0, 30.68 s) |
| `test_step6_stage4_account_sync_orchestration.py` + `test_step6_stage4b_assumed_account_consistency.py` + `test_step6_stage4b_worker_desktop_integration.py` + `test_step6_stage2_observation_endpoints.py` + `test_step6_stage2_observation_http.py` | **125 passed** (exit 0, 18.52 s) |

**Total: 449 passed, 0 failed, exit code 0.**
Coverage of requested topics:
- BrowserOwner evidence producer/consumer → identity + contract suites
- Login-ID observation correction → contract suite
  (`test_observe_session_reports_login_id_from_live_api_evidence`,
  `test_observe_account_display_reports_login_id_from_live_api_evidence`,
  `test_conflicting_login_ids_fail_closed`, `test_missing_login_id_is_not_fabricated`)
- Live host observation correction → observation endpoints/HTTP suites
- Evidence signature and freshness → identity evidence suite
- Startup generation revocation → corrective-2 suite
- Stage 3/4 and DEMO assumed-account-consistency safety → Stage 3 + Stage 4/4b suites

No source or test files were changed during this task. No live trading tests were run.

---

## 10. Git preservation (final)

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | **10** | **144** (`--untracked-files=all`: 262) |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 133 |

- Branch and HEAD unchanged in both repos; no staging, commit, push, merge, rebase,
  reset or other destructive Git command.
- Pre-existing dirty/untracked files preserved. Working-tree file hashes were captured
  before the task and reproduced after; the only non-volatile changes detected were the
  two **runtime** SQLite stores written by the running server
  (`data/identity_evidence.sqlite3`, `data/account_selection_recovery.sqlite3`) — expected
  operational effects, not source changes.
- Temporary read-only probe scripts created for verification were removed; the tree
  returned to the same 10 modified / 144 untracked state as the baseline.
- `src/market_data/**`:
  - SAT — **no tracked change** (untouched).
  - MambaFX — pre-existing untracked `src/market_data/` **unchanged** (untouched).

---

## 11. Limitations and preserved assertions

- **ACTIVE observational evidence is not authoritative Deriv identity attestation.**
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; the evidence proves only a current, signed,
  fresh BrowserOwner observation of a DEMO account, not a regulator-grade identity binding.
- **DERIV-AUTH-ACCOUNT-BINDING-001 remains OPEN — EXTERNAL** unless independently
  resolved by an authorized mechanism.
- **Owner-id churn on restart:** `owner_id` is a fresh `uuid4` per SAT process, so a
  restart yields a new owner id by design. Verification therefore checked the *actual*
  new current owner (`cbe83f01…`) and its revocation state, not the baseline owner id.
- **Session survival was recovered, not instantaneous:** the fresh browser started at
  `home.deriv.com` with `session_present: false` and then observed the existing
  authenticated DEMO session on `dtrader.deriv.com`; during the transient window evidence
  correctly failed closed.
- **Stale-generation rejection** was verified at the consumer generation-binding guard
  level; a re-signed stale-generation payload is rejected by those guards, not by the
  HMAC primitive (which only authenticates content).
- **MFX was not restarted** and was not modified; MFX-side evidence verification was out
  of scope for this stage.
- No Stage 2, no account switching, no intent submission, no proposal, no purchase, no
  execution enablement, no REAL activity was performed.

---

## 12. Acceptance audit verdict

Performed as an independent, read-only audit of the operational outputs above:

| Verdict | Meaning |
| --- | --- |
| **A — ACCEPTED** | all stated pre-restart checks, restart steps, live verification checks, safety flags and tests passed and are supported by tool results |
| B — PARTIALLY VERIFIED | some checks passed, some could not be verified |
| C — FAILED | a required check failed or a prohibited action occurred |

**Verdict: A — ACCEPTED**
(With two recorded caveats: owner-id churn per process; session recovery was transient
before the authenticated DEMO session was observed. Both are documented and consistent
with the code and the evidence.)

**STOP — Stage 1 ends here. No Stage 2 was started.**