# STEP 6 — STAGE 3 CORRECTIVE
# AUTHORITATIVE DERIV ACCOUNT IDENTITY SOURCE
## CORRECTIVE IMPLEMENTATION REPORT

**Date:** 2026-12-22
**Scope:** corrective implementation following the read-only identity-source audit
(`STEP6_STAGE3_CORRECTIVE_IDENTITY_SOURCE_AUDIT.md`).

---

## 1. Decision

**No corrective source implementation was performed.** The read-only audit
established that the required identity chain is broken at two links that cannot
be satisfied in this environment:

- **B-CORR-1 (missing server-side credential):** neither repo has a Deriv API
  token/PAT; the only OAuth access token is in the MambaFX Worker KV,
  browser-facing and `scope=trade` (not a SAT server-to-server credential).
- **B-CORR-2 (no selected-account binding):** `GET /trading/v1/options/accounts`
  enumerates accounts available to the credential (B) but does **not** identify
  which account is selected in the browser session (C/D). No approved
  server-side selected-account binding is reachable to SAT. An account-scoped WS
  would require the missing credential and would introduce a **second Deriv
  connection** (disallowed without approval).

Per the mandate §7, when any link is missing we must not issue authoritative
evidence and must preserve `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`. Awarding **A**
is explicitly forbidden solely because the account-list endpoint works.

Therefore no code was written to assert Deriv account identity from the account
list. Implementing a token-backed identity-fetch component that cannot be used
(no credential) and cannot bind to the browser selection would either be dead
code or would imply an unverifiable identity — both disallowed.

---

## 2. Files changed

**None.** No source, test, configuration, schema, dependency or report outside the
three corrective docs was created or modified by the corrective work.
- `src/market_data/**` unchanged.
- Execution-safety / authorization / readiness files unchanged.
- No git staging/commit/push/merge/rebase; no destructive git command.

---

## 3. What the Stage 3 evidence channel already provides (preserved)

The Stage 3 secure evidence channel (accepted as B) remains in place and is not
weakened:
- Signed `mfx.deriv.account_identity.evidence.v1` evidence (`account_identity_evidence.py`).
- Independent Node verifier (`accountIdentityVerifier.mjs`) + broker.
- `GET /v1/browser/identity-evidence` (loopback/bearer/GET-only) and
  session-gated `/api/browser/identity` (disabled by default).
- Two-stable-observation policy, replay protection, durable revocation,
  cross-language HMAC integrity.
- Proven in-session binding **C == D** (browser active account == authenticated
  in-session account record), with `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` whenever
  an authoritative source is absent.

---

## 4. Authoritative source findings (summary of exact endpoints)

- `GET https://api.derivws.com/trading/v1/options/accounts`
  (Bearer PAT/OAuth token + `Deriv-App-ID`). Response `{ data: [ { account_id,
  balance, currency, status, account_type, group, ... } ] }`. `account_id`,
  `currency`, `status`, `account_type` are authoritative for the credential's
  accounts. `is_virtual` is **not** a field in the current Options REST schema;
  virtual status is `account_type == 'demo'`.
- `POST /trading/v1/options/accounts/{accountId}/otp` — requires the same
  credential; not usable (no credential) and an account-scoped WS would be a
  second Deriv connection (disallowed).
- Legacy WS `authorize` returned `is_virtual` verbatim but requires an
  authenticated WS token; legacy mapping is historical and not used as primary.
- MambaFX Worker `GET /me/accounts` (OAuth, `scope=trade`) and `POST /ws/otp`
  (retired `410 legacy_execution_retired`).

---

## 5. Dependency assessment

No new dependency required. The blocker is a credential/binding capability, not
a library:
- SAT HTTP client, MambaFX Node `fetch`, HMAC signing, verifier, BrowserOwner
  binding, durable replay/revocation are all already present (Stage 3).
- Missing: a **server-side Deriv PAT/OAuth token** and a **Deriv-sanctioned
  selected-account binding mechanism** reachable to SAT. Neither exists here.

---

## 6. Tests

No new corrective code was introduced, so no new tests were added; weakening or
modifying existing tests to force greener results was not done.

Existing Stage 3 suites remain as accepted and were re-verified during the
independent acceptance audit (focused SAT 47, full SAT 2197; focused MambaFX 29,
integration 361; one unrelated pre-existing `riseFallDashboard` failure). No
trading operation of any kind was performed.

---

## 7. Security assessment

- No credential was accessed, copied or exposed; no browser cookie/password/OTP/
  frontend token was read or scraped.
- No account-list response was treated as authoritative browser identity.
- No proposal/buy/sell/execute; no readiness capability; no execution
  authorization; SAT not armed; DEMO/REAL not enabled.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` preserved.

---

## 8. Git preservation

| Repo | Branch | HEAD | Staged |
|---|---|---|---|
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 |

Pre-existing modifications and untracked files preserved; only the three
corrective docs were added (identical copies in both repos, SHA-256 matched).

---

## 9. Unresolved limitations / blockers

- **B-CORR-1** missing server-side Deriv credential (no PAT; OAuth token is
  Worker-only and browser-facing, `scope=trade`).
- **B-CORR-2** no approved server-side selected-account binding from the
  authenticated account list to the browser-selected account.
- **B-CORR-3** `is_virtual` is not a current Options REST field; authoritative
  virtual status is `account_type == 'demo'`.

To clear these a consumer must provide an owner-approved server-side Deriv
credential and a sanctioned binding mechanism. Until then the verdict stays
**B** and identity stays `UNAVAILABLE`.
