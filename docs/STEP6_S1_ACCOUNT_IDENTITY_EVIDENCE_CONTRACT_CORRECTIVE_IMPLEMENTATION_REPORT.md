# STEP 6 — S1 CORRECTIVE IMPLEMENTATION REPORT
## BrowserOwner Account-Identity Evidence Contract

**Date:** 2026-12-31
**Scope:** S1 only (BrowserOwner account-identity evidence contract).
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

---

## 1. Baseline and preservation evidence

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 117 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 114 |

Prior report verified in both repositories before any change:
`docs/STEP6_BROWSEROWNER_DEMO_OBSERVATIONAL_READINESS_REASSESSMENT_REPORT.md`
— SHA-256 `535D4A363893F4C0EC6DF20EE10128E2B9E9B36026BC89F5AF335F7265B59FBC` — MATCH.

No destructive Git operation; nothing staged/committed/pushed/merged/rebased.
All pre-existing dirty and untracked files preserved. No credential, cookie,
token or secret was exposed.

---

## 2. Source-level root cause

The **producer** `account_evidence.account_mode_evidence()` (DOM+API path)
computed the exact canonical login id:

```python
api_login = _active_login_id(api_account)      # canonical upper-case id
...
"api_login_id_present": bool(api_login),        # boolean ONLY
"login_id_matches": login_match,                 # boolean
```

It never returned the **value**. The **consumer**
`BrowserOwner.observe_account_identity()` then read:

```python
login_id = ev.get("account_login_id") or ev.get("active_loginid") or ev.get("login_id")
```

— none of which the producer emits → `login_id` is `None` → the observation
returned `session_status="UNAVAILABLE", error="login_id_unavailable"`.

**Reproduced directly:** calling the producer with a DEMO API record and
inspecting the returned dict showed `api_login_id_present: True` and **no**
`api_login_id` key; the consumer path then failed. The DOM+API evidence itself
was positive (DEMO verified, `login_id_matches True`, USD) — the contract simply
didn't carry the value.

---

## 3. Exact files changed

### `super_ai_trader/account_evidence.py` (producer — one contract addition)

In the DOM+API return dict, added two value fields (both derived from data the
function **already had**):

```python
"api_login_id": api_login,        # == _active_login_id(api_account), exact
"active_login_id": expected_login,  # canonical expected id (may be None)
```

All existing fields — including the boolean `api_login_id_present` and
`active_login_id_present` — were preserved for backward compatibility. The
legacy URL+DOM branch was not changed (it carries no API record).

### `super_ai_trader/browser_owner.py` (consumer — strict validation)

`observe_account_identity()` now:

1. reads the canonical `api_login_id`; falls back to the legacy keys only when
   `api_login_id` is absent (for pre-canonical callers/tests);
2. **fails closed** on contradictory evidence — if the canonical value and any
   legacy field differ → `login_id_evidence_conflict`;
3. validates the identifier strictly: `type(login_id) is str`, non-empty,
   **already canonical upper-case**, characters restricted to
   `ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-`, length ≤ 64 → otherwise
   `login_id_unavailable` / `login_id_malformed`;
4. rejects any boolean / wrapper / masked value as an identifier.
5. preserves unchanged: `account_mode_verified`, `login_id_matches`,
   `api_dom_mode_conflict`, `owner_not_running`, `browser_not_connected`, the
   `is_virtual` derivation and the `currency` requirement.

### `tests/test_step6_s1_account_identity_evidence_contract.py` (new, 19 tests)

---

## 4. Corrected evidence contract

Producer (DOM+API branch) fields for the login id:

| Field | Type | Meaning |
| --- | --- | --- |
| `api_login_id` | `str \| None` | **canonical value** — the exact login id the authenticated same-origin API record reported (`_active_login_id(api_account)`, upper case). **New.** |
| `active_login_id` | `str \| None` | the canonical expected active login id, when supplied. **New.** |
| `api_login_id_present` | `bool` | presence flag — **kept** for backward compatibility (never an identifier). |
| `active_login_id_present` | `bool` | presence flag — **kept**. |
| `login_id_matches` | `bool` | API id == active id — unchanged. |

---

## 5. Producer → consumer data flow

```
account_mode_evidence(url, dom_text, api_account, active_login_id)
  ├─ api_mode   = api_account_mode(api_account)
  ├─ api_login  = _active_login_id(api_account)        # canonical exact id
  ├─ expected   = active_login_id.strip().upper()
  ├─ login_match = api_login == expected
  └─ returns { ..., "api_login_id": api_login, ... }

BrowserOwner.observe_account_identity()
  ├─ ev = self._masked_evidence()                      # -> browser.read_live_account_evidence()
  ├─ login_id = ev["api_login_id"]  (fallback to legacy keys if absent)
  ├─ conflict check  -> login_id_evidence_conflict
  ├─ verified && login_matches  -> identity_not_verified
  ├─ api_mode vs mode           -> api_dom_mode_conflict
  ├─ strict str + canonical + char-set + length -> ACTIVE
  └─ obs = {session_status:"ACTIVE", login_id, account_mode, is_virtual, currency, …}
```

The value is the **exact** id from the authenticated API record — no
truncation, substitution, coercion or inference. It is **not** derived from a
masked display value, a URL, a label, a stale local-storage value, an account
enumeration or a boolean presence flag.

---

## 6. Strict validation and fail-closed behaviour

| Input | Result |
| --- | --- |
| valid DEMO evidence, exact id | `session_status=ACTIVE`, `login_id=<id>` |
| missing login id (or only the boolean flag) | `UNAVAILABLE` / `login_id_unavailable` |
| empty string | `UNAVAILABLE` |
| wrong type (int/list/bool) | `UNAVAILABLE` |
| malformed (`CR 1234`, `cr1234`, `CR-1234!`, `x`×65, masked `CR12****67`) | `UNAVAILABLE` / `login_id_malformed` |
| canonical vs legacy conflict | `UNAVAILABLE` / `login_id_evidence_conflict` |
| `account_mode_verified=False` / `login_id_matches=False` | `UNAVAILABLE` / `identity_not_verified` |
| REAL evidence | never `ACTIVE`, never DEMO |
| owner STOPPED / browser disconnected | `UNAVAILABLE` / `owner_not_running` / `browser_not_connected` |

Backward compatibility preserved: pre-canonical evidence using the legacy
`account_login_id` key still resolves; the legacy URL+DOM shape is unchanged.

---

## 7. Focused and regression test results

| Command | Result |
| --- | --- |
| `python -m pytest tests/test_step6_s1_account_identity_evidence_contract.py -q` | **19 passed** |
| `python -m pytest tests/test_step6_stage2_browser_owner.py tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py tests/test_account_evidence_api.py -q` | **54 passed** |
| `python -m pytest tests/test_step6_b1_production_gui_gate.py tests/test_step6_stage4b_assumed_account_consistency.py tests/test_step6_stage4b_worker_desktop_integration.py tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_stage3_stage_b_account_selection_comparison.py tests/test_step6_stage3_stage_c_account_selection.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **277 passed** |
| `python -m pytest tests -q` (full SAT suite) | **2,574 passed in 238.72 s**, 0 failed |

The focused tests exercise the **real** producer (`account_mode_evidence`) and
the **real** consumer (`BrowserOwner.observe_account_identity`) — not mocked
output. One initial fixture error (`api_account_mode` `'demo'` vs the producer's
`'DEMO'`) was corrected in the test, not in the product.

---

## 8. Safety invariant verification

- `EXECUTION_ENABLED = False` ✓
- `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"` ✓
- `TARGET_IS_VERIFIED_IDENTITY = False` ✓
- `EXECUTION_AUTHORIZED = False` ✓
- `PURCHASE_CAPABILITY = False` ✓
- REAL execution prohibited ✓
- No Stage A intent emitted; no account picker invoked; no account switched ✓
- No credential/cookie refresh; no second Deriv/OAuth connection ✓
- No proposal/purchase; no execution dispatch ✓
- `src/market_data/**` unchanged (MambaFX tracked diff = 0) ✓
- BrowserOwner enablement setting and lifecycle untouched ✓
- The authenticated session was not disturbed ✓

---

## 9. Explicit unresolved identity-binding limitations

- This correction **exposes the login id that the existing evidence already
  obtained**; it does **not** create an identity-attestation mechanism.
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL` (unchanged).
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` (unchanged).
- An observation match is still only an observation — not authoritative Deriv
  identity; not a mutual attestation between the MambaFX OAuth-selected account
  and the BrowserOwner DTrader account.
- Residual risks R1/R8/R9 remain unmitigated; R11 only partially reduced.
- S2 (no Stage A account-selection intent) remains open and was **not**
  addressed here.

---

## 10. SHA-256 and byte counts

This report is authored byte-identically in:
- `C:\Users\Administrator\mambafx\docs\STEP6_S1_ACCOUNT_IDENTITY_EVIDENCE_CONTRACT_CORRECTIVE_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_S1_ACCOUNT_IDENTITY_EVIDENCE_CONTRACT_CORRECTIVE_IMPLEMENTATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA256` and `Length`);
the digest is not embedded so the copies stay byte-identical (recorded in the
transcript).

---

## 11. Next step

Independent, strictly read-only acceptance audit. This report does not
self-certify acceptance.