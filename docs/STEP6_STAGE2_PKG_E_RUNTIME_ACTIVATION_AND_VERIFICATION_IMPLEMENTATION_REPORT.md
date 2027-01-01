# STEP 6 — STAGE 2 — PKG-E — RUNTIME ACTIVATION AND VERIFICATION IMPLEMENTATION REPORT

**Phase:** PKG-E runtime activation (controlled MFX-only restart + verification)
**Date:** 2026-12-31
**Result: STOPPED AT PREFLIGHT — ACTIVATION NOT PERFORMED (missing information / would require unauthorised config + credential). No restart, no flag change.**

---

## 0. Outcome summary

Read-only preflight established that the accepted PKG-E activation procedure is **not executable as-is**:

- The accepted route (`server.js` `/api/browser/identity`, PKG-D) reads
  - `process.env.SUPER_AI_TRADER_URL || 'http://127.0.0.1:8765'` — **OK** (default loopback correct),
  - `process.env.SUPER_AI_TRADER_TOKEN || ''` — **MFX has no such variable**.
- MFX `.env` instead contains `SUPER_AI_TRADER_BASE_URL` and `MAMBAFX_API_TOKEN` (64 chars). There is no `SUPER_AI_TRADER_TOKEN`.
- SAT's identity-evidence route (`server.py:471-481`) requires `Authorization: Bearer <SAT SUPER_AI_TRADER_TOKEN>` via `secrets.compare_digest` (line 385–386). Verified live: `MAMBAFX_API_TOKEN` → **401**; SAT's own token → 200 (but that value is not present in MFX).
- Therefore, with the flag set, the route would **fail closed** (`token` empty → broker rejects → `state: UNAVAILABLE, reason: missing_token`). It would never reach `VERIFIED_SIGNATURE`.
- Making it functional would require **adding a SAT bearer credential into MFX `.env`** (a new secret/config change) — explicitly **outside** the authorised scope ("Do not modify SAT source, configuration or running process"; "Do not regenerate, rotate, print or expose secrets"; "Do not alter unrelated configuration").

Per the mission: *"If the reports or source do not establish a safe activation procedure, STOP and report the missing information."* → **STOPPED**, nothing changed.

---

## 1. Read-only preflight (before any action)

| Item | Value |
|---|---|
| MFX repo | `C:\Users\Administrator\mambafx` |
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` |
| MFX modified/staged | 37; untracked grew (prior report docs etc.) — HEAD unchanged |
| MFX process | pid **24820**, node, alive, started **15:59:11** (pre-PKG-A–D code) |
| MFX port | 8787 |
| SAT repo | `C:\Users\Administrator\super-ai-trader` |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| SAT process | pid **30520**, python, alive |
| SAT port | 8765 |
| SAT health | `execution_enabled:false`, `account_mode:DEMO` |
| BrowserOwner | `cbe83f01dcaa4a2692fdd802735f79ad`, generation 1 |
| `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` | **unset** (absent from `.env`) |
| `MAMBAFX_ACCOUNT_SELECTION_ENABLED` | **unset** (SAT) |
| `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` | `1` (MFX) |
| `MAMBAFX_BROWSER_OWNER_ENABLED` | `1` (SAT) |
| MFX `.env` keys | `SUPER_AI_TRADER_BASE_URL`, `MAMBAFX_API_TOKEN`, `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED`, `MAMBAFX_PROXY_HOST`, `MAMBAFX_PROXY_PORT`, `SUPER_AI_TRADER_TIMEOUT_MS`, `SUPER_AI_TRADER_ALLOWED_HOSTS`, `ACCOUNT_SELECTION_INTENT_SECRET`, `DERIV_IDENTITY_EVIDENCE_SECRET` |
| `SUPER_AI_TRADER_TOKEN` in MFX | **ABSENT** |
| Live `GET /api/browser/identity` (unauth) | **401** |
| MFX collection DB | `data/mambafx_identity_evidence.sqlite3` **absent**; `data/` empty |

Secrets were never printed — only presence/length checked.

---

## 2. Phase A — what PKG-E would activate (established from source)

- Route: `GET /api/browser/identity` in `server.js` (PKG-D block). **Session-gated** (401 before route, `server.js` 207–227). Returns only `login_id_masked`, mode, currency, `state`, `status`, `reason`, flags — **no** account id, no authority.
- Flag: `MAMBAFX_IDENTITY_EVIDENCE_ENABLED === '1'` → enabled; anything else → `state:'DISABLED'`.
- Side effects: on flag-on, instantiates `IdentityEvidenceStore` at `MAMBAFX_IDENTITY_EVIDENCE_DB || ./data/mambafx_identity_evidence.sqlite3` and calls `broker.establish()` → outbound bearer GET to loopback `http://127.0.0.1:8765/v1/browser/identity-evidence`. Creates the identity DB on first successful verify.
- Expected responses (PKG-D contract):
  - unauth → **401** `{ok:false,error:'unauthenticated'}`;
  - disabled → 200 `{state:'DISABLED', reason:'identity_evidence_disabled', all flags false}`;
  - enabled+working → 200 `{state:'VERIFIED_SIGNATURE', status:'VERIFIED', ...flags false}`; other states `UNAVAILABLE/INVALID/STALE/OBSERVATION_*/INTERNAL_ERROR`.

**Not established by the accepted PKG-E report:** the credential/URL wiring the route depends on (`SUPER_AI_TRADER_TOKEN`, `SUPER_AI_TRADER_URL`). The PKG-E report contained **no** mention of token/URL env names. This is the missing information.

---

## 3. Why activation was not performed

1. `SUPER_AI_TRADER_TOKEN` is absent in MFX `.env`; SAT rejects MFX's `MAMBAFX_API_TOKEN` (401). So the route would return `state: UNAVAILABLE, reason: missing_token` — verification could not demonstrate a working evidence path.
2. Making it functional needs a **new credential in MFX `.env`** (unauthorised config/secret change) — a stop condition.
3. Therefore the PKG-E procedure is **ambiguous/incomplete** → STOP, per instructions.

**No actions taken:** no flag written, no `.env` edit, **no MFX restart**, SAT untouched, no account selection, no HTTP state change, no intent submitted.

---

## 4. What is still true / unchanged

- MFX pid 24820 alive, SAT pid 30520 alive (not restarted); both HEADs unchanged; no git mutation.
- `MAMBAFX_ACCOUNT_SELECTION_ENABLED` unset; `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` unset.
- No identity DB created; `src/market_data/**` untouched.

---

## 5. Required follow-up (for separate authorisation)

Options (each requires explicit authorisation + a credential-handling decision):
- (a) Add the SAT bearer token to MFX `.env` under the name the route reads (`SUPER_AI_TRADER_TOKEN`) — but this duplicates a credential into another repo and must be authorised separately.
- (b) Adjust the route to read the existing MFX token name and have SAT accept it (source change to `server.js` + SAT auth) — out of scope without authorisation.
- (c) Keep PKG-E disabled; the identity-evidence integration remains validated in isolation via PKG-A live probes (already accepted).

**Verdict of this phase: B — PARTIALLY VERIFIED** (implementation accepted earlier; runtime PKG-E activation not verified because the required credential/config wiring is missing and unauthorised).