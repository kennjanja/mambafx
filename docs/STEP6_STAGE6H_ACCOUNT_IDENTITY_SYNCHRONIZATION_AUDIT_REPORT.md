# STEP 6H — ACCOUNT IDENTITY / SYNCHRONIZATION AUDIT

**Repository:** `kennjanja/mambafx`  
**Audit slice:** MambaFX only  
**Scope:** Read-only source/report audit plus focused mocked/offline Node tests  
**Audit-only verdict:** **B/C** — B for implemented transport and observation controls, C for the unavailable authoritative OAuth-to-DTrader account binding

## 1. Executive verdict

The MambaFX and SAT implementation set provides a signed account-selection intent, a separate signed BrowserOwner identity-evidence channel, replay/revocation controls, and read-only synchronization projections. These controls are independently useful and safely fail closed.

They do **not** establish that:

1. the exact account selected through MambaFX OAuth belongs to the OAuth session,
2. the exact selected account is the account authenticated in the active SAT BrowserOwner/DTrader session, or
3. the account/selection evidence authorizes DEMO or REAL execution.

Therefore, `DERIV_ACCOUNT_IDENTITY` remains `UNAVAILABLE` and `DERIV-AUTH-ACCOUNT-BINDING-001` remains `OPEN — EXTERNAL`. No attestation source was invented and no source implementation was changed.

## 2. Preserved scope

No MambaFX source was changed. No credentials, environment values, database contents, journals, browser profiles, or secret contents were read or modified. `src/market_data/**` was not inspected or changed. No browser automation, Deriv operation, purchase, network live integration, test installation, or dependency update was performed.

The focused Node tests use mocks, synthetic records, temporary stores, fake HTTP servers, and loopback-only test servers. The suite created `data/mambafx_account_selection_seq_state.json` in the repository; that test-created file and directory were removed after the run.

## 3. Actual OAuth → account intent → SAT flow

### 3.1 OAuth and account enumeration

**Source:** `src/trading/gridSessionAuth.js`

- `gridStartLogin()` redirects to the external Worker `/auth/start`.
- `gridHandleRedirectReturn()` handles the redirect and calls `mfxExchangeLoginCode(loginCode)`.
- `mfxExchangeLoginCode()` exchanges the opaque login code at `/auth/exchange` and stores only `session_token` in `localStorage` under `mfx_session_token`.
- `mfxAuthFetch()` adds that MambaFX opaque session token as Bearer and also sends cookies.
- `gridCheckSession()` calls `/me/session`.
- `gridLoadAccounts()` calls `/me/accounts`, where the backend is described as using the OAuth-authenticated Deriv account list.
- `gridLoadAccounts()` normalizes `account_id/loginid`, `account_type/is_virtual`, and `currency`.
- `gridBuildPicker()` presents those accounts to the operator.

**SPA source:** `index.html`

- The account picker is `#gridAcctPick`.
- `acctConnectTo(accountId)` sets the picker and calls `gridDisconnect()` plus `gridConnect()`.
- `gridConnect()` requests an account-specific `/ws/otp` credential and can open a Deriv WebSocket. The legacy route is now fenced at `server.js:364-375`; this audit did not use or enable it.

### 3.2 Selection intent emission

**Source:** `src/trading/gridSessionAuth.js`

- `gridSelectAccountFromPicker()` persists `ACCTID_KEY` and calls `_gridEmitAccountSelectionIntent(sel.value)`.
- `_gridIntentModeFor(acct)` maps `is_virtual === 1` or `account_type === "virtual"` to `demo`, and real account evidence to `real`.
- `_gridEmitAccountSelectionIntent(accountId)` sends only:

  ```json
  {"account_id":"...","account_type":"demo|real","currency":"..."}
  ```

- It does not send OAuth tokens, Deriv tokens, cookies, passwords, or session credentials.
- An emission failure is stored only as local status and is never rendered as synchronization success.

**Source:** `src/integration/accountSelectionIntent.mjs`

- Closed schema and `mfx.deriv.account_selection_intent.v1`.
- Canonical JSON plus HMAC-SHA256.
- Server-side secret name: `ACCOUNT_SELECTION_INTENT_SECRET`.
- `buildAccountSelectionIntent()` and `sendAccountSelectionIntent()` create and submit the signed signal.
- The module has no navigation, switch, purchase, proposal, or execute API.

### 3.3 MambaFX server relay

**Source:** `server.js`

- `/api/sat/account-selection-intent` is routed through `satProxy.handle()`.
- The route is behind browser session authentication and the general SAT API gate.

**Source:** `src/integration/satProxy.js`

- `_checkLocal()` requires same-origin and CSRF.
- `_p4ValidateTarget()` accepts only `account_id`, `account_type`, and `currency`.
- Client-supplied signature, event ID, nonce, generation, and sequence are rejected.
- The server creates the complete 12-field intent and signs it with `ACCOUNT_SELECTION_INTENT_SECRET`.
- The server POSTs to fixed SAT `/v1/browser/account-selection-intent` with Bearer auth.
- Missing secret, timeout, network failure, malformed target, wrong origin, or wrong CSRF fail closed.

### 3.4 SAT acceptance

**SAT source:** `super_ai_trader/account_selection_intent.py`

- Verifies the exact schema and HMAC-SHA256 signature.
- Enforces `issued_at_ms` freshness and future-skew bounds.
- Enforces replay, source generation, monotonic event sequence, and event-ID reuse rules.
- Persists only the durable pending target.
- Returns accepted/duplicate/superseded/rejected acknowledgement states.

The Stage A intent proves transport integrity and origin of the operator/account-selection request. It does **not** prove:

- that the selected account is owned/authenticated by the current OAuth identity,
- that the account is active in the BrowserOwner/DTrader session, or
- that the account-selection target is authoritative Deriv identity.

## 4. BrowserOwner/DTrader evidence flow

**SAT source:** `super_ai_trader/browser_owner.py`

- `observe_account_identity()` is the raw account-observation input.
- It requires `RUNNING` owner state and a connected browser.
- It reads live account evidence and requires canonical `api_login_id`, verified account mode, matching login evidence, and no API/DOM mode conflict.
- Conflicting login IDs or incomplete evidence return `UNAVAILABLE`.
- It emits owner ID, generation, observation sequence, timestamp, login ID, account mode, is_virtual, currency and provenance.
- Session/account/generation changes revoke evidence paths.

**SAT HTTP source:** `super_ai_trader/server.py`

- Read-only loopback routes include `/v1/browser/status`, `/health`, `/session`, `/account-display`, `/dtrader-config`, `/snapshot`, `/events`, `/identity-evidence`, `/account-selection-comparison`, `/account-selection-recovery-status`, and `/account-sync-status`.
- `/v1/browser/identity-evidence` is bearer-authenticated and GET-only.
- `/v1/browser/account-selection-request` is feature-gated and is navigation-only.

**SAT source:** `super_ai_trader/account_identity_evidence.py`

- Builds the short-lived, closed-schema HMAC-SHA256 evidence record.
- Requires `DERIV_IDENTITY_EVIDENCE_SECRET`.
- `EVIDENCE_FIELDS` includes owner, session generation, observation sequence, timestamps, login ID, mode, is_virtual, currency, provenance, session status, revocation, and signature.
- Missing/revoked/stale/conflicting evidence is not asserted as identity.

**MambaFX source:** `src/integration/accountIdentityBroker.mjs`

- `fetchEvidence()` GETs loopback `/v1/browser/identity-evidence` with the dedicated read-only credential.
- `establish()` fetches and verifies the evidence chain through `AccountIdentityVerifier`.
- It never grants execution authority.

**MambaFX source:** `src/integration/accountIdentityVerifier.mjs`

- `IdentityEvidenceStore` persists replay and revocation state and an identity stable anchor.
- `AccountIdentityVerifier.verify()` checks:
  - closed schema,
  - server-side secret,
  - independent HMAC timing-safe verification,
  - unavailable/revoked evidence,
  - DEMO/virtual or REAL/non-virtual consistency,
  - clock skew, expiry, and staleness,
  - account, session, and evidence revocation,
  - durable evidence replay,
  - owner/session generation stability,
  - strict sequence increase,
  - minimum independent observation interval,
  - account/mode/currency consistency,
  - preparation binding when supplied.

- A cold-store or first observation is not promoted to authoritative stable identity. Two independent observations are needed for the verifier's stable result.

**MambaFX production route:** `server.js:506-580`

- `/api/browser/identity` is session-gated.
- It is disabled unless `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`.
- It requires the dedicated `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`; it never falls back to `SUPER_AI_TRADER_TOKEN`, `MAMBAFX_API_TOKEN`, or the selection-intent secret.
- It returns `DISABLED`, `UNAVAILABLE`, `INVALID`, `STALE`, `OBSERVATION_MATCHED`, `OBSERVATION_MISMATCHED`, `VERIFIED_SIGNATURE`, or `INTERNAL_ERROR`, always with false authority/capability fields.

## 5. Account switching and synchronization findings

### 5.1 MambaFX switching

- `gridSelectAccountFromPicker()` changes only selection state and sends an intent.
- `acctConnectTo(accountId)` in `index.html:34097-34106` sets the picker, disconnects an existing MFX WebSocket, and schedules `gridConnect()`.
- `gridConnect()` in `index.html:29945-30047` can request `/ws/otp` and authorize the returned WebSocket credential.
- The server currently fences legacy direct OTP/buy/proposal routes with `410 legacy_execution_retired`, so direct execution is not an authority path in this audit slice.
- An unresolved reversal contract blocks account switching in `gridConnect()`.

### 5.2 SAT navigation

`super_ai_trader/account_selection.py` and the feature-gated account-selection route:

- re-read the latest accepted target,
- require a RUNNING/connected BrowserOwner,
- create a durable in-progress operation,
- invoke only the existing account navigation implementation,
- detect target supersession during navigation,
- require fresh observations/comparison,
- return navigation/match states that remain `UNVERIFIED`.

Navigation success, clicking, or account observation match does not become identity.

### 5.3 MambaFX unused account sync module

`src/integration/accountSyncOrchestrator.mjs:119-244`

- implements loopback bearer GET of `/v1/browser/account-sync-status`,
- is disabled by default,
- is single-flight,
- strips sensitive keys,
- and unconditionally echoes `UNAVAILABLE`/external-binding/false capability constants.

No production import or `startMonitoring()` caller was found in MambaFX, and no MambaFX `/api/browser/account-sync` route was found. The module and its tests are not an active app synchronization flow.

### 5.4 SAT read-only account sync endpoint

SAT `super_ai_trader/account_sync_orchestrator.py` composes the accepted intent, observation comparison, navigation/selection status, and recovery status into `/v1/browser/account-sync-status`.

The projection explicitly distinguishes:

- intended target,
- observed account,
- navigation result,
- observation match,
- selector compatibility,
- interrupted/recovery state,
- verified identity (`UNAVAILABLE`),
- execution/purchase capability (`false`).

This is a real read-only SAT status endpoint, but it is not an active MambaFX production caller and cannot close the OAuth-to-DTrader binding.

## 6. SAT instruction-only and lifecycle feedback

**Source:** `src/integration/satInstructionClient.mjs`

- `buildInstructionPayload()` accepts only finalized family/contract signals.
- Stable instruction IDs are deterministic.
- `DedupStore` persists instruction IDs and status.
- `SatInstructionClient.submitPayload()` submits only to SAT `/v1/sources/MAMBAFX/instructions`.
- Submission is disabled unless opt-in, base URL, and MambaFX API token are configured.
- 202/409/400/401/403/5xx/network/timeout classes do not trigger direct purchase fallback.

**Source:** `src/integration/satProxy.js` and `server.js`

- Browser instructions use same-origin/CSRF/bearer proxy rules and fixed loopback SAT destinations.
- Legacy `/api/sat/instructions` is disabled by default.

**Source:** `src/integration/feedbackReceiver.mjs`

- HMAC-SHA256 verifies `<timestamp>.<raw body>`.
- Timestamp skew, closed schema, MAMBAFX source, replayed event/signature, metadata limits, and lifecycle ordering are enforced.
- `FeedbackCorrelator` prevents duplicate/out-of-order regression and preserves UNCERTAIN.
- Feedback is read through `/api/sat/feedback` and unified lifecycle/status routes.
- Feedback correlation proves instruction lifecycle communication only. It does not prove account identity or execution authorization.

## 7. Authority classification

| Evidence | What it proves | What it does not prove |
|---|---|---|
| OAuth `/me/session` and `/me/accounts` | MambaFX session and account enumeration for the OAuth-backed session | Active BrowserOwner/DTrader account or exact cross-system account binding |
| Signed `ACCOUNT_SELECTION_INTENT` | The signed transport/selection request for an account ID/type/currency | That account is the OAuth-active account or that it is selected/authenticated in DTrader |
| SAT pending target | A validated, replay-controlled latest MambaFX selection request | Identity, navigation, or browser session continuity |
| BrowserOwner live observation | Account evidence observed in the active BrowserOwner/DTrader context | OAuth-session equivalence or independent Deriv authority |
| BrowserOwner HMAC identity evidence | Integrity and stability of the observed browser evidence chain | The MFX OAuth account is the same account |
| Two stable observations | The evidence repeatably describes the same BrowserOwner owner/generation/account for the interval | OAuth-to-DTrader binding |
| Navigation success/match | The selector attempted/succeeded and observations agreed with a target | Verified identity or execution/purchase authorization |
| Instruction acceptance | SAT accepted an instruction | Account identity or a completed contract |
| Signed lifecycle feedback | Authenticated lifecycle event correlation | Account identity or execution authorization |

## 8. What is authoritative and what is missing

The strongest existing authority is limited to:

1. the MambaFX/OAuth service's own account enumeration,
2. the integrity and freshness of MambaFX-originated selection intents,
3. the continuity and integrity of observations made inside an active SAT BrowserOwner session,
4. SAT's instruction/lifecycle boundary.

It is not possible with current interfaces to prove:

> Exact MFX OAuth account X is exactly the active authenticated account Y in the SAT BrowserOwner/DTrader session.

The required external capability is both:

- a Deriv-sanctioned, user-authorized binding primitive that cryptographically or server-verifiably ties an OAuth identity/session to exact account ID/account mode/currency and active browser-session context, and
- a least-privilege server credential or approved signed service response that lets SAT independently verify that exact account without relying only on DOM/browser/UI observations.

The binding primitive must also cover session continuity and account switching. Without it, worker account enumeration is not browser-session proof and BrowserOwner observation is not OAuth-account proof.

## 9. Security and switching findings

### Existing fail-closed behavior

- OAuth intent fields are closed and credentials are not included.
- Selection signing and SAT ingress enforce strict HMAC/schema/freshness/replay/generation/sequence checks.
- Missing/short signing secrets produce no intent.
- Proxy destinations are loopback-only/fixed and browser routes require same-origin/CSRF/session auth.
- BrowserOwner observation is read-only and capability claims are rejected.
- Identity evidence is closed-schema, HMAC-verified, short-lived, replay-protected, revocable, and stable-observation gated.
- Dedicated identity evidence credentials are separated and have no fallback.
- Account/mode/currency/session changes reset or revoke stable evidence.
- Legacy direct purchase/OTP routes are fenced.
- SAT instruction submission is opt-in and deduplicated.
- Feedback is HMAC-authenticated, replay-protected, schema-validated, and correlated without executing.
- Unified lifecycle/status fields retain false execution and purchase capability.

### Independently safe gaps

- Selection intent emission may happen before `gridConnect()` or SAT navigation succeeds.
- The browser selection payload proves no relationship to `/me/accounts` beyond the authenticated MambaFX session; an authenticated caller could submit a syntactically valid account ID.
- MFX selection state, MFX localStorage selection, MFX WebSocket account state, SAT pending target, and BrowserOwner active account are separate state domains.
- MFX `accountSyncOrchestrator` is unused in production, while SAT sync status is only a read-only endpoint.
- Identity evidence is feature disabled by default and depends on separate credential/secret provisioning.
- Browser evidence conflict handling prevents guesses, but does not close cross-system OAuth binding.
- Lifecycle feedback cannot supply account identity.
- No test or mock may be interpreted as proof of a real Deriv account binding.

## 10. Exact test paths and focused test command

No root `package.json` or package test script is present. The repository's existing test convention is direct `node --test`; `scripts/run-all-tests.mjs` is an existing suite runner that defaults to `analysis/bazu/ldpe`, not a Stage 6H package script.

The focused Stage 6H command was:

```powershell
node --test `
  tests/integration/accountSelectionIntent.test.mjs `
  tests/integration/accountSyncOrchestrator.test.mjs `
  tests/integration/step6Stage2BrowserOwnerClient.test.mjs `
  tests/integration/step6Stage3AccountIdentity.test.mjs `
  tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs `
  tests/integration/step6P4ServerSideIntentSigning.test.mjs `
  tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs `
  tests/integration/satInstructionClient.test.mjs `
  tests/integration/satProxy.test.mjs `
  tests/integration/feedbackReceiver.test.mjs
```

Result:

- 143 tests
- 140 pass
- 3 fail
- 0 cancelled/skipped/todo
- Exit: 1

The three failing tests are not evidence of a live identity success; they expose current verifier/cold-store expectation mismatches:

1. `tests/integration/step6Stage3AccountIdentity.test.mjs:68`
   - Test name: `valid DEMO identity: two stable independent observations -> VERIFIED`
   - Actual first result: `bootstrap_anchor_established`
   - Test expected: `insufficient_stable_observations`
2. `tests/integration/step6Stage3AccountIdentity.test.mjs:86`
   - Test name: `REAL account is classified REAL (not DEMO)`
   - Actual: `UNAVAILABLE`
   - Test expected: `VERIFIED`
   - In a cold store, verifier policy currently returns unavailable until two observations.
3. `tests/integration/step6Stage3AccountIdentity.test.mjs:296`
   - Test name: `inflated stable_observation_count rejected`
   - Actual: `UNAVAILABLE`
   - Test expected: `REJECTED`
   - In the cold-store path, first observation bootstrap is observed before inflated-count rejection.

Other focused suites passed, including selection intent, account sync projection, BrowserOwner status, dedicated identity credential separation, server-side P4 signing, proxy/CSRF/loopback protections, instruction dedup/auth, lifecycle feedback, and broker loopback verification.

No SAT Python tests or live server tests were run. No test was used to claim real Deriv identity.

## 11. Exact MambaFX test inventory

- `tests/integration/accountSelectionIntent.test.mjs`
- `tests/integration/accountSyncOrchestrator.test.mjs`
- `tests/integration/step6Stage2BrowserOwnerClient.test.mjs`
- `tests/integration/step6Stage3AccountIdentity.test.mjs`
- `tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs`
- `tests/integration/step6P4ServerSideIntentSigning.test.mjs`
- `tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs`
- `tests/integration/satInstructionClient.test.mjs`
- `tests/integration/satProxy.test.mjs`
- `tests/integration/feedbackReceiver.test.mjs`
- `tests/refactor/gridSessionAuthExtraction.test.mjs`

## 12. Exact SAT sibling test and report references inspected

SAT tests:

- `tests/test_step6_stage3_stage_a_account_selection_intent.py`
- `tests/test_step6_stage3_stage_a_account_selection_intent_http.py`
- `tests/test_step6_stage3_stage_c_account_selection.py`
- `tests/test_step6_stage3_stage_d_recovery_hardening.py`
- `tests/test_step6_stage4_account_sync_orchestration.py`
- `tests/test_step6_stage2_browser_owner.py`
- `tests/test_step6_s1_account_identity_evidence_contract.py`
- `tests/test_step6_stage3_identity_evidence.py`
- `tests/test_step6_stage3_identity_http.py`
- `tests/test_step6_stage3_crosslang.py`
- `tests/test_step6_stage2_observation_http.py`
- `tests/test_step6_stage2_observation_endpoints.py`
- `tests/test_step6_s1_startup_generation_revocation_corrective2.py`

SAT/MambaFX reports already present:

- `docs/STEP6_STAGE3_IMPLEMENTATION_REPORT.md`
- `docs/STEP6_STAGE3_CORRECTIVE_IMPLEMENTATION_REPORT.md`
- `docs/STEP6_P4_SERVER_SIDE_ACCOUNT_SELECTION_INTENT_SIGNING_CORRECTIVE_IMPLEMENTATION_REPORT.md`
- `docs/GITHUB_MAIN_INTEGRATION_REPORT.md`
- sibling SAT `docs/STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md`
- sibling SAT `docs/STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md`
- sibling SAT `docs/STEP6_STAGE3_CORRECTIVE_OAUTH_BROWSER_IDENTITY_BINDING_AUDIT.md`
- sibling SAT `docs/STEP6_STAGE3_CORRECTIVE_USER_AUTHORIZED_IDENTITY_BINDING_ARCHITECTURE_AUDIT.md`
- sibling SAT `docs/STEP6_STAGE3_CORRECTIVE_IDENTITY_SOURCE_AUDIT.md`

## 13. Narrowly scoped implementation boundary

No Stage 6H implementation is authorized or recommended before the external binding dependency is supplied.

If a sanctioned external capability later becomes available, only the following bounded work is safe to reconsider:

1. add one authoritative binding-status field to a read-only projection,
2. wire the existing MambaFX account-sync module only behind a dedicated read-only route,
3. correlate intent generation, evidence generation, MFX OAuth session, and BrowserOwner session using an externally sanctioned account-binding nonce,
4. preserve dedicated credentials, loopback transport, HMAC/replay/revocation, and stable observations,
5. keep navigation separate from identity/authorization,
6. keep execution disarmed and instructions opt-in until a separate authorization gate exists.

No implementation change was made in this report-only audit.

## 14. Final Stage 6H verdict

**Verdict: B/C**

- **B:** transport, signing, replay, revocation, stable observation, proxy, feedback, and synchronization controls are substantially implemented and fail closed.
- **C:** exact OAuth-to-DTrader/DBrowser account binding remains unavailable. The external Deriv capability is missing.

Therefore:

- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- `execution_authorized = false`
- `purchase_capability = false`
- No DEMO or REAL execution authority is established.
