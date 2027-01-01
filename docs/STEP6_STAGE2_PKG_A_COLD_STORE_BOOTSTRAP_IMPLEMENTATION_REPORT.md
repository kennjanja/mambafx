# STEP 6 — STAGE 2 — PKG-A — COLD-STORE BOOTSTRAP IMPLEMENTATION REPORT

**Package:** PKG-A (fixes D-1 HIGH — MFX cold-store bootstrap deadlock)
**Date:** 2026-12-31
**Scope:** MFX `accountIdentityVerifier.mjs` only. No route enablement, no execution, no config change.

---

## 1. Defect (reproduced before fix)

`accountIdentityVerifier.mjs` `verify()`:
- ~L492: on a cold anchor (`anchor === null`) `stableCount = Math.min(stableCount, 1)`.
- ~L496: `if (Number(evidence.stable_observation_count) > stableCount) → REJECTED stable_observation_count_inflated`.
- ~L513–521: `saveAnchor(...)` **after** the reject.

A live SAT record **always** declares `stable_observation_count >= 2`, so a cold store rejects it and never writes an anchor — permanently un-bootstrappable.

**Reproduced** in isolated `%TEMP%` stores (`pkg_a_test.mjs` before fix): 11/17 pass; T1 (`cold_bootstrap_not_verified`), T2 (`first_is_bootstrap`/`second_verified`), T7, T8 failed with `stable_observation_count_inflated`.

---

## 2. Change (smallest safe correction)

File: `C:\Users\Administrator\mambafx\src\integration\accountIdentityVerifier.mjs` (untracked in MFX working tree).
- `26477 → 27639` bytes.
- SHA-256 after: `ba2c3e9bb7de972c464af7ff7fff10060ed9f4dc07fef2c00558c1795c34f998`
- SHA-256 before: `726441d86a436e52db22bd82187445142684835b1ddb6fbbbc3c586c41ec3343`

### Bootstrap protocol
On a **cold** anchor, a record that has ALREADY passed schema, secret gate, HMAC, freshness/skew, expiration, revocation and replay checks is persisted as a **bootstrap anchor** with `stableCount = 1` (the declared count is *never* trusted to grant stability), replay is recorded, and the call returns `UNAVAILABLE / bootstrap_anchor_established`.

Implementation details:
1. `let bootstrap = false;` beside `anchor`/`stableCount`.
2. Cold branch sets `bootstrap = true; stableCount = 1;` (replacing `Math.min(...,1)`).
3. Inflation check now only applies when `!bootstrap` (declared count cannot bootstrap trust).
4. Before `saveAnchor`: atomic guard — if `bootstrap && store.getAnchor(owner)` already exists, return `UNAVAILABLE / bootstrap_anchor_already_established` (losing race cannot overwrite).
5. `stableOk = !bootstrap && ...` so bootstrap cannot yield `VERIFIED`.
6. After anchor commit: `if (bootstrap) return UNAVAILABLE/bootstrap_anchor_established;` before the `enforceStable` gate.

### Threat properties preserved (unchanged)
- HMAC verification (timing-safe), canonical payload, closed schema, strict field validation.
- Freshness / TTL / skew; revocation (session/account/evidence); replay table.
- Owner + generation binding (`_sameIdentity`), session-changed and account-switched detection + durable revocation.
- `execution_authorized:false`, `purchase_capability:false` hard-coded in `_result()`.
- A rejected record **never** mutates anchor state (all checks precede `saveAnchor`).

---

## 3. Test evidence (isolated temp stores, no production DB, no secret printed)

| Test | Before fix | After fix |
|---|---|---|
| `pkg_a_test.mjs` | exit 1, **11/17** (T1/T2/T7/T8 fail) | exit 0, **17/17** |
| `pkg_a_regression.mjs` (mode confusion, binding, mask, revocation) | — | exit 0, **7/7** |

Case list (after fix): T1 bootstrap not VERIFIED + anchor created (stable=1); T2 first bootstrap→second VERIFIED + flags false; T3 tampered rejected no anchor; T4 wrong secret rejected no anchor; T5 unknown field rejected; T6 expired rejected no anchor; T7 generation change rejected; T8 replay rejected; T9 inflated rejected on warm anchor; T10 concurrent first record not VERIFIED; T11 empty store readable.

### Live evidence proof (`pkg_a_live_probe.mjs`, read-only GET to SAT, isolated stores)
- cold store + live record → `UNAVAILABLE / bootstrap_anchor_established`
- after 1.2 s, second live record → `VERIFIED`, `execution_authorized:false, purchase_capability:false`
- `AccountIdentityBroker.establish()` → `VERIFIED`, flags false
- sandbox removed.

---

## 4. Changed-file manifest
| File | Before | After |
|---|---|---|
| `C:\Users\Administrator\mambafx\src\integration\accountIdentityVerifier.mjs` | 26477 B / `726441d8…` | 27639 B / `ba2c3e9b…` |

No other source file changed. No config/.env change. No route enabled. No process restarted.

## 5. Known limitations / notes
- Bootstrap establishes an **anchor**, never `VERIFIED`. Observation consistency ≠ authoritative Deriv identity (unchanged).
- This package does **not** address D-2 (intent ordering) or D-3 (binding wiring); those are PKG-B / PKG-C.

## 6. Security analysis
Bootstrap cannot be exploited to skip stability: the declared count is discarded on cold anchor; `VERIFIED` requires a subsequent independent observation (`!bootstrap`, interval elapsed, strictly increasing seq). HMAC/schema/freshness/revocation/replay all still gate before any anchor write. Anchors are owner-scoped and atomic-guarded.

## 7. Recommendation
Proceed to independent PKG-A acceptance review. **Do not** declare Stage 2 complete.