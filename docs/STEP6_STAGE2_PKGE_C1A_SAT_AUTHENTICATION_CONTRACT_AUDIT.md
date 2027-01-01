# STEP 6 — STAGE 2 — PKG-E — C1-A — READ-ONLY SAT AUTHENTICATION-CONTRACT AUDIT

**Phase:** C1-A only — read-only source-level audit of the proposed dedicated SAT identity-evidence authentication contract.
**Date:** 2026-12-31
**Scope:** READ-ONLY. No source/test/config/env change, no credential, no restart, no authenticated HTTP, no account selection, no proposal/purchase, no Git mutation.

**FORMAL VERDICT: A — ACCEPTED (contract design is safe and supported by the actual SAT architecture)**

The dedicated credential `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` can be introduced as a route-specific authorization branch on `GET /v1/browser/identity-evidence` **without changing** `authorized()`, `authorized_source()`, `/v1/instructions`, `/v1/executions`, account-selection or any other `/v1/browser/*` route. Option **B** (dedicated credential replaces the global token on that endpoint) is **supported** by the source. Existing SAT tests that use the global token on identity-evidence must be updated (a known, small change). Secret-management limitation remains an explicit unresolved operational dependency.

---

## 1. Repository preservation (before inspection)

| Item | Value |
|---|---|
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| MFX modified / untracked | 37 / 220 |
| SAT modified / untracked | 10 / 289 |
| Dirty SAT files | 10 tracked-modified (existing prior work — preserved, not touched) |
| SAT pid / MFX pid | 30520 (15:43:11) / 24820 (15:59:11) — alive, not restarted |
| `src/market_data/**` | `?? src/market_data/` untracked, unchanged |
| Git ops | none (no reset/clean/checkout/restore/stash/rebase/stage/commit/push/merge) |

---

## 2. Existing SAT authentication architecture (exact source)

File: `C:\Users\Administrator\super-ai-trader\super_ai_trader\server.py` (49370 B, sha256 `b0eb47aa…894049`).

| Line(s) | Content |
|---|---|
| 80 | `_IDENTITY_EVIDENCE_ROUTE = "/v1/browser/identity-evidence"` |
| 106–122 | `load_env()` — reads SAT `.env` |
| 118 | `_READ_ONLY_BROWSER_ROUTES = frozenset(_BROWSER_OBSERVATION_ROUTES.keys()) \| {_IDENTITY_EVIDENCE_ROUTE}` |
| 125–129 | `_env_token(name)` helper (reads env, strips) |
| 337–341 | global token: `token = _env_token("SUPER_AI_TRADER_TOKEN")` → `server` stores it; fails closed if `<32` |
| 341–345 | per-source: `source_tokens = {}`; for each configured source `source_tokens[id] = _env_token(f"{id}_API_TOKEN")` — `MAMBAFX_API_TOKEN` → `source_tokens['MAMBAFX']` |
| 385–386 | `def authorized(self): return secrets.compare_digest(self.headers.get("Authorization",""), "Bearer " + self._token)` → **global token only, constant-time** |
| 388–399 | `def authorized_source(self, source_id)`: accepts `Bearer <source_tokens[source_id]>` **OR** the global token (both `compare_digest`) |
| 478–481 | identity-evidence GET branch: `if parsed.path == _IDENTITY_EVIDENCE_ROUTE: if not self.authorized(): 401; if not _is_loopback_host(self.client_address[0]): 403; if parsed.query: 400; payload = _identity_evidence_payload(); 200; return` |
| 439–443 | `do_GET`: `_browser_route_loopback(self)` gate BEFORE route handling (loopback via socket peer) |
| 823–847 | method guards: `_READ_ONLY_BROWSER_ROUTES` → PUT/POST/PATCH/DELETE → 405; `OPTIONS` → 204 |
| 536 | `POST /v1/instructions` → `self.authorized()` (global) |
| 564 | `POST /v1/sources/<ID>/instructions` → `self.authorized_source(source_id)` |
| 588 | `POST /v1/executions` → `self.authorized()` (global) |
| 626 | account-selection request → `self.authorized()` (global) |
| 667 | other `/v1/browser/*` POST → `self.authorized()` (global) |

### 2.1 Auth performed before route handling?
**Yes.** `do_GET` computes a loopback gate (`_browser_route_loopback`) before dispatch; the identity-evidence branch itself re-checks `authorized()` first, then loopback, then query, then payload. `do_POST` runs the method guard then each route check. No auth runs *after* payload construction.

### 2.2 Shared middleware / accidental broader acceptance?
There is **no** shared middleware layer — every route calls `self.authorized()` or `self.authorized_source(...)` explicitly.
- `authorized()` compares only to the global token.
- `authorized_source()` accepts the source token **or** the global token — never a third credential.
- `source_tokens` only contains configured `{SOURCE_ID}_API_TOKEN` values. There is no wildcard and no fallback path that would accept an arbitrary `Authorization`.

**Implication for C1:** a new credential is **not** consulted by either existing function — so if `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` is stored only in a new attribute and only read by a new `authorized_identity_evidence()`, it **cannot** accidentally be accepted by `/v1/instructions`, `/v1/executions`, account-selection, or `/v1/browser/*` (they call `authorized()`/`authorized_source()` which compare against different values).

### 2.3 Method / path / host / loopback restrictions (current)
| Restriction | Implementation |
|---|---|
| Method | `_READ_ONLY_BROWSER_ROUTES` + `do_POST`/`do_PUT`/… guards → 405 for non-GET on identity-evidence (tested: `test_identity_evidence_post_put_delete_patch_405`) |
| Path | exact equality `parsed.path == _IDENTITY_EVIDENCE_ROUTE` |
| Query | `parsed.query` non-empty → 400 `unexpected_query` (tested) |
| Loopback | `_is_loopback_host(self.client_address[0])` — **socket peer**, not Host header; `_browser_route_loopback(self)` at 439–443 also uses `client_address` |
| Reverse proxy | **no** `X-Forwarded-For`/`Forwarded` handling anywhere in `server.py`; the code trusts `client_address` only (checked by grep). `_is_loopback_host` accepts `127.*`, `::1`, and the literal `"localhost"` (a socket IP is never `"localhost"`, so that string is harmless) |

**Assessment:** Host headers cannot undermine the loopback restriction — it is evaluated on the socket peer address, not on attacker-controllable headers. If SAT were ever placed behind a reverse proxy, the proxy would appear as the loopback peer and could forward external clients; the current deployment assumes **no proxy** (SAT bound to 127.0.0.1). Any future proxy deployment would need re-analysis — document as a deployment assumption, not changed now.

---

## 3. Dedicated authorization function assessment

A new function can be added **without changing** existing behaviour:

```
def authorized_identity_evidence(self):
    tok = self._identity_evidence_token            # from MAMBAFX_IDENTITY_EVIDENCE_TOKEN
    if not tok:                                    # absent → fail closed
        return False
    hdr = self.headers.get("Authorization", "")
    return (isinstance(hdr,str) and hdr.startswith("Bearer ")
            and secrets.compare_digest(hdr[7:], tok))
```

- Accepts **only** `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (constant-time compare).
- Fail-closed when the token is absent / empty / < min length / invalid → returns False → route 401.
- **No** fallback to `SUPER_AI_TRADER_TOKEN`; **no** fallback to `MAMBAFX_API_TOKEN`; never consults `source_tokens`.
- Never grants execution/purchase authority (it only gates a read-only GET that returns observations; no authority flags).
- `authorized()` and `authorized_source()` are untouched; their routes behave identically.
- Route-specific enforcement is possible without modifying global behaviour: change only the identity-evidence branch to call `authorized_identity_evidence()` instead of `authorized()`.

**Conclusion: route-specific authorization is enforceable without touching global authentication.**

---

## 4. Global-token compatibility decision

| Option | Description | Assessment |
|---|---|---|
| **A** | global SAT token stays accepted on identity-evidence | Least-privilege is **not** achieved: the endpoint would still admit the 96-char global token (which also does instructions/executions). MFX must never hold it; but the endpoint accepting it keeps a broader credential valid there. |
| **B (preferred)** | dedicated credential **only** on identity-evidence; global token continues on all its other routes | **Supported by source.** Only the identity-evidence branch changes to call `authorized_identity_evidence()`. Global token still works everywhere else (`authorized()` unchanged). `MAMBAFX_API_TOKEN` still works on source switch (unchanged). No credential silently broadened or aliased. |

**Material compatibility note (source-grounded):** existing SAT tests (`C:\Users\Administrator\super-ai-trader\tests\test_step6_stage3_identity_http.py`) call the identity-evidence route with the **global** token (`token="Bearer " + TOKEN` at lines 103, 120, 127). Under **B**, those assertions would fail (they'd get 401) and must be updated to use the dedicated token — a required, documented test change (not a safety problem). The unauthenticated-401 test (line 73–76) stays valid.

**Recommendation: adopt B.** Source architecture supports it safely. If the operator prefers zero test churn, Option A remains safe *provided* MFX never receives the global token; but B is the cleaner least-privilege outcome.

---

## 5. Loopback / network boundary analysis
- Loopback is enforced by **socket peer** (`client_address[0]`) — not Host, not Forwarded. `_is_loopback_host` (checked) handles IPv4 127.0.0.0/8 and `::1`.
- No `X-Forwarded-For` support in code → a proxy in front of SAT would make the proxy the peer and could forward external traffic; deployment must keep SAT bound to loopback (current).
- **Recommendation:** keep the existing socket-peer loopback check as-is for the new credential branch (fail closed); do **not** add header-based trust. Document the "no reverse proxy" deployment assumption.

---

## 6. Secret-management limitation
Both repos use plaintext `.env` + process environment variables with **manual** rotation. There is **no** secret manager / OS store identified. **This is an unresolved operational dependency** (documented in the C1 design docs). This audit did **not**: create token, read/print secret values, copy tokens between repos, modify `.env`, introduce a secret manager, or claim the environment is a secure secret store.

---

## 7. Change inventory for a future C1 implementation (NOT done)

### Verified existing files
| File | Change | Why | Regression risk | Tests |
|---|---|---|---|---|
| `super_ai_trader\server.py` (verified, 49370 B) | add `identity_evidence_token` load from `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (~337–341); add `authorized_identity_evidence()` (~385–399); change route branch ~478–479 to call it | route-specific least privilege | must not touch `authorized`/`authorized_source`; must not break existing routes | SAT 1–12 (below) |
| `tests\test_step6_stage3_identity_http.py` | update global-token calls on identity-evidence to the dedicated token; add 401-for-global test | under Option B these calls now get 401 | test-only | updated + new |
| `tests\test_phase12_mambafx_token.py` | keep; add assertion `MAMBAFX_API_TOKEN` → identity-evidence 401 | scope lock | test-only | case 3 below |
| `mambafx\server.js` (PKG-D route ~517–519) | read `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` instead of `SUPER_AI_TRADER_TOKEN` | MFX must send the dedicated token | server-side only | MFX tests |
| `super-ai-trader\.env` / `mambafx\.env` | add `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (operator) | provisioning | secret handling | — |

### Proposed future files
- New SAT test file for the dedicated contract (name **NOT VERIFIED**).
- New MFX test file (name **NOT VERIFIED**).

### Cannot yet be verified
- exact future test filenames; the precise min-length/format rule for the new token (recommend ≥32, consistent with existing); whether the operator keeps or removes global-token acceptance on identity-evidence (decision).

---

## 8. Test review — existing + required additions (NOT run; read-only)

**Existing tests found (relevant):**
- `tests\test_step6_stage3_identity_http.py` — identity-evidence HTTP: unauth 401, global-token 200, 405 on non-GET, query 400.
- `tests\test_phase12_mambafx_token.py` — `MAMBAFX_API_TOKEN` ingestion works when enabled, global still works for source, **MAMBAFX token not valid for other source (401)**, **not valid for admin/execution endpoints (401)**, invalid token 401.

**Required additions (design):**
1. dedicated token accepted by identity-evidence (200).
2. global token rejected by identity-evidence (401) [Option B].
3. `MAMBAFX_API_TOKEN` rejected by identity-evidence (401).
4. dedicated token rejected by `/v1/instructions`, `/v1/executions`, proposal/purchase, account-selection request, other `/v1/browser/*` (401).
5. missing / empty / malformed (`Bearer` no token, non-Bearer) / invalid / revoked (env removed) → fail closed (401).
6. constant-time compare asserted (code inspection / no early-exit).
7. wrong method → 405; wrong path → 401/404; query → 400.
8. non-loopback → 403; loopback → accepted (in-process).
9. existing global + source behaviour unchanged (re-run existing suites).

**No tests were executed** in C1-A (read-only; no authenticated HTTP). Reported as *designed, not run*.

---

## 9. Safety-invariant verification (read-only, observed)
| Invariant | Observed |
|---|---|
| EXECUTION_ENABLED FALSE | SAT `/health` → `execution_enabled:false` |
| REAL_ENABLED FALSE | policy DEMO-only (unchanged); no REAL route |
| DERIV_ACCOUNT_IDENTITY = UNAVAILABLE | payload unchanged (no identity attestation created) |
| No authoritative Deriv identity attestation | HMAC ≠ identity (design unchanged) |
| Dedicated credential grants execution authority | **no** — new function gates only a read-only GET |
| MFX cannot purchase | no purchase route in MFX |
| SAT sole execution authority | unchanged |
| PREPARE/READY/MATCHED non-authorizing | unchanged |
| UNCERTAIN never auto-retried | unchanged |
| No account switching / proposal / purchase / trade | none performed |
| `src/market_data/**` untouched | `?? src/market_data/` only, unchanged |
| Flags `MAMBAFX_IDENTITY_EVIDENCE_ENABLED`, `MAMBAFX_ACCOUNT_SELECTION_ENABLED`, `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | all **absent/unset** |
| Processes | SAT 30520 (15:43:11), MFX 24820 (15:59:11) — alive, not restarted |

---

## 10. Actions NOT performed (explicit)
No source/test/config/env change; no credential generated/provisioned; no service start/stop/restart; no flag enabled; **no authenticated HTTP request**; no account selection/session; no proposal/purchase/trade; no Git staging/commit/push/merge/rebase/reset/clean/checkout/restore/stash; no secret value read, printed, copied or transmitted; no secret manager introduced; no documentation other than this report.

---

## 11. Open risks & dependencies
1. **Secret storage** — plaintext `.env`, manual rotation → unresolved operational dependency.
2. **Test update** — existing identity-evidence tests use the global token; Option B requires updating them (known, small).
3. **Deployment assumption** — SAT must stay bound to loopback / no reverse proxy; if a proxy is introduced, the socket-peer loopback check would trust the proxy (re-analysis needed).
4. **Min-length/format** for the new token is a design choice (recommend ≥32).
5. **Global-token acceptance on identity-evidence** — operator decides A vs B; recommend B.

---

## 12. Recommendation for C1-B

Proceed to **C1-B** (SAT endpoint-specific authorization) **only after separate operator authorization**, with:
- **Option B**: add `identity_evidence_token` (env `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`, min ≥32, fail closed), add `authorized_identity_evidence()` (constant-time, dedicated-only, no fallback), change the identity-evidence branch (~478–479) to call it; leave `authorized()`/`authorized_source()` and all other routes untouched.
- Update the existing identity-evidence tests to use the dedicated token; add the new test cases (§8).
- No change to MFX in C1-B (MFX env-name change is C1-D); no restart in C1-B (unit tests only).
- Independent acceptance audit with A/B/C verdict before C1-C.

**VERDICT: A — ACCEPTED** (contract design is technically grounded and safe; residual dependency = secret storage + test updates, both documented).
**STOP after C1-A. Do not begin C1-B or any implementation.**