# STEP 6 — STAGE 3
# SECURE DERIV ACCOUNT IDENTITY AND EVIDENCE CHANNEL
## IMPLEMENTATION REPORT

**Stage:** STEP 6, Stage 3 — controlled implementation (after the read-only
architecture/dependency audit)
**Date:** 2026-12-22
**Verdict scope:** implementation + testing. Independent acceptance is in
`STEP6_STAGE3_FINAL_ACCEPTANCE_AUDIT.md`.

**Honest stance:** the Stage 3 code implements a genuine, signed, replay/forgery-
resistant, revocation-capable identity evidence channel and independent Node-side
verification. It does **not** manufacture a server-only authoritative Deriv
identity source (none is reachable to SAT — see the architecture audit §8,
B-ID-1/B-ID-2). When the authoritative source is absent, identity stays
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. Test fixtures validate code behaviour
only; they do not establish a verified real Deriv account. **Verdict therefore is
B (conditionally accepted) with an authoritative-source blocker** — see §10.

---

## 1. Files created and modified

### SAT (`C:\Users\Administrator\super-ai-trader`)
| Path | Type | Purpose |
|---|---|---|
| `super_ai_trader/account_identity_evidence.py` | NEW | Canonical evidence schema, HMAC-SHA256 signing, strict validation, durable SQLite store, stable-observation issuer, revocation |
| `super_ai_trader/browser_owner.py` | MODIFIED (pre-existing untracked Stage 2 file; additive) | `observe_account_identity()` raw observation; durable revocation hooks on `start()`/`stop()`/`_fail()`/`_degrade()` |
| `super_ai_trader/server.py` | MODIFIED | `GET /v1/browser/identity-evidence` (loopback, bearer, GET-only, no query); 405 on other methods via `_IDENTITY_EVIDENCE_ROUTE`; `_READ_ONLY_BROWSER_ROUTES` |
| `tests/test_step6_stage3_identity_evidence.py` | NEW | 42 focused unit tests |
| `tests/test_step6_stage3_identity_http.py` | NEW | 4 HTTP endpoint tests |
| `tests/test_step6_stage3_crosslang.py` | NEW | 1 Python-sign → Node-verify interop test |

### MambaFX (`C:\Users\Administrator\mambafx`)
| Path | Type | Purpose |
|---|---|---|
| `src/integration/accountIdentityVerifier.mjs` | NEW | Independent verifier: closed schema, HMAC, skew/expiry, durable replay + revocation, stable-observation policy, switch detection; SQLite store (`node:sqlite`) |
| `src/integration/accountIdentityBroker.mjs` | NEW | Loopback-only fetch of signed evidence + verification loop to reach two stable observations |
| `server.js` | MODIFIED (additive, single block) | Session-gated `GET /api/browser/identity` (read-only status; never execution authority) |
| `tests/integration/step6Stage3AccountIdentity.test.mjs` | NEW | 29 focused Node tests |

No new dependency was installed. `src/market_data/**` unchanged (git diff empty).

---

## 2. Evidence schema (closed, versioned)

`schema_version = "mfx.deriv.account_identity.evidence.v1"`, `provider = "DERIV"`.
Closed field set (unknown or missing security-critical fields rejected):

```
schema_version, provider, evidence_id, login_id, account_mode,
is_virtual, currency, owner_id, session_generation, observation_seq,
observed_at_ms, expires_at_ms, stable_observation_count, provenance,
session_status, revocation{revoked, reason}, signature
```

Rules enforced in **both** Python and Node validators:
- `account_mode ∈ {DEMO, REAL, UNVERIFIED}`; `is_virtual ∈ {true,false,null}`.
- `(account_mode == "DEMO") === is_virtual` (conflicting mode rejected).
- `expires_at_ms > observed_at_ms`; positive integer timestamps/sequences.
- `session_status ∈ {ACTIVE, UNAVAILABLE}`; `revocation` = exactly `{revoked, reason}`.
- `signature` = 64 hex chars (HMAC-SHA256).
- **No credentials/passwords/OTPs/cookies/tokens** ever appear in a record.
- No `execution_authorized` / `purchase_capability` field exists; a response
  claiming one is rejected by the Node broker (`unexpected_capability_claim`).

---

## 3. Source provenance

The observation (`BrowserOwner.observe_account_identity()`) derives from the
existing, genuine in-session account record used by the live evidence path
(`execution._live_account_mode_evidence` → same-origin authenticated Deriv
account API record + visible DOM classifier `account_evidence.account_mode_evidence`).
Provenance is recorded verbatim as `browser_live_account_api`.

Fail-closed rules in `observe_account_identity()`:
- owner must be `RUNNING` and browser `connected`;
- `account_mode_verified` must be true AND `login_id_matches` true AND
  `api_account_mode == account_mode`;
- `login_id` and `currency` must be present (non-empty);
- `is_virtual` is set **only** from the verified mode (DEMO⇒True, REAL⇒False),
  never guessed;
- otherwise `session_status="UNAVAILABLE"` and no identity is asserted.

**Limitation (carried from audit):** the Deriv account record is obtained by the
browser's own authenticated session and the active account is selected from
`localStorage('active_loginid')`; `is_virtual` is derived from `account_type`.
This is a genuine in-session source but **not a fully browser-independent server
authority** — see §10 blocker.

---

## 4. Authentication and cryptographic design

- **Transport:** `GET /v1/browser/identity-evidence` — loopback-only
  (`_is_loopback_host`), `Authorization: Bearer <SUPER_AI_TRADER_TOKEN>`
  (`secrets.compare_digest`), GET-only (POST/PUT/DELETE/PATCH → 405),
  query string rejected (400). No CORS weakening; no unauthenticated fallback.
- **Evidence integrity:** server-side HMAC-SHA256 over the **canonical JSON**
  (`sort_keys=True`, `separators=(",",":")`, `ensure_ascii=True`, compact) of the
  payload without `signature`. Secret `DERIV_IDENTITY_EVIDENCE_SECRET` (≥32),
  from env/`.env`, **never returned, never logged, never exposed to browser/frontend**.
- **Canonical JSON interop:** the Node `canonicalJson` reproduces Python exactly
  (recursive Unicode-codepoint key sort + `\uXXXX` escaping). Verified by
  `test_step6_stage3_crosslang.py` (Python-signed evidence verifies in Node).
- **Node-side independent verification** (`AccountIdentityVerifier.verify`):
  closed schema → secret present → HMAC recompute (`timingSafeEqual`) →
  `UNAVAILABLE`/revoked mapping (never VERIFIED) → mode/virtual agreement →
  skew/expiry/staleness → durable account/session/evidence revocation → durable
  replay (`evidence_id`) → stable-observation + switch detection →
  declared-count consistency → **only then** record replay + advance anchor.
  Any failure ⇒ `REJECTED` or `UNAVAILABLE`, always `execution_authorized:false`.
- **Key protection:** neither `account_identity_evidence.py` nor
  `accountIdentityVerifier.mjs` returns or logs the secret; `test_..._identity_evidence.py::test_secret_never_in_status_payload`
  asserts the secret never appears in the status payload.

---

## 5. Two-stable-observation policy

`IdentityEvidenceIssuer` + `AccountIdentityVerifier`:
- `REQUIRED_STABLE_OBSERVATIONS = 2`.
- First observation → `stable_observation_count = 1` (status `UNVERIFIED`/`UNAVAILABLE`).
- A **second independent** observation counts only if: same `owner_id`,
  `session_generation`, `login_id`, `account_mode`, `is_virtual`, `currency`;
  `observation_seq` strictly greater; and `observed_at` ≥ previous +
  `stable_interval_ms` (env `DERIV_IDENTITY_STABLE_INTERVAL_MS`, default **1000 ms**).
- Duplicate (same seq), out-of-order, or too-soon observations are **not**
  independent (rejected / not counted).
- Any account/mode/currency/virtual/session change **resets** the count to 1
  and durably revokes the previous identity.
- Node side independently recomputes stability and rejects an inflated
  declared `stable_observation_count`.

---

## 6. Revocation and persistence

- **Durable stores:** SAT `IdentityEvidenceStore` (SQLite, `synchronous=FULL`,
  WAL via default) tables `identity_evidence`, `identity_revocations`,
  `identity_observation_anchors`; Node `IdentityEvidenceStore` (`node:sqlite`,
  `synchronous=FULL`) tables `identity_revocations`, `identity_replay`,
  `identity_stable_anchor`. Neither persists secrets or credentials.
- **Revocation triggers (durable):**
  - SAT `BrowserOwner`: `start()` (new generation / `session_generation_reset`),
    `stop()` (`browser_disconnect_stop`), `_fail()`, `_degrade()` (disconnect).
  - Issuer: login-id switch, mode switch, currency/`is_virtual` change, session
    change → `revoke_session` / `revoke_account`.
  - Node verifier: session change between observations, account switch between
    observations → durable revoke + reject.
- **Revoked evidence is rejected on replay** by both sides; revocation survives
  restart (fresh store instances still see it — test
  `account switch ... durable revoke` and `test_revoked_evidence_is_persisted...`).
- **Restart fail-closed:** evidence is bound to `owner_id` + `session_generation`
  + `expires_at_ms`; a restart produces a new owner/generation so prior evidence
  cannot be revalidated across sessions.

---

## 7. Tests and regression results (exact commands / counts / exit codes)

All tests use fixture evidence (code-behaviour validation only).

### SAT — focused Stage 3
- `python -m pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py tests/test_step6_stage3_crosslang.py -q -p no:cacheprovider`
  → **47 passed, exit 0**.
- Coverage: valid DEMO identity; two stable independent observations; restart
  revalidation; REAL classification; invalid identity (login-id missing/conflict,
  mode conflict, `is_virtual` conflict/missing, currency, mode, session status,
  provenance, owner, seq, generation); only-one / duplicate / out-of-order /
  too-soon / stale / clock-skew / session-change; forged/tampered/wrong-secret
  signatures; unknown & missing schema fields; missing signing secret;
  secret-not-in-payload; revocation (mode switch, currency change, session,
  account, evidence, BrowserOwner stop); BrowserOwner observation fail-closed;
  authoritative-source-unavailable → UNAVAILABLE; HTTP auth/405/400; Python→Node
  interop.

### SAT — full regression
- `python -m pytest -q -p no:cacheprovider` (with `DERIV_IDENTITY_EVIDENCE_SECRET` set)
  → **2197 passed, exit 0**. No new failures.

### MambaFX — focused Stage 3
- `node --test tests/integration/step6Stage3AccountIdentity.test.mjs`
  → **29 passed, exit 0**.
- Coverage: valid DEMO (2 stable), REAL, mode conflict, forged/tampered/wrong
  secret, unknown/missing field, malformed schema, replay, out-of-order,
  duplicate, too-soon, stale/expired, clock skew, session change, account switch
  (+ durable revoke across restart), revoked session, UNAVAILABLE-not-accepted,
  missing secret, inflated count, canonical JSON, broker disabled / non-loopback
  / verified-after-2 / rejected / unauthorized / capability-claim.

### MambaFX — integration regression
- `node --test tests\integration\*.test.mjs` → **361 passed, exit 0**.

### MambaFX — broader suites (auth/execution/preparation/trading)
- `node --test` over `tests\auth`, `tests\execution`, `tests\preparation`,
  `tests\trading` → **1 pre-existing failure** in
  `tests/trading/riseFallDashboard.test.mjs` (dashboard rendering test; file is
  unmodified by Stage 3 and unrelated to identity evidence). **Not introduced by
  Stage 3.** All other tests pass.

No test was weakened and no unrelated test was modified.

---

## 8. Safety verification

- SAT remains the only execution authority; ExecutionSafety and
  `auto_execution` unchanged (not in the diff).
- Execution remains DISARMED; REAL disabled; no DEMO purchase, proposal or
  submission; no production-readiness capability; no execution authorization.
- No legacy purchase path re-enabled (MambaFX `/ws/otp`,`/ws/buy`,`/ws/proposal`
  still `410 legacy_execution_retired`; Worker `wsOtp` still `410`).
- No second Deriv market-data connection introduced (`src/market_data/**` diff
  empty; no new WS client).
- BrowserOwner remains read-only, single-owner, server-owned, Firefox-based,
  explicitly enabled.
- No frontend/strategy component can forge identity (HMAC key is server-side and
  never returned; Node independently re-verifies).
- No mock evidence accepted as authoritative production identity (broker/verifier
  require a valid signature over the canonical payload; UNAVAILABLE is never promoted).
- `DERIV_ACCOUNT_IDENTITY` stays `UNAVAILABLE` when the authoritative source is
  unavailable; no simulated/hardcoded account values.
- Evidence validity is explicitly **not** execution authorization
  (`execution_authorized:false`, `purchase_capability:false` everywhere).

---

## 9. Git preservation

| Repo | Branch (unchanged) | HEAD (unchanged) | Staged |
|---|---|---|---|
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 |

- No `reset`/`clean`/`checkout`/`restore`/`stash`/commit/push/merge/rebase used.
- Pre-existing modifications (8 SAT, 36 MambaFX) and untracked files preserved;
  the only tracked files newly modified are `super_ai_trader/server.py` (additive)
  and `mambafx/server.js` (additive single block).
- `src/market_data/**` unchanged.
- New files listed in §1; staged-file count = 0 in both repos.
- Identical report copies verified by SHA-256 (see §11).

---

## 10. Unresolved limitations and blockers

- **BLOCKER (authoritative source):** no server-side-only authoritative Deriv
  identity source (API-token `authorize` or OAuth access token) is reachable to
  SAT. The in-session record is genuine but browser-derived (`is_virtual`
  reconstructed in page JS; active account selected from `localStorage`).
  Therefore **genuine real-account verification is not claimed**, and the system
  keeps `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` when that source is absent.
- The shared secret must be provisioned (server-side only) in both processes
  (`DERIV_IDENTITY_EVIDENCE_SECRET`); until provisioned, the channel fails closed
  to UNAVAILABLE.
- `/api/browser/identity` is disabled by default (`MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`
  required) and returns UNAVAILABLE when disabled.
- The pre-existing `riseFallDashboard` trading test failure is unrelated and
  carried over; it is not addressed here (out of scope, must not be "fixed" to
  force green).

---

## 11. Report integrity

`docs\STEP6_STAGE3_ARCHITECTURE_DEPENDENCY_AUDIT.md`,
`docs\STEP6_STAGE3_IMPLEMENTATION_REPORT.md` and
`docs\STEP6_STAGE3_FINAL_ACCEPTANCE_AUDIT.md` exist as byte-identical copies in
both repositories with matching SHA-256 (hashes printed in the final acceptance
audit). Stage 3 stops here; Stage 4 is not started.
