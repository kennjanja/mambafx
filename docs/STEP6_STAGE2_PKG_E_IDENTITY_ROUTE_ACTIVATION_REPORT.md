# STEP 6 — STAGE 2 — PKG-E — IDENTITY ROUTE ACTIVATION REPORT

**Package:** PKG-E — controlled identity HTTP route activation (observation only).
**Date:** 2026-12-31
**Status: PREPARED — ACTIVATION GATED ON SEPARATE RESTART AUTHORISATION (NOT ENABLED).**

---

## 1. Preconditions verified (read-only)
| Precondition | Status |
|---|---|
| PKG-A accepted | A — ACCEPTED (independent audit) |
| PKG-B accepted | A — ACCEPTED |
| PKG-C accepted | A — ACCEPTED |
| PKG-D accepted | A — ACCEPTED |
| Auth/CSRF protection intact | Session gate 401 before route (live: unauth `GET /api/browser/identity` → 401) |
| Evidence verification functional | PKG-A live probe: cold→bootstrap, 2nd→VERIFIED (flags false) |
| Response contract explicit | PKG-D `state` enum |
| No execution/purchase capability | All capability flags hard-false on every state |
| REAL disabled | Policy + gates unchanged |

**Live SAT evidence**: `session_status=ACTIVE, stable=2, account_mode=DEMO, gen=1`; SAT health `execution_enabled:false`.

## 2. The restart gate
The **running MFX process pid 24820** started at 2026-12-31 15:59:11, i.e. it loaded the **pre-PKG-A–D** source (same `server.js` identity route as the disabled 200 body; verifier without PKG-A bootstrap).

Therefore enabling the route (`.env MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1`) would:
- require a **service restart** for the corrected code to take effect;
- a restart is **explicitly not authorised** in this mission ("Do not restart SAT or MFX unless separately authorised"; "If activation requires a service restart, stop and provide the exact reason, current process details and proposed restart procedure. Obtain separate explicit restart authorization before restarting").

**Decision: PKG-E stops here. The flag is NOT set. No restart was performed.**

## 3. Proposed restart + enable procedure (for separate authorisation)
1. Confirm no in-flight preparation/execution; confirm `execution_enabled:false`.
2. Stop MFX pid 24820 (preserve journal/data). Confirm exit.
3. Start MFX (operator-run) → load corrected `server.js` (PKG-D) + verifier (PKG-A) + satProxy (PKG-B) + preparationManager (PKG-C).
4. **Optionally** set `MAMBAFX_IDENTITY_EVIDENCE_ENABLED=1` (only the identity observation flag — **not** `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` change, **not** any execution flag).
5. POST-activation tests: unauth 401; authenticated → `state` ∈ {DISABLED, UNAVAILABLE, INVALID, STALE, OBSERVATION_*, VERIFIED_SIGNATURE, INTERNAL_ERROR}; confirm `execution_authorized:false`, `purchase_capability:false`, `readiness_capability:false`, `target_is_verified_identity:false` on every response.
6. Confirm the route cannot: submit intent, switch account, authorize preparation/execution, submit proposals, purchase, enable REAL (by code inspection + response flags).
7. Record new pid + health.

## 4. What PKG-E would (and would not) do
- **Would**: expose the identity-evidence **observation** over authenticated HTTP with the PKG-D state enum.
- **Would not**: enable execution, enable REAL, enable purchase, or create any purchase capability.

## 5. Verdict
PKG-E is **not activated**. It is accepted as a **prepared package pending separate restart authorisation**. Stage 2 corrective implementation cannot be declared fully complete until PKG-E (optional observation route) and the cross-package tests + final independent audit complete. The core defects (D-1/D-2/D-3, F-2/F-3) are all corrected and accepted.