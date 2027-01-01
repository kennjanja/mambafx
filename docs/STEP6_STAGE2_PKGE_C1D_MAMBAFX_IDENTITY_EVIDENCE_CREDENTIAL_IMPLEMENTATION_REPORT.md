# STEP 6 — STAGE 2 — PKG-E C1-D
# MAMBAFX SERVER-SIDE DEDICATED IDENTITY-EVIDENCE CREDENTIAL INTEGRATION
# IMPLEMENTATION REPORT

- Date (UTC): 2026-12-31
- Scope: MambaFX only (C1-D)
- Feature: `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (dedicated, read-only, already provisioned in C1-B/C1-C)
- Runtime: NO restart, NO activation, NO live authenticated request
- Verdict (implementation): see §9; independent audit: `STEP6_STAGE2_PKGE_C1D_INDEPENDENT_ACCEPTANCE_AUDIT.md`

---

## 1. MISSION SCOPE

C1-D only: allow MambaFX's existing **server-side** identity-evidence request
(`GET /v1/browser/identity-evidence`) to authenticate with the dedicated,
already-provisioned read-only credential `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`.

- The credential was NOT generated, rotated, revealed, copied or modified.
- No SAT source, no `.env`, no `src/market_data/**`, no OAuth/Deriv/strategy code was modified.
- No service was restarted or stopped; no flag was enabled.
- No live authenticated request was sent to the running SAT service.
- The external Deriv identity-attestation blocker remains OPEN (this change does not solve it).

## 2. PREFLIGHT STATE (read-only, before any edit)

| Item | Observed |
|---|---|
| SAT root | `C:\Users\Administrator\super-ai-trader` (repo root; server at `super_ai_trader\server.py`) |
| SAT branch / HEAD | `step3-sat-contract-compatibility` / `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| MFX root | `C:\Users\Administrator\mambafx` (repo root; server at `server.js`) |
| MFX branch / HEAD | `step2-mambafx-orchestrator-integration` / `50a700b014e96a36346b319676c1262824340c06` |
| SAT git counts (pre-edit) | modified 10, untracked 294, staged 0 |
| MFX git counts (pre-edit) | modified 37, untracked 227, staged 0 |
| SAT `.env` | exists, Git-ignored (`check-ignore` → `.env`), untracked, last write 2026-12-31T19:45Z |
| MFX `.env` | exists, Git-ignored (`check-ignore` → `.env`), untracked, last write 2026-12-31T19:45Z |
| `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` presence | present exactly once in each `.env` (value NOT displayed/hashed/compared) |
| `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` | not defined in either `.env` → default disabled |
| Running SAT | PID 30520, listening 127.0.0.1:8765 (historical values reconfirmed) |
| Running MambaFX | PID 24820, listening 127.0.0.1:8787 (historical values reconfirmed) |
| `src/market_data/**` | untracked pre-existing; NOT modified by this mission |

Baseline matched the accepted C1-B / C1-CV evidence. No material discrepancy requiring a stop was found beyond documentation (see §9 Notes on the MFX repository root, which is `C:\Users\Administrator\mambafx`).

## 3. CHANGED-FILE INVENTORY (exact)

| File | Change | Before (size / SHA-256) | After (size / SHA-256) |
|---|---|---|---|
| `mambafx/server.js` | modified (4 edits, see §4) | 58,582 bytes / `A31C4DC45A3E77E2F723382D3994B3D22345A4ED073F0F729C7524FB8D0BAEF0` (reconstructed pre-edit) | 60,464 bytes / `BF19E19DCD98ADF001437DEC78B7F2BF73CA0A3F4D4CE4A015B6DAF821BF0186` |
| `mambafx/tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs` | NEW | — | 33,645 bytes / `D540EC16A99AD0F60D8BAD0C14E136A3F255EB5D6B0CAE4F4A01FDC90968BB1C` |

Only these two files were created/modified by this mission. No SAT file, no `.env`, no `src/market_data/**` file, no other MFX file.

**Before/after hashes:** recorded in §10 (measured after the final encoding correction; the pre-edit SHA-256 is the reconstructed pre-edit text, see §10 note).

## 4. IMPLEMENTATION DETAILS (`mambafx/server.js`)

Four narrowly-scoped edits were applied to the existing identity route:

1. **Dedicated token resolver** (`__mfxResolveIdentityEvidenceToken()`) added immediately before the
   `GET /api/browser/identity` route handler. It reads **only** `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`:
   - `undefined` / non-string / whitespace-only / placeholder literal → `{ token: '', reason: 'missing_token' }`
   - length `< 32` or characters outside `[A-Za-z0-9._~+/\-]` (whitespace/control chars) → `{ token: '', reason: 'malformed_token' }`
   - otherwise → `{ token: <value>, reason: null }`
   - The value is never logged, never returned, never put in an error, never passed to browser-side code.

2. **Fail-closed gate** before any broker/SAT call: after the `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` gate,
   if `__identityToken.token` is empty, the route returns `state: 'UNAVAILABLE'` with
   `reason: 'missing_token' | 'malformed_token'` and **makes no HTTP request to SAT**. All capability
   flags (`execution_authorized`, `purchase_capability`, `readiness_capability`, …) remain `false`.

3. **Broker credential**: `new AccountIdentityBroker({ token: __identityToken.token, … })` replaces the
   previous `token: process.env.SUPER_AI_TRADER_TOKEN || ''`. No fallback exists to
   `SUPER_AI_TRADER_TOKEN`, `MAMBAFX_API_TOKEN`, `ACCOUNT_SELECTION_INTENT_SECRET` or
   `DERIV_IDENTITY_EVIDENCE_SECRET`. The broker attaches `Authorization: Bearer <token>` **only** to
   `GET /v1/browser/identity-evidence`.

4. **State-mapping completeness**: the existing `INVALID` classification regex was extended to also
   cover the verifier's schema/validation reason family (`invalid_signature`, `missing_field`,
   `invalid_payload`, `invalid_schema_version`, `invalid_provider`, `invalid_evidence_id`,
   `invalid_owner_id`, `invalid_login_id`, `invalid_account_mode`, `invalid_is_virtual`,
   `invalid_currency`, `invalid_expiry`, `invalid_session_status`, `invalid_provenance`,
   `invalid_revocation`, `conflicting_account_mode`, `stable_interval_not_elapsed`,
   `stable_observation_count_inflated`). This preserves the existing distinctions
   (UNAVAILABLE / INVALID / STALE / OBSERVATION_MISMATCHED / OBSERVATION_MATCHED / VERIFIED_SIGNATURE);
   a malformed SAT evidence payload maps to `INVALID` instead of being indistinguishable from
   `UNAVAILABLE`. No change to `allow`, `verified`, signing or HMAC semantics.

Not changed: browser session auth, CSRF gates, `x-mfx-csrf`/`x-mfx-sat-csrf` handling, SAT proxy routes,
account-selection routes, instruction/execution routes, purchase gates, OAuth, Deriv, strategy/stake
logic, SAT source.

## 5. FAIL-CLOSED BEHAVIOUR (defined and tested)

| Case | Route result |
|---|---|
| Dedicated credential missing | `UNAVAILABLE`, `reason: missing_token`; no SAT call |
| Dedicated credential empty/whitespace | `UNAVAILABLE`, `reason: missing_token`; no SAT call |
| Dedicated credential malformed | `UNAVAILABLE`, `reason: malformed_token`; no SAT call |
| SAT 401 | `UNAVAILABLE`, `reason: unauthorized`; no alternate credential retry |
| SAT 403 | `UNAVAILABLE`, `reason: loopback_only`; no alternate credential retry |
| SAT malformed/non-JSON response | not verified (`UNAVAILABLE` / `INVALID`), all capability flags `false` |
| SAT unavailable / times out | `UNAVAILABLE` (broker `transport_error`) |
| Valid signed evidence (2 stable observations) | `VERIFIED_SIGNATURE`, existing HMAC/evidence validation intact, all capability flags `false` |

## 6. TESTS

### 6.1 New focused C1-D test file

`mambafx/tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs`
(isolated harness: boots the real `server.js` on a free loopback port, a temp data dir and a **local
fake SAT** HTTP server; the live SAT is never contacted).

Command:

```
cd C:\Users\Administrator\mambafx
node --test tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs
```

Result: **18 tests, 18 pass, 0 fail**

Coverage maps 1:1 to mission §6 (items 1–17) plus a disabled-flag safety case:
1. Correct dedicated token sent as `Authorization: Bearer <token>` to `GET /v1/browser/identity-evidence`
2. Missing token → fail closed, no SAT call
3. Empty token → fail closed, no SAT call
4. Malformed token → fail closed, no SAT call
5. `SUPER_AI_TRADER_TOKEN` never used as fallback
6. `MAMBAFX_API_TOKEN` never used as fallback
7. SAT 401 handled safely
8. SAT 403 handled safely
9. Malformed SAT response cannot become verified identity
10. Valid signed evidence still verifies; forged signature rejected
11. Credential absent from browser-visible responses
12. Credential absent from logs/errors (stdout/stderr)
13. Browser session authentication remains enforced (401 without session, even with Bearer)
14. CSRF protection remains enforced (missing/invalid CSRF and cross-origin → 403)
15. Account-selection route retains original auth (401 without session; dedicated token alone → 401)
16. Instruction/config proxy routes retain original auth (401 unauthenticated; no token leak)
17. No MambaFX purchase capability introduced (flags false; no purchase route)
18. Safety: `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` unset → `DISABLED`, no SAT call

### 6.2 Existing relevant regression suites (run individually)

| Suite | Result |
|---|---|
| `tests/auth/phase484Auth.test.mjs` | 18 tests, 18 pass, 0 fail |
| `tests/integration/satProxy.test.mjs` | 18 tests, 18 pass, 0 fail |
| `tests/integration/accountSelectionIntent.test.mjs` | 7 tests, 7 pass, 0 fail |
| `tests/integration/purchaseGate.test.mjs` | 9 tests, 9 pass, 0 fail |
| `tests/integration/step6P4ServerSideIntentSigning.test.mjs` | 11 tests, 11 pass, 0 fail |
| `tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` | 9 tests, 9 pass, 0 fail |
| `tests/integration/step6Stage2BrowserOwnerClient.test.mjs` | 8 tests, 8 pass, 0 fail |
| `tests/integration/step6Stage4AReadinessHardening.test.mjs` | 36 tests, 36 pass, 0 fail |
| `tests/integration/satInstructionClient.test.mjs` | 22 tests, 22 pass, 0 fail |

### 6.3 Broader integration regression

Command:

```
cd C:\Users\Administrator\mambafx
node --test tests/integration/*.test.mjs
```

Result: **tests 455, pass 452, fail 3** (failures confined to one pre-existing file).

Pre-existing unrelated failures (NOT caused by C1-D; reproduced with the C1-D `server.js` edits reverted):

- `tests/integration/step6Stage3AccountIdentity.test.mjs`
  - `valid DEMO identity: two stable independent observations -> VERIFIED`
  - `REAL account is classified REAL (not DEMO)`
  - `inflated stable_observation_count rejected`

That file imports only `accountIdentityVerifier.mjs` / `accountIdentityBroker.mjs` (no `server.js`), so it
cannot be affected by this change. Confirmed by re-running it against a copy of the repo with the C1-D
edits reverted: identical 3 failures.

Environmental / test-isolation note:
- The MFX test harness boots the real `server.js`, which calls `loadLocalEnvFile()` on the live MFX `.env`.
  The C1-D harness therefore sets the dedicated/global/API token variables explicitly to `''` in the child
  environment (an explicit empty value is not `undefined`, so `.env` does not override it). This keeps the
  tests isolated from the live provisioned credential while leaving the `.env` file untouched.
- CSRF: the MFX server enforces BOTH the browser-session CSRF (`x-mfx-csrf`) and the SAT-proxy CSRF
  (`x-mfx-sat-csrf`, obtained from `GET /api/sat/config`). Tests 14/15 supply them correctly.

## 7. INDEPENDENT SECURITY FINDINGS (summary — full detail in the audit document)

- Dedicated token used only for `GET /v1/browser/identity-evidence` (broker Authorization header only).
- No fallback credential path; missing/empty/malformed fails closed before any SAT call.
- No secret exposure: absent from browser responses, logs, stderr, error bodies, static/HTML/JS assets.
- Browser session auth and CSRF unchanged; account-selection, instruction and execution proxies unchanged.
- No MambaFX purchase capability introduced; SAT remains sole execution authority.
- `src/market_data/**` untouched; no `.env` modified; SAT source and tests untouched.

## 8. RUNTIME STATE (post-implementation)

- SAT PID 30520 (port 8765) and MambaFX PID 24820 (port 8787) still running with their original start
  times — **no restart, no stop, no activation**.
- `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` remains unset (disabled); account-selection flags unchanged;
  REAL execution remains disabled.
- No authenticated live request was sent to the running SAT service.
- Git: no branch change, no stage/commit/push/merge/rebase; all pre-existing working-tree changes preserved.
  MFX working-tree: modified 37 (+1 = `server.js` already counted; see §10) and 1 new untracked test file added.

## 9. REMAINING BLOCKERS

- C1-G (controlled restart, credential loading in the running process, feature activation) is **NOT**
  authorized and not performed — requires separate explicit authorization after C1-D verdict A.
- External Deriv identity-attestation blocker remains OPEN.
- REAL execution remains disabled and prohibited.
- 3 pre-existing failures in `step6Stage3AccountIdentity.test.mjs` are outside this mission's scope.

## 10. MEASURED BEFORE/AFTER VALUES

- `mambafx/server.js`
  - Before (pre-edit, reconstructed): size 58,582 bytes; SHA-256 `A31C4DC45A3E77E2F723382D3994B3D22345A4ED073F0F729C7524FB8D0BAEF0`
  - After: size `60,464` bytes; SHA-256 `BF19E19DCD98ADF001437DEC78B7F2BF73CA0A3F4D4CE4A015B6DAF821BF0186`
  - Note: the pre-edit reconstruction reverses exactly the four C1-D edits from the final text.
- `mambafx/tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs` (NEW)
  - After: size `33,645` bytes; SHA-256 `D540EC16A99AD0F60D8BAD0C14E136A3F255EB5D6B0CAE4F4A01FDC90968BB1C`

## 11. FORMAL VERDICT

**C1-D implementation: A — ACCEPTED** (subject to the independent audit document, which carries the
authoritative audit verdict).

---

*End of C1-D implementation report.*
