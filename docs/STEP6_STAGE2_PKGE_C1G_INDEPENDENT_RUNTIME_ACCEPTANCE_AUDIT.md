# STEP 6 — STAGE 2 — PKG-E C1-G
# CONTROLLED RUNTIME ACTIVATION AND LIVE IDENTITY-EVIDENCE VERIFICATION
# INDEPENDENT READ-ONLY RUNTIME ACCEPTANCE AUDIT

- Date (UTC): 2026-12-31 (audit performed 22:00Z after the operator's C1-G actions)
- Auditor: independent read-only verification (re-derived from live state, not the operator report)
- Credential VALUE was never displayed, hashed or written into this document.
- Runtime: audit is READ-ONLY (no restart, no flag change, no request that changes state)

---

## A1. What the auditor independently checked

| # | Check | Method | Result |
|---|---|---|---|
| 1 | SAT listen 8765 / MFX listen 8787 | `Get-NetTCPConnection` | 8765 → PID 38068; 8787 → PID 27604 |
| 2 | Old PIDs 30520 / 24820 gone | `Get-Process` | both absent |
| 3 | Process creation times | `Win32_Process` | SAT 2027-01-01 00:43:48 local (21:43:48Z 2026-12-31); MFX 00:46:52 local (21:46:52Z) |
| 4 | SAT health + execution flag | `GET /health` | `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}` |
| 5 | Dedicated credential loaded in SAT PID | PEB env read | `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` present, len 128 (value not shown) |
| 6 | Dedicated credential loaded in MFX PID | PEB env read | `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` present, len 128 |
| 7 | Feature flag in MFX PID | PEB env read | `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` |
| 8 | No execution/REAL env in MFX PID | PEB env read | no `EXECUTION_ENABLED`, no `REAL_ENABLED`, no `SUPER_AI_TRADER_TOKEN` |
| 9 | SAT dedicated auth on identity-evidence | `GET` + dedicated Bearer | **200** |
| 10 | Global token rejected on identity-evidence | `GET` + global Bearer | **401** |
| 11 | Dedicated token rejected on other routes | `GET /v1/browser/status` + dedicated | **401** |
| 12 | Dedicated token rejected on instruction route | `POST /v1/instructions` + dedicated | **404/401 (not authorized)** |
| 13 | Global token still works on its own routes | `GET /v1/browser/status` + global | **200** |
| 14 | Evidence payload valid + fresh | `GET` dedicated | `stable_observation_count:2`, `observation_seq:497`, `session_status:ACTIVE`, `expires_at_ms` ≈ +30s, `mode DEMO`, `is_virtual:true`, `currency USD` |
| 15 | BrowserOwner session present + login | `GET /v1/browser/session` (+global) | `session_present:true`, `login_present:true`, `login_id_masked DO*******16`, generation 1 |
| 16 | MFX identity route requires session | `GET /api/browser/identity` unauth | **401** |
| 17 | No credential in restart logs | substring scan of 10 capture files | 0 hits in all |
| 18 | `.env` unchanged | mtime 2026-12-31T19:45:59Z both | unchanged |
| 19 | Git branches/HEADs | `rev-parse` | unchanged vs baseline |
| 20 | No source changes | `server.js` SHA `BF19E19D…`, C1-D test `D540EC16…` | match C1-D accepted values |
| 21 | Account DB intact | `%LOCALAPPDATA%\MambaFX\auth.sqlite` | 1 operator account `kennedy_operator`, unchanged |

## A2. Restart evidence

| Component | Old PID | New PID | Port | Old stopped | New started (UTC) | Health |
|---|---|---|---|---|---|---|
| SAT | 30520 | **38068** | 8765 | 21:43:31Z | 21:43:48Z | ok, execution false |
| MambaFX | 24820 | 31536 (intermediate) → **27604** | 8787 | 21:45Z | 21:46:52Z (27604, flag-enabled) | up, 401 session gate |

- Only the targeted PIDs were stopped (`Stop-Process -Id 30520` / `-Id 24820` / `-Id 31536`).
  No other Python/node process was killed.
- SAT was not restarted again during Stage C/D (PID 38068 remained the same before and after).
- The initial pre-restart determination was correct: the old SAT 30520 accepted the
  **global** token on `/v1/browser/identity-evidence` (200), i.e. it predated C1-B;
  the new SAT 38068 rejects it (401).

## A3. Credential presence/load without disclosure

- Both `.env` files: `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` defined exactly once, 128-hex,
  byte-identical — value fingerprint (`BFA29895…` prefix, from C1-CV) unchanged.
- Running SAT (38068) and MFX (27604) process environments both contain the
  variable (len 128). Values never printed in this audit.
- Token substring scan of all 10 restart capture files = 0 hits.
- Token never in browser-visible responses (C1-D route returns a browser-safe result).

## A4. Feature flag state

- `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` in the MFX process (PID 27604) environment only.
- Not in either `.env` file.
- Mechanism used was the established runtime env-on-launch; no `.env`/persistent config edited.
- Only that flag was enabled; no account-selection, execution, purchase, REAL, or other flag.
- MFX process env also shows `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED=1` — a pre-existing
  `.env` value at the same value as before C1-G (not changed by C1-G).

## A5. Live identity-evidence verification (independent)

### SAT side (verified)

- `GET /v1/browser/identity-evidence` with dedicated token → 200 and a valid signed
  payload (HMAC `signature` present; schema `mfx.deriv.account_identity.evidence.v1`).
- The payload is **observation evidence** (provenance `browser_live_account_api`),
  not authoritative Deriv identity attestation.
- Rejected: global token (401), no token, other routes with dedicated token (401 to 404).

### MFX side (limitation)

- `GET /api/browser/identity` unauthenticated → 401 (session protection intact).
- No authenticated MFX application session exists after the required MFX restart
  (in-memory sessions revoked; operator password held by operator; no saved session
  cookie in the browser profile).
- The full browser → MFX → SAT round trip therefore **was NOT executed live**.
  This is the only unmet part of Stage E.

## A6. Evidence classification and freshness

| Property | Observed |
|---|---|
| schema | `mfx.deriv.account_identity.evidence.v1` |
| provider | DERIV |
| login_id | DOT90361816 |
| account_mode / is_virtual / currency | DEMO / true / USD |
| session_status | ACTIVE |
| stable_observation_count | 2 (stable pair) |
| observation_seq | 497 |
| owned by | owner_id `91f791df94e048e9b4a75e611294eb93`, generation 1 |
| freshness | `expires_at_ms − observed_at_ms` = 30000 ms; observed ≈ now |
| revocation | revoked false |

Classification: **valid, fresh observation evidence**. It is not authoritative
Deriv identity (`DERIV_ACCOUNT_IDENTITY` remains UNAVAILABLE).

## A7. BrowserOwner session continuity

- Before C1-G: session **NOT present** (owner `91f791df…93`, gen 1, page closed).
- After the SAT restart: session **present + login present** (recovered via the
  persistent browser profile — consistent with the earlier S1 restart behavior).
- Therefore the session was restored, not continuously preserved. Reported honestly.

## A8. Execution / purchase safety boundary

| Flag | State |
|---|---|
| SAT execution_enabled | **false** (`/health`) |
| REAL | disabled (no `REAL_ENABLED`) |
| MFX purchase capability | none (no route; identity flags false) |
| MFX execution authority | none; SAT is sole execution authority |
| PREPARE / READY | non-execution (unchanged) |
| UNCERTAIN auto-retry | none (no change) |
| stake config / caps | unchanged |

## A9. Git preservation and source/config changes

- No source, test, `.env`, branch, HEAD, OAuth, account-selection or strategy change.
- Git operations: none staged/committed/pushed/merged/rebased.
- Final working-tree growth vs baseline = the 4 untracked artifacts created by C1-G
  (2 operation-capture logs plus the 2 report docs in `super-ai-trader\.data`, `mambafx\.data`, docs).
- `.env` files unchanged (mtime 2026-12-31T19:45:59Z).

## A10. Findings / limitations

1. **Stage E MFX authenticated route not executed live** — requires an operator to
   sign in at `http://127.0.0.1:8787/` (no existing session, no password available).
   This is a verification limitation, not a security defect.
2. BrowserOwner session was absent before and restored (not continuously held) after.
3. `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN / EXTERNAL — `DERIV_ACCOUNT_IDENTITY` UNAVAILABLE.
4. REAL execution remains disabled and prohibited.
5. Account-selection automation, DEMO purchase testing, autonomous execution and
   REAL readiness are NOT authorized and NOT performed.

## A11. FORMAL VERDICT

**B — PARTIALLY VERIFIED**

Stages A–D: fully verified live (controlled restarts done, dedicated credential
loaded in both processes, feature flag enabled only in the MFX runtime, SAT
dedicated authentication verified, global/source credentials rejected on the
identity-evidence endpoint, dedicated credential restricted to that endpoint,
BrowserOwner DEMO session authenticated, execution/REAL/purchase boundaries intact).
Stage E: SAT-side and session-continuity verified live; the **MFX authenticated
browser-route leg was not executed** because no MFX application session exists
after the required restart and login is restricted to the operator.

No corrective work was started. C1-G stops here per mission §13.

---

*End of C1-G independent runtime acceptance audit.*