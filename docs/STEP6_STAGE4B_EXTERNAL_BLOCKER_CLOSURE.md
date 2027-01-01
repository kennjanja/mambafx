# STEP 6 — STAGE 4B
## FORMAL EXTERNAL BLOCKER CLOSURE
### `DERIV-AUTH-ACCOUNT-BINDING-001` — STAGE 4B DISPOSITION

**Date:** 2026-12-31
**Type:** controlled, evidence-based, documentation-only closure. No source, test,
configuration, schema, dependency, credential, browser profile or database was
modified. No Git operation (reset, clean, checkout, restore, stash, add, commit,
push, merge, rebase) was performed. No execution flag was changed. No trade,
proposal, purchase or live Deriv session was initiated.
**Repos:**
- SAT: `C:\Users\Administrator\super-ai-trader`
- MambaFX: `C:\Users\Administrator\mambafx`

---

## 1. Executive summary

Stage 4B was assessed in a strictly read-only architecture audit and returned
verdict **B — PARTIALLY FEASIBLE** with the authoritative Deriv identity binding
externally blocked. This closure formally records that disposition. It does
**not** resolve the blocker, does **not** reclassify verdict B as A, and does
**not** authorize Stage 4B implementation or any later stage.

- Internal readiness *infrastructure* is implemented and independently audited
  (Stage 4A, including corrective F-1): evidence carrier integrity, session and
  generation binding, account/type/currency comparison, OAuth enumeration,
  BrowserOwner observation, revocation/expiry, and restart/switch/disconnect
  recovery are **COMPLETE AND VERIFIED**.
- **Independent authoritative Deriv account identity attestation is BLOCKED.**
  No mechanism available in this environment binds the account authenticated
  through MambaFX's existing OAuth capability to the account active in the
  BrowserOwner-controlled DTrader session.
- Because that attestation is the authority a genuine production readiness
  verifier would have to rely on, production readiness capability issuance
  remains **GUARDED AND BLOCKED**.
- **No safe internal implementation remains.** Every candidate workaround was
  evaluated and rejected because it would either duplicate accepted work or
  manufacture a false impression of verified identity.
- Stage 4B is formally closed as **externally blocked**; Stage 6.5 and later
  stages are explicitly **not authorized**.

---

## 2. Stage 4B original architecture audit verdict

The original Stage 4B architecture and feasibility audit is:
`docs/STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md`

- Verdict: **B — PARTIALLY FEASIBLE**.
- Authoritative Deriv identity binding: externally blocked
  (`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`).
- Recommendation in that audit: close Stage 4B as externally blocked rather
  than introduce code that could imply verified identity.

That verdict is preserved. This closure documents the disposition of the
outstanding external blocker; it does **not** upgrade verdict B to verdict A.

---

## 3. Repository baseline and preservation evidence

Recorded at pre-flight, before any write by this closure:

| Repo | Root | Branch | HEAD | Staged | Modified tracked | Untracked |
| --- | --- | --- | --- | --- | --- | --- |
| SAT | `C:\Users\Administrator\super-ai-trader` | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 8 | 101 |
| MambaFX | `C:\Users\Administrator\mambafx` | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 36 | 100 |

SAT modified tracked files at pre-flight (all preserved, none touched):
`super_ai_trader/browser.py`, `super_ai_trader/desktop.py`,
`super_ai_trader/gui/services.py`, `super_ai_trader/lifecycle.py`,
`super_ai_trader/server.py`, `super_ai_trader/step2_contract.py`,
`super_ai_trader/store.py`, `tests/test_step2_preparation_contract.py`.

MambaFX modified tracked files at pre-flight (all preserved, none touched):
`index.html`, `server.js`, `src/analysis/sosSowPage.js`,
`src/analysis/tradeSignalPage.js`, `src/consec/consecAlert.js`, `src/index.js`,
`src/integration/preparationInstructionAdapter.mjs`,
`src/integration/preparationOrchestrator.mjs`,
`src/integration/satInstructionClient.mjs`, `src/integration/satProxy.js`,
`src/ldpe/evaluation/collector.mjs`, `src/ldpe/evaluation/data.mjs`,
`src/preparation/fingerprint/configurationFingerprint.mjs`,
`src/preparation/manager/preparationManager.mjs`,
`src/preparation/models/instructionSchema.mjs`,
`src/preparation/readiness/readinessVerifier.mjs`, and 20 test files under
`tests/backend`, `tests/integration`, `tests/preparation`, `tests/trading`.

Preservation: every modified tracked file and every untracked file present at
pre-flight remains present and unmodified by this closure. The only new file
created is this closure report, in each repository:
`docs/STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`.

Existing reports preserved (identical in both repos, pre-flight SHA-256 / size):

| Report | SHA-256 | Bytes |
| --- | --- | --- |
| `STEP6_STAGE4B_PRODUCTION_READINESS_VERIFIER_INTEGRATION_ARCHITECTURE_AUDIT.md` | `D55CC603F0FAFC55D08F7299D198F1E5624E255D8648B4CC7888D1F0EC0E0325` | 43,363 |
| `STEP6_STAGE4A_SAFE_PRODUCTION_READINESS_INFRASTRUCTURE_FINAL_ACCEPTANCE_AUDIT.md` | `A4C8CC6CB086E27CB599A8499A5595DFC8CC7B0BB41B7E0C8E44641B4CBD750C` | 10,879 |
| `STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md` | `F9F0EBA27BE00B3EAF3C5EBACA7BC3B0B3231BF4B82B660899E97C1C79A1FD71` | 8,636 |
| `STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md` | `8472231193172B6E626A9608FFC6FBDB4404EE4ED4184006B4639ECE260613B2` | 13,729 |

Relevant Stage 3A–3D acceptance evidence present in both repos (preserved):
`STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_ARCHITECTURE_AUDIT.md`,
`STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_A_FINAL_ACCEPTANCE_AUDIT.md`,
`STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_B_FINAL_ACCEPTANCE_AUDIT.md`,
`STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_C_FINAL_ACCEPTANCE_AUDIT.md`,
`STEP6_STAGE3_ACCOUNT_SYNCHRONIZATION_STAGE_D_FINAL_ACCEPTANCE_AUDIT.md`,
`STEP6_STAGE3_FINAL_ACCEPTANCE_AUDIT.md`,
`STEP6_STAGE3_CORRECTIVE_FINAL_ACCEPTANCE_AUDIT.md`,
`STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md`, and the Stage 3
implementation reports.

---

## 4. Technical evidence classifications A–J

Re-examined against the current source (read-only), not merely against earlier
reports.

| # | Component | Classification | Source evidence |
| --- | --- | --- | --- |
| A | Evidence carrier integrity — HMAC-SHA256, closed schema, freshness, TTL/skew, replay, revocation | **COMPLETE** | `super_ai_trader/account_identity_evidence.py`: `sign_evidence_payload` (:157), `verify_evidence_signature` (:165), `validate_evidence_schema` (:181), `SECRET_ENV`/`MIN_SECRET_LENGTH=32` (:64–65), `DEFAULT_TTL_MS=30_000` (:68), `DEFAULT_MAX_SKEW_MS=5_000` (:72), `REQUIRED_STABLE_OBSERVATIONS=2` (:81), durable store with `revoke_session`/`is_session_revoked`/`is_account_revoked`/`get_anchor` (:395/:438/:451/:465). Node mirror: `src/integration/accountIdentityVerifier.mjs` (`validateEvidenceSchema`, `IdentityEvidenceStore`, `AccountIdentityVerifier.verify`). |
| B | BrowserOwner owner/session-generation binding | **COMPLETE** | `browser_owner.py` `owner_id`, `generation`, monotonic `_seq`; `observe_account_identity` embeds `owner_id`/`session_generation`/`observation_seq`; issuer anchor and verifier anchor compare both and revoke on generation change; `_degrade()` revokes identity evidence on disconnect. |
| C | Exact account ID, account type and currency comparison | **COMPLETE** | `account_evidence.account_mode_evidence` (DOM=DEMO ∧ API=DEMO ∧ login match → DEMO; REAL decisive; mismatch → CONTRADICTORY); Stage 3B two-stable comparison; `checkPreparationBinding` exact comparisons; **Stage 4A F-1 strict primitive-type validation** verified at `accountIdentityVerifier.mjs:313–321` (`isStr = (v) => typeof v === 'string'`, `isInt = (v) => Number.isInteger(v)`, `preparation_binding_malformed:<field>`), with exact comparisons at `:339/:346/:352`. File SHA-256 `726441D86A436E52DB22BD82187445142684835B1DDB6FBBBC3C586C41EC3343` (26,477 B) — matches the accepted F-1 audit. |
| D | MambaFX OAuth account enumeration and signed account-selection intent | **COMPLETE** | `mambafx/src/index.js` `meAccounts()` enumerates via the existing OAuth bearer against the Deriv options accounts listing; Worker session record has no selected-account field. SAT `account_selection_intent.py` records a signed **intent** (a request) with nonce replay protection and atomic durable pending target. |
| E | BrowserOwner account observation | **COMPLETE** | `browser_owner.py` `observe_account_identity` / masked display and session observations; SAT `GET /v1/browser/*` read-only observation routes; BrowserOwner is the single server-owned browser. |
| F | Independent authoritative Deriv account identity attestation | **BLOCKED** | No Deriv-supported, independently verifiable attestation binds the MambaFX-OAuth-authenticated account to the account active in the BrowserOwner DTrader session (see §5). `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`. |
| G | Production readiness capability issuance | **GUARDED AND BLOCKED by F** | `productionReadinessGuard.mjs` (SHA-256 `9381C9D8B9DB57FC6DAE4826FCDA2A2E1CF204C900FB411D5B3589ACEB6DEB82`, 11,119 B): no exported generic capability issuer; module-private branded capability; production refuses mocks/clones/proxies; `preparationManager.mjs` production resolution and mock-evidence rejection. No genuine verifier can be minted because F is unavailable. |
| H | Preparation binding | **STRUCTURALLY IMPLEMENTED; authoritative identity binding BLOCKED** | Preparation fingerprint (`configurationFingerprint.mjs`), preparation-scope binding (`preparation_id`/`preparation_fingerprint`/`contract_family`/`execution_attempt_id`), owner/generation binding, exact account/type/currency binding are implemented. They bind to a **browser-derived** identity, so authoritative identity binding remains blocked by F. |
| I | Revocation and expiry | **COMPLETE** | Durable revocations (session/account/evidence), anchors, TTL/skew/staleness, replay detection, `evidence_expired`, `session_changed_between_observations`, `account_switched_between_observations`; `_degrade()` on disconnect. |
| J | Restart, account-switch and browser-disconnect recovery | **COMPLETE** | Stage 3D `account_selection_recovery.py` (`recover_on_startup`, `reconcile_current`, interrupted operations never promoted); `account_selection.py` supersede/cooldown; `browser_owner._degrade()`; Stage 4 `account_sync_orchestrator.py` read-only sync status. |

**Classification discipline:** an observation, a signed intent, an HMAC carrier,
or a stable browser session is **not** independent Deriv identity attestation.
Only F would be that attestation, and F is BLOCKED. This closure does not
reclassify any of the above to COMPLETE by equating the first five with the
sixth.

---

## 5. External dependency `DERIV-AUTH-ACCOUNT-BINDING-001`

**Dependency ID:** `DERIV-AUTH-ACCOUNT-BINDING-001`
**Status:** **OPEN — EXTERNAL**

**Description:** a Deriv-supported, independently verifiable mechanism that
cryptographically binds the authenticated Deriv account identity to the exact
account active in the existing BrowserOwner session, without a second Deriv
connection. The dependency is external to this repository pair — it is a Deriv
product/API capability (and/or an approved least-privilege identity credential
plus trusted channel), not a code-change or configuration-value gap inside
MambaFX/SAT.

### 5.1 Why existing mechanisms cannot independently prove the required relationship

The required relationship is that the account selected/authenticated through
MambaFX's **existing OAuth session** is the same account **authenticated in the
BrowserOwner-controlled DTrader session**, with the exact account ID, account
type (DEMO/REAL) and currency authoritatively bound across those two separate
authentication contexts.

Existing mechanisms do not establish this because:

1. **Separate authentication contexts.** The MambaFX OAuth path enumerates
   accounts through the Deriv options accounts endpoint using an OAuth bearer
   credential; the BrowserOwner reads the DTrader page's own active-login
   indicator and a same-origin cookie-authenticated account record. Different
   host, different credential class, different session. There is no documented
   mutual authentication, challenge-response or shared-session mechanism that
   links them.
2. **OAuth enumeration has no selection concept.** The enumeration returns the
   accounts owned by the credential and does not identify which account is
   active in a separate browser session. The Worker session record carries no
   selected-account field.
3. **No read-only identity attestation exists.** Published OAuth scope
   capability does not provide an independently verifiable active-account
   identity attestation; there is no identity-only scope usable by SAT.
4. **The trading channel cannot be repurposed.** Account-scoped OTP/WebSocket
   channels are a trading channel with a caller-supplied account id; using them
   would not prove browser selection and would add a second Deriv connection,
   which the architecture prohibits.
5. **No independent identity credential in SAT.** SAT holds no Deriv identity
   credential beyond the single existing integration; no read-only identity
   scope is documented.
6. **The evidence channel cannot create a relationship absent from its source.**
   The SAT→MambaFX evidence channel verifies *authority of the record* (that SAT
   signed this observation), not *authority of identity* (that Deriv attests
   this account). The record's identity is browser-derived.

The blockers are recorded in full in
`docs/STEP6_STAGE3_EXTERNAL_DEPENDENCY_REGISTER_AND_CLOSURE.md` §3 (blockers
1–7); this closure preserves them.

### 5.2 Distinctions that must not be conflated

| Concept | What it establishes | What it does NOT establish |
| --- | --- | --- |
| **OAuth account enumeration** | Which accounts the existing OAuth credential knows about (a list). | Which account is active in the BrowserOwner DTrader session; that the browser session is bound to the OAuth identity. |
| **Account-selection intent** | A signed *request* for a target account (Stage 3A), durable and replay-protected. | That the target is the authenticated identity, or that the browser switched. |
| **BrowserOwner observation** | What the DTrader page displays / exposes in its own authenticated context, captured read-only. | That the page session is bound to the OAuth identity; independent Deriv attestation. |
| **HMAC carrier integrity** | That SAT produced this record (provenance between trusted components). | Deriv identity; that the identity in the record is authoritative. |
| **Stable session/generation evidence** | Two independent stable observations with owner_id/generation binding and monotonic sequence. | Deriv identity attestation; stability is agreement, not independent attestation. |
| **Authoritative Deriv identity attestation** | An independently verifiable, Deriv-supported statement binding the OAuth-selected account to the BrowserOwner DTrader authenticated account, including exact account ID, account type and currency. | — (this is the missing capability, F). |

None of the first five constitutes the sixth. This closure does not claim
otherwise.

---

## 6. Why no safe internal implementation remains

Production readiness must continue to fail closed. The following would not be
safe or acceptable, and none is implemented, planned or authorized:

| Unacceptable approach | Why it is unacceptable |
| --- | --- |
| Treating browser DOM values as authoritative identity proof. | DOM values are rendered by the page the BrowserOwner drives; they prove display, not Deriv-authenticated identity, and can be substituted by a different owned account. |
| Treating BrowserOwner observations as independent Deriv attestation. | The observation is produced in the browser's own authentication context, which is not bound to the OAuth identity; it is evidence of what the browser session shows, not of who Deriv says the session is. |
| Promoting HMAC evidence into identity attestation. | HMAC proves carrier provenance (SAT signed this record) — not that Deriv attests the identity. |
| Issuing a genuine readiness capability without authoritative identity. | Would assert verified identity the system cannot establish; would weaken the trust boundary and risk wrong-account execution. |
| Adding a public or generic capability issuer. | Would let arbitrary code mint a "genuine" verifier without an authoritative identity source; destroys forgery resistance and the single validation boundary. |
| Using a second Deriv OAuth or market-data connection contrary to the architecture. | Prohibited by the architecture and by the single-connection invariant; a second connection would not by itself prove selection in the existing browser session. |
| Introducing an unverified identity proxy or workaround. | Any proxy that asserts identity without Derivat attestation is, by construction, a false identity claim. |

Consequences recorded:
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- `execution_authorized = false`; `purchase_capability = false`; no production
  readiness capability is issued.
- The readiness guard has no exported generic issuer, keeps its capability
  module-private, refuses mocks in production, and reports UNAVAILABLE when no
  genuine verifier exists.
- The existing readiness/infrastructure boundary is the correct fail-closed
  posture while `DERIV-AUTH-ACCOUNT-BINDING-001` is open.

---

## 7. Security and execution invariants (verified and maintained)

- MambaFX remains the user-facing application.
- SAT remains the sole execution authority (`execution.EXECUTION_ENABLED = False`).
- The existing MambaFX OAuth/API integration remains the account integration
  (no second OAuth integration).
- No second Deriv market-data connection; `src/market_data/**` remains untouched.
- Legacy MambaFX purchase routes remain fenced (retired).
- PREPARE and READY are not execution authority.
- Strategy stake ownership remains unchanged.
- No global stake caps or daily loss limits are introduced.
- UNCERTAIN purchases are never automatically retried.
- SAT remains disarmed.
- Genuine DEMO execution remains disabled.
- REAL execution remains disabled.
- No legacy purchase path; no strategy-owned browser control; no auto-retry of
  UNCERTAIN.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`.
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`.
- `execution_authorized = false`; `purchase_capability = false`.

---

## 8. Explicit non-authorization of Stage 6.5 and later stages

This closure does **not** authorize:
- Stage 6.5 or any later roadmap stage.
- Any implementation of an identity mechanism, workaround or proxy.
- Enabling DEMO or REAL execution.
- Issuing, minting or accepting a production readiness capability.
- Provisioning the evidence signing secret to mask the binding gap.
- Any live browser switching, trading, proposal or purchase.

Stage 4B is formally closed as externally blocked. Subsequent stages must not
begin without separate authorization and without the dependency being reopened
under §9.

---

## 9. Exact reopening criteria

Stage 4B may only be reopened when **all** of the following hold:

1. A documented Deriv-supported authoritative identity-binding mechanism becomes
   available.
2. The mechanism securely binds the existing MambaFX OAuth-selected account to
   the BrowserOwner DTrader authenticated account.
3. Exact account ID, account type (DEMO/REAL) and currency can be independently
   verified.
4. The mechanism is compatible with the existing MambaFX OAuth/API architecture.
5. It does not create a second Deriv market-data or OAuth connection.
6. Security, freshness, replay, revocation and session-generation requirements
   are independently testable and demonstrated.
7. An updated architecture audit approves the mechanism.

Until then, Stage 4B remains externally blocked and production readiness
remains UNAVAILABLE.

---

## 10. Formal Stage 4B disposition

**STAGE 4B — ARCHITECTURE ASSESSMENT DOCUMENTED; IMPLEMENTATION BLOCKED BY
EXTERNAL DERIV IDENTITY-ATTESTATION DEPENDENCY.**

- The original Stage 4B verdict **B — PARTIALLY FEASIBLE** stands and is not
  reclassified.
- Internal infrastructure (Stage 4A + F-1; Stage 3A–3D) is complete and
  verified; the remaining requirement is externally dependent.
- No safe internal implementation remains; no code was added.

---

## 11. SHA-256 and file-size evidence

This closure report exists byte-identically at:
- `C:\Users\Administrator\mambafx\docs\STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`

Identity of the two copies was verified after writing with
`Get-FileHash -Algorithm SHA256` and file `Length`: identical digest and byte
size in both repositories. The verification was performed as a separate
read-only audit pass (see the audit transcript); the digest is intentionally
not embedded in this file so the two copies remain byte-identical.