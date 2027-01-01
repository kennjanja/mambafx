# STEP 6 — STAGE 2 — PKG-E C1 — READ-ONLY IDENTITY-EVIDENCE CREDENTIAL — IMPLEMENTATION SPECIFICATION

**Phase:** DESIGN-ONLY specification (NO IMPLEMENTATION)
**Date:** 2026-12-31
**Scope:** Dedicated, narrowly scoped SAT credential authorizing MFX to read `GET /v1/browser/identity-evidence` only.
**Method:** Read-only source inspection; no source/config/secret change; no restart; no credential generated/provisioned.

**FORMAL VERDICT OF THIS SPECIFICATION: B — PARTIALLY VERIFIED**
The design is technically grounded and implementable in the existing architecture, **but one implementation dependency is unresolved** (§8): the project has **no secure secret store** — only plaintext `.env` + process env with manual rotation. The spec therefore cannot claim an "existing secure secret-management mechanism"; that remains an explicit dependency/decision for the operator.

---

## 1. Executive summary

- **Problem (CF-1/CF-2/CF-3):** `GET /v1/browser/identity-evidence` in SAT is guarded by `self.authorized()` (the **global** SAT token, `server.py:385–386`), which is **also** accepted by every privileged endpoint (`/v1/instructions`, `/v1/executions`, account-selection request, all `/v1/browser/*`). MFX has no SAT token; its `MAMBAFX_API_TOKEN` is a **per-source** token accepted only for `/v1/sources/MAMBAFX/instructions`. So the PKG-D route currently fails closed (`UNAVAILABLE / missing_token`).
- **Ban:** the global SAT token must **never** be provisioned to MFX (that would give MFX execution-request authority — a CF-1 privilege escalation).
- **Design C1:** add a **dedicated credential for identity-evidence only**, validated by a **separate, endpoint-specific authorization check** (not a naming convention, not a client-side restriction), with **fail-closed** behaviour, **no fallback** to the global token or to `MAMBAFX_API_TOKEN`, and **constant-time** comparison.
- **Mechanism:** an explicit endpoint-level auth branch on `_IDENTITY_EVIDENCE_ROUTE` that accepts the dedicated credential **only**; the global token is **also dropped** from that route's acceptance (or retained only if the operator explicitly wants; recommended: dedicated credential **replaces** global-token acceptance on this route so least privilege is actually enforced).
- **Unresolved dependency:** secret storage/rotation — no secret manager exists. `.env` is **not** a secure secret manager. This is documented as an implementation dependency, not resolved.

---

## 2. Current architecture (grounded)

### 2.1 SAT (`super_ai_trader/server.py`)
| Line | Code |
|---|---|
| 80 | `_IDENTITY_EVIDENCE_ROUTE = "/v1/browser/identity-evidence"` |
| 118 | `_READ_ONLY_BROWSER_ROUTES = frozenset(_BROWSER_OBSERVATION_ROUTES.keys()) \| {_IDENTITY_EVIDENCE_ROUTE}` |
| 337–341 | `source_tokens: dict[str,str] = {}` ; `source_tokens[_source_id] = _value` (from `{SOURCE_ID}_API_TOKEN`) |
| 385–386 | `def authorized(self): return secrets.compare_digest(self.headers.get("Authorization",""), "Bearer " + token)` |
| 388–399 | `def authorized_source(self, source_id)`: accepts per-source token **OR** global token |
| 471–481 | identity-evidence route: `if not self.authorized(): 401` → loopback check `403` → `parsed.query` → `400` → `200 _identity_evidence_payload()` |
| 564 | `authorized_source(source_id)` used for `/v1/sources/<SOURCE_ID>/instructions` only |
| 536 | `/v1/instructions` → `self.authorized()` (global) |
| 823–825, 835, 847 | method guards: `_READ_ONLY_BROWSER_ROUTES` on PUT/POST/DELETE → 405 |
| 588, 626, 667 | other privileged routes → `self.authorized()` |

### 2.2 MFX (`server.js` PKG-D route; `accountIdentityBroker.mjs`)
- Route reads `SUPER_AI_TRADER_URL` (default `http://127.0.0.1:8765`, loopback) and `SUPER_AI_TRADER_TOKEN` (default empty).
- `AccountIdentityBroker` builds `Authorization: Bearer <token>` server-side; rejects non-loopback URL; maps 401→`unauthorized`, 403→`loopback_only`, non-2xx→`http_<n>`, transport→`network_error`; `missing_token` when token empty. All fail-closed → route maps to `state: UNAVAILABLE/INVALID/STALE/...`, capability flags always false.
- `MAMBAFX_API_TOKEN` (64) is used by `satProxy` for instruction endpoints; it is **not** accepted by identity-evidence (verified 401).

### 2.3 Confirmed facts (read-only, no secret values)
- `SUPER_AI_TRADER_TOKEN` **absent** in MFX `.env`; `SUPER_AI_TRADER_URL` absent; `MAMBAFX_API_TOKEN` (64) ≠ SAT `SUPER_AI_TRADER_TOKEN` (96); no MFX key equals the SAT token value.
- Live: `GET /api/browser/identity` (unauth) → 401; SAT identity-evidence with MFX token → 401; with SAT token → 200; SAT health `execution_enabled:false`, `account_mode:DEMO`.
- `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` unset; `MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset.

---

## 3. Proposed authentication contract (C1)

### 3.1 Credential identity
| Attribute | Specification |
|---|---|
| SAT env var | **`MAMBAFX_IDENTITY_EVIDENCE_TOKEN`** (new, dedicated; distinct from `SUPER_AI_TRADER_TOKEN` and `MAMBAFX_API_TOKEN`) |
| Local value name in SAT code | `identity_evidence_token` (module/instance attribute) |
| Continuity | Not a source id: it is **not** placed in `source_tokens` (which is for `/v1/sources/<id>/instructions`) — a distinct variable keeps the two scopes from ever mixing |
| In MFX | server-side env var — proposed **`MAMBAFX_IDENTITY_EVIDENCE_TOKEN`** too (keep the name aligned; there is no collision with `MAMBAFX_API_TOKEN`) |
| Distinction | global token (all admin/exec) ≠ `MAMBAFX_API_TOKEN` (source instructions only) ≠ `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (identity-evidence read only) |

### 3.2 Scope — exactly (endpoint-level)
| Rule | Specification |
|---|---|
| Accepted endpoint | **only** `GET /v1/browser/identity-evidence` (`_IDENTITY_EVIDENCE_ROUTE`) |
| Method | **GET only** (PUT/POST/PATCH/DELETE → 405 via existing `_READ_ONLY_BROWSER_ROUTES` guard) |
| Query / body | **not permitted** (`parsed.query` non-empty → 400 `unexpected_query`; body ignored for GET) |
| Any other endpoint | **explicitly denied**: the dedicated token must never be accepted by `authorized()` or `authorized_source()` — those functions' comparisons must remain against the global token / source token respectively |
| Accidental acceptance prevention | the check is by exact route path equality (not prefix), and the dedicated token is not stored in any structure consulted by `authorized()`/`authorized_source()` |

### 3.3 Authorization implementation (SAT)
Proposed change to the identity-evidence branch (conceptual, not code executed here):
- add `self.identity_evidence_token` (loaded from env, like `token`).
- new method `authorized_identity_evidence()`:
  ```
  header = Authorization
  if identity_evidence_token is configured:
      return compare_digest(header, "Bearer " + identity_evidence_token)   # dedicated only
  return False                                                            # fail closed (no global fallback)
  ```
- identity-evidence route uses `authorized_identity_evidence()` **instead of** `authorized()`.
- **No fallback** to global token; **no fallback** to `MAMBAFX_API_TOKEN`; `authorized()` and `authorized_source()` unchanged.
- comparison is **constant-time** (`secrets.compare_digest`), as today.
- **Decision to record:** whether the global token should *also* still be accepted by identity-evidence. Recommended: **NO** (least privilege: if the dedicated credential is the contract, only it should be accepted; this also removes the 96-char global token from any MFX-adjacent path). Operator may choose to keep global acceptance for SAT-internal calls only — but then it must still never be given to MFX.

### 3.4 Authentication response behaviour (SAT)
| Condition | SAT response (no secret detail) |
|---|---|
| Missing `Authorization` | 401 `{"error":"unauthorized"}` |
| Invalid credential | 401 `{"error":"unauthorized"}` (same body — no distinction between missing/invalid to avoid oracle) |
| Revoked credential (env removed) | 401 `unauthorized` (and route fails closed if config absent) |
| Missing configuration | 401 `unauthorized` (fail closed; do **not** fall back) |
| Non-loopback client | 403 `{"error":"loopback_only"}` |
| Query string present | 400 `{"error":"unexpected_query"}` |
| Wrong method | 405 `{"error":"method_not_allowed"}` |
| Internal auth failure | 500 with a generic body only if unavoidable; never echo token/expected/len/comparison |

Never echo the expected token, token length or comparison internals.

---

## 4. Credential lifecycle

| Stage | Specification |
|---|---|
| **Generation** | operator-generated high-entropy random value (≥ 32 bytes, url-safe); never derived from the global token or `MAMBAFX_API_TOKEN`; distinct per environment |
| **Provisioning** | operator writes `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` into MFX `.env` and `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` into SAT `.env` (same value). Delivered out-of-band; never printed in chat/logs/reports |
| **Storage** | `.env` + process env today — **documented as NOT a secure secret manager** (§8 unresolved dependency). Recommend a future OS-level store (DPAPI/keyring/vault) |
| **Runtime loading** | SAT loads at startup (`source: env`); MFX loads via existing env loader at startup; **no** dynamic reload (change ⇒ restart) |
| **Rotation** | add new value under a new env name (or a `_NEXT` var) + both sides updated atomically at deploy window; restart both; then remove old. Avoid a window where the old is the only accepted one |
| **Revocation** | remove env value (both sides) + restart; any request with the old token → 401 |
| **Restart/reload** | required after any env change (SAT & MFX) — a future **separately authorised** action |
| **Partial rotation recovery** | if one side updated and other not → fail closed (`401`/`missing_token`/`UNAVAILABLE`); restore both to consistent value before proceeding; never fall back to global token |
| **Audit logging** | log auth outcome (allow/deny) with route name and a non-reversible hash/prefix id of the credential (never the value) — optional/low priority. Never log headers |
| **Incident response** | on suspected compromise: revoke (remove env, restart), rotate to new value, audit access logs, confirm `execution_enabled:false`, confirm no instruction/execution routes were hit with the dedicated credential |

---

## 5. MFX integration contract

| Requirement | Spec |
|---|---|
| Dedicated server-side config var | `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (read only by the server-side `server.js` route) |
| Never to browser | the route builds the `Authorization` header server-side; the browser response has only `state/status/reason/login_id_masked/mode/currency/flags` |
| Never in JSON responses | response object contains **no** token field (verified in PKG-D contract) |
| Never in browser logs/diagnostics/exception messages | `catch` returns constant `INTERNAL_ERROR / verification_internal_error` (PKG-D) |
| Never in ordinary request logs | MFX does not log Authorization; keep that invariant |
| Session-gated route | `server.js` 207–227 gate unchanged (401 before route) |
| CSRF/Origin unchanged | unchanged (160–172, 180–227) |
| Cannot manufacture/upgrade evidence | MFX only verifies HMAC + schema + freshness (PKG-A verifier); it cannot sign |
| Must validate responses | existing verifier contract (17 closed fields, HMAC, owner/generation, freshness, replay, anchor) |

### Behaviour matrix (MFX)
| Condition | MFX response |
|---|---|
| credential absent | `state: UNAVAILABLE`, `reason: missing_token`, all flags false |
| SAT unavailable | `UNAVAILABLE`, `reason: network_error` |
| SAT 401/403 | `UNAVAILABLE`, `reason: unauthorized` / `loopback_only` |
| SAT malformed evidence | `INVALID`, `reason: schema_*` |
| stale/expired evidence | `STALE`, `reason: evidence_expired/evidence_stale` |
| signature invalid | `INVALID`, `reason: signature_invalid` |
| unauthenticated browser session | **401** (before route) |
| valid signature observation | `VERIFIED_SIGNATURE` (never authoritative identity) |

All capability flags remain `false` on every state. `deriv_account_identity: UNAVAILABLE`, `target_is_verified_identity:false`.

---

## 6. Least-privilege test specification — see companion contract doc §Test matrix (25 cases).

---

## 7. Project invariants (must be preserved by C1)
`EXECUTION_ENABLED=FALSE`, `REAL_ENABLED=FALSE`, `DERIV_ACCOUNT_IDENTITY=UNAVAILABLE`, `TARGET_IS_VERIFIED_IDENTITY=FALSE`, `EXECUTION_AUTHORIZED=FALSE`, `PURCHASE_CAPABILITY=FALSE`, `MFX_PURCHASE_CAPABILITY=FALSE`; HMAC ≠ authoritative Deriv identity; MATCHED = observation only; PREPARE/READY ≠ execution authorization; evidence cannot authorize a purchase; UNCERTAIN never auto-retried; strategy stake unchanged; no global stake cap; no daily-loss limit; SAT sole execution authority; no account switching; no genuine DEMO purchase testing; REAL disabled.
**C1 does NOT solve `DERIV-AUTH-ACCOUNT-BINDING-001`** (OPEN — EXTERNAL).

---

## 8. Implementation change inventory (NOT implemented)

| File | Change | Why | Regression risk | Tests |
|---|---|---|---|---|
| `super_ai_trader/server.py` — `authorized_identity_evidence()` (new method) | add dedicated-token check | endpoint-level least privilege | none to global/source auth if separate | SAT auth tests 1–12 |
| `super_ai_trader/server.py` — line 475 route branch | use dedicated check instead of `authorized()` | C1 scope | must not break global-token callers (if global kept for SAT-internal use) | SAT tests |
| `super_ai_trader/server.py` — token load (~337–341) | add `identity_evidence_token` from env `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | load credential | fail-closed if absent | SAT test 9 |
| `super_ai_trader/.env` | add `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (operator) | provisioning | secret handling | n/a |
| `mambafx/server.js` — PKG-D route (~517–519) | read `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` instead of `SUPER_AI_TRADER_TOKEN` | source credential | must stay server-side | MFX tests 13–20 |
| `mambafx/.env` | add `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (operator) | provisioning | secret handling | n/a |
| `mambafx/tests/...` | add tests | verify | n/a | MFX 13–20 |
| `super-ai-trader/tests/...` | add tests | verify | n/a | SAT 1–12 |
| docs (both `docs/`) | update records | traceability | none | n/a |

**Unresolved dependency:** no secure secret store exists (`.env` is plaintext). Documented; not resolved by C1.

**Unverified paths:** SAT test file exact naming for auth tests is `super-ai-trader/tests/...` — exact new test filenames are **NOT VERIFIED** (to be chosen at implementation).

---

## 9. C1 staged implementation sequence — see companion plan doc.

---

## 10. Rollback — see companion plan doc §Rollback.

---

## 11. Unresolved dependencies / future authorizations
1. Secret storage: accept `.env` (documented weakness) or install a secret manager (new work, needs authorisation).
2. Decision: does the global SAT token remain accepted by identity-evidence for SAT-internal use, or fully replaced by the dedicated credential (recommended: replaced).
3. New SAT auth branch (source change) requires authorisation.
4. Credential provisioning requires authorisation + safe handling.
5. SAT + MFX restarts require authorisation.
6. Re-enabling `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` after credential valid requires authorisation.

---

## 12. Evidence (read-only)
- `server.py:80,118,337,341,385–399,471–481,536,564,823–847`; `server.py` bytes 49816 sha `f7f0a3aa…b70e884e20`.
- `server.js` 60823 B `4df1b7e4…f1dddbf8`; `accountIdentityBroker.mjs` 6041 B `68fb939c…c7c1eceb8`.
- Live probes: MFX 401 unauth; SAT identity-evidence 401 (MFX token) / 200 (SAT token); health exec disabled.
- No secret values printed; all read-only; no test executed (design-only) — tests specified, not run.

**No implementation performed. STOP for operator review.**