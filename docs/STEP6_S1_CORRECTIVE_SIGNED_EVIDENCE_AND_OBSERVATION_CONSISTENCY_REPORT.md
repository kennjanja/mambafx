# STEP 6 — STAGE 1 CORRECTIVE PACKAGE
## SIGNED DEMO IDENTITY EVIDENCE AND OBSERVATION CONSISTENCY — VERIFICATION REPORT
**Date:** 2026-12-31
**Verification window:** 2026-12-31 15:14 – 15:34 local (UTC+3)
**Task type:** Narrowly scoped corrective package (root-cause audit, env-only
secret provisioning, two minimal source fixes, focused tests, read-only
verification).
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
> No credential, cookie, token, password, OTP, signing secret or session
> identifier is included in this report. The login id is shown masked only.
> Secrets were never printed, logged, written to source, reports or Git.
---
## 1. Headline outcome — **signed ACTIVE DEMO evidence now issued; two observation fixes need an approved SAT restart**

| Objective issue | Status |
| --- | --- |
| 1. `DERIV_IDENTITY_EVIDENCE_SECRET` absent | **RESOLVED** — provisioned env-only (both `.env`, gitignored); the running SAT process picked it up **dynamically** (no restart needed); `GET /v1/browser/identity-evidence` now returns **ACTIVE, signed, verifiable** evidence for `abe0445f…:1`. |
| 2. BrowserOwner cannot observe the active DTrader login ID | **FIXED IN SOURCE + TESTED; requires SAT restart to take effect** — root cause: `observe_session`/`observe_account_display` read only legacy keys and ignored the canonical `api_login_id` the live DOM+API evidence already provides. |
| 3. health vs dtrader-config host inconsistency | **FIXED IN SOURCE + TESTED; requires SAT restart to take effect** — root cause: `observe_health` used the **cached** `current_url` snapshot (stale `home.deriv.com`) while `observe_dtrader_config` reads the live `page.url` on the browser thread (`dtrader.deriv.com`). |

Because the two source fixes are loaded only at process start, the currently
running SAT (pid 1644) still shows the pre-fix observation payload
(`login_present: false`, `health.url_host: home.deriv.com`). **An SAT restart is
required** for those two fixes; per authorization no process was restarted.
The signed ACTIVE evidence objective is already met without a restart (the
issuer reads the secret dynamically).

**No process was restarted. No trading action was performed.**
---
## 2. Phase 1 — read-only root-cause audit (exact code paths)
### A. Secret can be configured via the existing env mechanism — **YES, no source change**
- `super_ai_trader/account_identity_evidence.py` `_env_value(key)` (lines 106–122)
  resolves `os.environ.get(key)` first, then reads `<repo>/.env` line-by-line at
  call time.
- `evidence_secret()` (lines 125–129) strips and returns the value only if
  `len >= MIN_SECRET_LENGTH (32)`, else `""` (fail-closed).
- The issuer calls `evidence_secret(self._explicit_secret)` inside `issue()`
  (line 718) and `_unavailable()` (line 591) on **every request** → **the secret
  is read dynamically**, not cached at startup.
- `server.load_env()` (lines 10–17) also loads `.env` into `os.environ` via
  `setdefault` at startup (it ran before the secret existed, so it did not pick
  it up — but that does not matter because `_env_value` reads the file directly).
- `.env` is **gitignored** in both repositories → approved env-only store.

### B. SAT and MFX both need the same value — **YES**
- SAT signs (`sign_evidence_payload`, HMAC-SHA256 over canonical JSON) and
  verifies on its own side.
- `mambafx/src/integration/accountIdentityVerifier.mjs` and
  `server.js` (`AccountIdentityBroker`) read the same env name
  `DERIV_IDENTITY_EVIDENCE_SECRET` to independently verify SAT's evidence.
- Both use the same name; MFX `server.js` `loadLocalEnvFile` loads `.env`.
- MFX was not restarted, so its running Node process (pid 39668) has not yet
  loaded the new value. It is not on any live path used by this task.

### C. Secret read at startup or dynamically — **dynamically on the SAT issuer; at startup for MFX broker**
- SAT: dynamic (`_env_value` per request) → `.env` provisioning took effect
  immediately with **no restart** (verified: evidence flipped from
  `signing_secret_unavailable` to ACTIVE).
- MFX: `loadLocalEnvFile` runs at Node startup → needs a Node restart to verify
  evidence; not required for this task, and not restarted.

### D. Why the login id was absent while DEMO was visible
- `execution._live_account_mode_evidence` → `account_evidence.account_mode_evidence`
  returns `account_mode: DEMO` when **DOM=DEMO AND API=DEMO AND same login**
  (`login_id_matches: True`), and exposes the exact API id as
  `api_login_id` (account_evidence.py line 200).
- `BrowserOwner.observe_account_identity()` reads `api_login_id` first
  (lines 579–594) — so **evidence** already carried the login id.
- **But** `observe_session()` and `observe_account_display()`
  (browser_owner.py lines 488–523) only read legacy keys
  `account_login_id` / `active_loginid` / `login_id`, never `api_login_id`.
  The live DOM+API evidence does not populate those legacy keys, so
  `login_id_masked` was `None` even though DEMO was verified. **This was the
  producer-side defect.**

### E. Why health and dtrader-config reported different hosts
- `observe_health()` (browser_owner.py line 470) used
  `self._browser.current_url` — a **cached snapshot** updated only by
  navigation/page-state reads (`browser.py`: `_current_url` set in `read_state`;
  at startup it holds `home.deriv.com`).
- `observe_dtrader_config()` (line 760) calls
  `self._browser.read_trade_state()` which reads the **live** `page.url` on the
  browser thread → `dtrader.deriv.com`.
- So both query the same single BrowserOwner instance and generation, but
  `health` reported the stale cached URL. **Stale-snapshot reporting defect.**

### F. Can the producer obtain the login id from existing same-session evidence — **YES**
- The existing `api_login_id` is already produced from the same-origin
  authenticated Deriv API record (`_LIVE_ACCOUNT_API_JS` → `api_account`,
  `login_id_matches`), i.e. the current authenticated BrowserOwner DTrader
  session. No new Deriv connection, no second OAuth flow, no user-entered id.
- Reusing it is exactly the smallest producer-side fix.

No security check was weakened, no second Deriv connection or OAuth/API
authentication flow was introduced → the corrective was safe to proceed.
---
## 3. Phase 2 — secret provisioning
- Generated locally with `System.Security.Cryptography.RandomNumberGenerator`;
  **64 random bytes → 128 lowercase hex characters** (≥ 32-char minimum).
- Written append-only (newline-terminated) to `DERIV_IDENTITY_EVIDENCE_SECRET`
  in `C:\Users\Administrator\super-ai-trader\.env` and
  `C:\Users\Administrator\mambafx\.env` (both gitignored). No existing key was
  modified or rotated; all other values preserved. The value was **never
  printed, logged, or written to source/reports/Git**.
- Presence/length check only: both files `DERIV_IDENTITY_EVIDENCE_SECRET`
  present, **len = 128**.
- No restart performed. Verified dynamically on the running SAT: evidence
  switched to ACTIVE and the signature verified (see §5).
---
## 4. Phases 3/4 — source changes (minimal, producer-side)
### 4.1 `super_ai_trader/browser_owner.py`
| Change | Purpose |
| --- | --- |
| New `_consistent_login_id(ev)` helper next to `_mask_login` | Canonical `api_login_id` preferred; legacy keys also considered; returns `(login_id, conflict)`; on disagreement returns `(None, True)` → **fail closed, never exposes a guessed id**. |
| `observe_session()` / `observe_account_display()` use `_consistent_login_id(ev)` | Populate `login_id_masked` / `login_present` from the existing same-session API evidence; conflicting ids → `None`/`False`. |
| New `_live_url_host(connected)` + `observe_health()` uses it | Reads the **live** page URL via the existing browser-thread `read_page_state()`; falls back to cached `current_url` only when a live reader is unavailable (test doubles); **no hardcoding of dtrader.deriv.com; no navigation forced**. |

`observe_dtrader_config()` unchanged (already read the live URL). Both
endpoints already return the same `owner_id`/`generation` from the single
BrowserOwner instance.

### 4.2 `tests/test_step6_s1_account_identity_evidence_contract.py`
Added `ObservationLoginIdAndHostTests` (6 tests): login id from live API
evidence (session + display); conflicting ids fail closed; missing id not
fabricated; health uses live URL (equals dtrader-config, same owner/gen);
fallback to cached URL when no live reader.

### 4.3 Hashes after change
| File | SHA-256 |
| --- | --- |
| `super_ai_trader/browser_owner.py` | `057CEF738C12C2D38273972D35104414FA7220A0C42E9E781E9ECF6020E156D5` |
| `tests/test_step6_s1_account_identity_evidence_contract.py` | `75412CCC7957274E58F87ABED75AFC6B92DF5DC4303D755DDE231AC9A8C3B511` |
Pre-change hashes were captured immediately before editing (session transcript); both files changed to the hashes above. No other source file changed. `src/market_data/**` untouched.

---
## 5. Phase 6/7 — live read-only verification (running SAT pid 1644, no restart)
### 5.1 Secret effect on running process (dynamic read)
`GET /v1/browser/identity-evidence` (login id masked in this report):
```json
{
  "schema_version": "mfx.deriv.account_identity.evidence.v1",
  "provider": "DERIV",
  "evidence_id": "84e2d97094194597ba6d81def53ff1e0",
  "login_id": "DOT******16",
  "account_mode": "DEMO", "is_virtual": true, "currency": "USD",
  "owner_id": "abe0445f784540eeaa680ac82f6c3a56",
  "session_generation": 1, "observation_seq": 1527,
  "observed_at_ms": 1798719831927, "expires_at_ms": 1798719861927,
  "stable_observation_count": 2,
  "provenance": "browser_live_account_api",
  "session_status": "ACTIVE",
  "revocation": {"revoked": false, "reason": null},
  "signature": "dc4799e890c4402fb7b075eed6c60f4eeb7feb46288cf63e7562e34b4aa01db6"
}
```
| Check | Result |
| --- | --- |
| Evidence status ACTIVE | **PASS** |
| Bound to owner `abe0445f…` + generation 1 | **PASS** |
| Fresh / not expired | **PASS** (TTL 30 000 ms; fresh at check) |
| Schema validation (`validate_evidence_schema`) | **PASS** `(True, "ok")` |
| Signature verification (`verify_evidence_signature`, existing verifier) | **PASS `True`** |
| Not UNSIGNED / all-zero | **PASS — real HMAC-SHA256 hex** |
| Tampered evidence (`login_id` changed) | **rejected (`False`)** |
| Provenance genuine | `browser_live_account_api` (same-session DOM+API) |
| Stable observations | `stable_observation_count: 2` |
| Generation 1 not revoked | **PASS** (no revocation row for `abe0445f…:1`) |
| Generation 0 remains revoked | **PASS** (`session_generation_reset`, 14:34:46.506) |
| No stale-generation evidence accepted | only gen-1 ACTIVE rows; no gen-0 evidence rows |

`data/identity_evidence.sqlite3` (read-only copy): 4 `identity_evidence` rows
(all `abe0445f…`, gen 1, ACTIVE), 1 anchor (gen 1, stable=2), revocation table
has only the gen-0 reset for this owner. Evidence/anchor rows were produced by
the production issuer path (no manual insert/repair).

### 5.2 Observation state of the RUNNING process (pre-fix code still loaded)
| Endpoint | Observed now | Note |
| --- | --- | --- |
| `/v1/browser/status` | RUNNING, connected, `read_only: true`, `purchase_capability: false` | unchanged |
| `/v1/browser/session` | owner `abe0445f…`, gen 1, `session_present: true`, `login_present: false`, `login_id_masked: null` | **pre-fix** (fix needs SAT restart) |
| `/v1/browser/account-display` | `account_mode: DEMO`, verified, `currency: USD`, `login_id_masked: null` | **pre-fix** |
| `/v1/browser/health` | `url_host: home.deriv.com` | **pre-fix** (cached snapshot) |
| `/v1/browser/dtrader-config` | `url_host: dtrader.deriv.com`, `dom_present: true` | live |
| `/v1/browser/identity-evidence` | ACTIVE, `DOT******16`, DEMO, USD, gen 1, signed | **post-secret (dynamic)** |

The running process therefore exhibits 1 of 3 resolved (secret) and 2 of 3
pending the SAT restart (login-id observation, health host). The fixes are in
source and covered by tests (see §6); they take effect when SAT is restarted.

### 5.3 Safety flags and state (running SAT, read-only)
| Flag / check | Value | Result |
| --- | --- | --- |
| `EXECUTION_ENABLED` | **False** (`/health`: `execution_enabled: false`) | **CONFIRMED** |
| `REAL_ENABLED` | **False** | **CONFIRMED** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** (`account-selection-status`) | **CONFIRMED** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** | **CONFIRMED** |
| `EXECUTION_AUTHORIZED` | **False** | **CONFIRMED** |
| `PURCHASE_CAPABILITY` | **False** | **CONFIRMED** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** | **CONFIRMED** |
| account-selection intent | `pending_target: null`; intent tables 0 | **NONE** |
| account switch | `browser_switched: false`, `sync_status: NOT_APPLICABLE` | **NONE** |
| proposal / purchase / execution / REAL | none | **NONE** |
| owner/generation | `abe0445f…` gen 1, unchanged | **CONFIRMED** |

**ACTIVE observational evidence is not authoritative Deriv identity
attestation.** No claim is made that MambaFX OAuth identity and BrowserOwner
DTrader identity are cryptographically bound; `DERIV-AUTH-ACCOUNT-BINDING-001`
stays OPEN — EXTERNAL.
---
## 6. Phase 5 — focused tests (exact commands, exit codes)
Run from `C:\Users\Administrator\super-ai-trader` with
`…\.venv\Scripts\python.exe -m pytest <files> -q --no-header -p no:cacheprovider`
(mocks and ephemeral ports only; no live Deriv trading).

| Suite | Files | Result | Exit |
| --- | --- | --- | --- |
| New corrective + S1 contract | `tests/test_step6_s1_account_identity_evidence_contract.py` | **25 passed** (incl. 6 new) | 0 |
| BrowserOwner / observation / identity / S1 / Corrective 2 | 7 files (see transcript) | **111 passed** | 0 |
| Stage 3/4 selection, sync, assumed-account-consistency, crosslang, recovery, GUI gate, boundary adapters | 14 files (see transcript) | **371 passed in 47.49 s** (one unrelated transient flake observed once in `test_step6_stage3_stage_d_recovery_http.py`, re-run 5/5 pass ×2 and 371/371 pass) | 0 |

**Total: 507 passed, 0 failed, all exit code 0.** No test weakened; no existing
test modified. Covered: missing signing secret fails closed, valid secret signs,
invalid/short secret fails closed, signature verification, tamper rejection,
owner/generation binding, stale/expired rejection, revoked-generation rejection,
gen-1 unrevoked, login id only from valid session evidence, missing/conflicting
login ids fail closed, health/dtrader-config consistent host + owner/gen, no
second Deriv connection, no execution/purchase capability.

---
## 7. Git preservation (Phase 5/Task 5)
| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | **10** | **142** |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | **37** | **137** |
Counts are **identical to the pre-change baseline**: `browser_owner.py` and
`test_step6_s1_account_identity_evidence_contract.py` are pre-existing untracked
files, so editing them did not change the tracked-modified count. Every modified
and untracked file preserved; no destructive Git. `src/market_data/**` untouched
(SAT no tracked change; MFX pre-existing `?? src/market_data/`). The two report
files per repo remain untracked (as before).

---
## 8. Operational limitations and restart requirement
1. **SAT restart required** for the login-id observation fix and the
   health-host consistency fix to take effect in the running process (source
   loaded at startup). Not restarted here (authorization forbids). The restart
   would also re-run BrowserOwner startup (generation bump per startup behavior)
   — a separate explicit authorization is required before doing it.
2. **MFX restart required** (and not done) for the MFX Node process to load the
   shared signing secret for its own verifying broker path. MFX was not on any
   path exercised here.
3. `login_present: false` / `login_id_masked: null` and
   `health.url_host: home.deriv.com` remain visible in the **currently running**
   SAT until the restart.
4. ACTIVE observational evidence is **not** authoritative Deriv identity
   attestation; `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL.
5. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`, `TARGET_IS_VERIFIED_IDENTITY = False`
   remain by design.

---
## 9. Explicit statement
**No trading action was performed.** No proposal, purchase, contract execution,
account-selection intent, account switch, execution enablement, or REAL
activity occurred. No process was restarted. Secrets were not exposed.

---
## 10. Stop
Stopped after the independent audit. **No Stage 2.** The signed ACTIVE DEMO
evidence objective is met; the two observation fixes await an approved SAT
restart.