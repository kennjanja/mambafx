# STEP 6 — BROWSEROWNER ENABLEMENT AND GENUINE DEMO OBSERVATIONAL READINESS REASSESSMENT

**Date:** 2026-12-31
**Scope:** observational DEMO readiness only.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> No credential, cookie value, token or secret is included in this report. Only
> hosts, cookie names, lengths and expiry dates are recorded.

---

## 1. Authorization and exact scope

Authorized: enable the **existing** BrowserOwner via
`MAMBAFX_BROWSER_OWNER_ENABLED=1`; start/attach it to a manually authenticated
DTrader DEMO session; perform observational session, account-consistency and
readiness checks; produce this operational readiness report.

**Not authorized and not performed:** proposals, purchases, account switching,
execution activation, autonomous trading, REAL activity, credential
use/collection, a second BrowserOwner/profile, a second OAuth/Deriv connection.

---

## 2. Pre-flight repository state

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | 118 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 114 |

Prior evidence verified in both repositories before any change:

| Document | SHA-256 | Result |
| --- | --- | --- |
| `STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_IMPLEMENTATION_REPORT.md` | `36AE0A0B07F50D5528278150AADF7B552D7D6924AC5808028C1390BC1CEFF2EE` | MATCH |
| `STEP6_B1_B2_PRODUCTION_INTEGRATION_CORRECTIVE_INDEPENDENT_ACCEPTANCE_AUDIT.md` | `8F3FE2BB99C82C5CA32A31553BC3FEF5782FC71067B4802F022897876C49F383` | MATCH |
| `STEP6_GENUINE_DEMO_SESSION_PREPARATION_OPERATIONAL_READINESS_REPORT.md` | `B162CD9A60E079351C7547E63DA28F25D304E85666EC5F1C4A0836C05069CA7C` | MATCH |

**Configuration inspected (pre-existing):** `DERIV_BROWSER=firefox`,
`DERIV_URL` = Deriv home dashboard, profile `.data/deriv-browser-profile`
(Firefox), `EXECUTION_ENABLED` unset (module constant False),
`MAMBAFX_BROWSER_OWNER_ENABLED` absent.

---

## 3. Configuration change (the only one made)

- **File:** `C:\Users\Administrator\super-ai-trader\.env` (existing file).
- **Change:** **one line appended** —
  `MAMBAFX_BROWSER_OWNER_ENABLED=1`.
- All pre-existing keys preserved unchanged (verified: 10 keys before → 11
  after). No secret value was displayed, rewritten or removed.
- No other configuration, environment variable, flag or file was changed.

---

## 4. BrowserOwner startup evidence

| Check | Result |
| --- | --- |
| `owner.enabled` after loading `.env` | `True` |
| `owner.start(headless=False)` | `{'ok': True, 'state': 'RUNNING', 'generation': 1}` |
| State after start | `RUNNING` |
| Generation | `1` |
| `is_browser_connected()` | `True` |
| Single owner (Windows named mutex + `mfx_browser_owner.lock`) | enforced, one owner; no ownership conflict |
| Profile in use | existing `.data/deriv-browser-profile` (Firefox) |
| Engine | `firefox` (`DERIV_BROWSER=firefox`) |
| Ownership record | `owner_id` present, generation 1, engine firefox |

At start the owned browser opens the configured `DERIV_URL` (Deriv home
dashboard, `home.deriv.com`), **not** DTrader. The browser was then navigated
(read-only) to `https://dtrader.deriv.com/` and the SPA was allowed to load.

---

## 5. Actual session observations

### 5.1 Operator login and session state

An operator authenticated manually in the owned DTrader window. Persisted
session state after login (metadata only):

| Cookie host | Name | Length | Expiry |
| --- | --- | --- | --- |
| `auth.deriv.com` | `__Host-ory_kratos_browser_…` | — | **VALID** |
| `.deriv.com` | `ory_session_…` (Deriv options session) | 428 | **VALID — 2027-01-14** |
| `.deriv.com` | `csrf_token_…` | — | VALID |
| `dtrader.deriv.com` | `active_loginid` (local storage) | 11 | present |

Before the login the `ory_session` cookie was expired (2026-12-29); after the
operator login it is valid to 2027-01-14. This confirms a genuine authenticated
DEMO DTrader session now exists in the existing profile.

### 5.2 Observations through the existing BrowserOwner API (at DTrader)

| Observation | Result |
| --- | --- |
| `observe_health()` | `state RUNNING`, `connected True`, `url_host dtrader.deriv.com`, fresh `observed_at` |
| `observe_account_display()` (masked) | `account_mode DEMO`, `account_mode_verified True`, `currency USD`, `login_id_masked` present |
| `observe_dtrader_config()` | DTrader page present (DOM observed) |
| **`observe_account_identity()`** | **`session_status UNAVAILABLE`, `error login_id_unavailable`** |
| Raw `_live_account_mode_evidence()` (DOM+API classifier) | `source live_dom_api`, `account_mode DEMO`, `account_mode_verified True`, `login_id_matches True`, `api_login_id_present True`, `api_account_mode demo`, `api_account_currency USD` |

**Key result:** the DOM+API evidence **is** complete and positive
(DEMO verified, same login, USD) — but `observe_account_identity()` fails to
produce an unmasked identity because of a **code-level gap** (see §8).

---

## 6. Account intent and consistency findings

- `get_intent_processor().status()` → `pending_target: None`,
  `sync_status: NOT_APPLICABLE`, `deriv_account_identity: UNAVAILABLE`.
- No Stage A `ACCOUNT_SELECTION_INTENT` exists: the MambaFX account-selection
  workflow was not exercised in this run (no selection event in the running
  application), and no intent was fabricated or manually created.
- Per the authorization: `pending_target` is absent → reported as
  **ACCOUNT_INTENT_UNAVAILABLE**. No target was derived from browser state; no
  account switch was performed; consistency was not treated as passed.
- `check_consistency(prepared={'account_type':'DEMO'})` →
  `REJECTED` / `prepared_preparation_id_malformed` (fail-closed).
- Statuses preserved: `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`,
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. `MATCHED`/assumed consistency is not
  and was not represented as authoritative Deriv identity attestation.

---

## 7. Readiness outcome

`readiness_engine.evaluate_readiness(expected={account_mode: DEMO, …},
observation={browser_connected: True, authenticated: <session_status ACTIVE?>
, account_mode: <observed>})` using the **actual** browser observation:

- `authenticated` is derived from `observe_account_identity().session_status ==
  'ACTIVE'`, which is **False** because of the `login_id_unavailable` gap in §8.
- Therefore the readiness result is **not** `READY_FOR_OPERATOR_REVIEW`; the
  engine reports an authentication/evidence-blocked state
  (`BLOCKED_AUTHENTICATION`) rather than a configuration-ready state.

**Outcome:** `SESSION_OBSERVED` at the page level (connected, DEMO verified from
DOM+API, USD), **`ACCOUNT_INTENT_UNAVAILABLE`**, **`NOT_READY`** — because the
identity observation cannot be completed and no Stage A target exists.

A readiness result would in any case never be purchase authorization.

---

## 8. Remaining blockers

| ID | Blocker | Evidence | Class |
| --- | --- | --- | --- |
| **S1** | `observe_account_identity()` cannot emit the account identity: `account_evidence.account_mode_evidence()` returns `api_login_id_present: True` (boolean) and **never includes the login-id value**; `browser_owner.observe_account_identity()` reads `account_login_id`/`active_loginid`/`login_id`, which are absent → `login_id_unavailable`. | verified by reading `account_evidence.py:119-196` and `browser_owner.py:560-597`; reproduced by direct call | **code gap** — needs a corrective implementation (separate authorization) |
| **S2** | No Stage A account-selection intent (`pending_target: None`, `sync_status: NOT_APPLICABLE`) — the B2 MambaFX emission path exists but no selection event was emitted in this run. | `get_intent_processor().status()` | needs an operator selection event (or B2 end-to-end run) |
| **S3** | `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` — authoritative mutual binding of the OAuth-selected account and the BrowserOwner DTrader account does not exist. | accepted dependency record | external dependency; **not** resolved by this run |
| **S4** | Residual risks R1/R8/R9 unmitigated; R11 partially reduced only. | prior audits | accepted DEMO assumption limits |

Blockers S1–S2 are **not** identity-binding claims; resolving them would only let
the observational path complete, not establish authoritative identity.

---

## 9. Tests and exact results

### A. Offline test results (no external effect)

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_b1_production_gui_gate.py tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py -q` | 111 passed |
| `python -m pytest tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_stage3_stage_b_account_selection_comparison.py tests/test_step6_stage3_stage_c_account_selection.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | 166 passed |

### B. Actual BrowserOwner observations

- owner start → `RUNNING`, generation 1, connected; mutex-enforced single owner.
- `observe_health()` → `url_host dtrader.deriv.com`, connected, fresh.
- `observe_account_display()` → DEMO verified, USD (masked login).
- `observe_dtrader_config()` → DTrader DOM present.
- `observe_account_identity()` → **`login_id_unavailable`** (see S1).
- raw `_live_account_mode_evidence()` → DEMO verified, `login_id_matches True`,
  `api_login_id_present True`, currency USD.

### C. Actual authenticated DEMO observations

- Genuine authenticated DEMO DTrader session confirmed in the existing profile:
  `ory_session` valid to **2027-01-14**; `active_loginid` present.
- This is **observation** evidence only — not authoritative Deriv identity.

### D. Readiness-engine results

- `evaluate_readiness(...)` with the actual observation → **NOT
  READY_FOR_OPERATOR_REVIEW** (`BLOCKED_AUTHENTICATION`-type state) because
  `authenticated` is False (S1).
- `check_consistency(...)` → `REJECTED / prepared_preparation_id_malformed`.

Offline tests are software evidence and are **not** presented as genuine DEMO
evidence.

---

## 10. Safety invariants (verified)

- `EXECUTION_ENABLED = False` ✓
- REAL execution prohibited ✓
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` ✓
- `TARGET_IS_VERIFIED_IDENTITY = False` ✓
- `EXECUTION_AUTHORIZED = False` ✓
- `PURCHASE_CAPABILITY = False` ✓
- No account switch occurred ✓ (no `select_dtrader_account`, no intent)
- No proposal submitted ✓
- No purchase performed ✓
- No second Deriv connection / OAuth integration created ✓
- `src/market_data/**` unchanged (tracked diff = 0) ✓
- Legacy MambaFX purchase routes fenced ✓
- Previous accepted reports unchanged (hashes above) ✓
- All pre-existing modified/untracked files preserved ✓

**Residual risks:** R1/R8/R9 unmitigated; R11 partially reduced only. No risk
was downgraded by this run. `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`.

---

## 11. Report SHA-256 and byte size / byte-identity

This report is authored byte-identically in:

- `C:\Users\Administrator\mambafx\docs\STEP6_BROWSEROWNER_DEMO_OBSERVATIONAL_READINESS_REASSESSMENT_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_BROWSEROWNER_DEMO_OBSERVATIONAL_READINESS_REASSESSMENT_REPORT.md`

Identity verified after writing with `Get-FileHash -Algorithm SHA256` and
`Length`; both copies have the same digest and byte size. The digest is not
embedded so the copies remain byte-identical (recorded in the transcript).

---

## 12. Repository preservation evidence

| Repo | HEAD (unchanged) | Staged | Modified | Untracked |
| --- | --- | --- | --- | --- |
| SAT | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 9 | 118 |
| MambaFX | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 114 |

No destructive Git operation; nothing staged/committed/pushed/merged/rebased.
Only `.env` gained the authorized one-line flag and the two reports exist in
both repositories. Temporary probe scripts were removed. No source or test was
modified.

---

## 13. Final status and stop

**FINAL STATUS:** BrowserOwner enabled and `RUNNING`; genuine authenticated DEMO
DTrader session **observed** (session valid, DEMO verified, USD); **no Stage A
intent** (`ACCOUNT_INTENT_UNAVAILABLE`); consistency **`REJECTED`**; readiness
**`NOT_READY`**; identity **`UNAVAILABLE`**.

**BLOCKER S1 (code gap) and S2 (no Stage A intent) must be resolved, under
separate authorization, before this observational path can complete.**

Stopped. No proposal; no purchase; execution not enabled; autonomous trading not
started; no further stage begun. Awaiting separate explicit authorization.
