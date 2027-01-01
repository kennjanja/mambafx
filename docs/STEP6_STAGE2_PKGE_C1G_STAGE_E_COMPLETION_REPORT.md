# STEP 6 — STAGE 2 — PKG-E C1-G
# STAGE E — AUTHENTICATED MFX ROUTE — LIVE COMPLETION REPORT

- Date (UTC): 2027-01-01 (local 09:30–09:40 +03:00)
- Scope: C1-G Stage E only — the one item left unmet by the C1-G operations report
  (`STEP6_STAGE2_PKGE_C1G_CONTROLLED_RUNTIME_ACTIVATION_OPERATIONS_REPORT.md` §7.2 / §12.1)
- Mode: read-only verification. No source, test, `.env`, flag, process or Git change.
- Credential: never displayed, never written to disk; cookie value never displayed.
- Verdict: see §8; independent audit: `STEP6_STAGE2_PKGE_C1G_STAGE_E_INDEPENDENT_RUNTIME_ACCEPTANCE_AUDIT.md`

---

## 1. MISSION

Close the only unmet part of C1-G Stage E: exercise the **session-protected MFX
route live** (`GET /api/browser/identity`, MFX → SAT identity-evidence) using an
operator-created authenticated MFX application session, and verify the response
and safety boundaries. No restart, no account switch, no purchase, no execution.

## 2. OPERATOR AUTHENTICATION (what actually happened)

- Operator created an MFX session through the local auth API:
  `POST http://127.0.0.1:8787/api/auth/login` as `kennedy_operator` →
  `200 {"ok":true,"csrfToken":"…","username":"kennedy_operator"}`.
- A `mfx_session` cookie was written to a temporary curl cookie jar
  (`%TEMP%\mfx.cookies`); the value was never read, printed or copied into any
  report or log. Only the cookie name (`mfx_session`) and its HTTP behaviour
  were used.
- Session confirmed live: `GET /api/auth/session` with the cookie →
  `200 {"ok":true,"authenticated":true,"csrfToken":"…"}`.
- An earlier login attempt (literal placeholder password; PowerShell `-d`
  quoting → `400 invalid_json`) produced no cookie and was discarded; no
  password was ever echoed. The cookie jar was removed after verification.
- The Cloudflare-hosted `mambafx-backend` `mfx_session` cookie found in Firefox
  (host `mambafx-backend.kenkin1122.workers.dev`) is a **different** session
  store and was never used for the local server.

## 3. STAGE E — MFX AUTHENTICATED ROUTE (live, verified)

| Call (with operator session) | Status | Result |
|---|---|---|
| `GET /api/browser/identity` | **200** | `ok:true, state:"VERIFIED_SIGNATURE", status:"VERIFIED", reason:"verified"` |
| `GET /api/auth/session` | 200 | `authenticated:true` |
| `GET /api/unified/status` | 200 | see §4 |
| `GET /api/unified/lifecycle` | 200 | see §4 |
| `GET /api/sat/config` | 200 | `enabled:true, step2:true, legacyBridgeEnabled:false` |

Identity response (captured verbatim, two calls ~4 min apart, stable):

```json
{"ok":true,"state":"VERIFIED_SIGNATURE","application":"mambafx-unified",
 "deriv_account_identity":"UNAVAILABLE","target_is_verified_identity":false,
 "status":"VERIFIED","reason":"verified","execution_authorized":false,
 "purchase_capability":false,"readiness_capability":false,
 "login_id_masked":"DO*******16","account_mode":"DEMO","is_virtual":true,
 "currency":"USD","stable_observation_count":2,"status_only":true}
```

Interpretation:

- The MFX route authenticated itself to SAT with the dedicated
  `MAMBAFX_IDENTITY_EVIDENCE_TOKEN` and verified SAT's **HMAC-signed observation
  evidence** for the BrowserOwner DEMO session (`login_id_masked DO*******16`,
  `DEMO`, `is_virtual:true`, `USD`, `stable_observation_count 2`) — i.e. the
  full **browser → MFX → SAT** round trip executed live.
- `deriv_account_identity:"UNAVAILABLE"` and `target_is_verified_identity:false`
  are **correct**: this is SAT observation evidence, not authoritative Deriv
  identity attestation (`DERIV-AUTH-ACCOUNT-BINDING-001` stays OPEN / EXTERNAL).
- Capability flags all `false`; `status_only:true`.

Unauthenticated control (re-checked in the same session window):
`GET /api/browser/identity` without the cookie → **401**.

## 4. OTHER LIVE READS (same session window)

- `GET /api/unified/status` 200:
  `execution_authority:"super_ai_trader"`, `sat_supervisor.state:"DISABLED"`,
  `preparation.initialized:true`, `tracked:0`, `feedback.configured:false`,
  `execution.readiness:"READY"` with `safety.armed:false`,
  `authorizationState:"DISARMED"`, `legacy_execution.retired:true`,
  `safety.disarmed:true`, `execution_authorized:false`,
  `purchase_capability:false`.
- `GET /api/unified/lifecycle` 200: `orchestrator.items:[]`,
  `feedback.states:[]`, safety flags `disarmed:true`, `execution_authorized:false`,
  `purchase_capability:false`.
- `GET /api/browser/status` 200: `browser_owner:null`,
  `error:"browser_status_disabled"` (unchanged; the configured status route is
  coarse). `GET /api/browser/session` on the local MFX is **404** (that route
  does not exist locally; the SAT-side `/v1/browser/session` is what earlier
  C1-G steps used).

## 5. SIGNED-IN UI CHECK (the Unified App bar)

A headless Chromium context loaded the operator session and opened
`http://127.0.0.1:8787/` (read-only; no clicks).

- `#unifiedStatusBar` is **present and rendered while authenticated**:
  `display:flex, visibility:visible, opacity:1, 1200×62`; `#unifiedLifecyclePanel`
  `display:block, 1200×28`; both inside `.wrap`, `hiddenAttr:false`.
- Signed-in status text observed:
  `Unified App | SAT service: DISABLED | Execution: DISARMED | Legacy purchase
  paths: retired → SAT | Preparation: initialized | Lifecycle: 0 tracked |
  Feedback: receiver off | Execution authority: super_ai_trader`.
- Signed-in console showed only **unrelated pre-existing** network noise
  (Deriv public WS 530; `mambafx-backend…workers.dev/me/session` CORS for the
  separate Deriv OAuth dashboard login) — **no JS error, no page error**, and no
  `4xx` from local `/api/unified/*` or `/api/browser/*` in this signed-in run.
- `index.html` was unchanged before/after (mtime 2026-12-21T20:25 local;
  SHA-256 `CA2410B7…9A4A`; `unifiedStatusBar` appears exactly once).
- Conclusion: the Unified App bar **does not disappear on login** in the
  verified software. The operator-reported symptom could not be reproduced
  against the current page/session; it is recorded as **not reproduced**
  (possible causes are browser-side state, e.g. a stale cached page or the
  cloud dashboard tab, which is not the local app).

## 6. SAFETY BOUNDARY (verified in this pass)

| Check | Result |
|---|---|
| SAT `/health` | `200 {"status":"ok","execution_enabled":false,"account_mode":"DEMO"}` |
| MFX `execution_authorized` / `purchase_capability` / `readiness_capability` | `false` in identity, unified, lifecycle responses |
| `safety.disarmed` / `armed:false` / `authorizationState:"DISARMED"` | confirmed |
| `legacy_execution.retired:true`; `legacyBridgeEnabled:false` | confirmed |
| SAT sole execution authority | `execution_authority:"super_ai_trader"` |
| REAL / execution flags | none present; no change |
| Purchases / trades / account switch | none performed |
| Processes | SAT PID 38068 (00:43:48 local), MFX PID 27604 (00:46:52 local), browser PID 41108 — all unchanged; no restart |

## 7. CHANGE INVENTORY AND PRESERVATION

**Source/config/flag/process changes: NONE.**
- No SAT source change: `server.py` SHA-256 `AB47245C208F50EB0672B9F01E5F4346C3301F3F8D8FA5947A8CCE11F955F790` (matches C1-B accepted).
- No MFX source change: `server.js` SHA-256 `BF19E19DCD98ADF001437DEC78B7F2BF73CA0A3F4D4CE4A015B6DAF821BF0186` (matches C1-D accepted).
- `index.html` SHA-256 `CA2410B708B3E8F42B4ACDFDB13FCE727399546D13F343D96653C0097D929A4A` (unchanged).
- Both `.env` files untouched (mtime 2026-12-31T19:45:59Z, unchanged).
- Probe scripts and screenshots used in this pass were created in `%TEMP%` (and
  temporarily in the SAT root) and **removed** after verification; the cookie
  jar was removed. No Git operation of any kind.
- New deliverables: this report and the companion independent audit, added to
  `super-ai-trader\docs\` and mirrored byte-identically in `mambafx\docs\`.

## 8. LIMITATIONS

1. `DERIV-AUTH-ACCOUNT-BINDING-001` remains **OPEN / EXTERNAL**;
   `DERIV_ACCOUNT_IDENTITY` stays UNAVAILABLE. The verified evidence is
   **observation evidence**, not authoritative Deriv identity attestation.
2. MFX application sessions are in-memory: any MFX restart revokes the operator
   session; the live check above was performed before any restart (none occurred).
3. The operator-reported "Unified App disappears after login" symptom was
   **not reproduced** against the verified page/session; see §5.
4. Account selection, DEMO purchase testing, autonomous execution and REAL
   readiness remain NOT authorized and NOT performed.
5. REAL execution remains disabled.

## 9. FORMAL VERDICT (operator)

**A — STAGE E COMPLETED (C1-G NOW FULLY VERIFIED LIVE).**
The previously unmet Stage E leg (authenticated MFX `GET /api/browser/identity`
→ SAT identity-evidence) is now verified live end to end, with all safety
boundaries intact. The independent audit carries the authoritative verdict.

---

*End of C1-G Stage E completion report.*
