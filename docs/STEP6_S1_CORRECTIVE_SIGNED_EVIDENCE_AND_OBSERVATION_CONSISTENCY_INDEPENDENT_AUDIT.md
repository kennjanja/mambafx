# STEP 6 — STAGE 1 CORRECTIVE PACKAGE
## SIGNED DEMO IDENTITY EVIDENCE AND OBSERVATION CONSISTENCY — INDEPENDENT AUDIT
**Date:** 2026-12-31
**Audit type:** Fresh, strictly read-only and independent. The auditor
re-queried the live endpoints, re-inspected the read-only SQLite copy,
re-validated the actual evidence with the existing validators, re-ran the
focused tests, verified the source diffs and hashes, and re-checked Git state.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
> No credential, cookie, token, signing secret or session identifier is
> included in this report. The login id is shown masked only.
---
## 1. Formal verdict
### **B — PARTIALLY VERIFIED**
The signed ACTIVE DEMO evidence objective is **met**: `GET
/v1/browser/identity-evidence` now returns a schema-valid, **genuinely
HMAC-signed ACTIVE** record bound to `abe0445f…` generation 1, login id
`DOT******16`, DEMO, USD, fresh (30 s TTL), `stable_observation_count: 2`,
`provenance: browser_live_account_api`; `verify_evidence_signature` → `True`;
tampered evidence rejected. Generation 0 is revoked; generation 1 is not.
All safety invariants hold; no trading action; Git/preservation preserved.

**B (not A)** applies because the two observation corrections are safe and
tested in source but **require an unapproved SAT restart** to take effect in
the running process: the live SAT (pid 1644) still reports
`login_present: false` / `login_id_masked: null` and
`health.url_host: home.deriv.com` (pre-fix code). Per the audit rule, B applies
when the correction is safe but requires an unapproved restart. **No safety
invariant is violated and no evidence/signature check fails → not C.**
---
## 2. Independent verification method
Read-only HTTP probes on `127.0.0.1:8765` (token from `.env`, never displayed);
read-only SQLite copy in `%TEMP%`; `validate_evidence_schema` /
`verify_evidence_signature` / `evidence_secret()` length check via the approved
module; independent pytest runs; source diff review; Git state in both repos.
No restart, navigation, intent, account switch or source change by the auditor.
---
## 3. Root-cause findings — independently confirmed
| Issue | Confirmed root cause (code path) |
| --- | --- |
| Secret absent | `account_identity_evidence.evidence_secret()` returned `""`; `_env_value()` (lines 106–122) reads `os.environ` then `<repo>/.env` **per request**; `issue()` line 718 calls it dynamically → **no restart needed** for the secret. `MIN_SECRET_LENGTH = 32`. |
| Login id absent | `observe_session()` / `observe_account_display()` (browser_owner.py) read only legacy keys `account_login_id`/`active_loginid`/`login_id`; the live DOM+API evidence exposes the canonical `api_login_id` (account_evidence.py line 200) which those methods ignored, while `observe_account_identity()` did read it (evidence had the login id). |
| Host disagreement | `observe_health()` used cached `self._browser.current_url` (stale `home.deriv.com`); `observe_dtrader_config()` calls `read_trade_state()` which reads live `page.url` (`dtrader.deriv.com`) on the browser thread. |
Both SAT and MFX use the same env name `DERIV_IDENTITY_EVIDENCE_SECRET`; SAT signs dynamically, MFX verifies (`accountIdentityVerifier.mjs` / broker) after its own startup env load. No second Deriv connection / OAuth flow introduced; existing same-session API record reused. **Safe — no security check weakened.**
---
## 4. Secret provisioning — confirmed (presence/length only)
- `DERIV_IDENTITY_EVIDENCE_SECRET` **present** in both
  `C:\Users\Administrator\super-ai-trader\.env` and
  `C:\Users\Administrator\mambafx\.env` (both gitignored): length **128**
  lowercase hex (64 random bytes). Value **not** displayed anywhere.
- No other env values modified/rotated. No secret in source/reports/Git.
- Effect confirmed live without restart: evidence switched from
  `signing_secret_unavailable` to ACTIVE signed.
---
## 5. Source changes — confirmed minimal and safe
| File | SHA-256 (after) | Change |
| --- | --- | --- |
| `super_ai_trader/browser_owner.py` | `057CEF738C12C2D38273972D35104414FA7220A0C42E9E781E9ECF6020E156D5` | `_consistent_login_id(ev)` (canonical `api_login_id`, conflict → fail-closed `(None, True)`) used by `observe_session`/`observe_account_display`; `_live_url_host(connected)` via existing `read_page_state()` used by `observe_health` (fallback to cached only for test doubles). No hardcoded host, no forced navigation. |
| `tests/test_step6_s1_account_identity_evidence_contract.py` | `75412CCC7957274E58F87ABED75AFC6B92DF5DC4303D755DDE231AC9A8C3B511` | Added 6 focused tests (login-id from live API evidence, conflict fail-closed, missing id not fabricated, live vs cached host, consistent owner/gen host, fallback). |
No other source changed; `src/market_data/**` untouched; fail-closed semantics,
schema/signature checks, freshness and revocation logic unchanged.
---
## 6. Live evidence — independently re-validated (running SAT pid 1644, no restart)
```json
{
  "schema_version": "mfx.deriv.account_identity.evidence.v1",
  "provider": "DERIV",
  "evidence_id": "84e2d97094194597ba6d81def53ff1e0",
  "login_id": "DOT******16",
  "account_mode": "DEMO", "is_virtual": true, "currency": "USD",
  "owner_id": "abe0445f784540eeaa680ac82f6c3a56",
  "session_generation": 1, "observation_seq": 1527,
  "observed_at_ms": 1798719831927, "expires_at_ms": 1798719861927,
  "stable_observation_count": 2,
  "provenance": "browser_live_account_api",
  "session_status": "ACTIVE",
  "revocation": {"revoked": false, "reason": null},
  "signature": "dc4799e890c4402fb7b075eed6c60f4eeb7feb46288cf63e7562e34b4aa01db6"
}
```
| Check | Result |
| --- | --- |
| ACTIVE | **PASS** |
| owner `abe0445f…` + gen 1 bound | **PASS** |
| fresh / expires 30 s | **PASS** |
| schema validation | **PASS** `(True, "ok")` |
| signature verification (`verify_evidence_signature`, secret len 128) | **PASS `True`** |
| not UNSIGNED/all-zero | **PASS** (real HMAC-SHA256) |
| tampered evidence | **rejected (`False`)** |
| provenance | `browser_live_account_api`, `stable_observation_count: 2` |
| gen 1 not revoked | **PASS** |
| gen 0 revoked (`session_generation_reset`) | **PASS** |
| no stale-gen evidence | only gen-1 ACTIVE rows |
SQLite (read-only copy): 4 ACTIVE gen-1 evidence rows for this owner, 1 anchor
(gen 1, stable=2), only the gen-0 revocation row. Produced by the issuer path;
no manual insert/repair.
---
## 7. Running-process observation state — confirmed pre-fix (restart pending)
| Endpoint | Observed | Post-fix source | Result |
| --- | --- | --- | --- |
| `/v1/browser/session` | `session_present: true`, `login_present: false`, `login_id_masked: null` | `_consistent_login_id` present | **pre-fix in running process; needs SAT restart** |
| `/v1/browser/account-display` | DEMO verified, USD, `login_id_masked: null` | same | **pre-fix; needs SAT restart** |
| `/v1/browser/health` | `url_host: home.deriv.com` | `_live_url_host` present | **pre-fix; needs SAT restart** |
| `/v1/browser/dtrader-config` | `url_host: dtrader.deriv.com` | unchanged (live) | consistent after restart |
| `/v1/browser/identity-evidence` | ACTIVE, `DOT******16`, DEMO, USD, signed | — | **PASS** |
Owner `abe0445f…` gen 1 unchanged; single BrowserOwner instance.
---
## 8. Tests — independently re-run
The auditor executed the focused suites with the project venv and mocks /
ephemeral ports only (no live Deriv trading):
- `test_step6_s1_account_identity_evidence_contract.py` → **25 passed**
  (incl. the 6 new corrective tests), exit 0.
- 7-file BrowserOwner/observation/identity/S1/Corrective-2 group → **111 passed**, exit 0.
- 14-file Stage 3/4 selection/sync/Stage-4b assumed-account-consistency/crosslang/
  recovery/GUI-gate/adapters group → **371 passed**, exit 0 (one unrelated
  transient flake in `test_step6_stage3_stage_d_recovery_http.py` was observed
  once, then 5/5 ×2 and 371/371 pass; it is not connected to this change).
**Total 507 passed, 0 failed, exit 0.** No test weakened or existing test altered.
Coverage confirmed: missing secret fail-closed, valid secret signs, short
secret fail-closed, signature verify, tamper reject, owner/gen binding,
stale/expired and revoked-generation rejection, gen-1 unrevoked, login id only
from valid session evidence, missing/conflicting login id fail-closed,
health/dtrader-config consistent host + owner/gen, no second Deriv connection,
no execution/purchase capability.
---
## 9. Safety invariants and Git — confirmed
| Flag / check | Value |
| --- | --- |
| `EXECUTION_ENABLED` | **False** (`execution_enabled: false`) |
| `REAL_ENABLED` | **False** |
| `DERIV_ACCOUNT_IDENTITY` | **UNAVAILABLE** |
| `TARGET_IS_VERIFIED_IDENTITY` | **False** |
| `EXECUTION_AUTHORIZED` | **False** |
| `PURCHASE_CAPABILITY` | **False** |
| `DERIV-AUTH-ACCOUNT-BINDING-001` | **OPEN — EXTERNAL** |
| account-selection intent | `pending_target: null`; intent tables 0 |
| account switch | none (`browser_switched: false`) |
| proposal / purchase / execution / REAL | none |
| Git SAT | `step3-sat-contract-compatibility` @ `639da7ef…`; 10 M / 142 untracked (unchanged) |
| Git MFX | `step2-mambafx-orchestrator-integration` @ `50a700b0…`; 37 M / 137 untracked (unchanged) |
| `src/market_data/**` | untouched (SAT no tracked change; MFX `?? src/market_data/`) |
No destructive Git; all modified/untracked preserved. The two report files per
repo are the only new untracked additions.
**ACTIVE observational evidence is NOT authoritative Deriv identity
attestation.** `DERIV-AUTH-ACCOUNT-BINDING-001` remains OPEN — EXTERNAL; no
MambaFX OAuth ↔ BrowserOwner DTrader cryptographic binding is claimed.
---
## 10. Verdict rationale / remaining requirement
**B.** Signed ACTIVE evidence objective achieved and independent safety/
preservation confirmed. The remaining gap is purely operational: the two
observation fixes load only at SAT start, so the running pid 1644 still shows
`login_present: false` and `health.url_host: home.deriv.com`. **To reach A:**
an explicitly authorized SAT restart (which re-runs BrowserOwner startup —
generation bump expected per startup behavior; and an MFX restart for its own
verifier env load is also pending separately). Not done here. Even after A,
ACTIVE observational evidence is not authoritative attestation.
---
## 11. Report identity
| File | SHA-256 | Bytes |
| --- | --- | --- |
| SAT `docs/STEP6_S1_CORRECTIVE_SIGNED_EVIDENCE_AND_OBSERVATION_CONSISTENCY_REPORT.md` | `A0AB9B856D8BAD7B1A644C2574D6133A921E54EE38BB2196C128C533B95D5C29` | `16966` |
| MambaFX `docs/STEP6_S1_CORRECTIVE_SIGNED_EVIDENCE_AND_OBSERVATION_CONSISTENCY_REPORT.md` | `A0AB9B856D8BAD7B1A644C2574D6133A921E54EE38BB2196C128C533B95D5C29` | `16966` |
Byte-identical across both repositories. This audit file is itself byte-identical
in both repositories; its own SHA-256 is recorded in the transcript.
---
## 12. Stop
Stopped after this independent audit. **No Stage 2, no restart, no execution
enablement, no intent, proposal or purchase, no REAL authorization.**