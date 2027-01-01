# STEP 6 — STAGE 2 — PKG-E C1-D
# MAMBAFX SERVER-SIDE DEDICATED IDENTITY-EVIDENCE CREDENTIAL INTEGRATION
# INDEPENDENT ACCEPTANCE AUDIT

- Date (UTC): 2026-12-31
- Auditor: independent read-only verification pass (does not reuse the implementation report's conclusions)
- Scope: MambaFX only (C1-D). SAT reviewed read-only for boundary confirmation.
- Runtime: NO restart, NO activation, NO live authenticated request

> This audit re-derived every finding from the filesystem, git state and fresh test runs.
> The credential VALUE was never displayed, hashed or compared.

---

## A1. Changed-file inventory (independently derived)

From `git -C C:\Users\Administrator\mambafx status --porcelain=v1 --untracked-files=all`:

- Modified: `mambafx/server.js`
- New: `mambafx/tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs`

No other file was created or modified by C1-D. Confirmed absent from the diff: SAT source/tests,
`.env` files, `src/market_data/**`, OAuth/Deriv/strategy/stake modules, account-selection and
execution logic.

Diff hunk audit (`git diff -- server.js`): the C1-D changes are exactly four localized edits in the
`GET /api/browser/identity` route:

1. `__mfxResolveIdentityEvidenceToken()` helper added above the route;
2. a fail-closed gate added after the `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` gate;
3. `token: process.env.SUPER_AI_TRADER_TOKEN || ''` → `token: __identityToken.token`;
4. the `INVALID` reason regex extended to the verifier schema-rejection family.

All other diff hunks in `server.js` pre-date this mission (Stage 2 working-tree state); they were
not touched.

## A2. Dedicated credential used ONLY for the intended endpoint

- The only code path that reads `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` is the resolver helper; the value
  is passed only to `AccountIdentityBroker({ token })`.
- The broker attaches `Authorization: Bearer <token>` only on its `GET /v1/browser/identity-evidence`
  request (confirmed by the fake-SAT recording in test 1 and by broker source review).
- No other call site receives the dedicated token (grep of MFX source: only `server.js` references it).

## A3. No fallback credentials

- The resolver reads ONLY `MAMBAFX_IDENTITY_EVIDENCE_TOKEN`; no `||`-fallback to
  `SUPER_AI_TRADER_TOKEN`, `MAMBAFX_API_TOKEN`, `ACCOUNT_SELECTION_INTENT_SECRET` or
  `DERIV_IDENTITY_EVIDENCE_SECRET`.
- Route-region audit: those other names appear only inside an explanatory comment, never in code.
- Fail-closed gate runs BEFORE the broker is constructed: missing/empty/malformed → zero SAT requests
  (tests 2, 3, 4, 5, 6 assert `sat.state.requests.length === 0`).
- On a SAT 401/403 the broker does not retry with any other credential (test 7 asserts exactly 1
  request; test 5 asserts no `Bearer <SUPER_AI_TRADER_TOKEN>`).

## A4. No secret exposure (independent checks)

- Browser-visible responses: tests 11 and 16 assert the token and the word `Bearer` never appear
  in `/api/browser/identity`, `/api/sat/config`, `/api/unified/lifecycle`, `/api/browser/status`.
- Logs/errors: test 12 asserts the token is absent from child stdout and stderr.
- Source audit: no `console.log/error/warn` line references the identity token/resolver; the helper
  never logs, never returns the value in an error, and never serializes it into a response.
- Browser assets: `git grep MAMBAFX_IDENTITY_EVIDENCE_TOKEN` matches only `server.js`, the new test
  and the docs; none in `public/`, `src/**`, HTML or client JS. The token is never passed to
  browser-side code; the response carries only the identity-evidence result object.

## A5. Browser session and CSRF protections preserved

- Test 13: unauthenticated `GET /api/browser/identity` → 401, and a Bearer-only request → 401, with
  zero SAT calls.
- Test 14: missing CSRF → 403 `invalid_csrf`; wrong CSRF (`x-mfx-sat-csrf`) → 403; cross-origin → 403;
  zero SAT calls on rejection.
- The global session CSRF (`x-mfx-csrf`) and the SAT-proxy CSRF (`x-mfx-sat-csrf`) gates were not
  modified by C1-D.

## A6. No change to MFX purchase capability

- Response flags `execution_authorized`, `purchase_capability`, `readiness_capability`,
  `deriv_account_identity` and `target_is_verified_identity` are asserted `false` / `UNAVAILABLE` in
  tests 1, 2, 8, 9, 10, 17.
- Test 17 also confirms no purchase route exists (POST `/api/purchase` → 404/401/403).
- `purchaseGate.test.mjs` regression suite passes 9/9.

## A7. No change to SAT execution authorization

- SAT source is untouched (git status for SAT shows no new C1-D file; `server.py` unchanged).
- Read-only review of SAT `server.py`: the dedicated credential is accepted only by the
  `GET /v1/browser/identity-evidence` handler (`authorized_identity_evidence` used once); all other
  auth paths still use the global token. Confirms the accepted C1-B boundary remains in force.

## A8. No change to account-selection authorization

- Test 15: account-selection route → 401 unauthenticated; dedicated token alone (no session) → 401;
  with session + CSRF the proxy proceeds using `MAMBAFX_API_TOKEN` (never the dedicated token).
- `accountSelectionIntent.test.mjs` 7/7 pass; `step6B2AccountSelectionIntentIntegration.test.mjs`
  9/9 pass.
- `ACCOUNT_SELECTION_INTENT_SECRET` is not read by the new resolver.

## A9. No changes under `src/market_data/**`, no `.env` changes

- `src/market_data/` is untracked pre-existing and shows no status/diff from this mission.
- Both `.env` files keep their pre-mission last-write time (2026-12-31T19:45Z); neither was written.
  The dedicated credential remains present once in each file, Git-ignored and untracked.
- Test isolation note: the harness sets the token variables explicitly to `''` in the child env
  (explicit empty ≠ undefined, so `loadLocalEnvFile()` does not override it) — the live `.env` was
  neither read into assertions nor modified.

## A10. No process restart or runtime activation

- SAT PID 30520 (127.0.0.1:8765) and MambaFX PID 24820 (127.0.0.1:8787) are still running with their
  original start times (15:43 and 15:59 local, before this session).
- `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` remains undefined in both `.env` files (disabled); the route's
  disabled-gate safety test confirms `DISABLED` with zero SAT calls.
- No authenticated request was sent to the running SAT service; the test harness uses only a local
  fake SAT on ephemeral loopback ports.

## A11. Test evidence (freshly re-run during this audit)

| Run | Result |
|---|---|
| `node --test tests/integration/step6Stage2C1DIdentityEvidenceCredential.test.mjs` | 18 tests, 18 pass, 0 fail |
| `node --test tests/integration/*.test.mjs` | 455 tests, 452 pass, 3 fail (all pre-existing) |
| `tests/auth/phase484Auth.test.mjs` | 18/18 pass |
| `tests/integration/satProxy.test.mjs` | 18/18 pass |
| `tests/integration/accountSelectionIntent.test.mjs` | 7/7 pass |
| `tests/integration/purchaseGate.test.mjs` | 9/9 pass |
| `tests/integration/step6P4ServerSideIntentSigning.test.mjs` | 11/11 pass |
| `tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` | 9/9 pass |
| `tests/integration/step6Stage2BrowserOwnerClient.test.mjs` | 8/8 pass |
| `tests/integration/step6Stage4AReadinessHardening.test.mjs` | 36/36 pass |
| `tests/integration/satInstructionClient.test.mjs` | 22/22 pass |

Pre-existing failures (not caused by C1-D; reproduced with the C1-D edits reverted):
`tests/integration/step6Stage3AccountIdentity.test.mjs` — 3 failures
(`valid DEMO identity: two stable independent observations -> VERIFIED`,
`REAL account is classified REAL (not DEMO)`, `inflated stable_observation_count rejected`).
That suite imports only `accountIdentityVerifier.mjs` / `accountIdentityBroker.mjs` and never loads
`server.js`, so it cannot be affected by C1-D.

## A12. Git preservation evidence

- SAT: branch `step3-sat-contract-compatibility`, HEAD `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f`,
  unchanged; working-tree counts unchanged by this mission (modified 10, untracked 294, staged 0).
- MambaFX: branch `step2-mambafx-orchestrator-integration`, HEAD
  `50a700b014e96a36346b319676c1262824340c06`, unchanged; all pre-existing working-tree changes
  preserved; exactly one modified file (`server.js`) and one new test file were added by this mission.
- No stage, commit, push, merge, rebase, branch change or destructive git operation was performed.

## A13. Audit findings (residual risks / notes)

1. The `INVALID` regex extension is additive classification only; it does not alter signature/HMAC
   verification, which remains unchanged in `accountIdentityVerifier.mjs`.
2. `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` stays disabled — the live running MambaFX process has NOT
   loaded the credential; activation is C1-G and needs separate authorization.
3. External Deriv identity-attestation blocker remains OPEN (unchanged).
4. 3 pre-existing unrelated failures in `step6Stage3AccountIdentity.test.mjs`.
5. The reconstruction of the exact pre-edit `server.js` SHA-256 is derived by reversing the four
   C1-D edits; the pre-edit working file was itself uncommitted Stage 2 work.

## A14. FORMAL VERDICT

**A — ACCEPTED**

C1-D meets the mission requirements. No corrective work is required. C1-G remains unauthorized;
the services were not restarted and the feature was not activated.

---

*End of C1-D independent acceptance audit.*
