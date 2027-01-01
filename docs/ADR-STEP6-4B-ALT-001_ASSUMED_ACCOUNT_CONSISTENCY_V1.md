# ADR-STEP6-4B-ALT-001 — `ASSUMED-ACCOUNT-CONSISTENCY-V1`
## Architecture Decision Record (PROPOSED — NOT ACCEPTED)

**Status:** PROPOSED — documentation only. **Not accepted, not authorized for
implementation.**
**Date:** 2026-12-31
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**Authoritative evidence:** see §10.

---

## 1. Context

STEP 6 Stage 4B requires that the account selected through MambaFX's existing
OAuth integration and the account authenticated in SAT's BrowserOwner-controlled
DTrader session be **the same authoritative Deriv account**, with independently
verified account ID, account type (DEMO/REAL), currency, authentication context
and session continuity. This is tracked as **`DERIV-AUTH-ACCOUNT-BINDING-001`**.

- Stage 4B architecture audit verdict: **B — PARTIALLY FEASIBLE**; authoritative
  identity binding externally blocked.
- Stage 4B external-blocker closure: implemented and verified the internal
  infrastructure (evidence carrier, owner/generation binding, exact
  account/type/currency comparison, OAuth enumeration, BrowserOwner observation,
  revocation/expiry, restart/switch/disconnect recovery) and formally closed
  Stage 4B as **externally blocked**.
- Deriv identity-binding investigation: no officially documented Deriv mechanism
  establishes the cross-session identity relationship; the higher-side identity
  attestation the requirement needs is unavailable.

Status remains: **`DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`**;
**`DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`**; `execution_authorized = false`;
`purchase_capability = false`; SAT DISARMED; REAL disabled.

---

## 2. Decision proposed

Adopt a **separately named, explicitly assumption-based policy**,
**`ASSUMED-ACCOUNT-CONSISTENCY-V1`**, for **DEMO only**, under which execution
authorization may rely on **matching account observations** from:

1. MambaFX's existing OAuth-selected account; and
2. SAT BrowserOwner's observed authenticated DTrader account,

when the observations agree exactly on account ID, account type and currency and
are fresh and stable — **while explicitly recording that this is an assumption,
not verified Deriv identity**.

**This ADR does not claim that the external identity dependency is resolved.**

---

## 3. Why the original authoritative architecture remains externally blocked

The original architecture requires a Deriv-authenticated attestation that the two
authentication contexts represent the same account identity. The officially
documented Deriv surface reviewed contains none:

- OAuth 2.0 (PKCE) issues an access token with `trade`/`account_manage`/
  `application_read`/`payment` scopes — **no OIDC `id_token`, `sub`, or
  selected-account claim**;
- `GET /trading/v1/options/accounts` is an **enumeration** of owned accounts with
  no "currently selected" concept;
- `POST /trading/v1/options/accounts/{accountId}/otp` authenticates a **new**
  WebSocket for a caller-supplied account; it proves the credential can access
  that account, not what another browser session is authenticated to;
- `GET /account/v1/nickname` is user-level only; balance/portfolio/statement are
  single-session; legacy `authorize` is legacy;
- the published OpenAPI 3.1.0 contains zero occurrences of session, browser,
  challenge, attestation or selected-account.

Therefore the external dependency remains `OPEN — EXTERNAL` and
`DERIV_ACCOUNT_IDENTITY` remains `UNAVAILABLE`. See
`docs/STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md` and
`docs/STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`.

---

## 4. Proposed alternative and its exact scope

- **Name:** `ASSUMED-ACCOUNT-CONSISTENCY-V1`.
- **Scope:** DEMO only. Any extension to REAL is prohibited (§8).
- **Inputs:** target account from the existing MambaFX OAuth account-selection
  process; current DTrader account observation from BrowserOwner.
- **Validation:** strict, non-coercive normalization; exact equality of account
  ID, account type and currency; freshness/TTL/clock-skew; two independent stable
  observations; owner ID + session-generation binding; preparation ID,
  preparation fingerprint, contract family and execution-attempt binding.
- **Record:** `ASSUMED_ACCOUNT_CONSISTENCY = MATCHED` only when all checks pass,
  labelled as an observation-match assumption.
- **Invalidation:** account change, selection change, session replacement,
  generation change, disconnect, owner replacement, expiry, revocation,
  instability or supersession.
- **Purchase-time:** a fresh consistency check immediately adjacent to the DEMO
  purchase authorization boundary; no purchase authorized from an old `MATCHED`.

---

## 5. Distinction: observation agreement vs authenticated identity

| Concept | Establishes | Does not establish |
| --- | --- | --- |
| **Observation agreement** | Two independently obtained observations currently report the same account ID, type and currency | That both contexts share one Deriv account identity, ownership, or that the account cannot change |
| **Authenticated identity** | A Deriv-authoritative attestation binding the account to a credential/session | — (unavailable) |

**Matching account ID, account type and currency does not independently prove
ownership.** Two different credentials can each report the same login string; a
match is an equality of observed values, not a statement from Deriv that the two
sessions are the same account.

**HMAC establishes message integrity, not Deriv identity.** The
`account_identity_evidence.py` carrier and `accountIdentityVerifier.mjs` verify
that SAT signed a record and that it is fresh, unrevoked and unreplayed. HMAC
proves provenance between trusted components (SAT ↔ MambaFX), never that the
identity inside is authenticated by Deriv.

**Two stable observations establish consistency, not identity.** The two-stable
policy (interval ≥ 1000 ms, two consecutive independent observations) proves the
observation was stable; a consistently substituted or incorrectly-switched
session can produce two stable matching observations.

**Therefore `MATCHED` must never be represented as `VERIFIED`, `ATTESTED`,
`CONFIRMED_IDENTITY` or any equivalent.** Every record must carry:

- `establishes = observation_match`
- `does_not_establish = authoritative_deriv_identity`
- `deriv_auth_account_binding = OPEN — EXTERNAL`

---

## 6. Explicit prohibition on promotion into the genuine readiness capability

The existing module-private `GenuineReadinessVerifierCapability`
(`productionReadinessGuard.mjs`) must **not** be used to represent assumed
consistency as genuine Deriv identity. Its semantics mean "a trusted genuine
readiness verifier". `ASSUMED-ACCOUNT-CONSISTENCY-V1` must use a **separate,
explicitly named policy capability** (e.g. `AssumedAccountConsistencyCapabilityV1`),
self-describing and distinct from the genuine capability. No capability issuer
is created by this ADR.

---

## 7. DEMO vs REAL decision

| Environment | Decision | Source |
| --- | --- | --- |
| **DEMO** | May be considered under separate authorization, with explicit safeguards and accepted residual risks. Source audit Verdict **B** (technically feasible, material residual risk requiring explicit safeguards/acceptance). | `STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_ARCHITECTURE_SECURITY_AUDIT.md` §8 |
| **REAL** | **Prohibited.** Source audit Verdict **C** (technically possible but unsuitable). Extending this policy to REAL, bypassing REAL authorization gates, issuing REAL capabilities, or enabling REAL flags is prohibited. | same audit §8 |

**User-stated preference, recorded transparently:** the user expressed a
preference for bypassing identity attestation for both DEMO and REAL. The
architecture/security audit reached different conclusions: **DEMO Verdict B,
REAL Verdict C**. This ADR records that preference but does **not** represent it
as technical approval or accepted risk. The technical conclusion governs; the user
must explicitly accept or reject the DEMO residual risks in the acceptance package.

---

## 8. Mandatory DEMO policy boundaries (proposed)

1. Separate policy/capability identity (`ASSUMED-ACCOUNT-CONSISTENCY-V1`).
2. Never issue or impersonate `genuine-readiness-verifier-v1`.
3. Every record distinguishes `establishes=observation_match`,
   `does_not_establish=authoritative_deriv_identity`,
   `deriv_auth_account_binding=OPEN — EXTERNAL`.
4. Strict exact account ID, account type and currency comparison.
5. Existing strict primitive-type validation remains.
6. Existing freshness, TTL and clock-skew checks remain.
7. Two stable observations remain mandatory.
8. Owner ID and session-generation binding remain.
9. Revocation and replay protection remain.
10. Preparation ID, preparation fingerprint, contract family and execution-attempt
    binding remain.
11. Any account change, disconnect, instability, stale evidence, supersession or
    owner-generation change invalidates the assumption.
12. A fresh consistency check immediately adjacent to the DEMO purchase
    authorization boundary.
13. No purchase from an old `MATCHED` observation.
14. No automatic retry of `UNCERTAIN`.
15. No overlapping purchase where definitive reconciliation is unavailable.
16. No change to MambaFX market-data infrastructure (`src/market_data/**`).
17. Existing MambaFX OAuth/account infrastructure reused; no second OAuth
    integration.
18. SAT remains the sole execution authority.

---

## 9. Consequences

- **Positive:** allows a DEMO-scoped, truthfully labelled path that does not
  weaken existing safeguards and does not claim verified identity.
- **Negative:** residual identity risk remains materially high (see the DEMO
  residual-risk acceptance package); the external dependency is unresolved.
- **Neutral:** all existing fail-closed behaviour and the genuine readiness
  capability remain unimplemented; production readiness remains UNAVAILABLE.

---

## 10. Evidence

- `docs/STEP6_STAGE4B_ASSUMED_ACCOUNT_CONSISTENCY_ARCHITECTURE_SECURITY_AUDIT.md`
  — SHA-256 `6B76D076DCB8E410ACB572654D0583F1DBF4FF6F9C37B5B00DEEB2256131B65D`
- `docs/STEP6_STAGE4B_EXTERNAL_BLOCKER_CLOSURE.md`
  — SHA-256 `537064EA475897CCF7E7CC3BFD71A1F00C735D9D4D3CC41F18CD9A645E3893EA`
- `docs/STEP6_EXTERNAL_DERIV_IDENTITY_BINDING_INVESTIGATION_1.md`
  — SHA-256 `0CA6F741BDEBD8E0C98F4D5FA016A2BC58286A9F97FBCD52D42BFB7B524A0747`
- `docs/STEP6_STAGE4A_CORRECTIVE_1_FINAL_ACCEPTANCE_AUDIT.md`
  — SHA-256 `F9F0EBA27BE00B3EAF3C5EBACA7BC3B0B3231BF4B82B660899E97C1C79A1FD71`
- `docs/STEP6_STAGE4B_DEMO_RESIDUAL_RISK_ACCEPTANCE_PACKAGE.md` — the paired
  acceptance package (R1–R12, acceptance gate, signature block).

---

## 11. Status

**PROPOSED. NOT ACCEPTED. NOT AUTHORIZED FOR IMPLEMENTATION.**

Creating this ADR does not constitute user acceptance of residual risk,
implementation authorization, independent implementation acceptance, or any
resolution of `DERIV-AUTH-ACCOUNT-BINDING-001`.

Status remains:

- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL`
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE`
- `execution_authorized = false`
- `purchase_capability = false`
- SAT DISARMED
- REAL disabled