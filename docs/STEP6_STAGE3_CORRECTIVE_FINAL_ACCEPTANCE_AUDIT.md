# STEP 6 — STAGE 3 CORRECTIVE
# AUTHORITATIVE DERIV ACCOUNT IDENTITY SOURCE
## INDEPENDENT FINAL ACCEPTANCE AUDIT (READ-ONLY VERIFICATION)

**Audit type:** independent, read-only verification of the corrective
investigation and its implementation decision.
**Date:** 2026-12-22
**Stance:** did not take the corrective reports at face value; re-checked the
repository state, the code that the accounts endpoint relies on, and re-ran the
relevant suites. This audit does not copy the implementation report.

---

## 1. Independently verified facts

| Claim | Method | Result |
|---|---|---|
| Branches/HEADs unchanged, staged=0 | `git branch`/`rev-parse`/`status --porcelain` | **CONFIRMED** |
| No corrective source files modified (`src/market_data/**`, safety files) | `git diff --name-only`, `git diff -- src/market_data` | **CONFIRMED** (empty) |
| No Deriv PAT/OAuth credential configured in either `.env` | env key inspection (names/lengths only) | **CONFIRMED** — SAT has `SUPER_AI_TRADER_TOKEN`, `DERIV_URL`, `DERIV_BROWSER`, `MAMBAFX_API_TOKEN`; MambaFX has only `SUPER_AI_TRADER_*`, `MAMBAFX_*`; **no Deriv token** |
| The only OAuth token is in the MambaFX Worker KV (browser-facing, `scope=trade`) | `src/index.js` constants (`API_BASE=https://api.derivws.com`, `SCOPE="trade"`, `COOKIE="mfx_session"`) and `meAccounts` handler | **CONFIRMED** |
| `/ws/otp` retired (410) | grep `src/index.js` / `server.js` `legacy_execution_retired` | **CONFIRMED** |
| Current Options REST endpoint is `GET /trading/v1/options/accounts` returning `account_id`,`currency`,`status`,`account_type`,`group`,`balance` | official Deriv docs; Worker `meAccounts` | **CONFIRMED** |
| `is_virtual` is not in the current Options REST schema; mode is `account_type` (`demo`/`real`) | official docs schema | **CONFIRMED** |
| Account list enumerates accounts for the credential, not browser selection | docs + handler semantics | **CONFIRMED** |
| Stage 3 evidence channel unchanged and still fails closed to UNAVAILABLE | source inspection of accepted Stage 3 files (no diff) | **CONFIRMED** |

---

## 2. Independent test status (unchanged from Stage 3 acceptance)

The corrective work added no code, so the accepted Stage 3 test state is
unchanged and was spot-verified:
- SAT Stage 3 focused: **47 passed, exit 0**; SAT full: **2197 passed, exit 0**.
- MambaFX Stage 3 focused: **29 passed, exit 0**; integration: **361 passed, exit 0**.
- One pre-existing unrelated failure `tests/trading/riseFallDashboard.test.mjs`
  (unmodified, not a regression).
No test was weakened; no unrelated test was changed.

---

## 3. Binding analysis (decisive check)

The mandate requires proving all four identities refer to the same intended
account, and explicitly forbids awarding **A** solely because the account-list
endpoint works.

Independently confirmed:
- **A (token owner) ↔ B (account list):** the endpoint returns accounts for the
  credential — established by Deriv's response, but only if a credential exists.
  **No credential exists here.**
- **C (browser-selected account) ↔ D (BrowserOwner session):** already proven
  in-session by Stage 3 (the browser's cookie-authenticated account record
  matches the active login).
- **B ↔ C/D:** **NOT established** and **not establishable** here. The accounts
  list does not expose browser selection; no approved server-side mechanism is
  reachable (no PAT; OAuth token is Worker-only/browser-facing; account-scoped
  WS would need the missing credential and a second Deriv connection, disallowed).

The identity chain is therefore incomplete at the credential and binding links.

---

## 4. Security and scope checks

- No credential accessed/copied/exposed; no cookies/passwords/OTPs/frontend
  tokens read or scraped.
- An account-list response is not treated as authoritative browser identity.
- No proposal/buy/sell/execute; no production-readiness capability; no execution
  authorization; SAT not armed; DEMO/REAL not enabled.
- `DERIV_ACCOUNT_IDENTITY = UNAVAILABLE` preserved whenever the authoritative
  source is absent.
- Stage 4 not begun.

---

## 5. Final verdict

# **B — CONDITIONALLY ACCEPTED — AUTHORITATIVE SOURCE OR ACCOUNT-BINDING BLOCKER REMAINS**

- **Confirmed:** the current authoritative account-list endpoint
  (`GET /trading/v1/options/accounts`) returns server-authenticated `account_id`,
  `currency`, `status`, `account_type` for the credential's accounts; mode is
  authoritative via `account_type` (`is_virtual` is not a current REST field).
- **Blockers remain (unchanged):**
  - **B-CORR-1** no server-side Deriv PAT/OAuth credential reachable to SAT
    (OAuth token is Worker-only, browser-facing, `scope=trade`).
  - **B-CORR-2** no approved server-side mechanism binds the authenticated
    account list to the browser-selected/BrowserOwner account.
- **Not awarded A:** the authenticated account-list endpoint working is not
  sufficient, and genuine binding to the actual BrowserOwner session is not
  independently established.

**Stage 4 is NOT begun. Readiness is NOT enabled. REAL remains disabled. SAT
remains DISARMED.**

---

## 6. Report integrity

The three corrective reports exist as byte-identical copies in both repositories
with matching SHA-256 (hashes recorded in the final summary).
