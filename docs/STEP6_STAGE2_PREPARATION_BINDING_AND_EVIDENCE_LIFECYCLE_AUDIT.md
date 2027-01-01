# STEP 6 — STAGE 2 — PREPARATION BINDING AND EVIDENCE LIFECYCLE AUDIT

**Phase:** READ-ONLY architecture and security audit
**Date:** 2026-12-31
**Subject:** Audit of `checkPreparationBinding()` and the complete SAT-produced identity-evidence lifecycle as consumed by MFX.

---

## 1. `checkPreparationBinding()` — rule-by-rule (accountIdentityVerifier.mjs 307–385)

| Rule | Line | Behaviour |
|---|---|---|
| Optional binding | 309 | absent binding → `{ok:true, reason:'no_binding_requested'}` — **a binding can be omitted by design** |
| No evidence | 311 | `preparation_binding_no_evidence` (fail closed) |
| Strict primitive types | 316–335 | 8 string fields primitive `string`; `session_generation` integer; array/object/number/bool/null → `preparation_binding_malformed:<field>` |
| target_account_id ↔ login_id | 337–343 | exact (trim+upper); mismatch → `preparation_target_account_mismatch` |
| target_account_type ↔ account_mode | 345–350 | exact |
| target_currency ↔ currency | 351–356 | exact |
| owner_id equality | 357–360 | `preparation_owner_id_mismatch` |
| session_generation equality | 361–364 | `preparation_session_generation_mismatch` |
| preparation-scoped keys | 367–377 | `preparation_id`, `preparation_fingerprint`, `contract_family`, `execution_attempt_id` non-empty; match supplied preparation record |
| preparation record required keys | 378–383 | else `preparation_binding_missing:preparation_record` |
| success | 384 | `preparation_binding_ok` |

**Confirmed properties:**
- *Optional binding* → yes (absent is neutral).
- *Strict primitive types* → yes; no coercion; malformed fail-closed.
- *Exact target account comparisons* → yes.
- *Owner + generation* → yes.
- *Preparation-scoped key validation* → yes.
- *Absent/malformed/conflicting* → all fail-closed with distinct reasons.
- *Stale evidence reusable?* → binding compares fields on the record; freshness is enforced by `verify()` **before** binding is called (freshness 434–447 precedes binding 500–511). So a **stale record fails freshness before binding** — stale evidence cannot sneak through.
- *Can a binding be accidentally omitted?* → yes (it is optional). That is by design; the **caller** must decide whether a binding is required. **In production, nothing calls it at all** (D-3).

---

## 2. Production call sites (exhaustive)

| Call site | File / line | Notes |
|---|---|---|
| `verify()` internal | `accountIdentityVerifier.mjs:504` | the only live caller of the helper |
| Tests | `tests/...account selection...` | harness only |
| **Preparation pipeline** | `preparationManager.mjs` (~816) | uses the **readiness** verifier (`src/preparation/readiness/readinessVerifier.mjs`), **not** this identity verifier |

**D-3 (MEDIUM): `checkPreparationBinding` has NO production caller.** Its "binding failures prevent preparation from progressing" is moot today — it never runs on a real preparation.

---

## 3. Separation of the five states (verdict per boundary)

1. **Account-selection intent** — `pending_account_target`; no authority. Cannot become execution authority (policy `execution_authorized:false`).
2. **Observed account info** — observation payload (`deriv_account_identity:UNAVAILABLE`, `target_is_verified_identity:false`). Cannot become authority.
3. **Preparation binding** — returns `{ok,reason}` only; `_result()` hard-codes false (verified by prior harness test L5). Cannot become authority.
4. **Readiness** — separate verifier; gated by `auto_execution.py:60` + DEMO-only.
5. **Execution authorization** — SAT-only. `EXECUTION_ENABLED=False`, `REAL_ENABLED=False`.

**No path found where states 1–4 become execution authority.** No bypass/omission of a *required* binding exists; the gap is that the binding is **not wired** (D-3).

---

## 4. Evidence lifecycle (SAT issue → MFX consume)

### 4.1 Issue (SAT)
- `IdentityEvidenceIssuer.issue()` (account_identity_evidence.py 529–760) builds the **17 closed fields** (schema `EVIDENCE_SCHEMA_VERSION`, provider, evidence_id, login_id, account_mode, is_virtual, currency, owner_id, session_generation, observation_seq, observed_at_ms, expires_at_ms, stable_observation_count, provenance, session_status, revocation, signature) and signs.
- **HMAC-SHA256** hex 64-char; secret ≥32 (SAT/ MFX share 128-char `DERIV_IDENTITY_EVIDENCE_SECRET`).
- **Canonical JSON** (py 152–162) vs Node (verifier 64–95) — code-point sort, ensure_ascii-equiv.
- **Stable count:** SAT increments its own anchor count; emits `stable_observation_count` (live shows `2`).
- **Durable SAT anchor + replay + revocation:** sqlite (`data/identity_evidence.sqlite3`, 380928 bytes; **not opened by this audit**).
- **Revocation scopes:** session / account / evidence.

### 4.2 Consume (MFX)
- `AccountIdentityVerifier.verify()` (401–552): schema → secret gate → HMAC → freshness → revocation → replay → anchor/stability → independence → inflation → binding → commit → stability gate → VERIFIED.
- `_result()` (397–399) **hard-codes `execution_authorized:false, purchase_capability:false`**.

### 4.3 Lifecycle events

| Event | Behaviour | Source status |
|---|---|---|
| Evidence issuance | signed 17-field record | confirmed |
| HMAC | timing-safe compare | confirmed |
| Freshness/TTL | skew 5s, expiry | confirmed |
| Stable observation count | REQUIRED=2, interval 1000ms | confirmed |
| Owner ID | BrowserOwner `_owner_id` (uuid4 per process) | confirmed; churns on SAT restart |
| Session generation | BrowserOwner `_generation` | confirmed; init 0 at construction |
| Durable revocation | sqlite | confirmed |
| Browser disconnect | session ends; evidence freshness expires; revocation possible | designed |
| Browser restart | new session → observation/owner may change → old evidence fails current-owner / `_sameIdentity` | designed |
| **SAT restart** | **owner_id changes** (uuid4); generation re-inited; old-owner evidence must fail current-owner checks; new generation **not** revoked at startup | confirmed in source (Stage-1) |
| Owner-ID churn | `_sameIdentity` rejects; durable revocation of both accounts | confirmed |
| MFX restart | intent `event_seq` resets → **D-2** ordering deadlock | confirmed |
| Evidence expiration | `evidence_expired` / `evidence_stale` | confirmed |
| Replay | `replay_detected` (prior test G1) | confirmed |
| Stale generation | `session_changed_between_observations` | confirmed |
| Concurrent selection | singleton `pending_account_target` + strict event_seq | confirmed (fail-closed) |

---

## 5. Restart behavior (Stage-1 discovery — re-confirmed in source)

- `browser_owner.py`: `_owner_id = uuid4().hex` **per process**; `_generation = 0` at construction.
- **Old-owner evidence must not be treated as current** → enforced by `_sameIdentity` (owner_id/generation) and anchor per owner.
- **New generation must not be revoked during startup** → no startup revocation found.
- **Old-owner evidence fails current-owner checks** → yes.
- **MFX handling of owner change:** the MFX verifier **trusts the evidence's owner_id** and never compares it to a "current owner" — it has no live caller; and its cold-store deadlock (D-1) means it never reaches VERIFIED anyway.

---

## 6. Defects

### D-1 (HIGH) — MFX cold-store bootstrap deadlock  [evidence]
- `verify()` line 492: cold anchor → stable count capped at 1.
- line 496: record declaring 2 → `stable_observation_count_inflated` (reject).
- line 513–521: anchor commit **after** the reject.
- **Result:** cold store never writes an anchor → every live SAT record (always `stable=2`) is rejected forever.
- **Proven live** (isolated `%TEMP%` sandbox, no prod DB, no flag change):
  - `step6_stage2_corrective_live_probe.mjs`: live record → `REJECTED / stable_observation_count_inflated`; replay of same → `replay_detected`; binding match ok (observation); binding wrong-account rejected; broker `establish()` → `REJECTED`.
  - `step6_stage2_cold_warm_probe.mjs`: 3 successive fresh live records (seq ~7145, stable=2, owner `cbe83f01…`, gen 1) → all `REJECTED`; store anchor stayed `null`.
- **Exit codes:** 0 (probe ran; assertions recorded). Sandbox removed.

### D-2 (HIGH) — MFX-restart intent ordering deadlock
- `satProxy.js`: `_p4EventSeqCounter` in-memory (resets to 1); `_p4SourceGeneration()` hard-coded `1`.
- SAT: `pending_account_target` singleton never cleared; `event_seq ≤ stored` → `out_of_order_event` (lines 434–437).
- **Result:** after an MFX restart, the next intent is rejected permanently.

### D-3 (MEDIUM) — binding not wired to production preparation (see §2).

---

## 7. Unsafe windows

- **W-1:** D-1 → permanent reject (no leak/stale acceptance).
- **W-2:** D-2 → permanent reject (no unsafe acceptance).
- **W-3:** stale `pending_account_target` persists; must be cleared before enabling selection (PKG-B).
- **Concurrency:** singleton last-writer; strict ordering; out-of-order rejected.

**No window where observational evidence is treated as authoritative Deriv identity.** Two stable observations are **observation consistency**, not attestation (`ESTABLISHES = observation_match`, `DOES_NOT_ESTABLISH = authoritative_deriv_identity`).

---

## 8. Recommended packages (do NOT implement now)
- **PKG-A** D-1 (bootstrap + inflated-count defence).
- **PKG-B** D-2 (persist seq/generation; clear pending singleton).
- **PKG-C** D-3 (wire binding at real preparation boundary, no authority change).

**Verdict: B — PARTIALLY VERIFIED.** Invariants hold; D-1/D-2 path-blocking; D-3 unwired. REAL disabled; `DERIV-AUTH-ACCOUNT-BINDING-001` OPEN / EXTERNAL.