# STEP 6 — STAGE 1 — POST-RESTART AUTHENTICATED DEMO EVIDENCE VERIFICATION

## INDEPENDENT READ-ONLY ACCEPTANCE AUDIT

**Date:** 2026-12-31
**Audit type:** Fresh, strictly read-only and independent — the auditor
re-queried the live endpoints, re-inspected the read-only SQLite copies,
re-validated the actual evidence with the approved validators, re-ran the
focused tests, and re-checked Git state; the implementer's report was not
taken on trust.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
> No credential, cookie, token, signing secret or session identifier is
> included in this report.
---

## 1. Formal verdict

### **B — PARTIALLY VERIFIED**

The BrowserOwner-managed DTrader **DEMO session is present** (`session_present:
true`, `url_host: dtrader.deriv.com`, `account_mode: DEMO` verified, `currency:
USD`, owner `abe0445f…`, generation 1), generation 0 is revoked and generation 1
is not revoked, all safety invariants hold, and no trading action occurred.
However, a required evidence condition is **not verified**: the signed
identity evidence is **not ACTIVE**. `GET /v1/browser/identity-evidence`
returns an **UNSIGNED `UNAVAILABLE`** record with `provenance:
unavailable:signing_secret_unavailable` because `DERIV_IDENTITY_EVIDENCE_SECRET`
is not configured in SAT. In addition, the login id is not observable through any
read-only endpoint (`login_present: false`, `login_id_masked: null`, evidence
`login_id: UNAVAILABLE`), and `health` (`home.deriv.com`) vs `dtrader-config`
(`dtrader.deriv.com`) disagree on the observed host.
This is **not** a safety violation and **not** a defect in the fail-closed
logic; it is an unconfigured signing secret plus incomplete session
observation. Hence **B**, not C
---

## 2. Independent verification method

Read-only HTTP probes on `127.0.0.1:8765` with the local bearer token from
`.env` (token never displayed), repeated 3× for consistency; process/port
inspection; read-only SQLite copies in `%TEMP%` (originals untouched);
`schema`/`signature` validation via `super_ai_trader/account_identity_evidence`;
independent pytest runs; `git` state in both repos. No source/config/database
change; no restart, navigation, intent or account switch by the auditor
---

## 3. Environment — confirmed unchanged

| Check | Independent evidence | Result |
| --- | --- | --- |
| SAT | pid 1644, `python.exe -m super_ai_trader`, 127.0.0.1:8765 LISTEN | **CONFIRMED** |
| MambaFX | pid 39668, `node.exe server.js`, 127.0.0.1:8787 LISTEN | **CONFIRMED** |
| BrowserOwner | pid 13928 Playwright Firefox, profile `deriv-browser-profile` | **CONFIRMED** |
| owner_id | `abe0445f784540eeaa680ac82f6c3a56` | **CONFIRMED matches** |
| generation | **1** | **CONFIRMED matches** |
| state | RUNNING, `enabled: true`, `connected: true`, `read_only: true`, `purchase_capability: false` | **CONFIRMED** |

---

## 4. Session and DTrader host — confirmed present, with two observations gaps

| Check | Independent observation | Result |
| --- | --- | --- |
| session present | `session_present: true` (3/3 samples) | **CONFIRMED** |
| login present | `login_present: false`, `login_id_masked: null` (3/3 samples) | **NOT OBSERVED** |
| DTrader host | `/v1/browser/dtrader-config` → `url_host: dtrader.deriv.com`, `dom_present: true` | **CONFIRMED DTrader** |
| health host | `/v1/browser/health` → `url_host: home.deriv.com` | **CONFIRMED but inconsistent with dtrader-config** |
| DEMO | `/v1/browser/account-display` → `account_mode: DEMO`, `account_mode_verified: true` | **CONFIRMED** |
| currency | `currency: USD` (3/3 samples) | **CONFIRMED valid** |
| login id consistency | absent everywhere (`null`/`UNAVAILABLE`); no conflicting identities | **ID NOT PRESENT** |
No conflicting identity observations exist; the login id is simply unavailable
in every read-only endpoint.

---

## 5. Identity evidence — confirmed UNAVAILABLE (fail-closed)

| Check | Independent observation | Result |
| --- | --- | --- |
| evidence status | `session_status: UNAVAILABLE` | **FAIL (not ACTIVE)** |
| owner/gen binding | `abe0445f…`, `session_generation: 1` | **CONFIRMED bound** |
| freshness | `observed_at_ms` current; `expires_at_ms − observed_at_ms = 30 000 ms`; fresh at check | **CONFIRMED fresh (UNAVAILABLE record)** |
| schema validation | `validate_evidence_schema` → `(True, "ok")` | **CONFIRMED valid** |
| signature verification | all-zero 64-char placeholder; `verify_evidence_signature` → `False`; `evidence_secret()` length 0 | **FAIL (unsigned)** |
| not UNSIGNED/all-zero | **is** the all-zero placeholder | **FAIL** |
| provenance | `unavailable:signing_secret_unavailable` | **fail-closed, not ACTIVE** |
| gen 1 not revoked | no revocation row for `abe0445f…:1` | **CONFIRMED** |
| gen 0 revoked | `abe0445f…:0` `session_generation_reset` (14:34:46.506) | **CONFIRMED** |
| stale-gen evidence accepted | `identity_evidence` table 0 rows | **NONE** |
**Exact blocker:** SAT has no `DERIV_IDENTITY_EVIDENCE_SECRET` (absent from
`.env` and the process env), so `IdentityEvidenceIssuer.issue()` returns
`_bad("signing_secret_unavailable")`. Verified in source lines 718–720 and in
`evidence_secret()` → length 0. No evidence was manufactured, inserted or
repaired; no secret configured.
**Observation vs attestation:** ACTIVE observational evidence is **not**
authoritative Deriv identity attestation. `DERIV-AUTH-ACCOUNT-BINDING-001`
remains **OPEN — EXTERNAL**; no MambaFX OAuth ↔ BrowserOwner DTrader
cryptographic binding is claimed (and could not be, since evidence is unsigned).

---

## 6. Revocation store — confirmed (read-only copy)

| Subject | Reason | Status |
| --- | --- | --- |
| `abe0445f…:0` | `session_generation_reset` (2026-12-31 14:34:46.506) | **revoked** |
| `abe0445f…:1` | — | **NOT revoked** |
`identity_evidence` rows 0; `identity_observation_anchors` rows 0;
`identity_revocations` total 1878 (pre-existing test debris, untouched). No new
revocation row was created by this verification.

---

## 7. Safety and state — confirmed

| Flag / check | Value | Result |
| --- | --- | --- |
| `EXECUTION_ENABLED` | **False** (`/health`: `execution_enabled: false`) | **CONFIRMED** |
| `REAL_ENABLED` | **False** | **CONFIRMED** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** | **CONFIRMED** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** | **CONFIRMED** |
| `EXECUTION_AUTHORIZED` | **False** | **CONFIRMED** |
| `PURCHASE_CAPABILITY` | **False** | **CONFIRMED** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** | **CONFIRMED** |
| account-selection intent | `pending_account_target` 0, `selection_intent_events` 0, `selection_intent_nonces` 0, `pending_target: null` | **NONE** |
| account switch | `browser_switched: false`, `sync_status: NOT_APPLICABLE`, `sync_confirmed: false` | **NONE** |
| proposal / purchase / execution / REAL | none observed; `read_only: true`, `purchase_capability: false` | **NONE** |

---

## 8. Focused tests — independently re-run

The auditor independently executed the same three focused suite groups (7 +
9 + 5 test files respectively) and obtained the same results as the report:
**476 passed, 0 failed, exit code 0** across the three invocations
(105 passed / 8.26 s; 277 passed / 39.77 s; 94 passed / 8.51 s). Suites are mock-
or ephemeral-port only; no live Deriv interaction
---

## 9. Git preservation — confirmed

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 142 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 137 |
Unchanged before vs after; `src/market_data/**` untouched (SAT no tracked
change; MFX pre-existing `?? src/market_data/`); no destructive Git. Only the
two existing untracked report files per repository were replaced
---

## 10. Verdict rationale

**B — PARTIALLY VERIFIED.** Required session checks pass for the DEMO session
(present, DTrader host via `dtrader-config`, DEMO verified, USD, owner/gen
bound) and safety/preservation are fully satisfied. Two required evidence
conditions remain unverified: (1) the signed evidence is **not ACTIVE** and is an
all-zero **UNSIGNED** placeholder because the signing secret is unconfigured
(fail-closed by design); (2) the login id is **not present** in any read-only
observation and the host observations disagree. These are not safety-invariant
violations nor invalid evidence accepted as valid — the issuer correctly refused
— so the verdict is **B**, not A (success criteria not all met) and not C.
**To reach A:** configure `DERIV_IDENTITY_EVIDENCE_SECRET` (≥32 chars, env-only)
for SAT (and MFX) with an authorized operational change, ensure the session
observation reports a consistent host and a present login id, then re-observe
`/v1/browser/identity-evidence` expecting `ACTIVE`, bound to `abe0445f…:1`, with a
valid schema and a verifying signature (and 2 stable observations). Even then,
ACTIVE observational evidence remains **not** authoritative Deriv identity
attestation; `DERIV-AUTH-ACCOUNT-BINDING-001` stays OPEN — EXTERNAL
---

## 11. Report identity

| File | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs/STEP6_S1_POST_RESTART_AUTHENTICATED_DEMO_EVIDENCE_VERIFICATION_REPORT.md` | `A27DD73599CC3839B161940F6B25AEA26FA2A1F1416EE1E9B0D39EC67FFF5D34` | `17212` |
| MambaFX `docs/STEP6_S1_POST_RESTART_AUTHENTICATED_DEMO_EVIDENCE_VERIFICATION_REPORT.md` | `A27DD73599CC3839B161940F6B25AEA26FA2A1F1416EE1E9B0D39EC67FFF5D34` | `17212` |
Byte-identical across both repositories. This audit file is itself byte-identical
in both repositories; its own SHA-256 is recorded in the transcript (not in its
body) to keep the copies identical.

---

## 12. Stop

Stopped after this independent audit. **No Stage 2, no execution enablement, no
intent, proposal or purchase, no REAL authorization.**
