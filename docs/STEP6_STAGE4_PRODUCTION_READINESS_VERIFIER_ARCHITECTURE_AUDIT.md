# STEP 6 — STAGE 4
## PRODUCTION READINESS VERIFIER — ARCHITECTURE AND DEPENDENCY AUDIT
### STRICTLY READ-ONLY

**Date:** 2026-12-30
**Type:** strictly READ-ONLY architecture and dependency audit. No source, test, configuration,
dependency, credential or accepted report was modified.
**Repos audited:** `C:\Users\Administrator\super-ai-trader`, `C:\Users\Administrator\mambafx`

---

## 0. Decision (mandatory architectural decision)

## **B — PARTIALLY FEASIBLE**

Safe, non-authorizing verifier components can be built (and largely exist): a fail-closed
production readiness guard that refuses mock/untrusted verifiers, an independent HMAC-signed
identity-evidence verifier with durable replay/revocation/stability enforcement, a two-stable
observation comparison, and durable operation recovery. **However, the authoritative external
identity-binding dependency remains UNAVAILABLE.** The project cannot yet establish that the
BrowserOwner DTrader account is cryptographically bound to the MambaFX OAuth identity, because
the evidence is produced from the browser session (owner-controlled) and is not independently
attested by Deriv. Therefore:

- Safe, non-authorizing hardening IS feasible (trust boundary, revocation, envelope, tests).
- **Authoritative production readiness that asserts verified Deriv account identity is NOT
  feasible** until `DERIV-AUTH-ACCOUNT-BINDING-001` (OPEN — EXTERNAL) is resolved.

`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` is retained. This audit does NOT authorize implementing a
verifier that converts observational evidence into apparent identity verification.

**Implementation authorization status: NOT GRANTED by this audit.** This is an audit only.

---

## 1. Baseline branch and HEAD verification

| Repo | Branch | HEAD | Match expected |
| --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | YES |

No repository state was forced or changed. No staging, commit, push, merge or rebase. Temporary
read-only probe copies (`.audit_tmp`) were removed after inspection. Pre-existing work preserved.

---

## 2. Existing verifier inventory

### MambaFX (readiness / production guard)
- `src/preparation/readiness/productionReadinessGuard.mjs` — `resolveProductionReadinessVerifier`,
  `genuine-readiness-verifier-v1` capability (module-private brand/Symbol + WeakSet),
  `isMockReadinessVerifier`, `hasMockEvidence`, `createUnavailableReadinessVerifier`,
  `createTestMockVerifierInjection`, `isGenuineReadinessVerifierCapability`,
  `unwrapGenuineReadinessVerifier`. Outcome: `verifier` / `unavailable` / `mock_refused`.
  Production mode refuses mock and untrusted verifiers; **there is deliberately NO exported
  generic capability issuer**; a genuine verifier must be integrated through a separately
  reviewed module.
- `src/preparation/readiness/readinessVerifier.mjs` — mock readiness verifier (test-only).
- `src/integration/accountIdentityVerifier.mjs` — Node-side independent HMAC-SHA256 account
  identity evidence verifier (`AccountIdentityVerifier`, `IdentityEvidenceStore`), closed
  schema `mfx.deriv.account_identity.evidence.v1`, `deriveIdentityEvidenceVerifier(secret)`,
  durable revocations/replay/stable-anchor (node:sqlite, WAL, synchronous FULL).
- `src/integration/accountSyncOrchestrator.mjs` — read-only orchestration over Stage 3A–3D.

### SAT
- `account_identity_evidence.py` — Python evidence producer (closed schema, HMAC-SHA256,
  `PROVIDER=DERIV`, two-stable-observation fields, provenance, revocation).
- `account_selection_comparison.py` — Stage B observation comparison (identity-unavailable).
- `account_selection.py` — Stage 3C/3D selection + recovery + observability
  (`observation_fresh`, `selection_current_valid`, `interrupted_operation_count`).
- `account_selection_recovery.py` — durable op recovery.
- `readiness.py` — legacy Phase-2 dictionary builder (not the production verifier).
- `verification.py` — live readiness logic (Phase 3 desktop).
- `authorization.AuthorizationPolicy` (DISARMED default), `execution.EXECUTION_ENABLED = False`.

---

## 3. Evidence provenance and trust analysis

Distinction preserved (never treated as equivalent):
1. **MambaFX OAuth account enumeration** — origin of "which accounts exist", not browser identity.
2. **MambaFX account-selection intent** — HMAC-signed request of DESIRED target (Stage 3A).
3. **BrowserOwner DTrader account observations** — read-only DOM/API observation of the CURRENT
   account; owner-controlled, session-bound, two-stable-observation compared.
4. **Account-selection results** — `SELECTED_UNVERIFIED` = navigation + observation match only.
5. **Independent Deriv account identity attestation** — UNAVAILABLE.

Provenance ledger:
| Field | Source | Trust level |
| --- | --- | --- |
| Account ID (`login_id`) | DTrader DOM/API in the authenticated browser session | Observational (owner-controlled) |
| Account type DEMO/REAL (`is_virtual`/mode) | DTrader DOM/API | Observational; DEMO/REAL label not identity proof |
| Currency | DTrader DOM/API | Observational |
| BrowserOwner `owner_id` + `session_generation` | BrowserOwner (server-owned, OS mutex) | Server-trusted ownership |
| Session identity / freshness | `observed_at_ms`/`expires_at_ms`, skew, freshness window | Local clock, bounded |
| Two stable observations | Stage 3B / identity verifier stability anchor | Observational stability, not attestation |
| HMAC signing/verification | Shared secret `DERIV_IDENTITY_EVIDENCE_SECRET` (SAT signer, Node verifier) | Integrity of the carrier, NOT identity attestation |
| Evidence secret availability | env (min length 32) | Fail-closed if missing/short |
| Replay prevention / revocation | durable SQLite (`identity_replay`, `identity_revocations`) | Server-trusted |
| Cross-session / cross-account substitution | stability anchor + revocations + generation checks | Server-enforced |
| Independently attested by Deriv | — | **UNAVAILABLE** |

**Conclusion:** the evidence is cryptographically *carrier-integrity*-protected and
*stability*-protected, but it is **not independently attested by Deriv**. The HMAC secret is
shared between SAT (producer) and MambaFX (verifier) and does not prove Deriv identity; it only
proves the evidence bytes were not tampered with. Therefore the evidence can support safe
*operational* readiness (owner/session valid, account observed consistently) but cannot support
an authoritative *identity* claim.

---

## 4. Identity-binding assessment

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` — retained everywhere (comparison, selection,
  observability, recovery, evidence verifier UNAVAILABLE paths).
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL` — retained.
- `AccountIdentityVerifier.verify()` fails closed to `UNAVAILABLE` for
  `session_status=UNAVAILABLE`, `revocation.revoked`, `login_id=UNAVAILABLE`,
  `account_mode=UNVERIFIED`, incomplete identity; `REJECTED` for signature/mode/freshness/
  replay/account-switch/session-change faults; `VERIFIED` only after HMAC + freshness +
  non-replay + revocation-clear + two independent stable observations — and even `VERIFIED` is
  **evidence verification, NOT execution authorization** (`execution_authorized:false`,
  `purchase_capability:false`).
- **Exact blocker:** no independent Deriv attestation binds the observed DTrader account to the
  MambaFX OAuth identity. Inventing or simulating such evidence is prohibited. Production
  readiness that asserts identity is blocked on `DERIV-AUTH-ACCOUNT-BINDING-001`.

---

## 5. Capability security assessment

- `resolveProductionReadinessVerifier()` defaults to `production` classification; `mode='test'`
  only via explicit `createTestMockVerifierInjection()` one-shot capability, never an env var.
- Production accepts ONLY: (a) an authentic capability minted inside the module's private
  boundary (module-private `Symbol` brand + private field, not cloneable/spreadable/proxyable),
  or (b) its own module-private `AUTHENTIC_UNAVAILABLE_VERIFIERS` WeakSet placeholder. Fresh
  clones, copies, `mock:false` objects, `genuine:true` fakes and Proxy wrappers are NOT trusted
  (`READINESS_VERIFIER_UNTRUSTED`).
- **No exported generic capability issuer** — arbitrary modules/frontend/strategies cannot
  certify a verifier; a genuine verifier requires a separately reviewed module integration.
- Mock verifier / mock evidence are refused in production (`mock_refused`, `hasMockEvidence`).
- Replay/cross-account/cross-session/cross-generation/cross-preparation substitution is
  prevented by durable replay + revocations + stability anchor + generation checks; evidence
  expiry and revocation are enforced server-side.
- Residual: the capability is an in-process trust boundary; its production trust ultimately
  depends on the integrity of the server-side process and the reviewed integration of a genuine
  verifier. No frontend/strategy path can mint a capability.

---

## 6. Preparation / execution binding assessment

- Readiness must bind to: preparation ID, instruction identity, canonical preparation
  fingerprint, contract family, exact account ID, account type, currency, BrowserOwner
  `owner_id` + `session_generation`, observation sequence, evidence issue/expiry, execution
  attempt identity.
- Existing binding surfaces: evidence record carries login_id/account_mode/is_virtual/currency/
  owner_id/session_generation/observation_seq/observed_at_ms/expires_at_ms/provenance and is
  HMAC-bound; `AccountIdentityVerifier` guidance includes `preparation_id`, `instruction_id`,
  `preparation_fingerprint` and rejects a mismatched fingerprint
  (`preparation_fingerprint_mismatch`). Stage 3B comparison binds to the latest accepted Stage 3A
  target identity.
- Revocation on change: any account/session/generation switch, expiry, or revocation invalidates
  prior readiness (durable revocations + anchor reset + freshness). Execution cannot occur
  without valid readiness and authorization (`ExecutionSafety`, `authorization` DISARMED,
  `execution.EXECUTION_ENABLED=False`).
- No preparation/fingerprint/execution contract weakened.

---

## 7. Account-selection integration

- `SELECTED_UNVERIFIED` remains observation-only (two stable observations agreeing with the
  latest accepted target), not identity verification.
- Two stable observations prove comparison stability, not Deriv identity.
- Account selection does not prove OAuth-to-browser binding; a DEMO/REAL label is not identity
  evidence.
- Switching accounts invalidates prior readiness (Stage 3D generation/revocation + freshness).
- An uncertain selection (TIMEOUT/FAILED/UNSTABLE/ambiguity/interrupt) never produces readiness;
  a recovered interrupted operation never silently grants readiness (`reconcile_current` reports
  observation match only; recovery marks INTERRUPTED and never promotes to success).
- No claim of account synchronization or verified identity without authoritative evidence.

---

## 8. Revocation and lifecycle design

Readiness must fail closed and revoke promptly on: browser disconnect; BrowserOwner restart /
generation change; manual account switch; MambaFX OAuth target change; account ID / account type
/ currency mismatch; observation becoming stale; evidence expiry; session revocation; HMAC/key
failure (missing/short secret → `verification_key_unavailable` UNAVAILABLE); SAT restart
(in-memory readiness not restored; recovery reconciles via fresh observations only); preparation
replacement; instruction fingerprint mismatch; uncertain account-selection result. All are
enforced by the existing fail-closed checks; durable revocations and freshness windows ensure no
stale success survives a restart.

---

## 9. Dependency inventory

- Python: stdlib `hmac`, `hashlib`, `sqlite3`, `secrets`, `threading`, `json`, `time`, `uuid`.
- Node: Node built-ins only — `node:crypto` (HMAC-SHA256, timingSafeEqual), `node:sqlite`
  (DatabaseSync), `node:fs`, `node:path`.
- Existing browser ownership: `DerivBrowser` + `BrowserOwner` (OS named mutex) — Playwright
  already present.
- Existing OAuth/Worker integration unchanged; no new OAuth scope, no Worker deploy, no second
  Deriv connection.
- **No additional dependency is required or justified** for the safe, non-authorizing
  components. Nothing installed during this audit.

---

## 10. Security test architecture (future plan)

Required coverage: valid trusted evidence; missing evidence; unavailable authoritative identity;
mock verifier in production (refused); forged evidence; invalid HMAC; missing/short signing key;
replay; stale evidence; expired evidence; cross-account substitution; cross-session
substitution; BrowserOwner generation change; account switch; currency mismatch; DEMO/REAL
mismatch; preparation fingerprint mismatch; capability serialization/forgery; capability reuse;
revocation; SAT restart; browser disconnect; uncertain account selection; Stage 3A–D regression;
execution blocked when readiness is unavailable. Deterministic fixtures + controlled clocks.
Relevant existing suites: MambaFX `tests/integration/phase49MockVerifierSafety.test.mjs`, SAT
`tests/test_step6_stage3_identity_evidence*.py`, Stage 3A–3D suites.

No genuine DEMO purchase or REAL purchase permitted during this audit (none performed).

---

## 11. Unresolved blockers

1. **`DERIV-AUTH-ACCOUNT-BINDING-001` OPEN — EXTERNAL** — the decisive blocker for authoritative
   identity-attesting production readiness. Without independent Deriv attestation, evidence is
   only carrier-integrity + observation-stability, not identity.
2. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` — retained by design.
3. Structural: HMAC secret is shared SAT↔MambaFX; it authenticates the carrier, not Deriv
   identity.
4. No live browser interaction / real account switching was performed (correct: not authorized).

---

## 12. A/B/C architectural decision

**B — PARTIALLY FEASIBLE.**
- Feasible now (safe, non-authorizing): the production readiness guard trust boundary
  (refuse mock/untrusted, no generic issuer), independent evidence *carrier* verification with
  durable replay/revocation/stability, two-stable-observation comparison, durable recovery,
  revocation/lifecycle, and the full security test matrix.
- Not feasible now: a production readiness verifier that asserts *authoritative Deriv account
  identity* or verified OAuth-to-browser binding. That is blocked by
  `DERIV-AUTH-ACCOUNT-BINDING-001` (OPEN — EXTERNAL) and would require independent Deriv
  attestation that the current architecture deliberately does not fabricate.

---

## 13. Safe implementation recommendations (non-authorizing only)

If later authorized (separate implementation authorization required, NOT granted here):
1. Keep `resolveProductionReadinessVerifier()` fail-closed; never export a generic capability
   issuer; integrate any genuine verifier only through a separately reviewed module.
2. Treat `VERIFIED` evidence as observation/carrier verification only, never as identity or
   execution authority; keep `derivation -> execution_authorized:false`.
3. Maintain durable replay/revocation/stability anchor; add fingerprint/preparation-ID binding
   checks at the readiness boundary.
4. Add the security test matrix above; ensure production refuses mock/test verifiers.
5. **Do not** implement any path that upgrades observational evidence into an identity claim
   until `DERIV-AUTH-ACCOUNT-BINDING-001` is resolved with authoritative external evidence.

---

## 14. Explicit authorization status

- **Stage 4 implementation authorization: NOT GRANTED by this audit.**
- **Architectural decision: B — PARTIALLY FEASIBLE.**
- **Stage 5: OUT OF SCOPE — must NOT begin.**

Preserved final status:
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- SAT DISARMED; REAL disabled; no genuine DEMO purchases authorized
- No authoritative account synchronization or identity claim
- `src/market_data/**` unchanged

---

## 15. Preservation and SHA-256 / byte-size verification of both copies

- No source, test, config, dependency, credential or accepted report modified by this audit.
- `src/market_data/**` unchanged in both repos.
- No destructive Git commands; no staging/commit/push/merge/rebase; `.audit_tmp` removed.
- Both copies of this audit report verified byte-identical by `Get-FileHash -Algorithm SHA256` and
  file length; the SHA-256 and byte size of both copies are recorded in the final STOP summary
  (consistent with prior reports to avoid a hash-in-own-body circularity).
