# STEP 6 — STAGE 2 — IDENTITY HTTP ROUTE DESIGN

**Phase:** READ-ONLY architecture and security audit
**Date:** 2026-12-31
**Subject:** Review of the existing MFX `GET /api/browser/identity` route and a proposed response contract. **No route enablement.**

---

## 1. Why the route is disabled by default
- `server.js` 482–485: `MAMBAFX_IDENTITY_EVIDENCE_ENABLED !== '1'` → returns the disabled body. Flag is **unset** (verified). This is fail-closed by default: no evidence fetch, no store creation (production DB absent).
- Rationale: the identity path is not yet needed by the account-sync lifecycle and is not authoritative (see §5). Keeping it off avoids a new unauthenticated/CSRF-sensitive surface.

## 2. Which callers would use it?
- **None today.** Exhaustive grep across MFX JS/MJS/HTML: only the server route definition + broker constant reference `/api/browser/identity`. No UI consumer.
- If an implementing consumer is added, it must be an authenticated MFX page that displays `login_id_masked`, `status`, and `reason` only.

## 3. Is the route required for the account-synchronization lifecycle?
- **No.** The account-sync lifecycle uses `/api/sat/account-sync-status` (proxied) and SAT's `/v1/browser/account-sync-status`. The identity route is an *optional observability* surface; it does not perform selection or synchronization.
- **Internal module verification already provides the functionality:** `accountIdentityVerifier.mjs` + `accountIdentityBroker.mjs` can be invoked internally (e.g. from a server-side readiness check) without exposing HTTP. Enabling the route is **not** necessary for the lifecycle.

## 4. Would enabling add attack surface?
- The route is behind the session gate (207–227, 401 before route) and CORS is not wildcard (160–172). GET-only.
- Enabling would add: a (session-authenticated) endpoint that performs an outbound bearer GET to SAT and a DB read. It returns only masked login + status + flags.
- **Net new surface is small but non-zero** (a plausible CSRF/SSRF-ish probe target if misconfigured; mitigated by loopback-only broker URL + session gate + no wildcard CORS).
- **Recommendation:** keep it disabled until PKG-A/B are fixed; if enabled, keep GET-only, session-gated, no query-driven inputs.

## 5. Auth / CSRF / session / validation
- **Auth:** cookie session (`getSession`). CSRF: `/api/sat/*` behind session + Origin guard; the identity route itself is GET (no state change), so CSRF is low-risk, but still session-gated.
- **Request validation:** no request body/query is consumed by the route (only server-side fetch).
- **Missing evidence / unavailable SAT / invalid signature / stale:** broker returns fail-closed `UNAVAILABLE`/`REJECTED`; route catches exceptions → disabled body (F-3).
- **Response overstatement:** current body says `deriv_account_identity:'UNAVAILABLE'` and all flags false — it does **not** claim identity verified. Good.

## 6. Proposed response schema (design only — NOT implemented)

A `state` enum distinguishing: `DISABLED`, `UNAVAILABLE`, `INVALID`, `STALE`, `OBSERVATION_MATCHED`, `OBSERVATION_MISMATCHED`, `VERIFIED_SIGNATURE`.

```json
{
  "ok": false,
  "state": "VERIFIED_SIGNATURE",
  "application": "mambafx-unified",
  "deriv_account_identity": "UNAVAILABLE",
  "target_is_verified_identity": false,
  "execution_authorized": false,
  "purchase_capability": false,
  "readiness_capability": false,
  "login_id_masked": "MF***********45",
  "account_mode": "DEMO",
  "is_virtual": true,
  "currency": "USD",
  "owner_id": "cbe83f01…",
  "session_generation": 1,
  "evidence_status": "VERIFIED_SIGNATURE",
  "reason": "observation_match"
}
```

**Mapping:**
- flag unset → `state: DISABLED`, HTTP 200, all flags false.
- exception → `state: UNAVAILABLE`, `reason: verification_exception` (constant; never `err.message`), all flags false.
- satellite 401/403 → `state: UNAVAILABLE`, `reason: sat_unavailable`.
- signature/schema failure → `state: INVALID`, `reason: signature_invalid|schema_invalid`.
- expired/stale/skew → `state: STALE`, `reason: evidence_expired|evidence_stale|clock_skew`.
- binding target equals observed → `state: OBSERVATION_MATCHED` (NOT authority).
- binding target differs → `state: OBSERVATION_MISMATCHED`.
- HMAC + schema + freshness + revocation ok → `state: VERIFIED_SIGNATURE` (signature integrity only).

**Never** call any state `AUTHORITATIVE_IDENTITY_VERIFIED`. `deriv_account_identity` stays `UNAVAILABLE`. `target_is_verified_identity:false`. All capability flags remain false.

## 7. F-2 / F-3 before activation?
- **F-2** (200 disabled vs 4xx): LOW. Recommend adding the `state` enum; keep 200 for compat or 503 for clarity — **do not** block activation on it.
- **F-3** (exception indistinguishable): LOW. Recommend constant `reason: verification_exception`. Never echo exception text.
- **Fix both in the same package as activation, only after D-1 (cold-store deadlock) is fixed.** Activating before D-1 would make the route answer `REJECTED` forever.

## 8. Decision
- **Route stays DISABLED.** 
- Internal verification modules are sufficient for the lifecycle; HTTP exposure is optional.
- If later enabled: GET-only, session-gated, `state` enum, no authority claims, all capability flags false; must be behind PKG-A/B fixes.

**Verdict context: B — PARTIALLY VERIFIED.**