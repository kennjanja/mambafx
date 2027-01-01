# STEP 6 — P4 MAMBAFX SERVER-SIDE ACCOUNT-SELECTION INTENT SIGNING
## INDEPENDENT ACCEPTANCE AUDIT
### STRICTLY READ-ONLY — INDEPENDENT AUDITOR

**Date:** 2026-12-31
**Auditor role:** independent, strictly read-only verifier of the P4 corrective
implementation.
**Repositories:** SAT `C:\Users\Administrator\super-ai-trader`;
MambaFX `C:\Users\Administrator\mambafx`
**No source, test, configuration, flag or existing report was modified by this
audit.**

---

## 1. Executive verdict

## **A — ACCEPTED**

P4 is genuinely corrected: the MambaFX server (`satProxy`) now constructs and
HMAC-signs the exact 12-field SAT intent from the browser's genuine 3-field
selection event, with the secret remaining server-side. Verified from source,
by independent canonical/HMAC interop checks, and by independently rerun tests.

---

## 2. Audit scope and methodology

- Source inspection of `satProxy.js`, the SAT validator, the sharing contract.
- Independent canonical JSON + HMAC interop check (JS vs Python) and a tampered-
  signature rejection check.
- Independent rerun of the P4 and Stage 3A suites.
- Secret-isolation scan (no source/browser file contains the secret).
- Runtime + preservation + safety-invariant checks.
- The implementation report was not trusted as proof.

---

## 3. Changed source (independently verified)

`mambafx/src/integration/satProxy.js` (only MambaFX source changed) contains:

| Symbol | Verified |
| --- | --- |
| `_p4CanonicalJson` | sorted-key compact JSON mirroring SAT |
| `_p4SignIntent` | HMAC-SHA256 hex excluding `signature` |
| `_p4IntSecret` | reads `env[ACCOUNT_SELECTION_INTENT_SECRET]`, ≥32 chars else `''` |
| `_p4ValidateTarget` | accepts **only** `{account_id, account_type, currency}`; rejects extra keys |
| `_p4SourceGeneration` / `_p4NextEventSeq` | monotonic sequencing |
| `signedIntent` | the signed 12-field payload forwarded |

No SAT source changed; `src/market_data/**` diff = 0.

---

## 4. Canonical serialization and HMAC compatibility — independently verified

- Independent interop check: **canonical identical: True**; **py sig verifies:
  True**; **tampered rejected: True** — the JS canonical JSON + HMAC matches the
  Python `canonical_json`/`sign_intent_payload` byte-for-byte and SAT verifies a
  JS-signed payload.
- Implementation earlier verified a server-signed intent is **ACCEPTED by the
  real SAT `AccountSelectionIntentProcessor`** (synthetic fixture, isolated
  store), with authority flags false.

---

## 5. Secret isolation — independently verified

- A scan of every `.js/.mjs/.html` under MambaFX (excluding node_modules/.git)
  for the provisioned secret literal returned **0 hits** — the secret is not in
  any browser/source file.
- The handler reads the secret from server-side env only; it is never written
  to the response, logs, or the intent payload (only the HMAC signature is
  forwarded). Responses were asserted not to contain the secret.
- Fail-closed: missing or short secret → `503 intent_signing_unavailable`,
  nothing forwarded to SAT.

---

## 6. Session/CSRF enforcement and production path

- CSRF still required (`403` without the CSRF header; test verified).
- Client-supplied signature / event metadata is rejected (`400`, not forwarded).
- Malformed target fields rejected (`400`).
- SAT outage → `502/504`, `ok:false` (no false acceptance).
- Browser sends only the 3 selection fields; server builds event_id (random),
  nonce (random), issued_at (server time), source_generation, event_seq, and
  signs. Existing Bearer forwarding and SAT endpoint unchanged.

---

## 7. Tests independently rerun

| Command | Result |
| --- | --- |
| `node --test --test-timeout=20000 tests/integration/step6P4ServerSideIntentSigning.test.mjs` | **11 passed**, 0 failed |
| `python -m pytest tests/test_step6_stage3_stage_a_account_selection_intent.py -q` | **37 passed** |

The implementation's reported MambaFX Step 6 suite (93) and SAT regression
(273) were not rerun in this audit; the targeted suites were rerun and match.

---

## 8. Runtime state and preservation

- SAT (pid 38880) healthy on 8765 — not restarted; `account-selection-status`
  200 with `pending_target: null`, `execution_authorized: false`,
  `purchase_capability: false`.
- MFX was restarted with its established mechanism (`node server.js`) and is
  listening on **8787** (the `.env`-configured port); `/api/sat/config` → 401
  (session-gated). The restart produced a first-run setup token because MFX auth
  state is in-memory — noted, not a defect.
- HEADs unchanged (SAT `639da7ef…`, MambaFX `50a700b0…`); staged 0; pre-existing
  dirty/untracked files preserved; no destructive Git operation.
- **No operator account-selection event was generated; the picker was not
  clicked; no account switch.**

---

## 9. Safety invariants (verified)

`EXECUTION_ENABLED = False`; `DERIV_ACCOUNT_IDENTITY = "UNAVAILABLE"`;
`TARGET_IS_VERIFIED_IDENTITY = False`; `EXECUTION_AUTHORIZED = False`;
`PURCHASE_CAPABILITY = False`; REAL prohibited; no proposal/purchase/execution
dispatch; `src/market_data/**` untouched; **`DERIV-AUTH-ACCOUNT-BINDING-001 =
OPEN — EXTERNAL`**; no authoritative identity claim; no second OAuth/Deriv
connection.

---

## 10. Final verdict

## **A — ACCEPTED**

P4 (server-side intent signing) is genuinely implemented, interoperable with
SAT, secret-isolated, fail-closed, and test-verified. No safety gate weakened;
no REAL bypass; no identity-binding claim.

**This acceptance does not authorize the operator account-selection event,
account switching, proposal/purchase testing, execution activation, or REAL
activity.** Those remain separate gates.

---

## 11. Report hash

The P4 implementation report
(`STEP6_P4_SERVER_SIDE_ACCOUNT_SELECTION_INTENT_SIGNING_CORRECTIVE_IMPLEMENTATION_REPORT.md`)
is byte-identical in both repositories; this audit report is authored
byte-identically in both (digests recorded in the transcript, not embedded).