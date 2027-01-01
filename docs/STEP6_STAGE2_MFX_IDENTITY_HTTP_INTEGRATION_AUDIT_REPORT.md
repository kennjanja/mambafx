# STEP 6 STAGE 2 — MFX Identity Evidence HTTP Integration Audit (READ-ONLY)

**Audit date:** 2026-12-31
**Subject:** Independent READ-ONLY audit of the existing MambaFX `GET /api/browser/identity` HTTP route and its integration with SAT (Super AI Trader).
**Method:** Source inspection + isolated feasibility tests. No source modifications, no environment changes, no process restarts, no database writes to any production store, no Git mutation, no secret disclosure.

---

## 0. Verdict

**VERDICT: CONDITIONAL ACCEPT**

| Dimension | Result |
|---|---|
| Cryptographic acceptance of evidence (HMAC/schema/freshness/replay/revocation) | ACCEPTED (tested, 22/22 assertions held) |
| Fail-closed route behaviour (401 before auth; disabled when flag unset) | ACCEPTED |
| Non-authorizing property (`execution_authorized:false` / `purchase_capability:false` hard-coded) | ACCEPTED (source + runtime) |
| Route enablement | **NOT AUTHORIZED** by this audit |
| Authoritative Deriv identity binding (external proof) | **OPEN / EXTERNAL — DERIV-AUTH-ACCOUNT-BINDING-001** |

Conditions attached to the accept:
- C-1: Route stays disabled (`MAMBAFX_IDENTITY_EVIDENCE_ENABLED` unset) until an external Deriv authoritative-binding capability exists.
- C-2: `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN / EXTERNAL and is not closed by this report.
- C-3: Findings F-1..F-5 (below) are accepted as design limitations, not defects to be "fixed" by enabling the route.

**A successful audit does NOT authorize route enablement or execution.** Turning on the HTTP flag or performing trades remains outside the authority of this document.

---

## 1. Scope and baseline (re-confirmed, not re-derived)

| Item | Value |
|---|---|
| MFX repo | `C:\Users\Administrator\mambafx` |
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` |
| MFX process | pid 24820, node, port 8787 — **alive** |
| SAT repo (git toplevel) | `C:\Users\Administrator\super-ai-trader` (package dir `super_ai_trader\`) |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| SAT process | pid 30520, python, port 8765 — **alive** |
| BrowserOwner | `cbe83f01dcaa4a2692fdd802735f79ad`, generation 1, authenticated DEMO session, USD |
| Signing secret | present in MFX `.env` (128 chars), equals SAT's, gitignored — value never printed |
| `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` | **unset** (confirmed) |
| Live unauthenticated `GET /api/browser/identity` | **401** |
| Production MFX identity DB (`./data/mambafx_identity_evidence.sqlite3`) | **does not exist** (never created) |
| SAT identity store (`C:\Users\Administrator\super-ai-trader\data\identity_evidence.sqlite3`) | exists, 380928 bytes — **not opened/modified by this audit** |

---

## 2. Files / functions inspected (with line numbers)

### 2.1 `C:\Users\Administrator\mambafx\server.js`
| Lines | Content |
|---|---|
| 6–25 | `loadLocalEnvFile()` + `.env` load at 25 (server-side only; never sent to browser) |
| 74–87 | `MIME` map |
| 115–123 | `json(res, code, obj)` — sets `Content-Type: application/json` |
| 126–158 | handler: Host/Origin fail-closed validation, URL parse → 400 on malformed |
| 160–172 | CORS preflight (`OPTIONS` → 204, no wildcard, echo allowed origin only) |
| 207–227 | Session gate for `/api/browser/*`: parseCookies → `getSession` → **401 before any route** |
| 480–522 | `if (req.method === 'GET' && reqPath === '/api/browser/identity')` |
| 481 | `disabled` payload (all capability flags false) |
| 482–485 | flag check: `MAMBAFX_IDENTITY_EVIDENCE_ENABLED !== '1'` → 200 disabled |
| 486–520 | else: dynamic import broker+verifier, `IdentityEvidenceStore(dbPath)` at 490, `broker.establish()` at 499, hard-coded flags at 514–516, catch → fail-closed `disabled` at 519 |
| 489 | store path: `MAMBAFX_IDENTITY_EVIDENCE_DB || './data/mambafx_identity_evidence.sqlite3'` |
| 514–516 | `execution_authorized:false`, `purchase_capability:false`, `readiness_capability:false` |

### 2.2 `C:\Users\Administrator\mambafx\src\integration\accountIdentityVerifier.mjs`
| Lines | Content |
|---|---|
| 31–53 | `EVIDENCE_SCHEMA_VERSION`, `PROVIDER`, `SECRET_ENV`, `MIN_SECRET_LENGTH=32`, `DEFAULT_MAX_SKEW_MS=5000`, `REQUIRED_STABLE_OBSERVATIONS=2`, `DEFAULT_STABLE_INTERVAL_MS=1000`, closed `EVIDENCE_FIELDS` (17), `STATUS` |
| 56–62 | `timingSafeEqualString` |
| 64–95 | `canonicalJson` (code-point key sort, ensure_ascii-equivalent) |
| 97–103 | `signEvidencePayload` (HMAC-SHA256 hex, refuses secret < 32) |
| 106–157 | `validateEvidenceSchema` — closed schema, rejects unknown fields, 64-hex signature, mode/session/revocation shape |
| 160–266 | `IdentityEvidenceStore` — revocation scopes `session`/`account`/`evidence` (196–233), replay (236–244), anchor (246–265) |
| 268–278 | `_sameIdentity` — generation + login_id + account_mode + is_virtual + currency must all match |
| **307–385** | **`checkPreparationBinding(evidence, binding, preparation=null)`** — see §2.5 |
| 387–395 | `AccountIdentityVerifier` constructor (`maxSkewMs`, `stableIntervalMs`) |
| 397–399 | `_result()` — **hard-codes `execution_authorized:false, purchase_capability:false`** on every return |
| 401–552 | `verify(evidence, {nowMs, enforceStable, preparationBinding, preparation})` — steps: 404 schema → 408 secret → 413 HMAC → 419 fail-closed UNAVAILABLE → 429 mode/virtual agreement → 434 freshness/skew → 441 revocation → 449 replay → 454 anchor/stability → 475 independence → 495 inflated count → 500 binding → 514 replay+anchor commit → 526 stability gate → 538 VERIFIED |
| 430–432 | `conflicting_account_mode` |
| 437–439 | `clock_skew_observed_future` / `evidence_expired` / `evidence_stale` |
| 457–474 | generation switch → `session_changed_between_observations`; identity change → `account_switched_between_observations` (durable revocation of both accounts) |
| 560–565 | `maskLogin` (middle redacted) |

### 2.3 `C:\Users\Administrator\mambafx\src\integration\accountIdentityBroker.mjs`
| Lines | Content |
|---|---|
| 20 | `IDENTITY_EVIDENCE_PATH = '/v1/browser/identity-evidence'` |
| 22–30 | `isLoopbackUrl` — only 127.0.0.1 / ::1 / localhost |
| 32–45 | `stripSensitive` — drops cookies/token/password/secret/authorization from any response |
| 47–61 | constructor; builds verifier with Node-side secret (never trusts payload) |
| 65–84 | `fetchEvidence()` — GET + `Authorization: Bearer`, fail-closed on non-2xx / 401 / 403 / transport error |
| 90–96 | `verifyOnce()` — rejects any record claiming `execution_authorized:true` or `purchase_capability:true`; else `verifier.verify()` |
| 104–126 | `establish()` — polls until TWO independent stable observations verify; otherwise UNAVAILABLE/REJECTED |
| 129–131 | `createAccountIdentityStore` |

### 2.4 SAT side (`C:\Users\Administrator\super-ai-trader\super_ai_trader\`)
| File / lines | Content |
|---|---|
| `server.py` 75–80, 118 | `_IDENTITY_EVIDENCE_ROUTE = "/v1/browser/identity-evidence"`, included in `_READ_ONLY_BROWSER_ROUTES` (GET only, other methods 405) |
| `server.py` 121–146 | `_identity_evidence_payload()` — observes current account identity, signs via issuer; returns `{"error":"identity_evidence_unavailable"}` fail-closed |
| `server.py` 471–481 | route: `authorized()` → 401; loopback-only → 403; query → 400; else 200 payload |
| `server.py` 328–330 | `SUPER_AI_TRADER_TOKEN` required (≥32 chars) at startup |
| `server.py` 385 | `authorized()` bearer check |
| `server.py` 191–322 | observation payloads: `"deriv_account_identity": "UNAVAILABLE"`, `target_is_verified_identity: false`, `comparison_is_identity_verification: false` |
| `account_identity_evidence.py` 64–65 | `SECRET_ENV`, `MIN_SECRET_LENGTH=32` |
| `account_identity_evidence.py` 106–122 | `_env_value` — env wins, else reads SAT root `.env` |
| `account_identity_evidence.py` 125–129 | `evidence_secret` — fail-closed when <32 |
| `account_identity_evidence.py` 152–162 | `canonical_json` + `sign_evidence_payload` (Python signer) |
| `account_identity_evidence.py` 165–178 | `verify_evidence_signature` (`hmac.compare_digest`) |
| `account_identity_evidence.py` 181–247 | `validate_evidence_schema` |
| `account_identity_evidence.py` 249–527 | `IdentityEvidenceStore` (SQLite; `is_session_revoked` 438, `is_account_revoked` 451, `_same_identity` 511) |
| `account_identity_evidence.py` 529–760 | `IdentityEvidenceIssuer.issue()` — builds the 17-field record (721–738) and signs (740) |
| `account_identity_evidence.py` 789–800 | default store `data/identity_evidence.sqlite3` |

### 2.5 `checkPreparationBinding` — exact closed-binding rules (lines 307–385)

Signature: `checkPreparationBinding(evidence, binding, preparation = null)`.

Inputs:
- `binding` — caller-supplied object of **optional** fields. Every supplied (non-`undefined`) field is enforced strictly.
- `preparation` (optional) — a preparation record the binding must match.

Rules, in evaluation order:
1. **No binding requested** → `{ ok:true, reason:'no_binding_requested' }` (line 309).
2. **No evidence** → `{ ok:false, reason:'preparation_binding_no_evidence' }` (311).
3. **Strict types** (316–335): string fields (`target_account_id`, `target_account_type`, `target_currency`, `owner_id`, `preparation_id`, `preparation_fingerprint`, `contract_family`, `execution_attempt_id`) must be primitive `string`; `session_generation` must be an integer. Arrays, objects with custom `toString`, numbers, booleans, String wrappers, `null` where a value is supplied → **malformed → fail closed** (`preparation_binding_malformed:<field>`). No silent coercion.
4. **Exact account comparison** (337–365), case-insensitive `.trim().toUpperCase()`, no fallback:
   - `target_account_id` vs evidence `login_id` → `preparation_target_account_mismatch` (343) / `preparation_binding_missing:target_account_id` (342)
   - `target_account_type` vs `account_mode` → `preparation_target_account_type_mismatch` (349)
   - `target_currency` vs `currency` → `preparation_target_currency_mismatch` (355)
   - `owner_id` equality → `preparation_owner_id_mismatch` (359)
   - `session_generation` equality → `preparation_session_generation_mismatch` (363)
5. **Preparation-scoped expectations** (367–377): `preparation_id`, `preparation_fingerprint`, `contract_family`, `execution_attempt_id` must be non-empty; if a `preparation` record is supplied and carries the same key, it must match exactly → `preparation_fingerprint_mismatch:<key>`.
6. If a `preparation` record is supplied it must itself carry non-empty string `preparation_id` + `preparation_fingerprint`, else `preparation_binding_missing:preparation_record` (378–383).
7. Success → `{ ok:true, reason:'preparation_binding_ok' }` (384).

**Authoritative-identity question — answered by the source, not inferred:**
The doc comment (287–306) states explicitly: *"A binding NEVER upgrades carrier integrity (HMAC) into authoritative Deriv identity: `DERIV_ACCOUNT_IDENTITY` stays UNAVAILABLE."* `checkPreparationBinding` only compares *observed* fields already present in the evidence record (it adds no field to the signed payload — 289–290). It returns a bare `{ok, reason}` and never sets any authority flag. In `verify()`, a binding mismatch fails closed **before** replay/anchor commit (500–511), and a binding success flows into the same `_result(...)` that hard-codes `execution_authorized:false, purchase_capability:false`. So a successful binding is **observational matching only**; it is not, and cannot become, authoritative identity or execution authority.

---

## 3. Section C — Security verdicts (7 questions)

| # | Question | Verdict | Grounding |
|---|---|---|---|
| 1 | Can the route accept **forged or externally supplied** evidence? | **NO** | `server.js` 486–500: the route never reads evidence from the request body/query — it only calls `broker.establish()`, which does a server-side bearer GET to loopback (broker 65–84). `verify()` recomputes HMAC independently (verifier 413–417) using the Node-side secret (verifier 409; never taken from the payload). Tampered record → `signature_invalid` (test B1). Wrong secret → `signature_invalid` (test C1). |
| 2 | Can it **expose another BrowserOwner's evidence**? | **NO** | Route is session-gated (server.js 207–227, 401 before route) and returns only `login_id_masked` (verifier 540, `maskLogin` 560–565; test M1 → `MF***********45`), never the full login or owner list. Verification is bound to the single BrowserOwner id from the authenticated SAT observation (broker 70–80 → SAT 471–481). No cross-owner listing endpoint exists. |
| 3 | Can it accept **stale / revoked** evidence? | **NO** | Freshness/skew/expiry at verifier 434–439 (`evidence_expired`, `evidence_stale`, `clock_skew_observed_future`; tests D1). Durable revocation check at 441–447 over account/session/evidence scopes (tests I1 → `account_revoked:...`), and revocation is written durably by the store (verifier 210–233). |
| 4 | Can it **confuse DEMO / REAL**? | **NO** | Mode/virtual agreement at 429–432: `(account_mode === 'DEMO') !== is_virtual` → `conflicting_account_mode` (tests F1, F2). `_sameIdentity` (268–278) requires `account_mode`, `is_virtual`, `currency`, `login_id`, `session_generation` all equal between consecutive observations; a change → `account_switched_between_observations` and durable revocation of **both** accounts (466–473, test E2). A generation change → `session_changed_between_observations` (457–465, test E1). |
| 5 | Is **observational match treated as authoritative identity**? | **NO** | §2.5 above: `checkPreparationBinding` compares observed fields only and is explicitly non-authorizing (287–306); a matching binding still returns `_result(...)` with `execution_authorized:false` (test L5); `deriv_account_identity` stays `UNAVAILABLE` unless `status === 'VERIFIED'`, and even then reported as `EVIDENCE_VERIFIED` carrier-integrity status (server.js 501–516). Tests L1–L6. |
| 6 | Can it **bypass SAT execution authorization**? | **NO** | Every return path in the verifier hard-codes `execution_authorized:false, purchase_capability:false` (`_result`, 397–399); `verifyOnce` rejects any record *claiming* capability (broker 90–96); route response hard-codes the same at server.js 514–516; catch → fail-closed disabled (519). No code path reads these flags to enable execution. SAT `/health` reports `execution_enabled:false`, `account_mode:DEMO`. |
| 7 | Can **HTTP config alone** enable execution? | **NO** | `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` (server.js 482, verified unset) only toggles whether the route attempts evidence fetch+verify. Even when enabled, the route emits `execution_authorized:false, purchase_capability:false, readiness_capability:false` (514–516). `DERIV_ACCOUNT_IDENTITY` stays `UNAVAILABLE` at the SAT observation layer (server.py 191–322). Execution authority is not a field the route can emit, and SAT's `/health` execution flag is independent. |

**Findings (severity):**

| ID | Finding | Severity | Disposition |
|---|---|---|---|
| F-1 | No authoritative Deriv binding exists: evidence proves only that SAT *observed* a session consistent with the shared-secret signer. `DERIV_ACCOUNT_IDENTITY` is `UNAVAILABLE` on both sides. | **HIGH (residual, by design)** | Accepted as limitation; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN / EXTERNAL. Does not authorize execution. |
| F-2 | The route's disabled state returns **HTTP 200** with `reason:identity_evidence_disabled` rather than a 4xx. Correct semantically (it *is* "answer: unavailable") but easy to misread as success by a naive client; `ok:false` mitigates. | **LOW** | Accepted as-is; documented here. |
| F-3 | On any internal exception the route returns the same 200-disabled body (server.js 519) — indistinguishable from flag-off. Good fail-closed; minor observability loss (no reason surfaced). | **LOW** | Accepted; optional improvement only. |
| F-4 | The route is GET via cookie auth; `Origin`/`Accept: application/json` probes still return 401 before any state read (verified). Session cookie is browser-supplied; no CORS wildcard (server.js 160–172). Cross-site top-level GET could only ever receive the non-sensitive disabled/UNAVAILABLE body, and only with a valid session (not possible cross-site). | **INFO** | No action. |
| F-5 | Enabled path would create `./data/mambafx_identity_evidence.sqlite3` at first call (server.js 490). Currently absent in production — confirmed. | **INFO** | Matches fail-closed expectation. |

---

## 4. Section D — Controlled feasibility tests (isolated temp dir only)

All tests ran in an **isolated temporary directory** under the OS temp root (`%TEMP%\mfx-step6-stage2-audit-*`), created by `mkdtempSync`. The production MFX DB path was **never** opened, the flag was **never** set, and no SAT socket was written. Harness files lived under the gitignored workspace `.data/` and were removed afterwards.

### 4.1 Verifier harness
- Harness: `c:\Users\Administrator\super-ai-trader\super_ai_trader\.data\step6_stage2_identity_audit_harness.mjs`
- SHA-256: `bdae16fd806d4fb6b595408d9f4e61d31d71a8d9cfd2970350dffb9e2f852757`, bytes: 14608
- Command: `Set-Location 'c:\Users\Administrator\super-ai-trader\super_ai_trader'; node .data/step6_stage2_identity_audit_harness.mjs`
- Exit code: **0** (final run). Initial run: exit 1 — 20/22 — **two harness-ordering bugs** (my own revocation test re-used a shared login_id, contaminating later cases). Fixed by giving each case a unique login_id; re-run 22/22. This was a harness defect, **not** a verifier defect.
- Result: **22 passed / 0 failed**

| Case | Input | Expected | Observed |
|---|---|---|---|
| A1 | First genuine signed observation | not VERIFIED | `UNAVAILABLE / insufficient_stable_observations`; flags false |
| A2 | Second independent observation (seq+1, interval elapsed) | VERIFIED | `VERIFIED`; `account_mode:DEMO, is_virtual:true`; flags false |
| A3 | Any verified result | no execution authority | `execution_authorized:false, purchase_capability:false` |
| B1 | Login tampered after signing | reject | `REJECTED / signature_invalid` |
| C1 | Re-signed with wrong (64-char) secret | reject | `REJECTED / signature_invalid` |
| D1 | Correctly signed but expired | reject | `REJECTED / evidence_expired` |
| E1 | Same owner, generation 1 → 2 | reject | `REJECTED / session_changed_between_observations` |
| E2 | Same generation, login A → B | reject | `REJECTED / account_switched_between_observations` |
| F1 | DEMO + `is_virtual:false` | reject | `REJECTED / conflicting_account_mode` |
| F2 | REAL + `is_virtual:true` | reject | `REJECTED / conflicting_account_mode` |
| G1 | Replay same evidence_id | reject | 1st `UNAVAILABLE`, 2nd `REJECTED / replay_detected` |
| H1 | Unknown field `execution_authorized:true` | reject | `REJECTED / unexpected_field:execution_authorized` |
| I1 | Durable account revocation | UNAVAILABLE | `UNAVAILABLE / account_revoked:audit_test_revocation` |
| J1 | Single observation, enforceStable | not VERIFIED | `UNAVAILABLE / insufficient_stable_observations` |
| K1 | Declared stable count 5 (inflated) | reject | `REJECTED / stable_observation_count_inflated` |
| L1 | Binding matches all supplied fields | ok | `{ok:true, preparation_binding_ok}` |
| L2 | Binding target account differs | reject | `{ok:false, preparation_target_account_mismatch}` |
| L3 | Binding field is an array (malformed) | reject | `{ok:false, preparation_binding_malformed:target_account_id}` |
| L4 | Binding field blank | reject | `{ok:false, preparation_binding_malformed:target_account_id}` |
| L5 | Verified path with matching binding | still non-authorizing | binding accepted; flags still false; no VERIFIED at single obs |
| L6 | Binding mismatch must not advance anchor | reject + no anchor | `REJECTED / preparation_target_account_mismatch`, `anchor_persisted:false` |
| M1 | `maskLogin('MFX-AUDIT-12345')` | redacted | `MF***********45` |

Sandbox removed after run: `sandbox_removed:true` (confirmed `%TEMP%` glob returns none).

### 4.2 Synthetic disabled-branch check (mock mirror of the gate)
- Harness: `c:\Users\Administrator\super-ai-trader\super_ai_trader\.data\step6_stage2_synthetic_disabled_check.mjs`
- SHA-256: `e08b130a6869be8b432abb507a5b846102adb9787cf6fe59839ed8b60d7972c1`, bytes: 3809
- Command: `Set-Location 'c:\Users\Administrator\super-ai-trader\super_ai_trader'; node .data/step6_stage2_synthetic_disabled_check.mjs`
- Exit code: **0** (final run). A first run had a Node/libuv teardown assertion (`UV_HANDLE_CLOSING`) caused by my own `process.exit` racing `server.close()` — reproduced independently as a teardown artifact; fixed by awaiting `server.close(resolve)`; final run clean.
- Result: **3 passed / 0 failed**
  - U1: unauthenticated → `401 {"ok":false,"error":"unauthenticated"}`
  - U2: session gated + flag unset → `200` with `reason:identity_evidence_disabled`, `deriv_account_identity:UNAVAILABLE`, all three capability flags `false`
  - U3: `POST /api/browser/identity` → not handled by identity branch (`404` in the mirror)

### 4.3 Live read-only HTTP probes (production, no state change)
| Probe | Result |
|---|---|
| `GET http://127.0.0.1:8787/api/browser/identity` (no auth) | **401** `{"ok":false,"error":"unauthenticated"}` (content-type `application/json`) |
| Same with `Origin: http://127.0.0.1:8787`, `Accept: application/json` | **401** same body (auth still enforced) |
| `GET http://127.0.0.1:8765/v1/browser/identity-evidence` (no bearer) | **401** |
| `GET http://127.0.0.1:8765/health` | **200** `{"status":"ok","execution_enabled":false,"account_mode":"DEMO"}` |

### 4.4 Production DB untouched
- `C:\Users\Administrator\mambafx\data\mambafx_identity_evidence.sqlite3` → `exists=False`
- `C:\Users\Administrator\super-ai-trader\super_ai_trader\data\identity_evidence.sqlite3` → `exists=False`
- SAT's `C:\Users\Administrator\super-ai-trader\data\identity_evidence.sqlite3` → `exists=True`, 380928 bytes, not opened by any audit command.

---

## 5. Section E — Account-switching analysis

No transition below is claimed verified. Each requires **authoritative** Deriv evidence that this stack does not produce (it produces only a shared-secret-signed *observation*). The verifier's behaviour on a mismatch is fail-closed (tests E1/E2), which is the correct outcome but not a positive verification capability.

| Transition | What the current stack would do | Authoritative evidence that would actually be required |
|---|---|---|
| **DEMO A → DEMO B** (same owner, same generation) | Second observation differs in `login_id` → `_sameIdentity` false → `account_switched_between_observations`; durable revocation of A and B (466–473). VERIFIED never issued. | A fresh, independently-signed observation pair bound to the new Demo account, plus evidence from Deriv itself (account-scoped credential/session proof) that the browser session is *that* account. Observation + HMAC alone is insufficient. |
| **REAL A → REAL B** | Same as above, plus `is_virtual:false`; any mode/virtual disagreement rejected (`conflicting_account_mode`). Would revoke prior REAL account evidence durably. | As above, with an additional real-account Deriv authority proof; in practice this needs an external Deriv-side binding (e.g. account-scoped API/session attestation). |
| **DEMO → REAL** | `account_mode`/`is_virtual` change → `_sameIdentity` false → `account_switched_between_observations`; revocation of the prior account. A DEMO evidence can never be re-used as REAL (`conflicting_account_mode` if flags inconsistent). | A new evidence set with `account_mode:REAL, is_virtual:false` produced by SAT from an actually-switched browser session, **plus** external proof the REAL account is owned by the operator. Not achievable by flags/config. |
| **REAL → DEMO** | Symmetric to DEMO→REAL: mode/virtual change → switch detected, prior account revoked. | New DEMO evidence pair + external account-ownership proof for the DEMO account. |

Common requirement for all four: **two independent, stable observations** (REQUIRED_STABLE_OBSERVATIONS=2, interval ≥1000ms) AND a genuine **external authoritative binding** (DERIV-AUTH-ACCOUNT-BINDING-001). The current evidence format has no field for that binding (closed 17-field schema), and adding one is out of scope of this read-only audit.

---

## 6. Section F — Preservation check

| Check | Value |
|---|---|
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` (unchanged) |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` (unchanged) |
| MFX modified/staged | 37 (unchanged from baseline) |
| MFX untracked | **142** (baseline stated 133; the +1 over the mid-audit reading of 141 is this report) |
| SAT modified/staged | 10 (unchanged from baseline) |
| SAT untracked | **147** (baseline stated 145; the +1 over the mid-audit reading of 146 is this report) |
| `src/market_data/**` | **untouched** — 3 untracked files dated 12/16–12/17/2026 (before this session); 0 tracked; no audit write. |
| Process 30520 (SAT) | alive (python) |
| Process 24820 (MFX) | alive (node) |
| `.data/` | gitignored (`.gitignore:7:.data/`), contributes 0 to `git status` |
| Production DBs | MFX absent, SAT untouched |

**Delta explanation (honest, not hand-waved):**
- Mid-audit readings (before this report was copied) were MFX 141 / SAT 146 untracked; the final readings are MFX 142 / SAT 147. The **+1 in each repo is exactly this report** (`docs/STEP6_STAGE2_MFX_IDENTITY_HTTP_INTEGRATION_AUDIT_REPORT.md`, the single permitted write), confirmed as the only untracked docs entry added by this session.
- The remaining deltas vs. the original baseline (MFX 133→141, SAT 145→146) are **not** from this audit. During the audit window the only file in MFX modified was `docs/STEP6_MFX_VERIFIER_ENV_RESTART_AND_CROSS_SERVICE_EVIDENCE_VERIFICATION_REPORT.md` at 16:11:19 — a concurrent prior-step report, not written by me. My temp harness files lived under gitignored `.data/` (0 status entries) and were deleted.
- `market_data` entries appeared in the status listing because these files have been untracked since 12/16–12/17; their mtimes predate the session. No audit command touched them.
- The residual delta likely reflects concurrent activity in other STAGE workstreams between the baseline snapshot and now; I cannot attribute it to specific authors without inventing, so I flag it plainly. HEADs and modified counts are unchanged, which is the strongest preservation signal available.

---

## 7. Section G — Deliverables

- Report written to **both** repos' `docs/`:
  - `C:\Users\Administrator\mambafx\docs\STEP6_STAGE2_MFX_IDENTITY_HTTP_INTEGRATION_AUDIT_REPORT.md`
  - `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE2_MFX_IDENTITY_HTTP_INTEGRATION_AUDIT_REPORT.md`
- Copies verified **byte-identical** (SHA-256 + byte count identical).
- Temporary harness files under workspace `.data/` were removed after use.
- No source, environment, process, database, or Git state was modified.

### Audited source hashes (read-only; informative)
| Path | Bytes | SHA-256 |
|---|---|---|
| `C:\Users\Administrator\mambafx\server.js` | 56803 | `1bf0c48576e9b297501b52b8e9da44471549b5af4437a631bff863eb67089f96` |
| `C:\Users\Administrator\mambafx\src\integration\accountIdentityVerifier.mjs` | 26477 | `726441d86a436e52db22bd82187445142684835b1ddb6fbbbc3c586c41ec3343` |
| `C:\Users\Administrator\mambafx\src\integration\accountIdentityBroker.mjs` | 6041 | `68fb939c50e81414689175529a8aff2a29c7b060d9b6d9633de9c6457c1eceb8` |
| `C:\Users\Administrator\super-ai-trader\super_ai_trader\account_identity_evidence.py` | 38475 | `f7d17768aa7824880a57d0be80d606c7758e6d5062381e10c14ebd0f579f5158` |
| `C:\Users\Administrator\super-ai-trader\super_ai_trader\server.py` | 49370 | `b0eb47aa7e35c11a8b49ab6c767ce679ae3d5d647216488038895c6d78994049` |

*(Secret `DERIV_IDENTITY_EVIDENCE_SECRET` was never printed or disclosed — only its presence and length 128 were confirmed.)*

---

## 8. Closing statement

- **VERDICT: CONDITIONAL ACCEPT** — the identity-evidence verification logic is cryptographically sound, fail-closed, non-authorizing, and behaves correctly under tamper, wrong-secret, expiry, stale-generation, replay, mode-confusion, and binding-mismatch conditions (25/25 assertions held across both harnesses).
- **This audit does NOT authorize enabling the route or any execution.** `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` remains unset; `execution_authorized`/`purchase_capability` remain hard-coded `false` on every path.
- **DERIV-AUTH-ACCOUNT-BINDING-001 remains OPEN / EXTERNAL.** The stack can prove *observed-account consistency* under a shared secret; it cannot prove *authoritative Deriv account identity*. That external capability is the outstanding prerequisite.
- No source modified, no env change, no secret rotation, no restart (SAT 30520 / MFX 24820 alive), no production DB write, no Git mutation, `src/market_data/**` untouched.