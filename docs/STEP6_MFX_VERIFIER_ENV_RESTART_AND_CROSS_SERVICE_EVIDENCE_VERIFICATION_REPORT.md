# STEP 6 — MAMBAFX VERIFIER ENVIRONMENT RESTART
# POST-RESTART READ-ONLY ACCEPTANCE VERIFICATION — REPORT

**Date:** 2026-12-31 (UTC operational window 12:58:58Z – 13:05:00Z)
**Scope:** Controlled MambaFX restart only, then read-only verification of cross-service
SAT-signed observational evidence acceptance.
**Repositories:** MambaFX `C:\Users\Administrator\mambafx`;
SAT `C:\Users\Administrator\super-ai-trader`

> No credential, cookie, token, signing secret, or raw secret value is included in this
> report. Only presence, length, equality and file hashes are recorded.

---

## 1. Headline outcome

The controlled **MambaFX restart completed successfully**. MambaFX (node) now loads the
already-provisioned `DERIV_IDENTITY_EVIDENCE_SECRET` from its gitignored `.env` through
its existing `loadLocalEnvFile()` mechanism (unchanged), and its independent
`AccountIdentityVerifier` **successfully verifies the genuine SAT-signed ACTIVE DEMO
evidence** produced by the running SAT (PID 30520, owner `cbe83f01…`, generation 1).

All negative checks pass (tampered, wrong-secret, missing/malformed, expired,
stale-generation, replay, mode/virtual conflict, capability claim all rejected).
All safety flags remain intact. SAT and BrowserOwner were **not** restarted or modified.

| Item | Result |
| --- | --- |
| Controlled MFX restart | **DONE** — old pid 39668 stopped 12:58:58Z; new **pid 24820** started 12:59:11Z; port 8787 LISTENING |
| Exactly one MFX server | **YES** — single `node server.js` pid 24820; port 8787 singly owned |
| MFX secret loading | **YES** — `.env` `DERIV_IDENTITY_EVIDENCE_SECRET` length 128, loaded by `loadLocalEnvFile()` at startup; value never printed |
| Secret equality with SAT | **KNOWN-EQUAL** (128 chars, boolean compare only) — SAT-signed HMAC verifies |
| MFX verifies genuine SAT evidence | **YES** — `IDENTITY_STATUS.VERIFIED` on the second genuine observation |
| HMAC interop (SAT sign → MFX verify) | **YES** — MFX recomputes the identical HMAC over canonical JSON |
| Tampered / wrong-secret / expired / stale / replay rejected | **ALL YES** |
| SAT PID before/after | **30520 → 30520** (unchanged) |
| BrowserOwner before/after | `cbe83f01…` generation **1** → unchanged |
| Safety flags | all intact (see §6) |
| MFX tests | identity 29; stage4A 36; stage2 client 8; sync 13; selection-intent 7 → **93 passed, 0 failed, exit 0** |
| SAT cross-lang interop test | **passed** |
| MFX source tree preservation | 959 files before/after, **0 diffs** |

**Verdict (independent audit, §9): A — ACCEPTED**, with a recorded configuration
observation about the MFX HTTP identity route being disabled by default.

---

## 2. Phase 1 — Pre-restart audit

### 2.1 MFX PID and health (pre-restart)
| Check | Value |
| --- | --- |
| MFX process | **pid 39668**, `node server.js`, started 2026-12-31 13:03:53 local |
| MFX port 8787 | LISTENING, owner 39668 |
| `GET http://127.0.0.1:8787/` | **200** |
| `GET /api/browser/identity` | disabled — `{"status":"disabled", …}` (see §2.4) |
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration`, `50a700b014e96a36346b319676c1262824340c06` |
| MFX git state | staged 0, modified 37, untracked 133 (collapsed; `--untracked-files=all` 194) |

### 2.2 SAT PID and health (pre-restart)
| Check | Value |
| --- | --- |
| SAT process | **pid 30520**, `python -m super_ai_trader` |
| SAT port 8765 | LISTENING, owner 30520 |
| `GET /health` | **200** `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}` |
| SAT branch / HEAD | `step3-sat-contract-compatibility`, `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| SAT git state | modified 10, untracked 145 (collapsed; `--untracked-files=all` 263) |

### 2.3 BrowserOwner identity and generation (pre-restart)
| Check | Value |
| --- | --- |
| owner_id | `cbe83f01dcaa4a2692fdd802735f79ad` |
| generation | **1** |
| ownership lock pid | **30520** |
| browser session | authenticated DEMO present (USD) |
| identity evidence | ACTIVE, fresh, bound to `cbe83f01…:1` |

### 2.4 Existing MFX environment-loading implementation
`mambafx/server.js`:
- `loadLocalEnvFile()` (lines 6–25) reads the gitignored `.env` (if present) **at module
  load, before any route handler**; lines flagged as not overriding an already-set
  `process.env` value.
- `server.js:25` — `loadLocalEnvFile()` invoked at boot.
- Gitignored: `git check-ignore .env` → exit 0 (ignored, so the provisioned secret is not
  in tracked configuration).

### 2.5 Existing verifier secret-loading implementation
`mambafx/server.js` `/api/browser/identity` route:
- reads `process.env.DERIV_IDENTITY_EVIDENCE_SECRET` and
  `process.env.MAMBAFX_IDENTITY_EVIDENCE_ENABLED`; route returns
  `{"status":"disabled"}` unless `MAMBAFX_IDENTITY_EVIDENCE_ENABLED === "1"`.
- `src/integration/accountIdentityVerifier.mjs` — independent HMAC-SHA256 verifier over
  canonical JSON; does not print or export the secret.
- `src/integration/accountIdentityBroker.mjs` — fetches SAT-signed evidence using
  `SUPER_AI_TRADER_TOKEN`; fail-closed on non-2xx/unauthorized.

### 2.6 Secret presence and length (never revealed)
| Check | Value |
| --- | --- |
| MFX `.env` `DERIV_IDENTITY_EVIDENCE_SECRET` | present, **128 characters** (≥ 32) |
| SAT `.env` `DERIV_IDENTITY_EVIDENCE_SECRET` | present, **128 characters** |
| Equal (boolean compare) | **YES** |
| Value printed anywhere | **NO** |
| Secret/config modified or rotated | **NO** |

### 2.7 Git state (both repositories)
See §2.1 / §2.2; recorded again in §7.

### 2.8 Configuration will load the provisioned secret at startup — confirmed
`server.js:25` calls `loadLocalEnvFile()` reading `.env` before the identity route is
registered. The secret is present in that file (128 chars). No configuration change was
required or made to load it. **Gate:** `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` is **not**
set (`<unset>` in `.env`), so the HTTP `/api/browser/identity` route stays
**disabled** by default — this is the existing default configuration and was **not**
changed by this task. The verifier itself (module path) is fully exercisable and was
validated in §4.

---

## 3. Phase 2 — Controlled MFX restart

| Step | Detail |
| --- | --- |
| Graceful stop | `Stop-Process -Id 39668` — **only** MFX pid 39668 |
| Stop timestamp (UTC) | **2026-12-31T12:58:58Z** |
| Port 8787 released | **YES** (8787 no listener; 8765 still owned by 30520) |
| Start command | `node server.js` from `C:\Users\Administrator\mambafx` (existing approved launch) |
| Start timestamp (UTC) | **2026-12-31T12:59:11Z** |
| New PID | **24820** |
| Port 8787 | LISTENING, owner **24820** |
| Exactly one MFX server | **YES** — single `node server.js` pid 24820 |
| Health | `GET /` → **200** |
| SAT PID throughout | **30520** alive and healthy before/during/after |
| BrowserOwner during | owner `cbe83f01…`, generation **1** — unchanged |
| New browser / BrowserOwner | **none** created; no browser touched |
| Log capture | `.data\mfx_restart_capture\mfx_startup_env_s1.log` / `.err.log` |

---

## 4. Phase 3 — Verifier validation (read-only, temp durable store)

Validation used MambaFX's own modules (`accountIdentityVerifier.mjs`,
`accountIdentityBroker.mjs`) loaded through MambaFX's own environment-loading semantics
from its gitignored `.env`, against the **live** SAT evidence. A **temporary** SQLite
store in the OS tmpdir was used for the anchor/replay checks; the production MFX
identity-evidence database was **not** created, written, or injected into, and no live
endpoint was bypassed. Harness: `super_ai_trader\.data\_mfx_verifier_harness.mjs`
(read-only; removed of temp outputs after the run). Exit code **0**,
`all_checks_passed: true` (19 checks).

| # | Check | Result | Detail |
| --- | --- | --- | --- |
| 1 | MFX loads env secret from `.env` | **OK** | length 128, value not printed |
| 2 | SAT evidence fetch via existing broker | **OK** | live SAT `identity-evidence` fetched |
| 3 | MFX recomputes identical HMAC | **OK** | canonical-JSON HMAC-SHA256 equals SAT signature |
| 4 | Unprimed store rejects inflated stable count | **OK** | REJECTED `stable_observation_count_inflated` (fail-closed for a store with no anchor) |
| 5 | Second genuine SAT observation | **OK** | fetched |
| 6 | **Genuine SAT evidence VERIFIED** | **OK** | `IDENTITY_STATUS.VERIFIED` |
| 7 | Tampered `login_id` rejected | **OK** | REJECTED |
| 8 | Tampered `account_mode` (→ REAL) rejected | **OK** | REJECTED |
| 9 | Tampered `owner_id` rejected | **OK** | REJECTED |
| 10 | Tampered `signature` rejected | **OK** | REJECTED |
| 11 | Wrong-secret evidence rejected | **OK** | REJECTED |
| 12 | Null evidence rejected (fail-closed) | **OK** | REJECTED |
| 13 | Unexpected field rejected | **OK** | REJECTED |
| 14 | Malformed signature rejected | **OK** | not VERIFIED |
| 15 | Expired evidence rejected | **OK** | REJECTED (correctly signed but stale) |
| 16 | Replayed evidence rejected | **OK** | REJECTED |
| 17 | UNAVAILABLE evidence not promoted | **OK** | not VERIFIED |
| 18 | Mode/virtual conflict rejected | **OK** | REJECTED |
| 19 | Capability claim rejected (broker) | **OK** | REJECTED by `verifyOnce` |
| 20 | Stale generation (0) rejected | **OK** | REJECTED by generation binding |

> Evidence fetched (live): `evidence_id 0ad399ea…` / successor, owner `cbe83f01…`,
> generation 1, `session_status ACTIVE`, `provenance browser_live_account_api`,
> login `DOT90361816`, mode `DEMO`, currency `USD`, 64-hex HMAC.

**Strict login-ID validation** confirmed: the verifier requires an exact login ID
(`UNAVAILABLE` never verifies; conflicting login IDs fail closed), and the genuine
evidence carries `DOT90361816` consistent with the SAT session/account-display
(`DO*******16` masked).

**No mock, unsigned, fabricated or placeholder evidence was accepted** — the only
evidence that reached `VERIFIED` was the genuine, correctly HMAC-signed SAT evidence.

---

## 5. Phase 4 — Live cross-service observation

Re-read after the restart (read-only):

| Check | Result |
| --- | --- |
| SAT PID | **30520** (unchanged) |
| BrowserOwner owner_id | `cbe83f01dcaa4a2692fdd802735f79ad` (unchanged) |
| Generation | **1** (unchanged) |
| Authenticated DTrader DEMO session | **present** (`session_present: true`, `login_present: true`) |
| DEMO / USD observations | **consistent** (`account_mode: DEMO`, `currency: USD`) |
| Evidence freshness | ACTIVE, observed within TTL, expires `observed+30s` |
| MFX verifies actual SAT-produced signature | **YES** (`VERIFIED`) |
| Identity mismatch or stale evidence accepted | **NO** |
| MFX health | `GET /` → **200**, single node server pid 24820 |

**This proves signature interoperability only. It does not establish authoritative Deriv
identity attestation.** (`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.)

---

## 6. Phase 5 — Safety checks

| Flag | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** |
| `REAL_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |

Sources: SAT `/health.execution_enabled=false`; process env `REAL_ENABLED`,
`MAMBAFX_EXECUTION_ENABLED`, `MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset; SAT
account-selection / comparison / sync status endpoints all report the same constant
flags; `auto_execution_status.json` disabled, DEMO.

| Prohibited action | Confirmed |
| --- | --- |
| Account-selection intent | **none** — `pending_target: null`, selection state **DISABLED** |
| Account switch | **none** — `browser_switched: false` |
| Proposal | **none** |
| Purchase | **none** |
| Execution | **none** |
| REAL activity | **none** — DEMO throughout |
| Stage 2 implementation | **none started** |
| SAT restart | **none** — PID 30520 unchanged |

---

## 7. Phase 6 — Tests (exact commands, exit codes, counts)

MambaFX (`node --test`, run from `C:\Users\Administrator\mambafx`):

| Command | Tests | Pass | Fail | Exit |
| --- | --- | --- | --- | --- |
| `node --test tests/integration/step6Stage3AccountIdentity.test.mjs` | 29 | 29 | 0 | 0 |
| `node --test tests/integration/step6Stage4AReadinessHardening.test.mjs` | 36 | 36 | 0 | 0 |
| `node --test tests/integration/step6Stage2BrowserOwnerClient.test.mjs` | 8 | 8 | 0 | 0 |
| `node --test tests/integration/accountSyncOrchestrator.test.mjs` | 13 | 13 | 0 | 0 |
| `node --test tests/integration/accountSelectionIntent.test.mjs` | 7 | 7 | 0 | 0 |

**MFX total: 93 passed, 0 failed, exit 0.**

SAT (`pytest`, run from `C:\Users\Administrator\super-ai-trader`):

| Command | Result | Exit |
| --- | --- | --- |
| `python -m pytest tests\test_step6_stage3_crosslang.py -q` | **passed** (cross-language signature interoperability) | 0 |
| `python -m pytest tests\test_step6_stage3_identity_evidence.py tests\test_step6_stage3_identity_http.py -q` | **passed** | 0 |

Additional MFX suites referencing the identity/selection flow
(`step6B2AccountSelectionIntentIntegration`, `step6P4ServerSideIntentSigning`) were also
executed with **pass, exit 0**.

No source or test files were modified to obtain passing results. No live trading tests
were run.

**Environmental limitation:** the MFX HTTP `/api/browser/identity` route is disabled by
default because `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` is not set in the approved `.env`
(and the route is session-gated). Per the authorization, configuration was **not**
changed; the verifier was validated through its own module path instead of the
disabled HTTP route.

---

## 8. Phase 7 — Preservation

| Repo | Item | Value |
| --- | --- | --- |
| MFX | branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` (unchanged) |
| MFX | modified / untracked | 37 / 133 collapsed (`--untracked-files=all` 194) — unchanged by this task |
| MFX | source tree hash snapshot | 959 files before, 959 after, **0 diffs** |
| MFX | relevant hashes | `server.js` `1BF0C485…9F96`; `accountIdentityVerifier.mjs` `726441D8…3343`; `accountIdentityBroker.mjs` `68FB939C…CEB8`; `step6Stage3AccountIdentity.test.mjs` `A5F5AA00…B473`; `.env` `260F0575…2E3F` (564 bytes, value not disclosed) |
| SAT | branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` (unchanged) |
| SAT | modified / untracked | 10 / 145 collapsed (`--untracked-files=all` 263) — unchanged |
| SAT | PID before/after | **30520 → 30520** |
| BrowserOwner | before/after | `cbe83f01…` gen **1** → `cbe83f01…` gen **1** |
| MFX | old/new PID | **39668 → 24820** |
| MFX | stop/start (UTC) | 12:58:58Z → 12:59:11Z |
| Both | `src/market_data/**` | **untouched** (SAT no tracked change; MFX pre-existing untracked `src/market_data/` unchanged) |
| Both | destructive Git commands | **none** |
| Secret | modified/rotated | **no** |

Temporary verification artifacts (`_mfx_verifier_harness.mjs` in SAT `.data`, snapshot
files) were used only for read-only checks; the harness and its output files were removed
after the run. No tracked SAT or MFX source/config file changed.

---

## 9. Phase 8 — Independent audit verdict

Fresh read-only audit of the results above:

| Verdict | Meaning |
| --- | --- |
| **A — ACCEPTED** | MFX loads the configured secret and successfully verifies genuine SAT-signed evidence; all negative checks and safety invariants pass |
| B — PARTIALLY VERIFIED | MFX restart succeeds, but one or more verifier or interoperability checks remain unverified |
| C — FAILED | restart or verification fails, evidence is accepted incorrectly, or a safety invariant is violated |

**Verdict: A — ACCEPTED**

- MFX restarted cleanly (pid 39668 → 24820), exactly one server, port 8787 healthy.
- MFX loads `DERIV_IDENTITY_EVIDENCE_SECRET` (128 chars) from its gitignored `.env`
  through its existing loader; value never displayed, never modified.
- MFX's independent verifier returns `VERIFIED` for genuine SAT-signed ACTIVE DEMO
  evidence and rejects every tampered / wrong-secret / missing / malformed / expired /
  stale-generation / replay / conflict / capability-claim case.
- SAT PID 30520, BrowserOwner `cbe83f01…` generation 1, and the authenticated DEMO
  (USD) session are unchanged; all safety flags intact; no prohibited actions.
- Recorded caveat: the MFX HTTP identity route is disabled by default
  (`MAMBAFX_IDENTITY_EVIDENCE_ENABLED` unset) and was left unchanged per the
  authorization; verification used the verifier module path.

**STOP — independent audit complete. No Stage 2 was started. SAT was not restarted.**
**DERIV-AUTH-ACCOUNT-BINDING-001 remains OPEN — EXTERNAL.**