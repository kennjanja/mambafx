# STEP 6 — P4 MAMBAFX SERVER-SIDE ACCOUNT-SELECTION INTENT SIGNING

## CORRECTIVE IMPLEMENTATION REPORT

**Date:** 2026-12-31
**Scope:** P4 only — wire HMAC signing of the Stage A intent into the MambaFX
production server path.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`

> **No secret, signature material or token is included in this report.**

---

## 1. Baseline and preservation evidence

| Repo | Branch | HEAD | Staged | Modified | Untracked |
| --- | --- | --- |
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` | 0 | 10 | 117 |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` | 0 | 37 | 116 |

Prior operational report verified before work:
`docs/STEP6_S2_OPERATIONAL_PREREQUISITE_PROVISIONING_AND_RECOVERY_REPORT.md`
— SHA-256 `DDAAFEA958CB1C8252EC4686972EB83A993D259BEA0CAECB1C7CB6F4D1DA8EB7` — MATCH.

Runtime before changes: SAT (pid 38880) healthy on 8765; MFX (pid 32152) up;
secret provisioned in both `.env` files (presence/length only verified).
No destructive Git operation; nothing staged/committed/pushed.

---

## 2. Exact SAT signing schema (source-authoritative)

`super_ai_trader/account_selection_intent.py` — `INTENT_FIELDS` (closed schema,
exactly these 12 keys), validated by `validate_intent_schema`:

| Field | Type/rule |
| --- | --- |
| `schema_version` | `"mfx.deriv.account_selection_intent.v1"` |
| `provider` | `"DERIV"` |
| `signal_type` | `"ACCOUNT_SELECTION_INTENT"` |
| `event_id` | non-empty `str`, ≤128 |
| `nonce` | non-empty `str`, ≤128 |
| `account_id` | valid account id (upper-case, charset `A-Z0-9_-`, ≤64) |
| `account_type` | `demo` / `real` (or None) |
| `currency` | upper-case, 3–5 chars |
| `source_generation` | `int` ≥ 0 |
| `event_seq` | `int` ≥ 1 |
| `issued_at_ms` | `int` > 0; freshness window `max_age_ms` + `MAX_SKEW_MS` |
| `signature` | 64 hex chars = HMAC-SHA256 over the canonical payload |

Canonical signing: `canonical_json` = `json.dumps(payload_without_signature,
sort_keys=True, separators=(",", ":"), ensure_ascii=True)`; HMAC-SHA256, hex.

---

## 3. Original defect (source-level)

- SAT `AccountSelectionIntentProcessor.process()` requires the **signed**
  12-field intent and rejects anything else (`validate_intent_schema`,
  `invalid_signature`, `missing_field:…`).
- The MambaFX browser emitter `_gridEmitAccountSelectionIntent` posts only
  `{account_id, account_type, currency}`.
- `satProxy.handleAccountSelectionIntent` previously **forwarded that body
  unchanged** (no signing).
- No MambaFX production module computed the HMAC; the helper existed only in
  `accountSelectionIntent.mjs`, which production never called.
- Confirmed empirically: POST of the 3-field body → SAT **400**.

---

## 4. Corrected producer → consumer path

```
browser picker  →  {account_id, account_type, currency}      (NO secret, NO signature)
   → POST /api/sat/account-selection-intent   (session + CSRF gate)
   → satProxy.handleAccountSelectionIntent
        _p4ValidateTarget(body)         -- strict, only the 3 fields, rejects extras
        _p4IntSecret()                  -- reads server-side env; fail closed if absent
        build 12-field intent            -- random event_id/nonce, server time, seq
        _p4SignIntent(secret, payload)   -- canonical JSON + HMAC-SHA256
   → POST SAT /v1/browser/account-selection-intent  (Bearer, unchanged)
   → SAT AccountSelectionIntentProcessor  -- schema + signature + freshness + replay
   → durable PendingTargetStore → pending_target
```

---

## 5. Changed files

### `mambafx/src/integration/satProxy.js` (only MambaFX source changed)

- New constants: `ACCOUNT_SELECTION_INTENT_SECRET_ENV`,
  `INTENT_SCHEMA_VERSION_P4`, `INTENT_PROVIDER_P4`, `INTENT_SIGNAL_TYPE_P4`,
  `INTENT_MAX_AGE_MS_P4`, `INTENT_MAX_SKEW_MS_P4`, `INTENT_MIN_SECRET_LEN_P4`.
- `_p4CanonicalJson(obj)` — sorted-key compact JSON (mirrors SAT).
- `_p4SignIntent(secret, payload)` — HMAC-SHA256 hex excluding `signature`.
- `_p4IntSecret()` — reads `env[ACCOUNT_SELECTION_INTENT_SECRET]`
  (the proxy's injected env, defaulting to `process.env`), ≥32 chars else `''`.
- `_p4ValidateTarget(body)` — accepts **only** `{account_id, account_type,
  currency}`; rejects extra keys (so client-supplied signature/event_id/nonce/
  sequence/issued_at are refused); strict upper-case account id + charset,
  `demo|real`, upper-case currency 3–5.
- `_p4SourceGeneration()` (=1) and `_p4NextEventSeq()` (monotonic counter).
- `handleAccountSelectionIntent` now: validates the 3-field body → fail closed
  `503 intent_signing_unavailable` when no secret → constructs the complete
  12-field intent with `crypto.randomUUID()` event_id, `crypto.randomBytes(16)`
  nonce, server `Date.now()` issued_at_ms → signs → forwards the **signed**
  intent to SAT. Acknowledgement still mirrors only sanitised fields; `accepted`
  requires SAT `ok === true`.

No SAT source was changed.

### Tests

- `tests/integration/step6P4ServerSideIntentSigning.test.mjs` — **new, 11 tests**.
- `tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` —
  updated for the new signed contract (supplies a synthetic test secret; the
  3-field browser payload is now signed server-side; assertions updated to
  check the forwarded signed 12-field payload preserves the exact target).

---

## 6. Server-side secret handling

- The secret is read only in the MambaFX server process (`satProxy`); the browser
  never receives it and never signs.
- It is never written to a response, log line or the intent payload (only the
  HMAC output is sent).
- Fail closed: missing or <32-char secret → `503 intent_signing_unavailable`,
  nothing forwarded to SAT.
- Not hardcoded; sourced from the already-provisioned env on both sides.

---

## 7. Security and fail-closed guarantees

| Condition | Behaviour |
| --- | --- |
| client sends extra fields (signature/event_id/nonce/seq/issued_at) | **400**, not forwarded |
| malformed account_id / account_type / currency | **400**, not forwarded |
| CSRF missing/incorrect | **403**, not forwarded |
| secret missing or short | **503**, nothing sent |
| SAT unreachable / timeout | **502/504**, `ok:false` (no false acceptance) |
| valid target | signed 12-field intent → SAT; ack mirrors status/event_id + authority flags false |

Fresh event_id/nonce per call, monotonic `event_seq`, server-time
`issued_at_ms`, `source_generation` = 1. Client-supplied signature or metadata
is never trusted. Existing Bearer forwarding and session/CSRF gates preserved.
Transport success is still distinguished from durable acceptance (`accepted`
requires SAT `ok === true`).

---

## 8. Test commands and results (offline — synthetic fixtures, NOT DEMO evidence)

| Command | Result |
| --- | --- |
| `node --test --test-timeout=20000 tests/integration/step6P4ServerSideIntentSigning.test.mjs` | **11 passed** |
| `node --test --test-timeout=20000 tests/integration/step6B2AccountSelectionIntentIntegration.test.mjs` | **9 passed** |
| `node --test --test-timeout=20000 tests/integration/step6*.test.mjs` (MambaFX Step 6) | **93 passed, 0 failed** |
| `python -m pytest tests/test_step6_stage3_stage_a_account_selection_intent.py tests/test_step6_s1_account_identity_evidence_contract.py tests/test_step6_stage2_browser_owner.py tests/test_step6_stage4b_assumed_account_consistency.py tests/test_authorization.py tests/test_step2_preparation_contract.py -q` | **273 passed** |

Also verified end-to-end offline: a server-signed intent is **ACCEPTED by the
real SAT `AccountSelectionIntentProcessor`**, with the exact target fields
persisted and all authority flags false (`target_is_verified_identity:false`,
`execution_authorized:false`, `purchase_capability:false`) — using a synthetic
test secret and a temporary store, never the provisioned secret or an operator
event.

HMAC interoperability verified byte-for-byte: the JS canonical JSON + HMAC
matches Python `canonical_json`/`sign_intent_payload` exactly and SAT verifies
a JS-signed payload.

---

## 9. Runtime restart evidence

- Stopped the existing MFX node process (pid 32152) and restarted it with its
  established mechanism (`node server.js`) so it would load the already
  provisioned `.env` secret.
- After restart: MFX listening on **8787** (the `.env`-configured port; the
  earlier 62664 was a previous runtime override); process pid 8200.
- Health: `/api/sat/config` → **401** (session-gated, as expected);
  P4 signing source present (`_p4SignIntent`), secret name referenced,
  `.env` still holds a 64-char secret (length checked only).
- Note: the restart produced a **first-run setup token** (MFX auth state is
  in-memory and was not persisted) — so a fresh operator login/setup is needed
  in the browser. This does not affect the signing capability itself.
- SAT (pid 38880) was **not** restarted; still healthy on 8765:
  `account-selection-status` 200 with `pending_target: null`, `sync_status:
  NOT_APPLICABLE`, `execution_authorized: false`, `purchase_capability: false`.

**No operator account-selection event was generated; the picker was not
clicked; no account was switched.**

---

## 10. Safety invariants (verified)

- `EXECUTION_ENABLED = False` ✓
- `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"` ✓
- `TARGET_IS_VERIFIED_IDENTITY = False` ✓
- `EXECUTION_AUTHORIZED = False` ✓
- `PURCHASE_CAPABILITY = False` ✓
- REAL execution prohibited ✓
- No account switch; no DEMO/REAL change ✓
- No proposal/purchase/execution dispatch ✓
- `src/market_data/**` unchanged ✓
- `DERIV-AUTH-ACCOUNT-BINDING-001 = OPEN — EXTERNAL` ✓
- No authoritative Deriv identity claim; no second OAuth/Deriv connection ✓

---

## 11. SHA-256 and byte counts

This report is authored byte-identically in:

- `C:\Users\Administrator\mambafx\docs\STEP6_P4_SERVER_SIDE_ACCOUNT_SELECTION_INTENT_SIGNING_CORRECTIVE_IMPLEMENTATION_REPORT.md`
- `C:\Users\Administrator\super-ai-trader\docs\STEP6_P4_SERVER_SIDE_ACCOUNT_SELECTION_INTENT_SIGNING_CORRECTIVE_IMPLEMENTATION_REPORT.md`

Identity verified after writing (`Get-FileHash -Algorithm SHA256`, `Length`);
digest not embedded so the copies stay byte-identical (recorded in transcript).

---

## 12. Next step

Independent, strictly read-only acceptance audit. This report does not
self-certify acceptance.
