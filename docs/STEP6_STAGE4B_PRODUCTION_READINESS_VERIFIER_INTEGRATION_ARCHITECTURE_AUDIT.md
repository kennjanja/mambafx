# STEP 6 — STAGE 4B
## PRODUCTION READINESS VERIFIER INTEGRATION — ARCHITECTURE AND FEASIBILITY AUDIT

### STRICTLY READ-ONLY · NO IMPLEMENTATION

**Date:** 2026-12-31
**Type:** strictly read-only architecture and feasibility audit. No source, test,
configuration, schema, dependency, credential, browser profile or database was
modified. No Stage 4B implementation was performed. Stage 5 was not started.
No readiness, DEMO or REAL execution was activated. No live browser switching or
trading was performed.

**Repositories audited (authoritative paths):**
- SAT: `C:\Users\Administrator\super-ai-trader`
- MambaFX: `C:\Users\Administrator\mambafx`

**Method:** every behavioural claim below was re-derived by reading the cited
source and by executing the cited test suites in this session. No statement is
accepted merely because an earlier report accepted it.

---

## 0. Architecture verdict

## **B — PARTIALLY FEASIBLE**

Safe production-readiness *infrastructure* is complete, accepted and fail-closed
(Stage 4A including corrective F-1). The decisive requirement — **authoritative
Deriv account identity binding** — remains **externally blocked**
(`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`).

No genuinely safe, non-duplicative Stage 4B implementation remains.
**Recommendation: close Stage 4B as externally blocked**, rather than introduce
code that could create a false impression of verified identity.

---

## 1. Baseline verification

| Repo | Branch | HEAD (measured) | Expected | Match | Staged |
| --- | --- | --- | --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | YES | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | `50a700b014e96a36346b319676c1262824340c06` | YES | 0 |

Measured with `git branch --show-current`, `git rev-parse HEAD`,
`git status --porcelain`. No force, reset, clean, checkout, restore or stash was
used; every pre-existing tracked modification and untracked file was preserved.
Both repositories remain dirty with the accepted Stage 6 work product; this audit
added only the two copies of this report.

---

## 2. Accepted architecture review (verified against source)

| Stage | Artifact | Verified behaviour |
| --- | --- | --- |
| 2 BrowserOwner | `super_ai_trader/browser_owner.py` | Single server-owned browser; OS named mutex (`CrossProcessOwnership`); server-owned `_owner_id` (uuid4) and monotonic `_generation`; monotonic `_seq`; read-only observation API; `_degrade()` → `DEGRADED` + `_revoke_identity_evidence()` (`:432-438`); `start()` revokes on generation reset (`:362`) |
| 3A intent | `super_ai_trader/account_selection_intent.py` | HMAC-signed *request* of a desired target; durable pending target stored atomically; nonce/replay guard; never navigates |
| 3B comparison | `super_ai_trader/account_selection_comparison.py` | Two-stable-observation comparison; stateless/derived; explicitly **not** identity verification |
| 3C selection | `super_ai_trader/account_selection.py`, `browser.py`, `account_selector_compat.py`, `server.py` | Bounded navigation; `SUCCESS_STATE = SELECTED_UNVERIFIED` (`:104`); `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"` (`:57`) |
| 3D recovery | `super_ai_trader/account_selection_recovery.py` + `recover_on_startup` / `reconcile_current` (`account_selection.py:401,432`) | Interrupted operations are marked `INTERRUPTED` and **never** promoted; reconciliation uses fresh observations only |
| 4 architecture | `docs/STEP6_STAGE4_PRODUCTION_READINESS_VERIFIER_ARCHITECTURE_AUDIT.md` | Decision **B — PARTIALLY FEASIBLE** |
| 4A infra | `mambafx/src/preparation/readiness/productionReadinessGuard.mjs`, `mambafx/src/integration/accountIdentityVerifier.mjs` | Branded capability, no exported issuer, mock refusal, HMAC evidence verifier, durable replay/revocation/anchor, preparation binding |
| 4A F-1 | `accountIdentityVerifier.mjs:313-335` | Strict primitive-type validation in `checkPreparationBinding`; malformed supplied values fail closed as `preparation_binding_malformed:<field>` |

### Integration points verified by source inspection

- **SAT identity-evidence route:** `server.py:80`
  `_IDENTITY_EVIDENCE_ROUTE = "/v1/browser/identity-evidence"`; included in
  `_READ_ONLY_BROWSER_ROUTES` (`server.py:118`); GET only, all other methods 405
  (`server.py:536-537`); loopback-only, bearer-auth, no query string
  (`server.py:471-481`); payload `_identity_evidence_payload()` (`server.py:121`)
  fails closed.
- **SAT evidence producer:** `account_identity_evidence.py`
  `IdentityEvidenceIssuer.issue(observation)` (`:601`) — closed schema, canonical
  JSON (`:152`), HMAC-SHA256 (`:157`, `:165`), TTL/skew/staleness (`:654-656`),
  durable revocation (`:658-664`, `:704-714`), replay/anchor (`:673-715`),
  two-stable policy; on any missing/contradictory field returns a signed
  `UNAVAILABLE` record (`_unavailable`, `:565`). Evidence is always built from a
  **BrowserOwner observation**, never from a Deriv attestation.
- **SAT BrowserOwner identity observation:** `browser_owner.py:516`
  `observe_account_identity()` → `_masked_evidence()` (`:441`) →
  `browser.read_live_account_evidence()` (`browser.py:1143`) →
  `execution._live_account_mode_evidence(page)` (`execution.py:197`) →
  `_LIVE_ACCOUNT_API_JS` (`execution.py:168-194`: page-context
  `localStorage('active_loginid')` plus same-origin
  `fetch('https://api-core.deriv.com/cfd/v1/options/accounts')` with browser
  cookies) → `account_evidence.account_mode_evidence()` (`account_evidence.py:119`).
  `session_status=ACTIVE` only when connected, `RUNNING`, `account_mode_verified`,
  `login_id_matches`, mode and currency present (`browser_owner.py:550-597`).
- **MambaFX independent verifier:** `accountIdentityVerifier.mjs`
  `AccountIdentityVerifier.verify()` (`:401`): closed schema → server-side secret
  (`:409`, min 32) → HMAC recomputation, timing-safe (`:414-417`) → UNAVAILABLE
  evidence (`:420-428`) → mode/is_virtual agreement (`:430`) → freshness, skew,
  expiry (`:435-439`) → durable revocation (`:442-447`) → replay (`:450-452`) →
  stability/anchor and switch detection (`:455-498`) → **preparation binding**
  (`:504`, after all evidence checks, before durable writes) →
  `recordReplay`/`saveAnchor` (`:514-524`) → `VERIFIED` (`:538`). Every result
  built by `_result` (`:397`) carries `execution_authorized: false` and
  `purchase_capability: false`.
- **MambaFX readiness guard:** `productionReadinessGuard.mjs`
  `resolveProductionReadinessVerifier()` (`:191`) — production default; mock
  verifiers refused (`:218-225`); test injection only via an explicit
  `{ test_only: true, mode: 'test' }` capability (`:198-201`); production accepts
  only the module-private branded `GenuineReadinessVerifierCapability` (`:54-87`)
  or its private `AUTHENTIC_UNAVAILABLE_VERIFIERS` WeakSet placeholder
  (`:147-151`); **no exported generic capability issuer** exists (`:163-166`).
- **MambaFX preparation manager:** `preparationManager.mjs:64,142` resolves the
  verifier through the guard in production mode; `:762` rejects mock evidence as
  defence in depth; `preparationLifecycle.mjs:61-64` uses `resolveProductionReadinessVerifier`
  when `mode === 'production'` and `server.js:740-745` passes `mode: 'production'`.
- **SAT execution boundary:** `execution.py:51` `EXECUTION_ENABLED = False`;
  worker attempt authorization required (`execution.py:967-975`).
- **SAT selection invariants:** `account_selection.py:57-60`
  `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`, `TARGET_IS_VERIFIED_IDENTITY = False`,
  `EXECUTION_AUTHORIZED = False`, `PURCHASE_CAPABILITY = False`.

---

## 3. Stage 4B feasibility classification (A–J)

| # | Component | Classification | Supporting evidence |
| --- | --- | --- | --- |
| A | Evidence-carrier integrity (closed schema, canonical JSON, HMAC, freshness, replay, revocation) | **COMPLETE AND VERIFIED** | `account_identity_evidence.py:152-247` (canonical JSON, sign/verify, closed schema), `:301-527` (durable store: session/account/evidence revocation, replay, anchor, `_same_identity`); Node mirror `accountIdentityVerifier.mjs:106-266,401-452`; tests `step6Stage3AccountIdentity.test.mjs` (42 cases), `tests/test_step6_stage3_identity_evidence.py` + `identity_http.py` (46 passed here). Carrier integrity proves the record's provenance **from SAT**, not Deriv identity. |
| B | BrowserOwner session and generation binding | **COMPLETE AND VERIFIED** | Evidence embeds `owner_id`, `session_generation`, `observation_seq` (`account_identity_evidence.py:721-738`); verifier anchors on `(owner_id, session_generation)` and revokes on generation change (`accountIdentityVerifier.mjs:455-474`); issuer revokes the prior session on change (`account_identity_evidence.py:679-715`); `browser_owner.py:362,432-438` revokes on reset/degrade. |
| C | Exact account ID, account type and currency comparison | **COMPLETE AND VERIFIED** | `account_evidence.account_mode_evidence()` (`:119-196`): `DOM=DEMO ∧ API=DEMO ∧ same login → DEMO`, REAL always wins, anything missing/ambiguous → UNVERIFIED/CONTRADICTORY; `_sameIdentity` compares id/mode/is_virtual/currency (`account_identity_evidence.py:511`); Stage 3B two-stable comparison; `checkPreparationBinding` compares `target_account_id`/`target_account_type`/`target_currency` exactly, with F-1 strict primitive types (`accountIdentityVerifier.mjs:313-365`). Equality is **observation agreement**, not independent attestation. |
| D | OAuth account enumeration and account-selection intent | **COMPLETE AND VERIFIED** | Worker `mambafx/src/index.js:172-204` `meAccounts()` enumerates via `api.derivws.com/trading/v1/options/accounts` using the OAuth bearer token; the response carries `account_id/loginid/account_type/is_virtual/currency/balance` and **no selected-account field**, and `sess:<sid>` (`:152-154`, `:78-90`) stores only `access_token`, `created`, `trade_authorized`. Stage 3A intent (`account_selection_intent.py`) records a HMAC-signed *request*, atomic, replay/nonce-guarded. Intent is a request, not identity. |
| E | BrowserOwner account observation | **COMPLETE AND VERIFIED** | `browser_owner.py:479-514` masked session/display observations; `:516-597` unmasked `observe_account_identity`; HTTP routes read-only (`server.py:65-73,118`). All derived from the browser's own DOM and same-origin cookie API. |
| F | Independent Deriv account identity attestation | **BLOCKED BY EXTERNAL DEPENDENCY** | No Deriv-side mechanism establishes that the account active in the BrowserOwner DTrader session is the account authenticated through MambaFX's OAuth capability. See §5. |
| G | Production readiness capability issuance | **PARTIALLY IMPLEMENTABLE** (infrastructure complete; issuance blocked) | Guard has no exported issuer and only a module-private branded capability (`productionReadinessGuard.mjs:54-87,163-182`); production refuses mocks/untrusted (`:218-246`). No genuine verifier can be minted because F is unavailable; any verifier built today could only wrap browser observation. Issuance blocked **by design**. |
| H | Preparation and execution identity binding | **PARTIALLY IMPLEMENTABLE** — carrier binding **COMPLETE AND VERIFIED**; authoritative identity binding **BLOCKED** | `configurationFingerprint.mjs` + `checkPreparationBinding` (preparation id/fingerprint/contract family/execution attempt; owner/generation; exact id/type/currency) with F-1 strict types; ordering before durable writes verified. The identity bound to is browser-derived, so the authority half is blocked with F. |
| I | Capability revocation and expiry | **COMPLETE AND VERIFIED** | Durable revocations and anchors both sides; `expires_at_ms`/TTL, skew, `evidence_expired`, `evidence_stale`, `replay_detected`, `session_changed_between_observations`, `account_switched_between_observations`; `browser_owner._degrade()` revokes on disconnect; `revokeSession/revokeAccount/revokeEvidence` on the verifier (`accountIdentityVerifier.mjs:555-557`). |
| J | Restart, account-switch and browser-disconnect recovery | **COMPLETE AND VERIFIED** | Stage 3D `account_selection_recovery.py` with `recover_on_startup`/`reconcile_current` (`account_selection.py:401-432`); interrupted never promoted; `browser_owner._degrade()`; observability `observation_fresh`/`selection_current_valid`/`interrupted_operation_count` (`account_selection.py:567-650`); Stage 4 `account_sync_orchestrator.py` read-only status. |

**Reading:** A, B, C, D, E, I, J are complete and verified — no remaining 4B work.
G and the authority half of H are blocked, not implementable, because F is
missing. Nothing is classified NOT FEASIBLE: the architecture is deliberately
able to fail closed, so the gap is external authority, not structure.

---

## 4. Evidence and trust-boundary analysis

### Current evidence flow (verified in source)

```
DTrader page (BrowserOwner-owned Chromium)
  ├─ localStorage('active_loginid')                  ← UI selection
  └─ same-origin fetch api-core.deriv.com/cfd/v1/options/accounts
        (browser cookie credential)
        │
        ▼ execution._live_account_mode_evidence → account_evidence.account_mode_evidence
BrowserOwner.observe_account_identity()   (unmasked; ACTIVE only if verified)
        │
        ▼ SAT IdentityEvidenceIssuer.issue()   (HMAC-SHA256, closed schema, TTL,
        │                                        revocation, replay, two-stable anchor)
GET /v1/browser/identity-evidence  (loopback, bearer, GET-only)
        │
        ▼ MambaFX AccountIdentityBroker.establish()
AccountIdentityVerifier.verify()  →  VERIFIED / UNAVAILABLE / REJECTED
                                     (always execution_authorized:false,
                                      purchase_capability:false)
```

### Boundaries actually enforced

1. **Carrier** — HMAC-SHA256 over canonical JSON; only SAT holds the signer
   secret (`DERIV_IDENTITY_EVIDENCE_SECRET`, min 32). The secret is **absent
   from both `.env` files** (SAT keys: `SUPER_AI_TRADER_TOKEN`,
   `SUPER_AI_TRADER_HOST`, `SUPER_AI_TRADER_PORT`, `DERIV_URL`, `DERIV_BROWSER`,
   `MAMBAFX_API_TOKEN`, `MAMBAFX_INSTRUCTION_INGEST_ENABLED`; MambaFX keys:
   `SUPER_AI_TRADER_BASE_URL`, `MAMBAFX_API_TOKEN`,
   `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED`, `MAMBAFX_PROXY_HOST`,
   `MAMBAFX_PROXY_PORT`, `SUPER_AI_TRADER_TIMEOUT_MS`,
   `SUPER_AI_TRADER_ALLOWED_HOSTS`), so the channel fails closed today
   (`verification_key_unavailable` / signed `"0"*64` UNAVAILABLE record).
   The carrier proves "SAT observed X in the BrowserOwner session at T", nothing
   about Deriv identity.
2. **Freshness** — TTL, skew, staleness, `observation_seq` monotonicity,
   `stable_observation_count >= 2` with elapsed interval.
3. **Substitution (observation level)** — `_sameIdentity` anchor comparison,
   durable session/account/evidence revocations, generation checks,
   `account_switched_between_observations`, `session_changed_between_observations`,
   `stable_observation_count_inflated`.
4. **Preparation** — `checkPreparationBinding` with F-1 strict primitive types,
   evaluated after evidence checks and before durable anchor/replay writes
   (`accountIdentityVerifier.mjs:504-524`).
5. **Readiness** — `resolveProductionReadinessVerifier()` is the single
   production boundary; no exported generic issuer; mocks refused; serialized,
   copied, proxied and forged capabilities untrusted.

### What the boundary does NOT prove

- It does **not** prove that the account observed in the DTrader page is the
  account authenticated through MambaFX's existing OAuth capability. The page's
  credential class (browser cookie, host `api-core.deriv.com`) differs from the
  Worker's credential class (OAuth bearer token, host `api.derivws.com`), and the
  two are different hosts, different sessions, different lifecycles.
- It does **not** establish DEMO/REAL or currency by Deriv attestation; mode is
  DOM+API-classified from the browser's own page, currency comes from the same
  API record.
- Agreement between two observations (two-stable `MATCHED`, or verifier
  `VERIFIED`) is **stability of observation**, not independent identity
  attestation. A consistently substituted or wrongly-switched session can also
  produce stable agreement.

So the boundary provides **authority-of-record and carrier integrity**, not
**authority-of-identity**. That is the correct fail-closed posture while
`DERIV-AUTH-ACCOUNT-BINDING-001` is open.

---

## 5. External identity-binding investigation (`DERIV-AUTH-ACCOUNT-BINDING-001`)

| Requirement | Status | Evidence |
| --- | --- | --- |
| 1. OAuth-authenticated account == account active in BrowserOwner DTrader session | **NOT ESTABLISHED** | Worker `meAccounts()` (`mambafx/src/index.js:172-204`) enumerates accounts from `api.derivws.com` with the OAuth bearer token (`derivHeaders`, `:91-93`); the response returns a list with no selected-account field; `sess:<sid>` stores only `access_token`, `created`, `trade_authorized` (`:152-154`). BrowserOwner reads `localStorage('active_loginid')` and calls `api-core.deriv.com/cfd/v1/options/accounts` with a browser cookie (`execution.py:168-194`). Different host, different credential class, no shared session, no challenge/response, no mutual authentication. |
| 2. Exact account ID authenticated and independently verified | **NOT ESTABLISHED** | The account id is read from the browser page and asserted by SAT over the HMAC carrier. The OAuth side enumerates accounts but does not attest which one is active in the DTrader page. |
| 3. DEMO vs REAL independently established | **NOT ESTABLISHED** | `account_evidence.account_mode_evidence()` (`:119-196`) classifies from the page's DOM text and the same-origin cookie API record: consistent with the browser session, not Deriv-attested to the OAuth identity. |
| 4. Currency independently established | **NOT ESTABLISHED** | Currency comes from the same browser-session API record (`api_account_currency`). |
| 5. Evidence bound to exact BrowserOwner session and generation | **ESTABLISHED** | `owner_id` + `session_generation` embedded and anchored (`account_identity_evidence.py:666-757`; `accountIdentityVerifier.mjs:455-474`). |
| 6. Account change / session substitution invalidates prior evidence | **ESTABLISHED** | Durable revocations and anchor reset on account/mode/currency/session change (`account_identity_evidence.py:679-715`; `accountIdentityVerifier.mjs:455-474`), `_degrade()` revoke, TTL expiry, replay detection. |

### Distinctions that must not be conflated

- **OAuth account enumeration** — which accounts the OAuth session knows about
  (Worker `meAccounts`, host `api.derivws.com`). No selection concept.
- **User-selected account** — MambaFX intent (Stage 3A `ACCOUNT_SELECTION_INTENT`),
  a *request*.
- **DTrader displayed account** — what the browser UI shows (owner-controlled DOM).
- **BrowserOwner observation** — read-only capture of that display; two-stable
  agreement is stability.
- **Deriv-authenticated identity evidence** — **UNAVAILABLE**.

### Mechanisms considered, and why none resolves requirements 1–4

- **Worker OAuth enumeration** — enumeration only; no selection; not reachable
  from SAT; separate credential and session.
- **BrowserOwner observation** — UI-derived; proves what the page displays, not
  that the page session is bound to the OAuth identity.
- **Same-origin Deriv API record** — authoritative for *its own* browser session,
  which is not bound to the OAuth credential.
- **OAuth OIDC claims (`id_token`/`sub`/`email`)** — not provided by the existing
  Deriv OAuth capability; published scopes are `trade`, `account_manage`,
  `application_read`, `payment`; no read-only identity scope, no selected-account
  claim.
- **Server-scoped trading channel / OTP** — the Worker's `wsOtp` route is retired
  (`src/index.js:206-216`, returns 410 `legacy_execution_retired`); repurposing a
  trading channel would not prove browser selection and would add a second Deriv
  connection. Prohibited.
- **HMAC** — proves carrier integrity and provenance between trusted components
  (SAT ↔ MambaFX). It is **not** proof of Deriv identity and must never be
  represented as such.
- **Two-observation agreement** — stability, not independent attestation.

### Exact missing external capability

An independent, Deriv-side mechanism that cryptographically binds the account
active in the existing BrowserOwner DTrader session to the account authenticated
through MambaFX's single existing OAuth capability — a Deriv-verifiable statement
of the active account (id, mode, currency) attributable to the OAuth identity,
obtainable without a second OAuth integration and without a second Deriv
connection. No such statement is available today.

### Evidence required to reopen the dependency (all of)

1. A Deriv-authenticated identity assertion tying the active session account to
   the OAuth credential (or an equivalent verifiable binding).
2. Verifiable exact account id, DEMO/REAL classification and currency.
3. Cryptographic authenticity and integrity verifiable by SAT and MambaFX.
4. Replay/substitution protection, and binding to BrowserOwner session and
   generation.
5. Proof that account change or disconnect invalidates prior assertions.
6. Demonstration that it is obtainable through the existing single OAuth /
   single Deriv connection path.

Until then: `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

---

## 6. Production readiness capability analysis

| Property | Current state (verified) | Assessment |
| --- | --- | --- |
| Private capability branding | Module-private class `GenuineReadinessVerifierCapability` with private fields `#verifier`/`#authority`, Symbol authority, brand check in `_validity()` (`productionReadinessGuard.mjs:52-87`); `AUTHENTIC_UNAVAILABLE_VERIFIERS` WeakSet for the placeholder (`:53,143-151`) | Correct; not cloneable, spreadable or proxyable |
| Issuance authority | **No exported issuer**; the module states a future trusted verifier must come through a separately reviewed integration (`:163-166`) | Correct; issuance intentionally impossible |
| Verification authority | `resolveProductionReadinessVerifier()` is the single boundary; production rejects mocks, plain objects, clones, proxies (`:191-249`) | Correct |
| Serialization / forgery resistance | Capability is a frozen class instance; serialized/copied/proxied forms are untrusted → `UNAVAILABLE` `readiness_verifier_not_trusted`; tested (`phase49MockVerifierSafety.test.mjs`, `step6Stage4AReadinessHardening.test.mjs`) | Correct |
| Preparation fingerprint binding | `configurationFingerprint.mjs` + `checkPreparationBinding` prep-scope (`preparation_id`, `preparation_fingerprint`, `contract_family`, `execution_attempt_id`) + F-1 strict types | Correct |
| Account + BrowserOwner generation binding | `target_account_id`/`target_account_type`/`target_currency`, `owner_id`, `session_generation`, all exact and strictly typed | Correct |
| Evidence expiry | TTL/skew/stale checks (`evidence_expired`, `evidence_stale`, `clock_skew_observed_future`) | Correct |
| Replay protection | Durable `seenReplay`/`recordReplay`; anchor advanced only after all checks including binding pass (`:504-524`) | Correct |
| Revocation | Durable session/account/evidence revocation both sides; `_degrade()` revoke on disconnect | Correct |
| Restart recovery | Stage 3D startup recovery + reconcile from fresh observations only; interrupted never promoted | Correct |
| Production rejection of mocks / test verifiers | `isMockReadinessVerifier` + `hasMockEvidence` + production-mode guard; `preparationManager.mjs:762` defence in depth | Correct |

**Could a capability be issued or accepted without authoritative Deriv identity?**
No path exists today. In production there is no genuine verifier to resolve:
the only minting path is the module-private branded class, no exported function
constructs it, and `server.js:740-745` initializes the preparation subsystem with
`mode: 'production'` and no `readinessVerifier`, so the guard returns the
unavailable placeholder. `VERIFIED` is carrier/stability verification only and
always carries `execution_authorized: false` and `purchase_capability: false`;
the identity endpoint (`server.js:479-520`) reports
`deriv_account_identity: 'EVIDENCE_VERIFIED'` only for a passed carrier check and
always `readiness_capability: false`, `execution_authorized: false`. Readiness in
production remains `UNAVAILABLE`. The trust boundary was not weakened.

---

## 7. Scenario matrix (all fail closed when authoritative identity cannot be established)

| # | Scenario | Handled by | Outcome under current architecture |
| --- | --- | --- | --- |
| 1 | DEMO account A → DEMO account B | 3A intent → 3C navigation → 3B two-stable comparison; evidence store anchor/revocation; verifier anchor | Navigation + observation match only; `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`; verifier may reach `VERIFIED` as carrier/stability but never authoritative identity; readiness UNAVAILABLE |
| 2 | REAL account A → REAL account B | Same; REAL never verified as DEMO (`account_mode_verified` true only for DEMO) and REAL execution refused | Fail closed; REAL disabled |
| 3 | DEMO → REAL | Exact type match in 3B comparison and `checkPreparationBinding`; REAL evidence decisive | `preparation_target_account_type_mismatch`; fail closed |
| 4 | REAL → DEMO | Same exact-type rule; new intent supersedes prior target | Prior REAL target invalidated; fail closed on mismatch |
| 5 | Manual DTrader account switch | `_sameIdentity` anchor mismatch → durable revoke + `account_switched_between_observations`; issuer anchor reset | Rejected; readiness not established |
| 6 | MambaFX OAuth account change | New selection intent supersedes the pending target; comparison requires re-match; no OAuth→browser binding exists | New intent accepted as a *request* only; prior observations no longer current; identity still UNAVAILABLE |
| 7 | Rapid consecutive account changes | Atomic latest target in the intent store; older targets `SUPERSEDED`; single-flight selection; cooldown; monotonic `observation_seq` | Newest accepted target authoritative; older superseded; unstable identity fails closed |
| 8 | BrowserOwner restart | `_generation` increments; evidence `session_generation` mismatch → anchor revoke; startup recovery | Prior evidence invalidated; fresh observations required; fail closed |
| 9 | Browser disconnect | `_degrade(browser_disconnected)` → `DEGRADED` + identity-evidence revocation; observation `session_status=UNAVAILABLE` | Readiness UNAVAILABLE; fail closed |
| 10 | Currency change | `_sameIdentity` compares currency → `account_identity_changed`; `target_currency` binding | Mismatch rejected; fail closed |
| 11 | Stale or replayed evidence | TTL/skew/stale, `evidence_expired`, `replay_detected`, `observation_not_independent` | Rejected; fail closed |
| 12 | Forged or substituted evidence | HMAC recomputation (`signature_invalid`), closed schema, anchor identity mismatch, loopback + bearer trusted-only channel | Rejected; fail closed |
| 13 | Preparation fingerprint mismatch | `checkPreparationBinding` prep-scope comparison (`preparation_fingerprint_mismatch:*`), F-1 strict types, evaluated before durable writes | Rejected without advancing anchor/replay; fail closed |
| 14 | Readiness capability expiry | Evidence TTL; no capability can be issued in production, so none can be current past expiry | UNAVAILABLE; fail closed |
| 15 | Account switch after readiness verification | Durable revocations + anchor mismatch; evidence no longer current | Readiness not current; re-verification required; fail closed |
| 16 | SAT restart during account synchronization | Stage 3D `recover_on_startup`: interrupted op marked `INTERRUPTED`; reconcile only from fresh observations | Synchronization not confirmed; identity UNAVAILABLE; fail closed |

No scenario can produce verified identity or execution authorization, because
authoritative identity attestation (F) is unavailable.

---

## 8. Safe implementation opportunities (remaining Stage 4B candidates)

**Assessment: none is required.** Each candidate was evaluated against the
criteria: does it duplicate accepted 4A/3A–D work, and could it create a false
impression of verified identity?

| Candidate | Files / modules | Why considered | Reusable existing work | False identity impression? | Required tests | Security impact | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Wire a "genuine verifier" that maps observation evidence to READY | `productionReadinessGuard.mjs`, new verifier module | Would complete Stage 4B superficially | guard, verifier, broker | **YES — high**; converts browser observation into apparent verified identity | Negative tests could not prove identity regardless | **Weakening the trust boundary** | **Do NOT implement** |
| Add a public capability issuer | `productionReadinessGuard.mjs` | Would let a verifier mint a capability | existing private capability class | YES — weakens forgery resistance | brand/serialization tests | **Critical** | **Do NOT implement** |
| Provision `DERIV_IDENTITY_EVIDENCE_SECRET` | configuration only | Would enable the HMAC channel | — | **YES** — makes the observation channel look authoritative | — | Would mask the binding gap rather than close it | **Must NOT** be done to mask the blocker |
| Extend revocation/observability counters | `account_selection.py`, `account_selection_recovery.py` | Marginal operations visibility | Stage 3D observability, Stage 4 orchestrator status | No | recovery/observability tests | Low | Defer — not needed |
| Additional preparation-fingerprint cross-check | `accountIdentityVerifier.mjs` | Defence in depth | existing `checkPreparationBinding` | No | binding tests | Low | Already implemented; defer |

**Recommendation: close Stage 4B as externally blocked.** There is no safe
remaining implementation. Adding code would either duplicate the accepted
infrastructure or create a false impression of verified identity — explicitly
prohibited by this authorization.

---

## 9. Blockers and dependencies

| ID | Description | Class | Reopen criterion |
| --- | --- | --- | --- |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | Deriv-supported, independently verifiable binding of the OAuth-authenticated account to the exact account active in the BrowserOwner session, without a second Deriv connection | **OPEN — EXTERNAL** | All six items in §5 "Evidence required to reopen" |
| Evidence secret not provisioned | `DERIV_IDENTITY_EVIDENCE_SECRET` absent → signer/verifier fail closed | Intentional | Provisioning alone does **not** resolve the binding and must not be used to mask it |
| No Deriv identity credential in SAT | Only the OAuth token lives in Worker KV (`scope=trade`); no read-only identity scope documented | External | A Deriv-supported identity attestation mechanism |

No internal code blocker exists for A–E and I–J. The remaining Stage 4B scope
depends entirely on `DERIV-AUTH-ACCOUNT-BINDING-001`.

---

## 10. Recommendations

1. **Close Stage 4B as externally blocked** (verdict **B — PARTIALLY FEASIBLE**).
   Do not implement Stage 4B code now.
2. Keep the accepted Stage 4A boundary exactly as it is: no exported capability
   issuer, no genuine verifier, no provisioning of the evidence secret to mask
   the gap.
3. Maintain `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`,
   `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`,
   `execution_authorized = false`, `purchase_capability = false`, SAT DISARMED,
   REAL disabled.
4. Reopen Stage 4B only when a Deriv-side mechanism satisfying all six §5
   requirements is available and independently demonstrated.
5. When reopened, the only change required is a separately reviewed genuine
   verifier integrated through the existing `resolveProductionReadinessVerifier()`
   boundary; the carrier, binding and revocation infrastructure already exists.

---

## 11. Exact source and test references

### SAT (`C:\Users\Administrator\super-ai-trader`)

| File | SHA-256 |
| --- | --- |
| `super_ai_trader/account_identity_evidence.py` | `F7D17768AA7824880A57D0BE80D606C7758E6D5062381E10C14EBD0F579F5158` |
| `super_ai_trader/browser_owner.py` | `6BC6BB55DD5CDD7D80749096FE522271E4851E6873C95FDB53953DC83E3B37AF` |
| `super_ai_trader/account_selection.py` | `076EA262CA96C8127F822AAC295A00448A020C6EFA08AF0F611D696F6E4DE246` |
| `super_ai_trader/account_selection_comparison.py` | `E6DF3255511944652710F747C2B2B9682BD81A4468A362ABEB07AAED29A42318` |
| `super_ai_trader/account_selection_intent.py` | `46665FFA3975467CE233198B7E6A806C0E6FE9979424946675664AC113CBDCB2` |
| `super_ai_trader/account_selection_recovery.py` | `DF7E6D4798333E656F317A3849C38732222C0D67B96A2CF09E6B4B5BF7F1EB29` |
| `super_ai_trader/execution.py` | `FEDB66B5CC76207B9BCC4899522223D817AA077625552D6D9D87574FE1757878` |
| `super_ai_trader/server.py` | `B0EB47AA7E35C11A8B49AB6C767CE679AE3D5D647216488038895C6D78994049` |

- `server.py:65-73` — `_BROWSER_OBSERVATION_ROUTES`; `:80` —
  `_IDENTITY_EVIDENCE_ROUTE`; `:118` — `_READ_ONLY_BROWSER_ROUTES`; `:121` —
  `_identity_evidence_payload`; `:471-481` — identity route handling;
  `:534-547` — 405 for read-only routes.
- `account_identity_evidence.py:59-95` — constants, closed field set; `:152-247`
  — canonical JSON, HMAC, schema validation; `:301-527` — durable store
  (revocations, replay, anchor, `_same_identity`); `:565` — `_unavailable`;
  `:601-760` — `IdentityEvidenceIssuer.issue`; `:679-715` — reset/revocation
  triggers.
- `browser_owner.py:441-451` — `_masked_evidence`; `:479-514` — masked
  observations; `:516-597` — `observe_account_identity`; `:432-438` — `_degrade`;
  `:362` — generation-reset revocation.
- `browser.py:1143-1170` — `read_live_account_evidence`.
- `execution.py:51` — `EXECUTION_ENABLED = False`; `:168-194` —
  `_LIVE_ACCOUNT_API_JS`; `:197-249` — `_live_account_mode_evidence`;
  `:967-975` — worker attempt authorization required.
- `account_evidence.py:119-196` — `account_mode_evidence`; `:199-224` —
  `verified_demo_evidence`.
- `account_selection.py:57-60` — identity/execution constants; `:104` —
  `SUCCESS_STATE`; `:401-432` — `recover_on_startup`, `reconcile_current`;
  `:510-566` — status; `:567-650` — observability.
- `account_selection_intent.py` — Stage 3A pending-target store and intent
  processor.
- `account_selection_comparison.py` — Stage 3B comparison.
- `account_selection_recovery.py` — Stage 3D recovery store.
- `account_sync_orchestrator.py` — Stage 4 read-only sync status.
- Tests: `tests/test_step6_stage2_browser_owner.py`,
  `tests/test_step6_stage2_observation_endpoints.py`,
  `tests/test_step6_stage2_observation_http.py`,
  `tests/test_step6_stage3_identity_evidence.py`,
  `tests/test_step6_stage3_identity_http.py`,
  `tests/test_step6_stage3_crosslang.py`,
  `tests/test_step6_stage3_stage_a_account_selection_intent.py`,
  `tests/test_step6_stage3_stage_a_account_selection_intent_http.py`,
  `tests/test_step6_stage3_stage_a_corrective_1_atomic_concurrency.py`,
  `tests/test_step6_stage3_stage_b_account_selection_comparison.py`,
  `tests/test_step6_stage3_stage_c_account_selection.py`,
  `tests/test_step6_stage3_stage_c_account_selection_http.py`,
  `tests/test_step6_stage3_stage_c_dtrader_selector.py`,
  `tests/test_step6_stage3_stage_d_recovery_hardening.py`,
  `tests/test_step6_stage3_stage_d_recovery_http.py`,
  `tests/test_step6_stage4_account_sync_orchestration.py`.

### MambaFX (`C:\Users\Administrator\mambafx`)

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `src/integration/accountIdentityVerifier.mjs` | 26,477 | `726441D86A436E52DB22BD82187445142684835B1DDB6FBBBC3C586C41EC3343` |
| `src/preparation/readiness/productionReadinessGuard.mjs` | 11,119 | `9381C9D8B9DB57FC6DAE4826FCDA2A2E1CF204C900FB411D5B3589ACEB6DEB82` |
| `tests/integration/step6Stage4AReadinessHardening.test.mjs` | 15,104 | `8E7353C9211F3357F92F5901413B266CDAF5220614BB1CEBDC301A5AB1B9F052` |
| `src/integration/accountIdentityBroker.mjs` | 6,041 | `68FB939C50E81414…` (prefix measured this session) |
| `src/preparation/fingerprint/configurationFingerprint.mjs` | 5,116 | `AE2BE7DBBE7F03B8…` (prefix measured this session) |

- `accountIdentityVerifier.mjs:31-54` — constants, closed field set; `:106-157`
  — `validateEvidenceSchema`; `:160-266` — `IdentityEvidenceStore`; `:307-385` —
  `checkPreparationBinding` (F-1 strict types at `:313-335`); `:387-552` —
  `AccountIdentityVerifier.verify`; `:555-557` — revocation methods.
- `productionReadinessGuard.mjs:44-110` — capability authority/validity;
  `:143-161` — authentic unavailable placeholder, test-only injection;
  `:163-182` — no exported issuer, capability validation/unwrap; `:191-249` —
  `resolveProductionReadinessVerifier`.
- `preparationManager.mjs:64,142` — production-mode resolution; `:762` — mock
  evidence rejection.
- `preparationLifecycle.mjs:49-82` — `initializePreparationSubsystem` resolves
  the verifier through the guard when `mode === 'production'`.
- `server.js:479-520` — `/api/browser/identity` carrier status (always
  `readiness_capability: false`, `execution_authorized: false`); `:740-745` —
  production initialization; `:500-515` — `EVIDENCE_VERIFIED` only for a passed
  carrier check.
- `src/index.js:0-9` — OAuth endpoints and `SCOPE = "trade"`; `:91-93` —
  `derivHeaders`; `:94-110` — `authStart` (PKCE); `:140-154` — token exchange
  and `sess:<sid>`; `:172-204` — `meAccounts` (enumeration, no selection);
  `:206-216` — `wsOtp` retired (410).
- `src/execution/executionSafety.mjs` — startup always DISARMED; REAL rejected.
- Tests: `tests/integration/step6Stage3AccountIdentity.test.mjs`,
  `tests/integration/step6Stage4AReadinessHardening.test.mjs`,
  `tests/integration/phase49MockVerifierSafety.test.mjs`,
  `tests/integration/step6Stage2BrowserOwnerClient.test.mjs`,
  `tests/integration/accountSelectionIntent.test.mjs`,
  `tests/integration/accountSyncOrchestrator.test.mjs`.

### Test results reproduced in this session

| Command | Result |
| --- | --- |
| `node --test tests/integration/step6Stage4AReadinessHardening.test.mjs` | **36 passed, 0 failed** (exit 0) |
| `node --test tests/integration/phase49MockVerifierSafety.test.mjs tests/integration/step6Stage3AccountIdentity.test.mjs tests/integration/step6Stage4AReadinessHardening.test.mjs` | **78 passed, 0 failed** (exit 0) |
| `pytest tests/test_step6_stage3_stage_a_*.py tests/test_step6_stage3_stage_b_*.py tests/test_step6_stage3_stage_c_*.py tests/test_step6_stage3_stage_d_recovery_hardening.py -q` | **225 passed** (exit 0) |
| `pytest tests/test_step6_stage3_identity_evidence.py tests/test_step6_stage3_identity_http.py -q` | **46 passed** (exit 0) |
| `pytest tests/test_phase131_readiness.py tests/test_step6_demo_readiness.py` (subset: `tests/test_phase16_demo_readiness.py`) | **50 passed** (exit 0) |

### Accepted reports reviewed

- `docs/STEP6_STAGE2_BROWSEROWNER_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_D_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md`
- `docs/STEP6_STAGE4_PRODUCTION_READINESS_VERIFIER_ARCHITECTURE_AUDIT.md`
- `docs/STEP6_STAGE4A_SAFE_PRODUCTION_READINESS_INFRASTRUCTURE_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md`

---

## 12. Current production verifier design (as implemented)

```
resolveProductionReadinessVerifier({ mode, readinessVerifier, mockInjection })
 ├─ mode 'test' + valid mockInjection        → mock verifier (tests only)
 ├─ mockInjection in production              → MOCK_REFUSED   → unavailable placeholder
 ├─ no verifier supplied                     → UNAVAILABLE     → unavailable placeholder
 ├─ mock verifier in production              → MOCK_REFUSED   → unavailable placeholder
 ├─ module-private unavailable placeholder   → UNAVAILABLE     → that placeholder
 ├─ authentic branded capability             → VERIFIER        → unwrapped genuine verifier
 └─ anything else (plain object/clone/proxy) → UNAVAILABLE     → placeholder (untrusted)
```

The unavailable placeholder always returns `ready: false` with banner
`READINESS_VERIFIER_UNAVAILABLE`. In production there is no genuine verifier to
resolve: the only minting path is the module-private branded class, and no
module constructs one. That is the correct state — readiness is unavailable until
authoritative Deriv identity can be verified.

---

## 13. Security and global invariants (verified)

- SAT remains the sole execution authority (`execution.py:51`
  `EXECUTION_ENABLED = False`; worker attempt authorization required).
- MambaFX remains the user-facing application (`server.js` single app;
  execution readiness reported DISABLED/DISARMED).
- No second Deriv market-data connection (`src/market_data/**` untouched).
- No second OAuth integration (single Worker OAuth in `mambafx/src/index.js`).
- No legacy purchase path (OTP route retired, returns 410).
- No strategy-owned browser control (single BrowserOwner; strategies do not own
  the browser).
- No automatic retry of UNCERTAIN (unchanged).
- No global stake caps or daily loss limits (unchanged).
- `src/market_data/**` unmodified.
- No genuine DEMO purchase; no REAL execution.

Maintained constants:
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- `execution_authorized = false`
- `purchase_capability = false`
- SAT DISARMED
- REAL disabled

---

## 14. SHA-256 and byte-size equality

This report exists identically in both repositories:

- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md`
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md`

Equality was verified after writing both copies with
`Get-FileHash -Algorithm SHA256` and `(Get-Item …).Length`. The measured digest
and byte size are recorded in the audit summary; they are intentionally not
embedded here so that the two copies remain byte-identical.

---

## 15. STOP

This audit is strictly read-only. No source, test, configuration, schema,
dependency, credential, browser profile or database was modified. Stage 4B was
not implemented. Stage 5 was not started. No readiness, DEMO or REAL execution
was activated. No live browser switching or trading was performed.

**FINAL:** Verdict **B — PARTIALLY FEASIBLE**; Stage 4B closed as externally
blocked by `DERIV-AUTH-ACCOUNT-BINDING-001`. `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`;
SAT DISARMED; REAL disabled; no genuine DEMO purchase; `execution_authorized = false`;
`purchase_capability = false`.