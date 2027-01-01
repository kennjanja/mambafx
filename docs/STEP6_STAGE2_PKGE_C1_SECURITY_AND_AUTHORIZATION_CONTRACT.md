# STEP 6 — STAGE 2 — PKG-E C1 — SECURITY AND AUTHORIZATION CONTRACT

**Phase:** DESIGN-ONLY (no implementation)
**Date:** 2026-12-31
**Companion:** `STEP6_STAGE2_PKGE_C1_READ_ONLY_CREDENTIAL_IMPLEMENTATION_SPECIFICATION.md`

**VERDICT: B — PARTIALLY VERIFIED** (design sound; secret-store dependency unresolved).

---

## 1. Authorization contract (exact)

### 1.1 Three credentials, three scopes — never interchangeable

| Credential | Env var | Accepted by | Must NOT be accepted by |
|---|---|---|---|
| **Global SAT token** (96) | `SUPER_AI_TRADER_TOKEN` | `self.authorized()` — `/v1/instructions`, `/v1/executions`, account-selection request, all `/v1/browser/*`, (currently) identity-evidence | **MFX must never receive it** |
| **Per-source token** (64) | `MAMBAFX_API_TOKEN` → `source_tokens['MAMBAFX']` | `authorized_source('MAMBAFX')` — `/v1/sources/MAMBAFX/instructions` only | identity-evidence (verified 401), any global/admin route |
| **C1 dedicated token** (new) | `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | `authorized_identity_evidence()` — **only** `GET /v1/browser/identity-evidence` | `/v1/instructions`, `/v1/executions`, proposal/purchase endpoints, account-selection, any other `/v1/browser/*`, etc. |

Existing code confirms the first two:
- `authorized()` (`server.py:385–386`) = global token only, `secrets.compare_digest`.
- `authorized_source(source_id)` (`server.py:388–399`) = per-source token OR global token.
- identity-evidence currently calls `self.authorized()` at `server.py:475`.

### 1.2 Proposed `authorized_identity_evidence()` (design, not implemented)
- reads `identity_evidence_token` (env `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`).
- if configured: `secrets.compare_digest(Authorization, "Bearer " + identity_evidence_token)`.
- if not configured: **False** (fail closed).
- **no** fallback to global token; **no** fallback to `MAMBAFX_API_TOKEN`.
- comparison constant-time (`secrets.compare_digest`).
- **route-level**: identity-evidence branch calls only `authorized_identity_evidence()`.

### 1.3 Explicit denial elsewhere
- `authorized()` continues comparing to the **global** token only → the dedicated token is not equal to it → **401** on any privileged endpoint.
- `authorized_source()` compares to per-source/global → dedicated token not equal → **401**.
- The dedicated token is **never** stored in `source_tokens` and **never** aliased to `token` → it cannot accidentally be accepted elsewhere.

### 1.4 Response behaviour (SAT) — no secret detail
| Situation | Status | Body |
|---|---|---|
| Missing Authorization | 401 | `{"error":"unauthorized"}` |
| Invalid token (wrong/old/dedicated-on-wrong-route) | 401 | `{"error":"unauthorized"}` |
| Revoked (env removed) / missing config | 401 | `{"error":"unauthorized"}` (fail closed) |
| Non-loopback | 403 | `{"error":"loopback_only"}` |
| Query string | 400 | `{"error":"unexpected_query"}` |
| Wrong method | 405 | `{"error":"method_not_allowed"}` |
| Internal auth failure | 500 | generic only, never token/len/expected |

Never echo token value, expected value, token length, comparison details.

---

## 2. Least-privilege analysis

- **C1 token capability = exactly 1 read-only endpoint.** It cannot create instruction/execution, cannot request account selection, cannot switch account, cannot purchase/propose.
- **Global token capability** (must never reach MFX) includes `POST /v1/instructions` (536), `POST /v1/executions` (588), account-selection request (626), and all `/v1/browser/*` (667) — i.e. the execution-request path.
- **`MAMBAFX_API_TOKEN`** stays scoped to `/v1/sources/MAMBAFX/instructions` (564, 388–399) — untouched by C1.
- **MFX** after C1 holds: `MAMBAFX_API_TOKEN` (instructions) and `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (identity-evidence read). It still never holds execution authority.
- **Evidence integrity** unchanged: SAT signs with `DERIV_IDENTITY_EVIDENCE_SECRET`; MFX verifies (PKG-A). A read credential lets MFX **read**, never **sign/forge**.

---

## 3. Threat model

| Threat | Pre-C1 | With C1 | Notes |
|---|---|---|---|
| MFX leaks a credential | n/a (no SAT token held) | scoped short-risk: read-only token disclosed = read-only identity evidence access only | acceptable; rotate on suspicion |
| MFX given global token by error | possible if naive "just copy SAT token" | **forbidden by contract**; rollback removes it | CF-1 |
| Browser/JS extracts credential | never sent to browser (PKG-D) | same | verified static |
| Cross-endpoint misuse of C1 token | n/a | **401 everywhere else** (tests 2–6) | endpoint-level check |
| Credential brute force | n/a | high entropy + constant-time compare + loopback restriction | |
| Replay of identity evidence | verifier replay table + freshness | same | PKG-A |
| Forged evidence | HMAC (128) + schema + owner/generation | same | |
| Evidence treated as authoritative identity | `DERIV_ACCOUNT_IDENTITY=UNAVAILABLE`, `target_is_verified_identity=false` | same | HMAC ≠ identity |
| Error/trace leak | constant reasons | same | |
| Rotation window mismatch | n/a | fail closed until both sides consistent | §4 |

---

## 4. Test matrix (25 executable cases — DESIGNED, NOT RUN)

### SAT authorization tests (future `super-ai-trader/tests/...`)
| # | Case | Setup | Expected |
|---|---|---|---|
| 1 | dedicated accepted by identity-evidence | valid C1 token in env; GET route w/ `Bearer C1` | **200** evidence payload |
| 2 | C1 rejected by `/v1/instructions` | POST `/v1/instructions` w/ `Bearer C1` | **401** (no instruction recorded) |
| 3 | C1 rejected by `/v1/executions` | POST `/v1/executions` w/ `Bearer C1` | **401** |
| 4 | C1 rejected by proposal endpoints | POST proposal route w/ `Bearer C1` | **401** |
| 5 | C1 rejected by purchase endpoints | POST purchase route w/ `Bearer C1` | **401** |
| 6 | C1 rejected by account-selection request | POST `_ACCOUNT_SELECTION_REQUEST_ROUTE` w/ `Bearer C1` | **401** |
| 7 | global token behavior unchanged | global token on its routes | same as before (200 on its endpoints, 401 on wrong) |
| 8 | `MAMBAFX_API_TOKEN` restricted | GET identity-evidence w/ `Bearer MAMBAFX_API_TOKEN` | **401** (still only source scope) |
| 9 | missing credential fails closed | GET identity-evidence no header; C1 unset | **401** |
| 10 | invalid credential fails closed | GET identity-evidence `Bearer garbage` | **401** `unauthorized` |
| 11 | revoked credential fails closed | env removed; GET w/ old token | **401** |
| 12 | constant-time comparison in use | static: route uses `secrets.compare_digest` | true (grep/assert) |

### MFX tests (future `mambafx/tests/...`)
| # | Case | Expected |
|---|---|---|
| 13 | credential remains server-side | response JSON has no token field |
| 14 | browser cannot retrieve credential | none of MFX responses/HTML contains it; satProxy strips |
| 15 | unauthenticated session cannot retrieve evidence | `GET /api/browser/identity` no session → **401** |
| 16 | CSRF protections intact | `/api/sat/*` still requires valid csrf; invalid → 403 |
| 17 | invalid SAT response rejected | malformed JSON/fields → `INVALID` |
| 18 | invalid evidence signature rejected | `INVALID / signature_invalid` (PKG-A) |
| 19 | stale evidence rejected | `STALE / evidence_expired` |
| 20 | no response grants execution authority | all flags false; never `AUTHORITATIVE_IDENTITY_VERIFIED` |

### Integration tests
| # | Case | Expected |
|---|---|---|
| 21 | MFX retrieves evidence with only C1 | cold store bootstrap → VERIFIED; flags false |
| 22 | C1 cannot access privileged SAT endpoint | 401 (tests 2–6) |
| 23 | rotation does not create unauthorized fallback | remove old value → old token 401; no global fallback |
| 24 | revocation causes fail-closed | `UNAVAILABLE / unauthorized` |
| 25 | SAT restart does not weaken auth | after restart C1 works, others 401 |
| 26 | MFX restart does not expose/log credential | no credential in logs/responses after restart |

*All 25 (numbered 1–26 minus none; 26 cases counted, 25 minimum met) are **designed, not executed** — design-only mission.*

---

## 5. Project invariants preserved
`EXECUTION_ENABLED=FALSE`, `REAL_ENABLED=FALSE`, `DERIV_ACCOUNT_IDENTITY=UNAVAILABLE`, `TARGET_IS_VERIFIED_IDENTITY=FALSE`, `EXECUTION_AUTHORIZED=FALSE`, `PURCHASE_CAPABILITY=FALSE`, `MFX_PURCHASE_CAPABILITY=FALSE`.
HMAC ≠ authoritative identity; MATCHED = observation; PREPARE/READY ≠ execute; evidence cannot authorize a purchase; UNCERTAIN never auto-retried; strategy stake unchanged; no global stake cap; no daily-loss limit; SAT sole execution authority; no account switching; no genuine DEMO purchase testing; REAL disabled.
**C1 does NOT solve DERIV-AUTH-ACCOUNT-BINDING-001.**

---

## 6. Evidence (read-only)
- `server.py` lines cited above (80,118,337–341,385–399,471–481,536,564,588,626,667,823–847).
- Live: SAT identity-evidence 401 (MFX token) / 200 (SAT token); MFX 401 unauth; health exec disabled.
- No secret values printed. Tests not executed (design-only) — listed as required.
- Unresolved: secret store dependency (§ spec §8).

**STOP — design only; no implementation.**