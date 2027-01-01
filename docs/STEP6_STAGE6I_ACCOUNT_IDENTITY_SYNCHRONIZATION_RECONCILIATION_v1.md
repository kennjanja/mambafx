# Stage 6I Account Identity Synchronization Reconciliation — Version 1

**Repository:** `kennjanja/mambafx`
**Inspected revision:** `c1d6679fdef4322ade3454259a3a0eb24ed18cf4`
**Branch at inspection:** `kennjanja-symmetrical-eureka`
**Review type:** Read-only source and official Deriv documentation review; this file is the only new artifact in this reconciliation.
**Disposition:** **C — NOT ACCEPTED as authoritative OAuth-to-BrowserOwner identity-binding closure.**

## 1. Formal verdict

The checked-in MambaFX OAuth flow obtains a Deriv OAuth access token, retains it
server-side, and uses it to enumerate Options accounts. That is authoritative
for what the OAuth credential can access through the documented account-list
API. It does not identify which account is active in a separate SAT
BrowserOwner/DTrader session.

MambaFX account selection is forwarded as an HMAC-signed
`ACCOUNT_SELECTION_INTENT`; the fields are an account ID, type and currency
provided by the browser. The signature is produced by MambaFX, not Deriv, and
does not prove the claims were issued by Deriv or selected by the OAuth
principal. SAT identity evidence is a separately authenticated, signed and
freshness-checked observation of the BrowserOwner chain. It does not bind that
chain to the MambaFX OAuth credential.

The official Deriv documentation reviewed describes OAuth tokens, account
enumeration, and OTP issuance for a **new account-scoped WebSocket**. It does
not document a challenge, assertion, or API that links an OAuth principal to an
already active independent BrowserOwner/DTrader session. The missing
Deriv-sanctioned cross-session binding primitive remains an external blocker:
`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL` and
`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.

**Acceptance:** this reconciliation is accepted as an evidence-based Stage 6I
audit record only. Stage 6I is **not accepted as identity-binding closure**.
The required verdict remains **C** until authoritative binding evidence is
available and independently verified.

## 2. Scope and review limits

- Reviewed only the assigned MambaFX worktree at the inspected revision.
- Did not inspect `src/market_data/**`, another checkout, secrets, environment
  values, credentials, databases, journals, browser profiles, or runtime state.
- Did not call Deriv APIs, perform OAuth, connect a browser, switch accounts,
  execute trades, or run tests.
- Reviewed the official Deriv documentation URLs in §5. The documented API
  surface, not a live account or deployment, is the basis for the capability
  findings.
- The repository contains `src/index.js`; the prior claim that the Worker
  implementation was absent from this repository was incorrect. This review
  does not verify which source revision is deployed to the external Worker.
- SAT implementation details below are limited to the existing MambaFX
  integration and the already-present Stage 6H audit report. SAT source was not
  independently re-opened in this MambaFX-only review.
- No source or test file was changed. Existing test-only bypasses and the
  pre-existing Stage 6H report were left untouched.

## 3. MambaFX source trace

### 3.1 OAuth principal and session custody

**`src/index.js`**

- Lines 4–8 declare Deriv's OAuth authorization/token endpoints, API base URL,
  and the requested `trade` scope.
- Lines 71–91 resolve the browser's session-cookie or opaque bearer session ID
  and load its server-side KV session containing the Deriv access token.
- Lines 94–108 create state and a PKCE verifier/challenge, persist the verifier
  server-side, and redirect to Deriv.
- Lines 110–160 consume the OAuth state, exchange the authorization code at
  Deriv, and store the resulting access token in the Worker session KV. The
  page receives a short-lived one-time handoff and an HttpOnly session cookie.
- Lines 162–171 consume that handoff and return the opaque MambaFX session ID;
  the browser does not receive the Deriv access token.
- The `/me/session` dispatch at lines 249–258 reports login and the
  `trade_authorized` boolean; it does not return a selected account or an
  OAuth subject/account-binding assertion.

**`src/trading/gridSessionAuth.js`**

- Lines 1–10 read the opaque MambaFX session ID from browser local storage and
  send it as a Bearer credential, together with cookies.
- Lines 13–27 exchange the one-time login handoff and store only the returned
  MambaFX session token.
- Lines 39–110 initiate the Worker login, process its return, and query
  `/me/session`.
- Lines 116–168 call `/me/accounts` and normalize the returned account ID,
  type, virtual flag, currency and balance for the UI.
- Lines 171–210 construct the picker from that list and restore a locally
  saved selection.

The Worker uses the OAuth access token when it calls the official
`GET /trading/v1/options/accounts` endpoint (`src/index.js:173–200`). This
establishes the list associated with that OAuth credential. The selected picker
value is local UI state; `/me/session` does not attest a selected account.

### 3.2 Selection intent and switching

- `gridSelectAccountFromPicker()` and `_gridEmitAccountSelectionIntent()` in
  `src/trading/gridSessionAuth.js:212–260` persist the selected ID and relay
  only `{account_id, account_type, currency}`.
- `server.js:274–277` routes the intent to the SAT proxy.
- `src/integration/satProxy.js:545–560` validates the three submitted values.
  Lines 563–647 create event/nonce/time/sequence metadata, sign the message
  using MambaFX's `ACCOUNT_SELECTION_INTENT_SECRET`, and forward it to SAT.
  This MFX signature proves integrity/provenance of the MFX-created message
  under that shared secret; it is not a Deriv signature or OAuth-token claim.
  The handler does not exchange the OAuth token for a Deriv assertion or prove
  the submitted account against the Worker account list.
- `index.html:29950–29980` (`gridConnect()`) posts the selected account ID to
  `/ws/otp`. On a 410 retirement response it stops rather than connecting.
  `index.html:34097–34106` (`acctConnectTo()`) changes the picker and calls
  `gridConnect()`; it does not establish BrowserOwner identity.
- `src/index.js:202–213` implements `wsOtp()` as a fixed HTTP 410
  `legacy_execution_retired` response and does not call Deriv's OTP endpoint.
  Route dispatch at lines 242–258 exposes this as `POST /ws/otp`.

**Stale source comment, not changed:** `src/trading/gridSessionAuth.js:114–116`
still says the backend uses Deriv WebSocket `authorize` to obtain `account_list`.
The checked-in Worker implementation at `src/index.js:173–200` instead uses
the REST account-list endpoint. This reconciliation records the discrepancy;
source edits were outside the authorized scope.

### 3.3 BrowserOwner observation and identity evidence

- `server.js:449–473` exposes BrowserOwner status/health through
  `src/integration/browserOwnerSupervisor.mjs:9–58`; the projection is
  read-only and has no execution authority.
- `server.js:475–575` implements the session-gated `/api/browser/identity`
  evidence route. It reads only `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` at lines
  490–504, and fails closed when the feature is disabled or that dedicated
  credential is unavailable.
- The route constructs `AccountIdentityBroker` and `AccountIdentityVerifier`
  (`server.js:534–545`). The broker calls SAT's loopback
  `/v1/browser/identity-evidence` (`src/integration/accountIdentityBroker.mjs:20,
  47–88`) and passes the response through verification (`:89–128`).
- `src/integration/accountIdentityVerifier.mjs:97–145, 307–384, 387–581`
  defines HMAC/schema verification, observation continuity and optional
  preparation-field comparisons. These checks validate the SAT-carried
  observation; they do not cryptographically bind the evidence to the Deriv
  OAuth access token.
- The route explicitly names its successful state `VERIFIED_SIGNATURE`, not
  verified Deriv identity, and returns `execution_authorized`,
  `purchase_capability`, and `readiness_capability` as false.
- `src/integration/accountSyncOrchestrator.mjs:18, 119–244` defines a
  read-only SAT account-sync-status client with identity unavailable and
  authority false. Search of MambaFX production sources found no production
  construction/caller; matches outside its definition were tests.

The dedicated identity-evidence bearer token authorizes access to SAT's
evidence endpoint. The HMAC evidence secret validates SAT-to-MFX message
integrity. Neither is a Deriv OAuth credential or Deriv-issued account
attestation.

## 4. Evidence classification

| Evidence | Supported conclusion | Not established |
| --- | --- | --- |
| Deriv OAuth access token in Worker KV | Worker can make Deriv API calls within granted scope | BrowserOwner's active account |
| Official Options account enumeration via `/me/accounts` | Accounts associated with the OAuth credential | Which account a distinct DTrader session currently uses |
| Browser picker selection | A local requested account ID | Deriv-verified selection or active BrowserOwner identity |
| MFX-signed `ACCOUNT_SELECTION_INTENT` | MFX created/intended the fields and the message was not altered under the shared MFX/SAT key | A Deriv signature, OAuth principal claim, or equality with a BrowserOwner session |
| SAT BrowserOwner observation/evidence | SAT-reported account observation with its own integrity/freshness/continuity checks | Equivalence to the MambaFX OAuth principal |
| `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | MFX can authenticate to the SAT evidence endpoint when configured | Identity issued by Deriv |
| Matching account ID/type/currency values | Observed values compare equal | Shared authentication context or Deriv-sanctioned cross-session binding |

## 5. Official Deriv capability matrix

Sources below are official Deriv developer documentation, reviewed
2027-01-01. “Not documented” is limited to the referenced documentation; it
does not assert that an unpublished/private Deriv capability cannot exist.

| Official mechanism | Documented capability | Binding relevance |
| --- | --- | --- |
| [OAuth 2.0 with PKCE](https://developers.deriv.com/docs/intro/oauth/) and [authentication](https://developers.deriv.com/docs/intro/authentication/) | Authorization code exchanged for a Bearer access token; scopes constrain API access | Authenticates API requests. The reviewed guide documents an access token and scopes, not an assertion linking that principal to a separate active browser session |
| [`GET /trading/v1/options/accounts`](https://developers.deriv.com/docs/options/get-accounts/) | Returns Options accounts associated with the authentication credentials | Authoritative account enumeration for that credential; not a “currently active account” proof for another session |
| [Options Setup API overview](https://developers.deriv.com/docs/options/) | Lists account and WebSocket setup endpoints and scopes | No documented cross-session BrowserOwner identity-binding endpoint in the reviewed overview |
| [`POST /trading/v1/options/accounts/{accountId}/otp`](https://developers.deriv.com/docs/options/websocket/) | Issues a one-time, short-lived OTP and WebSocket URL for the caller-specified account | Authenticates a **new** socket for that account; does not inspect or attest an already-running independent DTrader/BrowserOwner session. MambaFX's checked-in Worker does not call it and returns 410 at `wsOtp()` |
| [Public Options WebSocket](https://developers.deriv.com/docs/options/ws-public/) | Public market-data stream without authentication or OTP | Account-scoped actions are explicitly unavailable; cannot bind an account |
| [Account nickname](https://developers.deriv.com/docs/account/account-nickname/) | Returns a nickname associated with the authenticated user's identity | User-level profile information; does not identify an active Options account/session |

**Capability result:** no reviewed official Deriv API provides a signed or
server-verifiable relationship between the MambaFX OAuth credential and the
exact account authenticated in another active BrowserOwner/DTrader context.
The documented OTP operation would create a new account-scoped WebSocket if
called; it is not a cross-session attestation. No such OTP is requested by the
current MambaFX Worker implementation.

## 6. Blocker disposition and acceptance criteria

`DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN — EXTERNAL**.
`DERIV_ACCOUNT_IDENTITY` remains **UNAVAILABLE**. Stage 6I receives **C** and
is **not accepted as closed**.

Closure requires a Deriv-sanctioned, independently verifiable mechanism that
binds the authenticated OAuth principal to the exact account ID/type/currency
and active BrowserOwner/DTrader session context, including continuity and
account switching. Account enumeration plus matching observations, MFX/SAT
HMACs, selection intent, or a new caller-requested OTP do not satisfy that
requirement.

No OAuth integration, account switching, source-code correction, execution
change, test bypass change, or live operation is authorized by this report.
