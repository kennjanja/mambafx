# STEP 6 — S1 CORRECTIVE IMPLEMENTATION
## INDEPENDENT ACCEPTANCE AUDIT
### STRICTLY READ-ONLY — INDEPENDENT AUDITOR

**Date:** 2026-12-31
**Auditor role:** independent, strictly read-only verifier of the S1
account-identity evidence contract correction.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**No source, test, configuration, flag or existing report was modified by this
audit.**

---

## 1. Executive verdict

## **A — ACCEPTED**

S1 is genuinely corrected:

- **Producer** `account_evidence.account_mode_evidence()` now exposes the exact
  canonical login id it already obtained (`api_login_id`), alongside the
  unchanged boolean presence flags.
- **Consumer** `BrowserOwner.observe_account_identity()` reads the canonical
  field, validates it strictly, and fails closed on missing / empty / wrong-type
  / malformed / conflicting evidence.
- The real producer→consumer path now yields `session_status=ACTIVE` with the
  exact login id for valid DEMO evidence — verified directly, not merely mocked.

**No identity-attestation mechanism was created. `DERIV-AUTH-ACCOUNT-BINDING-001
= OPEN — EXTERNAL` and `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` are unchanged.**
Safety invariants intact; scope respected; `src/market_data/**` untouched.

---

## 2. Audit scope and methodology

- Source inspection (producer + consumer), direct reproduction of the original
  defect, independent test reruns, and invariant checks.
- The implementation report was **not** trusted as proof; each claim was
  re-derived from source and independently rerun tests.
- No live browser, Deriv connection, account switch, proposal, purchase or
  execution activation was performed.

---

## 3. Root cause confirmed independently

Reproduced the original defect before acknowledging the fix: calling
`account_mode_evidence(..., api_account=<DEMO record>, active_login_id=<id>)`
returned `api_login_id_present: True` and **no** `api_login_id` key; the
consumer read `account_login_id`/`active_loginid`/`login_id` (absent) →
`login_id_unavailable`. The DOM+API evidence itself was positive (DEMO verified,
`login_id_matches True`, USD).

---

## 4. Actual changed source (verified)

**`super_ai_trader/account_evidence.py`** — the DOM+API return dict gained:

```python
"api_login_id": api_login,          # == _active_login_id(api_account), exact
"active_login_id": expected_login,  # canonical expected id (may be None)
```

with the boolean `api_login_id_present` / `active_login_id_present` and
`login_id_matches` preserved. The legacy URL+DOM branch unchanged.

**`super_ai_trader/browser_owner.py`** — `observe_account_identity()`:

- reads `api_login_id` first, falls back to legacy keys only when it is absent;
- fail-closed conflict check → `login_id_evidence_conflict`;
- strict identifier validation: `type(...) is str`, non-empty, already canonical
  upper-case, chars in `ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-`, length ≤ 64 →
  otherwise `login_id_unavailable` / `login_id_malformed`;
- preserves the existing `account_mode_verified` / `login_id_matches` /
  `api_dom_mode_conflict` / `owner_not_running` / `browser_not_connected`
  gates, `is_virtual` derivation and currency requirement.

**`tests/test_step6_s1_account_identity_evidence_contract.py`** — new, 19 tests.

**Scope check:** the only SAT source modified by this work is
`account_evidence.py` (plus the pre-existing modified `browser_owner.py` which
is untracked in git); all other modified files pre-date this task.

---

## 5. Producer → consumer data flow (verified)

```
account_mode_evidence(url, dom, api_account, active_login_id)
  api_login = _active_login_id(api_account)     # canonical exact id
  returns {..., "api_login_id": api_login, ...}

BrowserOwner.observe_account_identity()
  login_id = ev["api_login_id"]  (or legacy fallback)
  conflict check → strict validation → ACTIVE / UNAVAILABLE
```

The value is exact (no truncation/substitution/coercion/inference) and is not
derived from a masked value, URL, label, stale localStorage, enumeration or
boolean flag.

---

## 6. Test quality and real integration coverage (independently rerun)

- `python -m pytest tests/test_step6_s1_account_identity_evidence_contract.py -q`
  → **19 passed**.
- `python -m pytest tests/test_step6_stage2_browser_owner.py tests/test_account_evidence_api.py -q`
  → **47 passed**.

The focused tests exercise the **real** producer and **real** consumer (the
fake is only the browser's `read_live_account_evidence()` returning a real
`account_mode_evidence()` dict), covering: value propagation, valid DEMO parse,
missing/empty/wrong-type/malformed/conflicting evidence, boolean-flag and masked
value non-substitution, unauthenticated + REAL rejection, owner/browser
fail-closed, and legacy backward compatibility.

One test-fixture error (`api_account_mode` `'demo'` vs the producer's `'DEMO'`)
was corrected in the test, not the product.

---

## 7. Backward compatibility and fail-closed behaviour

- Pre-canonical evidence using the legacy `account_login_id` still resolves.
- Legacy URL+DOM evidence shape unchanged.
- All fail-closed paths preserved and strengthened; no gate weakened.

---

## 8. Scope compliance, preservation, invariants

- `EXECUTION_ENABLED = False`; `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`;
  `TARGET_IS_VERIFIED_IDENTITY = False`; `EXECUTION_AUTHORIZED = False`;
  `PURCHASE_CAPABILITY = False`; REAL prohibited — all verified.
- No Stage A intent emitted; no account picker invoked; no account switched;
  no credential/cookie refresh; no second Deriv/OAuth connection; no
  proposal/purchase; no execution dispatch.
- `src/market_data/**` tracked diff = 0 (MambaFX untouched).
- Repository HEADs unchanged (SAT `639da7ef…`, MambaFX `50a700b0…`), staged 0;
  all pre-existing dirty/untracked files preserved; no destructive Git operation;
  temporary probe files removed.
- Prior reassessment report hash unchanged (`535D4A36…`).

---

## 9. Unresolved identity-binding limitations (unchanged)

- This correction only exposes the login id the evidence already obtained; it is
  **not** an identity attestation.
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`;
  `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- Observation agreement is not authoritative Deriv identity; residual risks
  R1/R8/R9 unmitigated, R11 partially reduced only.
- **S2 (no Stage A account-selection intent) remains open** and was not in
  scope.

---

## 10. Final verdict

## **A — ACCEPTED**

S1 is genuinely corrected and verified in source, via the real producer→consumer
path, and by independently rerun tests. No safety gate was weakened; no REAL
bypass; no identity-binding claim introduced; scope respected.

**This acceptance does not authorize S2 intent generation, account switching,
proposal/purchase testing, execution activation or REAL activity.** Those
remain separate authorization gates.

---

## 11. Report hash

The S1 implementation report
(`STEP6_S1_ACCOUNT_IDENTITY_EVIDENCE_CONTRACT_CORRECTIVE_IMPLEMENTATION_REPORT.md`)
is verified byte-identical in both repositories; this audit report is authored
byte-identically in both (digests recorded in the transcript, not embedded so
the copies stay byte-identical).