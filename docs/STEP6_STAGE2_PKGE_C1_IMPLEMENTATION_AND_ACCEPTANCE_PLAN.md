# STEP 6 — STAGE 2 — PKG-E C1 — IMPLEMENTATION AND ACCEPTANCE PLAN

**Phase:** DESIGN-ONLY (no implementation)
**Date:** 2026-12-31
**Companion docs:** `…C1_READ_ONLY_CREDENTIAL_IMPLEMENTATION_SPECIFICATION.md`, `…C1_SECURITY_AND_AUTHORIZATION_CONTRACT.md`

**VERDICT: B — PARTIALLY VERIFIED** (plan is complete and grounded; secret-store dependency unresolved).

---

## 1. Staged implementation sequence (each stage = separate authorization, STOP after each)

| Stage | Purpose | Deliverables | Gate |
|---|---|---|---|
| **C1-A** | SAT read-only credential contract | doc: contract (this set) | operator authorisation before C1-B |
| **C1-B** | SAT endpoint-specific authorization | change `server.py` (auth method + route branch + config load); SAT tests 1–12; regression | independent audit, A/B/C verdict |
| **C1-C** | Credential lifecycle & secure provisioning | operator decision on storage (env vs secret store); provisioning procedure; rotation/revocation docs | authorisation for provisioning |
| **C1-D** | MFX server-side integration | change `server.js` route env name; MFX tests 13–20 | independent audit |
| **C1-E** | Security + regression testing | full matrix 1–26 + existing suites; report commands/exit codes | pass |
| **C1-F** | Independent read-only acceptance audit | audit doc, verdict A required | A |
| **C1-G** | Separately authorised controlled runtime activation | enable `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`, restart MFX (+SAT), runtime HTTP verification | explicit operator authorisation |

Each stage: pre-implementation audit → explicit authorisation → implementation report → focused tests → regression tests → independent acceptance audit → formal verdict → STOP.
**No stage may silently authorise the next.**

---

## 2. File change inventory (future; NOT implemented)

| File | Proposed change | Why | Regression risk | Tests |
|---|---|---|---|---|
| `C:\Users\Administrator\super-ai-trader\super_ai_trader\server.py` — new `authorized_identity_evidence(self)` near 385–399 | dedicated-token constant-time check | C1 endpoint-level auth | none if separate from `authorized`/`authorized_source` | 1–12 |
| `…server.py` — route branch line ~475 | call new method instead of `self.authorized()` | scope | must keep global-route behaviour untouched | 7 |
| `…server.py` — token load ~337–341 | add `identity_evidence_token` from `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` | load | fail-closed if absent | 9, 11 |
| `…server.py` — optional: `_IDENTITY_EVIDENCE_ROUTE` unchanged (80) | no change | — | — | — |
| `C:\Users\Administrator\mambafx\server.js` — PKG-D route ~517–519 | read `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` instead of `SUPER_AI_TRADER_TOKEN`; keep loopback default | source credential | stay server-side; never echo | 13–20 |
| `C:\Users\Administrator\mambafx\src\integration\accountIdentityBroker.mjs` — no change expected | (verify token param still generic) | reuse | none | 21, 23, 24 |
| `C:\Users\Administrator\super-ai-trader\.env` | add `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (operator) | provisioning | secret handling | n/a |
| `C:\Users\Administrator\mambafx\.env` | add `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` (operator) | provisioning | secret handling | n/a |
| `C:\Users\Administrator\super-ai-trader\tests\…` (exact new filename NOT VERIFIED) | SAT auth tests 1–12 | verification | — | 1–12 |
| `C:\Users\Administrator\mambafx\tests\…` (new file, name TBD, NOT VERIFIED) | MFX tests 13–20 | verification | — | 13–20 |
| `…\docs\` (both repos) | record implementation + audits | traceability | none | — |

No other files. **No modification of `src/market_data/**`.**

**NOT VERIFIED:** exact future new test filenames; exact SAT test framework invocation (pytest assumed; not verified in this design-only pass).

---

## 3. Rollback & failure containment

| Scenario | Procedure (no destructive Git) |
|---|---|
| Revoke new credential | remove `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` from both `.env`; restart both; old token → 401 |
| MFX back to disabled | unset `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` (or remove) + restart MFX → route returns `state: DISABLED` |
| SAT disable new auth | revert the `authorized_identity_evidence` route branch (code revert by patch, not `git reset`) → identity-evidence falls back to its prior behaviour (operator may set global-only or fail-closed) |
| Partial deployment (SAT updated, MFX not; or vice-versa) | safe: MFX `UNAVAILABLE/missing_token` or 401; no fallback; fix both then retest |
| Prevent fallback to global token | design ensures `authorized_identity_evidence()` has **no** global fallback; `authorized()` untouched; audit asserts |
| Preserve `MAMBAFX_API_TOKEN` | `source_tokens` and `authorized_source` unchanged; regression test 8 (still 401 on identity-evidence) |
| Verify execution authority unchanged | check `execution_enabled:false` health; grep no new route calls `authorized_identity_evidence`; run tests 2–6 (all 401); capability flags false |

Rollback never requires `git reset/clean/checkout/restore/stash/rebase` — changes are plain edits that can be reverted by re-editing or by a documented patch.

---

## 4. Unresolved dependencies
1. **Secret storage** — no secret manager exists; `.env` is plaintext (documented weakness). Decision: accept for localhost, or install secret manager (new authorised work).
2. **Global-token acceptance on identity-evidence** — decide whether to remove it (recommended) or keep for SAT-internal use.
3. **Exact new test file names** — NOT VERIFIED (design-only).
4. **Provisioner identity** — operator.

---

## 5. Required explicit future authorizations
1. C1-B: authorise SAT source change (auth method + route branch + config load).
2. C1-C: authorise credential generation + provisioning into both `.env` (or a chosen secret store).
3. C1-D: authorise MFX `server.js` env-name change.
4. C1-G: authorise restart of SAT and MFX + setting `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`.
5. Any change to global token / removal of its acceptance on identity-evidence.
6. Any secret manager installation (if chosen).

---

## 6. Preservation evidence (this design-only mission)
| Item | Before | After |
|---|---|---|
| MFX HEAD | `50a700b014e96a36346b319676c1262824340c06` | same |
| SAT HEAD | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | same |
| MFX modified / untracked | 37 / 217 | same |
| SAT modified / untracked | 10 / 286 | same |
| MFX pid | 24820 (15:59:11) | same — not restarted |
| SAT pid | 30520 (15:43:11) | same — not restarted |
| `MAMBAFX_IDENTITY_EVIDENCE_ENABLED` / `MAMBAFX_ACCOUNT_SELECTION_ENABLED` | unset / unset | same |
| `src/market_data/**` | unchanged | unchanged |
| Git ops | none | none |
| Identity DB | absent | absent |

---

## 7. Evidence (read-only)
Source citations: `server.py` 80,118,337–341,385–399,471–481,536,564,588,626,667,823–847; `server.js` PKG-D route; `accountIdentityBroker.mjs` 63–96.
Live: MFX identity 401 unauth; SAT identity-evidence 401/200 as reported; SAT health exec disabled.
No secret printed; **no tests executed (design-only)** — the 26-case matrix is specified, not run.

---

## 8. Final statement

**Design-only. No implementation, no credential generated/provisioned, no config change, no restart, no flag enabled.**
**Verdict: B — PARTIALLY VERIFIED** (spec complete and grounded; secret-store dependency unresolved).
`DERIV-AUTH-ACCOUNT-BINDING-001` = **OPEN — EXTERNAL**; REAL disabled; no execution/purchase. **STOP for operator review and authorisation.**