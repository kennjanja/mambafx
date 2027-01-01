# STEP 6 — STAGE 2 — PKG-E CREDENTIAL-INTEGRATION DESIGN AUDIT

**Phase:** read-only security and architecture audit
**Date:** 2026-12-31
**Subject:** Safest way for MambaFX to authenticate to SAT's `GET /v1/browser/identity-evidence`.
**Scope:** READ-ONLY. No source/config/secret/process change. No restart. No account selection, no intent, no proposal/purchase, no REAL.

**FORMAL VERDICT: B — PARTIALLY VERIFIED**

The design space is understood in detail and a safe direction exists, but **no option can be implemented without a change that is currently unauthorised**, and one implementation question (which credential type a read-only identity-evidence scope should use) remains a design decision for the operator. No unsafe architecture is required; nothing was changed.

---

## 1. Executive summary

- **PE-1 confirmed independently.** The PKG-D route (`server.js`) reads `SUPER_AI_TRADER_TOKEN` (absent in MFX `.env`) and `SUPER_AI_TRADER_URL` (absent; default loopback `http://127.0.0.1:8765` is correct).
- **Critical new finding:** SAT's identity-evidence endpoint is guarded by `self.authorized()` — the **global SAT API token** (96 chars). That same global token also authorizes SAT `/v1/instructions`, `/v1/executions`, account-selection request and `/v1/browser/*` — i.e. it is the **execution-authority token**. Provisioning it to MFX (Option A naive) would **collapse the MFX/SAT authority boundary** and give MFX execution-request capability. **Rejected.**
- SAT already has a **per-source least-privilege token mechanism** (`{SOURCE_ID}_API_TOKEN`, e.g. `MAMBAFX_API_TOKEN`, 64 chars). Its source comment states it *"never authenticates any other endpoint, including the global administrative/execution API"*. This is the right *shape* of credential for MFX.
- MFX's `MAMBAFX_API_TOKEN` is **not accepted** by identity-evidence (401) — it is scoped to `/v1/sources/MAMBAFX/instructions` only.
- Therefore the safest design is **Option C-extended: give the identity-evidence read-only route a narrow, per-source/service-scoped credential (a SAT source-scoped READ token for MAMBAFX), and have MFX carry that token as a server-side secret** — i.e. a small SAT auth change + a small MFX config addition. It is **not implementable in this mission** (would require source change + new credential provisioning + restart).

**Recommendation:** Option B/C hybrid — *new narrow read-only credential*, provisioned server-side to MFX only; Option A-with-global-token rejected; Option D (keep disabled) is the current safe fallback.

---

## 2. Verified current architecture (Workstream A)

### 2.1 MFX secret storage/loading
| Aspect | Evidence |
|---|---|
| MFX loads secrets from a local `.env` via `loadLocalEnvFile()` in `server.js` (lines 6–25) | source |
| `.env` is **gitignored** and **untracked** (`git ls-files .env` = 0) | git |
| No secret manager / OS credential store / vault / DPAPI / keytar in MFX (no deps in `package.json`; vanilla Node) | search |
| MFX `.env` keys: `SUPER_AI_TRADER_BASE_URL`, `MAMBAFX_API_TOKEN` (64), `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED`, `MAMBAFX_PROXY_HOST/PORT`, `SUPER_AI_TRADER_TIMEOUT_MS`, `SUPER_AI_TRADER_ALLOWED_HOSTS`, `ACCOUNT_SELECTION_INTENT_SECRET` (64), `DERIV_IDENTITY_EVIDENCE_SECRET` (128) — **no `SUPER_AI_TRADER_TOKEN`** | metadata only (lengths) |
| MFX's SAT calls use `MAMBAFX_API_TOKEN` (per-source token), NOT the SAT global token | source |
| `.env` is plaintext on disk (same as SAT); acceptable for a localhost dev deployment but **not** "a secret manager" | arch |

### 2.2 SAT token storage/loading
- SAT loads its service token from SAT `.env` (`SUPER_AI_TRADER_TOKEN`, 96) via its own loader; `self.token` in the HTTP handler.
- SAT additionally supports per-source tokens: `source_tokens = {source_id: (SOURCE_ID + "_API_TOKEN") env}`, validated by `authorized_source(source_id)` with `hmac.compare_digest`.
- `authorized()` (global `self.token`) vs `authorized_source()` (per-source) are distinct code paths.

### 2.3 Existing secure server-to-server credential mechanism?
- **No dedicated secret manager.** The only mechanism is `.env` + environment variables + the SAT per-source token table.
- **There IS a server-to-server credential mechanism**: the per-source token (`MAMBAFX_API_TOKEN`) — server-side only, least-privilege, not exposed to browser.

### 2.4 Secret manager / OS store / deployment injection?
- **NOT PRESENT** in either repo (no vault/keytar/DPAPI/AWS/Azure/GCP). Deployment is local processes started from the repo dir. → marked **NOT VERIFIED / absent**.

### 2.5 Is the SAT credential ever exposed to browser/logs/responses?
- `satProxy` returns `publicConfig()` (csrfToken, enabled flags) — **no** SAT token. `stripSensitive()` drops cookies/token/secret from responses.
- `index.html` matched a `Bearer ` string in a **comment only** (no token).
- No logging of token found; routes return constants, never `err.message`.
- **Verified: no browser-side exposure of the SAT token.** (Static only; no secret printed.)

### 2.6 Can the MFX service process access a SAT credential without exposing it to browser clients?
- **Yes**, in principle: MFX reads `.env` server-side; the route builds the `Authorization` header server-side; the browser only sees the mapped `state`/`sorted` fields. This is the existing pattern with `MAMBAFX_API_TOKEN`.

### 2.7 Are service credentials shared/scoped/rotatable?
- **Shared with scope:** `MAMBAFX_API_TOKEN` is per-source (scoped to instruction ingestion).
- **Rotation/revocation:** by replacing the env value (no built-in rotation/expiry/jwt/kid in source). Not automated. → **manual rotation only**.
- SAT global token: **not scoped** (all admin/execution routes). **Not** rotatable without editing `.env` and restarting.

---

## 3. Authentication contract (Workstream B)

| Question | Answer (source-grounded) |
|---|---|
| Authorization header format | `Authorization: Bearer <token>` (SAT `authorized()` splits on space, `hmac.compare_digest` on the rest) |
| Exact validation | constant-time compare against `self.token` (global) **or** `authorized_source(source_id)` against per-source token |
| Service-specific or shared? | identity-evidence uses the **global** token (shared across all SAT admin interfaces); per-source tokens are separate and **cannot** authenticate it |
| Narrower read-only scope for identity-evidence? | **Not currently** — no capability/scope model; would be new work |
| Endpoint-level/capability-level auth? | Only the two-tier model: global (all) vs per-source (one source path). No read-only capability scope. |
| Credential expiry/revocation/rotation | **No expiry/jwt/kid**; rotation = change env + restart; revocation = remove env value + restart |
| Auth failure vs unavailable distinguishable without leak? | SAT returns 401 (unauth) / 403 (non-loopback) / 404; broker maps 401→`unauthorized`, 403→`loopback_only`, others→`http_<n>` — distinguishable, no secret leak |

**Does the current SAT token grant capabilities beyond reading identity evidence? YES — it grants the whole SAT admin/execution API** (`/v1/instructions`, `/v1/executions`, `/v1/browser/account-selection-request`, `/v1/browser/*`). This is the central least-privilege finding.

---

## 4. Options analysis (Workstream C)

### OPTION A — server-side secret provisioning of the **existing global SAT token**
| Criterion | Assessment |
|---|---|
| Browser isolation | ok (server-side `.env`) |
| Process-level access | ok (MFX process only) |
| Secret persistence | plaintext `.env` — same posture as today |
| Rotation/revocation | manual only |
| **Least privilege** | **FAIL** — global token = execution authority (instructions/executions) |
| Deployment/restart | MFX restart required |
| Operational failure | fail-closed (`UNAVAILABLE/missing_token`) |
**Verdict: REJECTED** — provisioning the global SAT token to MFX collapses the MFX/SAT trust boundary and would let MFX submit instructions/executions. Violates invariant "SAT remains sole execution authority; MFX cannot purchase/execute".

### OPTION B — reuse MFX `MAMBAFX_API_TOKEN`
| Criterion | Assessment |
|---|---|
| Issuer/audience compatible? | **No** — it is a per-source token accepted only on `/v1/sources/MAMBAFX/instructions`; identity-evidence returns **401** (independently confirmed via HTTP) |
| SAT can validate securely? | Yes, but only if SAT's auth for identity-evidence were changed to accept per-source tokens |
| Privilege escalation? | No — it is least-privilege; **but** broadening it to a read-only browser route mixes source-scope with browser-identity evidence |
| Scopes/lifecycle compatible? | Not today — would need SAT code change |
| Source change required? | **Yes** — SAT `authorized()` on identity-evidence (or a new scoped check) |
| Weakens MFX-user vs SAT-service separation? | No (it is already a service token), but it couples two different concerns (instruction ingestion vs identity evidence) |
**Verdict: POSSIBLE ONLY WITH SAT SOURCE CHANGE** — not safe to assume; would also broaden a token's meaning. Do not recycle without explicit design.

### OPTION C — dedicated narrow service-authentication mechanism
- **C1 (recommended shape): a dedicated per-source READ scope for identity-evidence.** Add to SAT a narrow auth for `GET /v1/browser/identity-evidence` that accepts a dedicated credential (e.g. a new `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` env → `source_tokens['MAMBAFX_EVIDENCE']` or a `readonly_identity_token`). MFX holds it server-side as `SUPER_AI_TRADER_TOKEN` (or a renamed var). This keeps least privilege: the token can only read identity-evidence.
- **C2 (mTLS / signed channel):** would require new crypto plumbing not present; **new work**, not supported today.
- **C3 (HMAC-signed server-to-server request using the existing `DERIV_IDENTITY_EVIDENCE_SECRET`):** MFX already shares that 128-char secret with SAT. SAT could accept a server-side HMAC-signed request from MFX for the read-only route (narrow scope). New work.
**Verdict: C1 is the cleanest, supported-mechanism-compatible direction — but requires SAT source change + a new credential + MFX config + MFX restart (all unauthorised now).**

### OPTION D — keep PKG-E disabled (status quo)
- **Valid?** Yes — PKG-A–D acceptance stands unchanged (isolated tests passed 102/102 + 23/23 prep suite).
- **What stays unavailable:** the authenticated MFX observation route over HTTP (`/api/browser/identity` stays `DISABLED`/401 unauth). Identity-evidence remains validated only in isolated PKG-A probes.
- **Risk:** none new; the blocked item is operational convenience only.
**Verdict: SAFE FALLBACK.** No security downside to staying disabled.

---

## 5. Trust boundaries (Workstream D) — preserved by acceptable designs

| Invariant | Status for C1/A/B |
|---|---|
| MFX user-facing app | ✓ |
| SAT sole execution authority | ✓ (C1 scoped token cannot execute) |
| MFX OAuth/API remains user auth layer | ✓ |
| No second Deriv OAuth | ✓ |
| No second Deriv market-data connection | ✓ |
| Browser never receives SAT credential | ✓ (server-side only) |
| Identity-evidence responses session-gated | ✓ (MFX session gate) |
| MFX cannot manufacture/upgrade evidence | ✓ (SAT signs; MFX verifies) |
| HMAC ≠ authoritative Deriv identity | ✓ |
| MATCHED = observation only | ✓ |
| PREPARE/READY ≠ execution | ✓ |
| UNCERTAIN never auto-retried | ✓ |
| Strategy stake unchanged | ✓ |
| No global stake cap / daily loss limit | ✓ |
| REAL disabled | ✓ |

**C1 preserves all of them.** Option A-with-global-token **violates** the sole-execution-authority invariant.

---

## 6. Minimum change plan (Workstream E)

### For recommended C1 (per-source read-only identity scope)
| # | Item |
|---|---|
| 1 | **SAT** `server.py`: add a narrow auth path for `GET /v1/browser/identity-evidence` accepting a dedicated credential (new env `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` or extend `source_tokens` with a read-only source). No change to `authorized()` global semantics. |
| 2 | **MFX** `server.js` PKG-D route: read the dedicated credential (new env, e.g. `SUPER_AI_TRADER_TOKEN` pointing to that read-only token; or rename to `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`). Keep loopback URL default. |
| 3 | **Config**: add the new credential to MFX `.env` and SAT `.env` (secret provisioning by operator — **new secret**). |
| 4 | **Provisioner**: operator (manual). |
| 5 | **Restart**: MFX (and SAT for its auth change) — requires separate authorisation. |
| 6 | **Tests**: MFX route contract tests; SAT auth tests (global token still cannot be confused); 401 on wrong token; ensure read-only token cannot hit instructions/executions; idempotent. |
| 7 | **Risks/mitigations**: credential duplication → scoped read-only, rotate on change; token leakage → server-side only, never logged; misconfig → fail-closed (`UNAVAILABLE`). |
| 8 | **Rollback**: remove new env + revert SAT auth change; flag off; restart. |
| 9 | **Authorization required**: yes — explicitly for SAT source change, new credential, and restart. |

### For Option A (global token) — **do not implement** (privilege escalation).
### For Option B (reuse `MAMBAFX_API_TOKEN`) — requires SAT change; broadens token meaning; not recommended.
### Option D — no change; remain disabled.

---

## 7. Unresolved questions (must be decided by operator)
1. Does the operator accept a **new SAT credential** (read-only identity scope) being added to SAT `.env` and MFX `.env`?
2. Is a **SAT source change** (new auth branch) acceptable, or is a config-only mitigation preferred?
3. For the new read-only token: dedicated env var name vs extend `source_tokens`; and rotation policy.
4. Should the identity-evidence route remain a separate credential from `MAMBAFX_API_TOKEN` (recommended) or reuse it (widen)?
5. Whether the SAT change also needs to update `_READ_ONLY_BROWSER_ROUTES` auth (currently global).

---

## 8. Evidence / test results (all read-only)
- Verified flags/process/HEADs before and after: unchanged (see §9).
- `GET http://127.0.0.1:8787/api/browser/identity` unauth → **401**.
- `GET http://127.0.0.1:8765/v1/browser/identity-evidence` with MFX token → **401**; SAT token → 200.
- `MAMBAFX_API_TOKEN` (len 64) != `SUPER_AI_TRADER_TOKEN` (len 96); no MFX key equals the SAT token value.
- `SUPER_AI_TRADER_TOKEN` absent in MFX `.env`.
- SAT health `execution_enabled:false`, `account_mode:DEMO`.
- No secret values printed. All checks read-only; no tests skipped; no fabrication.

---

## 9. Repository and runtime preservation (Workstream F)
| Item | Before | After |
|---|---|---|
| MFX HEAD | `50a700b014e96a36346b319676c1262824340c06` | same |
| SAT HEAD | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | same |
| MFX modified / untracked | 37 / 201 | same |
| SAT modified / untracked | 10 / 270 | same |
| MFX pid / start | 24820 / 15:59:11 | same (not restarted) |
| SAT pid / start | 30520 / 15:43:11 | same (not restarted) |
| `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` | unset | unset |
| `MAMBAFX_ACCOUNT_SELECTION_ENABLED` | unset | unset |
| `src/market_data/**` | untracked, unchanged | unchanged |
| Identity DB | absent | absent |
| Git ops | none | none |

Inspected files: `mambafx/server.js`, `mambafx/src/integration/accountIdentityBroker.mjs`, `mambafx/src/integration/satProxy.js`, `super_ai_trader/server.py`, `super_ai_trader/feedback.py`, `.env` (metadata only).

---

## 10. Formal recommendation

**Verdict: B — PARTIALLY VERIFIED.**

- **Recommended target design:** **Option C1 — a dedicated SAT per-source/service credential with a strictly read-only identity-evidence scope**, held server-side by MFX; do **not** provision the global SAT token to MFX (privilege escalation), do **not** reuse `MAMBAFX_API_TOKEN` without an explicit SAT scoping change.
- **Safe immediate state:** keep **PKG-E disabled** (Option D) until the operator authorises the SAT auth change + new credential + restart.
- **No implementation in this mission** — read-only audit only. Nothing was changed.
- `DERIV-AUTH-ACCOUNT-BINDING-001` = **OPEN — EXTERNAL**; REAL disabled; no execution/purchase.
- **STOP for operator review and authorization.**