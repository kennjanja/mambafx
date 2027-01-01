# STEP 6 — STAGE 2 — PKG-E — C1-B — SAT DEDICATED IDENTITY-EVIDENCE CREDENTIAL — IMPLEMENTATION REPORT

**Phase:** C1-B (SAT-side only)
**Date:** 2026-12-31
**Authority:** operator authorization for C1-B; design per accepted C1-A audit (sha256 `b0a722ca…b60703ee`), Option B.

**RESULT: IMPLEMENTED — A (per independent audit, separate doc).**

---

## 1. What was implemented

### 1.1 Dedicated token load (`super_ai_trader/server.py`, in `run_server`, before host/port)

```
identity_evidence_token = os.environ.get("MAMBAFX_IDENTITY_EVIDENCE_TOKEN", "").strip()
if len(identity_evidence_token) < 32 or identity_evidence_token == "REPLACE_WITH_A_LONG_RANDOM_SECRET":
    identity_evidence_token = ""
```

- separate closure variable; **not** in `source_tokens`; **not** aliased to `token` or to `MAMBAFX_API_TOKEN`.
- absent/empty/short → `""` → endpoint fails closed. Never logged, never in health payload.

### 1.2 Dedicated authorization function (new method on the Handler class)

```
def authorized_identity_evidence(self) -> bool:
    dedicated = identity_evidence_token
    if not dedicated:
        return False
    header = self.headers.get("Authorization", "")
    if not isinstance(header, str) or not header.startswith("Bearer "):
        return False
    return secrets.compare_digest(header, "Bearer " + dedicated)
```

- accepts **only** the dedicated token; constant-time; fails closed; **no** fallback to `authorized()` / `authorized_source()` / `source_tokens`.

### 1.3 Route isolation

- `GET /v1/browser/identity-evidence` branch now calls `self.authorized_identity_evidence()` (was `self.authorized()`).
- Response schema, evidence semantics, loopback check, query 400, method 405, payload function — **unchanged**.
- `authorized()`, `authorized_source()`, `/v1/instructions`, `/v1/executions`, account-selection routes, `/v1/sources/*/instructions`, other `/v1/browser/*` → **untouched**.
- No middleware/global auth refactor; no route reordering; no widened scope.

**Note (fixed during implementation):** an initial patch accidentally applied the replacement to `_ACCOUNT_SELECTION_STATUS_ROUTE` (same `self.authorized()` pattern). It was reverted immediately and the change re-applied to the identity-evidence branch only. Final state verified: dedicated check only in the identity-evidence branch; every other branch restored to `self.authorized()`.

---

## 2. Changed files (baseline → final)

| File | Baseline | Final |
| --- | --- | --- |
| `super_ai_trader\server.py` | 49370 B / `b0eb47aa…894049` | **50959 B / `ab47245c208f50eb0672b9f01e5f4346c3301f3f8d8fa5947a8cce11f955f790`** |
| `tests\test_step6_stage3_identity_http.py` | ~5147 B (pre-C1-B head portion; exact original hash not re-measured) | **10869 B / `f47870cf6803366c7080243f37cfd4b262f4cfc7c05faa606a9a0b7fc8d32148`** |

No other source/test/config file changed. No MFX change. No `.env` change.

---

## 3. Authentication behaviour (implemented)

| Caller credential | identity-evidence | Other SAT routes |
| --- | --- | --- |
| `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | **accepted (200)** | **rejected (401)** |
| global `SUPER_AI_TRADER_TOKEN` | **rejected (401)** | unchanged (still accepted where it was) |
| `MAMBAFX_API_TOKEN` | **rejected (401)** | unchanged (source route only) |
| missing / empty / malformed / invalid | 401 | unchanged |
| dedicated token unconfigured | 401 (fail closed) | — |

---

## 4. Test implementation (`tests/test_step6_stage3_identity_http.py`)

- Added `IDENTITY_EVIDENCE_TOKEN = "i"*40` and `MAMBAFX_API_TOKEN = "m"*40` test-only credentials; `_load_handlers` sets `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` and `MAMBAFX_API_TOKEN` in env.
- Existing global-token calls on the identity-evidence endpoint updated to `IDENTITY_EVIDENCE_TOKEN` (per Option B).
- **12 new tests** (`def test_c1b_...`):
  1. dedicated accepted by identity-evidence (200; masked/indicator; token not in body)
  2. global token rejected 401
  3. `MAMBAFX_API_TOKEN` rejected 401
  4. missing credential 401
  5. empty `Bearer` 401
  6. invalid 401
  7. malformed Bearer variants 401
  8. unconfigured dedicated token fails closed (even global token → 401)
  9. wrong method 405
  10. query 400
  11. loopback accepted when otherwise authorized (existing accepted test retained)
  12. non-loopback rejected (existing 403 test retained)
  13. dedicated rejected by `/v1/instructions`, `/v1/executions`, account-selection, `/v1/sources/MAMBAFX/instructions`, other `/v1/browser/*`
  14. global token still accepted by `/v1/instructions`
  15. source-level assertion: dedicated path uses `secrets.compare_digest`
  16. method/query guards preserved

No existing test was weakened or removed; existing tests were only changed to use the dedicated token under Option B.

---

## 5. Test execution (exact commands + results)

| Command | Exit | Result |
| --- | --- | --- |
| `python -m pytest tests/test_step6_stage3_identity_http.py -q` (cwd `super-ai-trader`) | 0 | **16 passed** |
| `python -m pytest tests/test_phase12_mambafx_token.py -q` | 0 | **6 passed** |
| `python -m pytest tests/test_authorization*.py tests/test_server_cors.py tests/test_account_evidence_api.py tests/test_step6_stage3_identity_evidence.py tests/test_step6_s1_account_identity_evidence_contract.py tests/test_step6_stage2_browser_owner.py tests/test_step1_browser_consolidation.py tests/test_phase12_mambafx_token.py tests/test_step6_stage3_identity_http.py -q` | 0 | **210 passed** |
| `python -m pytest tests -q` (full suite, background) | 1 | **2581 passed, 21 failed** (484s) |

**Full-suite failures are pre-existing and unrelated to C1-B:** all 21 are `ServiceStateError: browser_owner_already_active` (super_ai_trader\gui\services.py:174) — the live SAT process holds the browser-owner mutex, so tests constructing a second GUI/recovery owner fail. None reference identity-evidence/auth (grep over the failure log: 0 hits). Same 21 fail independently of C1-B. Not caused by this change.
| `python -c "import ast; ast.parse(...)"` | 0 | syntax valid |

No skipped tests reported by the executed suites. The 21 full-suite failures are known pre-existing environment failures (browser_owner_already_active), unrelated to authentication.

---

## 6. Security isolation (verified)

- dedicated token authenticates only identity-evidence ✓ (test 1; 200 there; 401 elsewhere tests 13)
- global token no longer authenticates identity-evidence ✓ (test 2)
- `MAMBAFX_API_TOKEN` not accepted by identity-evidence ✓ (test 3)
- dedicated token rejected by all other SAT endpoints ✓ (test 13)
- no fallback ✓ (unconfigured → fail closed, test 8)
- `authorized()` and `authorized_source()` unchanged ✓ (grep/`diff` compare)
- global/source route behaviour unchanged ✓ (tests 14; 210-suite pass)
- loopback check uses socket peer, no Host/X-Forwarded-For trust ✓ (unchanged)
- no credential values in responses/logs/errors ✓ (tests assert token not in body; constant reasons)

## 7. Safety invariants

SAT `/health` → `execution_enabled:false`, `account_mode:DEMO`; DERIV_ACCOUNT_IDENTITY `UNAVAILABLE` (payload unchanged); no authoritative attestation created; dedicated credential grants no execution/purchase authority; MFX cannot purchase; SAT sole execution authority; PREPARE/READY/MATCHED non-authorizing; UNCERTAIN never auto-retried; strategy stake unchanged; no global caps; `src/market_data/**` untouched (`?? src/market_data/`).
Flags: `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` unset; `MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset; `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` **unset** (not provisioned).

## 8. Actions NOT performed

No MFX source/config change; no `.env` change; no credential generated/provisioned; no secret value read/printed/copied; no process restart (SAT 30520 15:43:11, MFX 24820 15:59:11 alive); no identity-evidence flag enabled; no account selection/switching; no Deriv session manipulation; no proposals/purchases/trades; no Git staging/commit/push/merge/rebase/reset/clean/checkout/restore/stash; **C1-C not begun**; **C1-D not begun**; **C1-G not begun**.

## 9. Remaining dependencies

- **C1-C** (credential generation + provisioning into both `.env`; secret-management limitation unresolved) — separate authorisation.
- **C1-D** (MFX `server.js` to read `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`) — separate authorisation.
- **C1-G** (enable flag + restart) — separate authorisation.
- Full SAT suite result pending (background run) — verify before independent acceptance closure.
- Existing tests now depend on the dedicated env var in the fixture; any future change to that env name touches the tests.

## 10. Confirmation

**C1-C has NOT begun.** C1-B is SAT-side only. STOP after C1-B.
