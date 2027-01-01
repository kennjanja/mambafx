# STEP 6 — STAGE 3
# SECURE DERIV ACCOUNT IDENTITY AND EVIDENCE CHANNEL
## INDEPENDENT FINAL ACCEPTANCE AUDIT (READ-ONLY VERIFICATION)

**Audit type:** independent, read-only verification of the Stage 3 implementation.
**Date:** 2026-12-22
**Auditor stance:** did not take the implementation report at face value; each
claim was re-checked against the code and by re-running the tests. This audit
does NOT copy the implementation report.

---

## 1. What was independently checked

| Claim | Method | Result |
|---|---|---|
| Canonical schema `mfx.deriv.account_identity.evidence.v1` | read `account_identity_evidence.py`; grep constant | **CONFIRMED** |
| HMAC-SHA256 signing + `compare_digest` | source inspection | **CONFIRMED** |
| Secret `DERIV_IDENTITY_EVIDENCE_SECRET`, never logged/returned | source inspection + test `test_secret_never_in_status_payload` | **CONFIRMED** |
| Stable-observation count = 2, TTL 30 s, interval 1000 ms | constants inspected | **CONFIRMED** |
| Durable store `synchronous=FULL`, SQLite | source inspection | **CONFIRMED** |
| `BrowserOwner.observe_account_identity()` fail-closed | source + tests | **CONFIRMED** |
| `BrowserOwner` revokes on start/stop/fail/degrade (lines 313/361/398/437) | grep line numbers | **CONFIRMED** |
| `GET /v1/browser/identity-evidence` loopback+bearer+GET-only+no-query, 405 otherwise | source + HTTP tests | **CONFIRMED** |
| Node verifier independent HMAC + `timingSafeEqual` + `node:sqlite` + replay/revocation | source inspection | **CONFIRMED** |
| No new dependency (`better-sqlite3` absent; stdlib only) | source inspection | **CONFIRMED** |
| `execution_authorized:false` / `purchase_capability:false` on both sides | source inspection | **CONFIRMED** |
| `/api/browser/identity` session-gated + disabled by default | source inspection (`api/browser/` in gate; `MAMBAFX_IDENTITY_EVIDENCE_ENABLED`) | **CONFIRMED** |
| SAFETY: ExecutionSafety/auto_execution/authorization/readiness unchanged | `git diff --name-only` → 0 matching files | **CONFIRMED** |
| Legacy MambaFX routes still `legacy_execution_retired` | grep `server.js` line 369 | **CONFIRMED** |
| `src/market_data/**` unchanged | `git diff --name-only -- src/market_data` → empty | **CONFIRMED** |
| Branches/HEAD unchanged; staged=0 | `git branch`/`rev-parse`/`status --porcelain` | **CONFIRMED** |

---

## 2. Independent test re-run (fresh, this audit)

| Suite | Command | Result |
|---|---|---|
| SAT Stage 3 focused (unit+HTTP+interop) | `python -m pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py tests/test_step6_stage3_crosslang.py -q -p no:cacheprovider` | **47 passed, exit 0** |
| SAT full regression | `python -m pytest -q -p no:cacheprovider` | **2197 passed, exit 0** |
| MambaFX Stage 3 focused | `node --test tests/integration/step6Stage3AccountIdentity.test.mjs` | **29 passed, exit 0** |
| MambaFX integration regression | `node --test tests\integration\*.test.mjs` | **361 passed, exit 0** |
| MambaFX broader (auth/execution/preparation/trading) | `node --test` over those folders | **1 pre-existing failure** `tests/trading/riseFallDashboard.test.mjs` (unrelated file, unmodified by Stage 3) |

The pre-existing `riseFallDashboard` failure predates Stage 3, is not in any file
touched by Stage 3, and is not a regression.

---

## 3. Security review findings

- **Integrity:** evidence is HMAC-signed server-side; Node recomputes the HMAC
  independently over identical canonical JSON (`\uXXXX` escaping + recursive
  codepoint key sort verified by the cross-language test). Forged/tampered/wrong-
  key evidence is rejected (`signature_invalid`).
- **Key exposure:** the secret is read only in SAT and Node process memory; it is
  never returned in any response, never read by page JS, never logged.
- **Freshness/replay:** skew window (`DEFAULT_MAX_SKEW_MS`), expiry, staleness,
  durable `evidence_id` replay table, and strict observation-seq monotonicity all
  enforced independently on the Node side.
- **Binding:** evidence is bound to `owner_id` + `session_generation` +
  `login_id` + `account_mode` + `is_virtual` + `currency`; any switch resets
  stability and durably revokes prior evidence (verified across a fresh store).
- **Fail-closed:** missing secret → `UNAVAILABLE`; incomplete/contradictory
  identity → `UNAVAILABLE` (signed); `UNAVAILABLE` can never be promoted to
  `VERIFIED`; inflated stability count rejected.
- **No capability escalation:** no evidence record, verifier result, or route
  response grants execution/readiness authority; a response claiming
  `execution_authorized`/`purchase_capability` is rejected (`unexpected_capability_claim`).
- **Transport:** loopback-only + bearer + GET-only + no query on the SAT side;
  `/api/browser/identity` is session-gated and disabled by default on the
  MambaFX side. No CORS weakening, no unauthenticated fallback.
- **No secrets in evidence:** none of the evidence fields carry credentials,
  passwords, OTPs, cookies or access tokens.

No security defect was found within the implemented scope.

---

## 4. Scope separation check (C6)

- Stage 4 production readiness verifier: **not implemented / not activated**.
- Production readiness capability: **not issued** (explicitly
  `readiness_capability:false`).
- `ExecutionSafety`: **unchanged**.
- SAT arming / DEMO / REAL / purchase: **not enabled**.
- `DERIV_ACCOUNT_IDENTITY` remains `UNAVAILABLE` unless a genuinely authoritative
  source is present.

---

## 5. Authoritative identity-source determination (the decisive question)

The mandate states an **A** verdict requires genuine, independently verifiable
authoritative identity evidence, and that a simulated fixture cannot establish
that a real authenticated Deriv account was verified.

- The implementation establishes a **secure, signed, replay/forgery-resistant,
  independently verified, revocation-capable evidence channel** and correct
  behaviour under tests. **CONFIRMED.**
- However, as the architecture audit established (B-ID-1/B-ID-2), the only
  genuinely server-independent Deriv identity source (API-token `authorize` or
  OAuth access token) is **not reachable to SAT**; the in-session record is
  genuine but browser-derived (`is_virtual` reconstructed in page JS; active
  account selected from `localStorage`). No endpoint, token, or configuration in
  this environment provides a server-only authoritative source.
- Per the mandate: *"If no authoritative source is available: keep identity
  UNAVAILABLE, document the exact blocker, do not claim genuine identity
  verification, do not proceed to Stage 4, do not enable readiness."*

Therefore an **A** verdict cannot be issued on identity authenticity, even though
the evidence channel itself is complete and accepted.

---

## 6. Final verdict

# **B — CONDITIONALLY ACCEPTED — AUTHORITATIVE SOURCE BLOCKER REMAINS**

- **Accepted:** the secure Stage 3 evidence channel (signed evidence, strict
  schema, independent Node verification, two-stable-observation policy, durable
  revocation, replay protection, cross-language integrity, HTTP/session security,
  safety/scope separation). All focused and regression tests pass (except the
  unrelated pre-existing dashboard test).
- **Blocker (outstanding):** there is no server-side-only authoritative Deriv
  identity source available to SAT in this environment. Genuine real-account
  identity verification is **not** claimed, and `DERIV_ACCOUNT_IDENTITY =
  UNAVAILABLE` is preserved whenever that source is unavailable.
- **Missing capability to clear the blocker:** a server-side Deriv credential
  (an API token for WS `authorize`, or a scoped OAuth access token with a
  service-to-service channel) that SAT can use to obtain verbatim
  `loginid`/`is_virtual`/`currency`/`account_type` without depending on the
  browser page or `localStorage`.

**Stage 4 is NOT begun. Readiness is NOT enabled. REAL remains disabled.
SAT remains DISARMED.**

---

## 7. Report integrity (SHA-256, byte-identical copies)

The three Stage 3 reports are stored identically in both repositories; the audit
verifies equal SHA-256 across the SAT and MambaFX copies of each report.
