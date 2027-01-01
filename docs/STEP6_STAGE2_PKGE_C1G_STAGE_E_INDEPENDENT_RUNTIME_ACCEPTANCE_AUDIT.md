# STEP 6 — STAGE 2 — PKG-E C1-G
# STAGE E — AUTHENTICATED MFX ROUTE
# INDEPENDENT READ-ONLY RUNTIME ACCEPTANCE AUDIT (STAGE E COMPLETION)

- Date (UTC): 2027-01-01 (audit performed in the same window as the completion run)
- Auditor: independent read-only verification (re-derived from live state and fresh probes, not from the operator report)
- Credential VALUE was never displayed, hashed or written into this document; the session cookie value was never read or written either.
- Runtime: audit is READ-ONLY (no restart, no flag change, no state-changing request)

---

## A1. What this audit covers

This audit closes the single remaining item of the C1-G record
(`STEP6_STAGE2_PKGE_C1G_INDEPENDENT_RUNTIME_ACCEPTANCE_AUDIT.md` §A5/§A10.1/§A11,
verdict B): *"the MFX authenticated browser-route leg was not executed"*.

Re-verified in this pass (all live, all read-only):

| # | Check | Method | Result |
|---|---|---|---|
| 1 | Operator session exists and authenticates | `GET /api/auth/session` with the operator's cookie | **200** `authenticated:true` |
| 2 | MFX identity route with session | `GET /api/browser/identity` | **200** — see A3 |
| 3 | MFX identity route without session | same URL, no cookie | **401** |
| 4 | Evidence classification | payload fields | `state:"VERIFIED_SIGNATURE"`, `status:"VERIFIED"`, `reason:"verified"` — valid signed observation evidence |
| 5 | Evidence freshness/stability | two calls ~4 min apart in the same session window | identical payload; `stable_observation_count:2` |
| 6 | Authority flags | payload + unified status | `execution_authorized:false`, `purchase_capability:false`, `readiness_capability:false`, `status_only:true` |
| 7 | External identity attestation boundary | payload | `deriv_account_identity:"UNAVAILABLE"`, `target_is_verified_identity:false` (expected) |
| 8 | Unified status/lifecycle with session | `GET /api/unified/status`, `/api/unified/lifecycle` | 200; `super_ai_trader` authority; `DISARMED`; `preparation.initialized:true`; `feedback.configured:false`; `legacy_execution.retired:true` |
| 9 | Signed-in UI: Unified App bar | headless Chromium + operator cookie, `GET /` | bar present/visible inside `.wrap`; signed-in text; no JS errors; no local 4xx |
| 10 | SAT health | `GET :8765/health` | `ok`, `execution_enabled:false`, `account_mode:"DEMO"` |
| 11 | Processes unchanged | `Get-Process` start times | SAT 38068, MFX 27604, browser 41108 — same as C1-G acceptance |
| 12 | Source/config unchanged | SHA-256 | `server.py` `AB47245C…`, `server.js` `BF19E19D…`, `index.html` `CA2410B7…` — match accepted C1-B/C1-D values |
| 13 | `.env` unchanged | mtime | 2026-12-31T19:45:59Z both — unchanged |
| 14 | Probe artifacts cleaned | filesystem | temporary probes/screenshots/cookie jar removed; no change to tracked files |

## A2. Session provenance (no credential disclosure)

- The operator authenticated through the local auth API
  (`POST /api/auth/login`, user `kennedy_operator`); a `mfx_session` cookie was
  written by their curl command to a temporary jar. The **cookie value was never
  displayed, copied, hashed or included in any report**.
- An earlier failed attempt (`400 invalid_json` / no cookie) was discarded; it
  left no session and nothing was derived from it.
- The Cloudflare-hosted `mambafx-backend` cookie in Firefox is a different
  session store and was not used.

## A3. Identity response (captured verbatim)

```json
{"ok":true,"state":"VERIFIED_SIGNATURE","application":"mambafx-unified",
 "deriv_account_identity":"UNAVAILABLE","target_is_verified_identity":false,
 "status":"VERIFIED","reason":"verified","execution_authorized":false,
 "purchase_capability":false,"readiness_capability":false,
 "login_id_masked":"DO*******16","account_mode":"DEMO","is_virtual":true,
 "currency":"USD","stable_observation_count":2,"status_only":true}
```

Classification: **valid, fresh SAT-signed observation evidence** for the
BrowserOwner DEMO session. The HMAC verification in MFX
(`state:"VERIFIED_SIGNATURE"`) means MFX accepted SAT's signature over the
evidence — the ROUND TRIP browser → MFX → SAT (via the dedicated
`MAMBAFX_IDENTITY_EVIDENCE_TOKEN`) is **confirmed live**.

## A4. Signed-in UI check (Unified App bar)

- The signed-in DOM (headless Chromium, operator session) shows
  `#unifiedStatusBar` rendered (`display:flex`, `visibility:visible`,
  `opacity:1`, 1200×62) and `#unifiedLifecyclePanel` rendered, both inside
  `.wrap`; `hidden` is not set.
- Signed-in text: `Unified App | SAT service: DISABLED | Execution: DISARMED |
  Legacy purchase paths: retired → SAT | Preparation: initialized | Lifecycle:
  0 tracked | Feedback: receiver off | Execution authority: super_ai_trader`.
- Signed-in console: no JS error, no local 4xx; only unrelated pre-existing
  network noise (Deriv public WS 530; workers.dev CORS for the separate Deriv
  OAuth login check).
- **Not reproduced:** the operator-reported "Unified App disappears after
  login" symptom did not occur against the verified page and session. Static
  scan: `unifiedStatusBar` occurs exactly once in `index.html` (line 850, the
  markup) and no script/CSS references it; `index.html` is unchanged
  (mtime 2026-12-21).

## A5. Boundaries (unchanged)

| Flag | State |
|---|---|
| SAT `execution_enabled` | `false` |
| MFX execution authority | none (SAT is sole authority) |
| REAL | disabled |
| `execution_authorized` / `purchase_capability` / `readiness_capability` | `false` / `false` / `false` |
| `safety.disarmed` / `armed` / `authorizationState` | `true` / `false` / `DISARMED` |
| Legacy purchase paths | `retired:true`; `legacyBridgeEnabled:false` |
| UNCERTAIN auto-retry | none (no change) |
| Stake config / caps | unchanged |

## A6. Git preservation and change inventory

- No source, test, `.env`, flag, process or Git change in this pass.
- Verified SHA-256: `super_ai_trader\server.py` `AB47245C208F50EB0672B9F01E5F4346C3301F3F8D8FA5947A8CCE11F955F790`;
  `mambafx\server.js` `BF19E19DCD98ADF001437DEC78B7F2BF73CA0A3F4D4CE4A015B6DAF821BF0186`;
  `mambafx\index.html` `CA2410B708B3E8F42B4ACDFDB13FCE727399546D13F343D96653C0097D929A4A`.
- Only new deliverables: this audit + the completion report (both repos, byte-identical).
- No Git operation performed.

## A7. Findings / limitations

1. `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN / EXTERNAL**;
   `DERIV_ACCOUNT_IDENTITY` stays UNAVAILABLE. Observation evidence only.
2. MFX session is in-memory (a restart revokes it); none occurred.
3. Operator-reported UI symptom not reproduced (§A4).
4. Account selection, DEMO purchase testing, autonomous execution and REAL
   readiness remain NOT authorized and NOT performed.
5. `GET /api/browser/session` is 404 on local MFX; `GET /api/browser/status`
   returns `browser_status_disabled` — pre-existing route shape, unchanged.

## A8. FORMAL VERDICT

**A — ACCEPTED. C1-G STAGE E COMPLETED AND VERIFIED LIVE.**

The only unmet item of the C1-G record is now satisfied: the authenticated MFX
`GET /api/browser/identity` route executed live end to end against SAT, with
valid SAT-signed observation evidence, all capability flags false and all
safety boundaries intact. With Stages A–D previously accepted, **C1-G is now
fully verified live (A)**.

No corrective work was started. No restart occurred. No source/config/flag
change. This audit authorizes nothing beyond closing C1-G; any next stage
requires separate explicit authorization.

---

*End of C1-G Stage E independent acceptance audit.*
