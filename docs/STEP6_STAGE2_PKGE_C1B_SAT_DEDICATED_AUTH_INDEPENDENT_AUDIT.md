# STEP 6 — STAGE 2 — PKG-E — C1-B — SAT DEDICATED AUTH — INDEPENDENT READ-ONLY ACCEPTANCE AUDIT

**Phase:** C1-B independent audit
**Date:** 2026-12-31
**Auditor role:** independent read-only re-inspection of source, tests and evidence.

**FORMAL VERDICT: A — ACCEPTED (C1-B)**

---

## 1. Independent source verification (vs C1-A design, Option B)

| Requirement (C1-A) | Verified in `super_ai_trader\server.py` |
|---|---|
| Dedicated token loaded from env `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | **yes** — inside `run_server`, separate variable; cleared to `""` if `<32` or placeholder |
| Not added to `source_tokens`, not aliased to `token` or `MAMBAFX_API_TOKEN` | **yes** — separate name; grep shows only its own uses |
| Dedicated `authorized_identity_evidence()` | **yes** — new method: `Bearer ` prefix check + `secrets.compare_digest`, fail closed if empty |
| No fallback to `authorized()`/`authorized_source()`/`source_tokens` | **yes** — function never calls them |
| Accept only dedicated token | **yes** |
| Constant-time comparison | **yes** (`secrets.compare_digest`) |
| Route isolation: only the identity-evidence branch uses it | **yes** — dedicated call appears at exactly one branch (identity-evidence); all other branches remain `self.authorized()` (13 `self.authorized()` call sites preserved; `authorized()`/`authorized_source()` bodies unchanged — verified lines 392–406) |
| Response schema / semantics / loopback / query / method guards unchanged | **yes** — route branch unchanged except the auth call |
| No global middleware refactor | **yes** — no change to `do_GET`/`do_POST` dispatch beyond the one call |
| `authorized()`, `authorized_source()` unchanged | **yes** — bodies identical to baseline |
| Global token still works on its routes; source token still works | **yes** — only identity-evidence changed |

**Controls verified:** `_ACCOUNT_SELECTION_STATUS_ROUTE` branch restored to `self.authorized()` after an accidental early match; final file parse OK.

---

## 2. Credential isolation (all verified)

| Property | Verified |
|---|---|
| dedicated accepted by identity-evidence | test `test_c1b_dedicated_token_accepted_by_identity_evidence` → 200 |
| global rejected by identity-evidence | `test_c1b_global_token_rejected_by_identity_evidence` → 401 |
| `MAMBAFX_API_TOKEN` rejected by identity-evidence | `test_c1b_mambafx_api_token_rejected_by_identity_evidence` → 401 |
| dedicated rejected by other SAT endpoints | `test_c1b_dedicated_token_rejected_by_privileged_endpoints` → non-2xx (401/404/405) for `/v1/instructions`, `/v1/executions`, `/v1/browser/account-selection-request`, `/v1/sources/MAMBAFX/instructions`, `/v1/browser/account-sync-status`, `/v1/browser/observations` |
| missing/empty/invalid/malformed | 401 (tests) |
| unconfigured dedicated token fails closed | 401 even for the global token (test) |
| global still accepted where previously | `test_c1b_global_token_still_works_on_privileged_endpoints` → non-401 |
| compare_digest in dedicated path | source assertion test |
| method/query guards preserved | `test_c1b_method_and_query_guards_preserved` → 405 / 400 |

---

## 3. Independent re-run results (fresh)

| Command (cwd `super-ai-trader`) | Exit | Result |
|---|---|---|
| `python -m pytest tests/test_step6_stage3_identity_http.py -q` | 0 | **16 passed** |
| `python -m pytest tests/test_phase12_mambafx_token.py -q` | 0 | **6 passed** |
| targeted auth/route suites (10 files) | 0 | **210 passed** |
| `python -m pytest tests -q` (full) | 1 | **2581 passed, 21 failed** |
| `ast.parse(server.py)` | 0 | syntax valid |

**Full-suite failures are pre-existing, environment-caused, unrelated to C1-B:** all 21 are `browser_owner_already_active` (GUI/recovery tests try to create a second browser-owner while live SAT holds the mutex). Zero hits for identity-evidence/auth in the failure log.

---

## 4. Network boundary
- Loopback still uses socket peer `client_address[0]`; unchanged.
- No `Host`/`X-Forwarded-For` trust introduced (grep: none).
- Reverse-proxy behaviour unchanged from baseline (deployment assumes loopback; not claimed beyond source).

## 5. Secret handling
- No credential values in responses/logs/errors: tests assert the test token string is not in the response body.
- No `.env` modification; no credential generated/provisioned.
- Nothing printed in the audit.

## 6. Safety invariants (re-verified read-only)
SAT `/health` → `execution_enabled:false`, `account_mode:DEMO`; `DERIV_ACCOUNT_IDENTITY` `UNAVAILABLE`; no authoritative attestation; dedicated credential grants no execution/purchase authority; MFX cannot purchase; SAT sole execution authority; PREPARE/READY/MATCHED non-authorizing; UNCERTAIN never auto-retried; strategy stake unchanged; no global caps; `src/market_data/**` untouched (`?? src/market_data/`); flags `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` / `MAMBAFX_ACCOUNT_SELECTION_ENABLED` / `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` all **unset**.

## 7. Scope & preservation
- Changed only: `super_ai_trader\server.py` (50959 B, sha `ab47245c…55f790`) and `tests\test_step6_stage3_identity_http.py` (10869 B, sha `f47870cf…32148`).
- No MFX change; no config/.env change; no restart (SAT 30520 / MFX 24820 alive, start times unchanged); no Git staging/commit/destructive op; HEADs unchanged (`639da7ef…` SAT, `50a700b0…` MFX).
- C1-C not begun; C1-D not begun; C1-G not begun.

## 8. Findings / notes
- No security defect. One process note: the initial route patch briefly matched a look-alike `self.authorized()` branch; it was reverted and re-applied correctly — final source verified (only the identity-evidence branch uses the dedicated check). This is disclosed and does not affect the final result.
- Remaining dependencies (out of C1-B): C1-C provisioning, C1-D MFX env name, C1-G restart/flag.

## 9. Verdict
**A — ACCEPTED (C1-B).** All credential-isolation properties verified; existing auth behaviour preserved; tests executed and reported (including the pre-existing 21 env failures); scope and repository preserved.

**STOP after C1-B. Do not begin C1-C.**