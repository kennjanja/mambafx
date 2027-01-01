# PHASE 5 — MAMBAFX DOCUMENTATION RECONCILIATION

## Findings D-1 through D-4

**Date (UTC):** 2027-01-01
**Repository:** `kennjanja/mambafx`
**Baseline (verified before editing):** `main` @ `45dbca66361cdec721a037dc65de266b7dbcf1aa`
**Scope:** documentation only — D-1, D-2, D-3, D-4.
**Out of scope (untouched):** D-5 (SAT duplicate repo), D-7 (SAT `stash@{0}`).

---

## 1. ORIGINAL FINDINGS (from Phase 4)

| ID | File | Finding |
| --- | --- | --- |
| D-1 | `docs/STEP4_UNIFIED_APPLICATION.md` | SAT shown at `127.0.0.1:5099`; authoritative default is `8765` |
| D-2 | `README.md`, `SYSTEM_ARCHITECTURE.md` | Text still described browser-side code placing Deriv contracts directly |
| D-3 | `README.md` | Old Worker URL `mambafx-backend.kenkin1122.workers.dev` presented as the current backend |
| D-4 | `SYSTEM_ARCHITECTURE.md` | Missing the Phase-12 purchase gate + instruction-client architecture |

---

## 2. EXACT FILES MODIFIED

| File | + | − | Purpose |
| --- | ---: | ---: | --- |
| `README.md` | 47 | 18 | D-2 (execution model, bot-page wording), D-3 (Worker URL + endpoints) |
| `SYSTEM_ARCHITECTURE.md` | 123 | 7 | D-2 (overview/BAZU/auth flow), D-3 (diagram URL), D-4 (Phase-12 section) |
| `docs/STEP4_UNIFIED_APPLICATION.md` | 1 | 1 | D-1 (SAT port) |
| **Total** | **171** | **26** | 3 files |

This report (`docs/PHASE5_MAMBAFX_DOCUMENTATION_RECONCILIATION_REPORT.md`) is
the fourth new untracked file created by this phase.

No other file in the repository was modified. The five pre-existing untracked
items (`data/` ×2, `src/market_data/` ×3) were not staged, committed, or changed.

---

## 3. CORRECTIONS AND EVIDENCE AGAINST IMPLEMENTATION

### D-1 — SAT port

**Change** (`docs/STEP4_UNIFIED_APPLICATION.md`, architecture diagram):

```
- Super AI Trader  (python -m super_ai_trader.server, 127.0.0.1:5099)
+ Super AI Trader  (python -m super_ai_trader.server, 127.0.0.1:8765)
```

**Evidence.** `super_ai_trader/server.py` reads
`os.environ.get("SUPER_AI_TRADER_PORT", "8765")` — default **8765**.
`super-ai-trader/.env.example` sets `SUPER_AI_TRADER_PORT=8765`, and the
installed MambaFX `.env` points `SUPER_AI_TRADER_BASE_URL` at loopback port
`8765`. `docs/PHASE12_INSTRUCTION_ONLY.md` already showed `8765`.

**Consistency check.** A grep for numeric port-like references in that document
returned exactly one match (the diagram line above); no other number was
changed. A repository-wide grep for `5099` after the edit returns only
unrelated CSV data rows, not port references.

### D-2 — Obsolete browser-side execution

**`README.md`.** The "Production" section's prose that said *"Trading runs in
the browser …"* and *"Rise/Fall buttons place manual contracts … Stop blocks new
purchases …"* was replaced with an explicit **instruction-only execution model**:

- MambaFX is the user-facing application (market data, strategies, predictions);
- it sends trading **instructions** to Super AI Trader;
- **Super AI Trader is the sole execution and purchase authority**;
- browser-side components (grid, bot dashboards, widgets) do not independently
  purchase contracts — a purchase gate wraps `window.WebSocket` and drops every
  `proposal`/`buy` frame on any code path, and `src/bazu/execution.js` is disabled;
- authorization and identity gates remain mandatory; DEMO-only.

**`SYSTEM_ARCHITECTURE.md`.** The Overview paragraph was corrected so the app is
described as the user-facing application that retains its Deriv OAuth/API and
market-data infrastructure but does **not** execute contracts itself. The BAZU
section now states `buyRiseFall` throws `E_MFX_EXECUTION_DELEGATED` and that BAZU
output is a signal to be submitted to SAT as an instruction. The Authentication
Flow step that said the browser calls `/ws/otp` to get a trading WebSocket OTP
was corrected: that route is retired (`410 legacy_execution_retired`).

**Evidence.** `src/integration/purchaseGate.js` wraps `window.WebSocket` and
drops purchase frames, emitting `EXECUTION DELEGATED TO SUPER AI TRADER` and
failing closed for unclassified purchase-like frames;
`src/bazu/execution.js` throws `E_MFX_EXECUTION_DELEGATED`;
`src/index.js` returns `410 legacy_execution_retired` for the retired route;
`server.js` fences the legacy purchase routes with `410` and delegates to SAT.

### D-3 — Obsolete Worker URL

**`README.md`, Backend bullet.** The hard-coded
`https://mambafx-backend.kenkin1122.workers.dev` line was replaced with a
statement that the Worker is named `mambafx-backend` (`wrangler.jsonc`
`"name": "mambafx-backend"`), that the front-end resolves it through the
`index.html` constant `BACKEND_URL`, and that the deployed workers.dev hostname
follows the Cloudflare account subdomain and should be verified in the
Cloudflare dashboard after `wrangler deploy` rather than assumed. The supported
Worker routes were listed **from `src/index.js`**: `GET /`, `GET /health`,
`GET /auth/start`, `GET /auth/callback`, `POST /auth/exchange`,
`GET /me/session`, `GET /me/accounts`, `POST /logout`, `POST /ws/otp` (retired,
`410 legacy_execution_retired`). `BACKEND.md` is pointed to as the authoritative
endpoint table.

**Evidence.** `src/index.js` route dispatch (pathname comparisons) lists exactly
these routes; `wrangler.jsonc` sets the Worker name; `index.html` defines the
`BACKEND_URL` constant used by the OAuth flow; `BACKEND.md` (already current at
`45dbca6`) documents the same endpoints. After the edit, `git grep kenkin1122
-- README.md` returns no match.

### D-4 — Missing Phase-12 architecture

**`SYSTEM_ARCHITECTURE.md`.** Added a new section **"Phase 12 — Instruction-only
execution and the purchase gate"**, inserted after the Phase 8 Engine section
and before Authentication Flow, covering:

1. **Flow diagram** — engine → finalized signal → MFX instruction adapter →
   `POST <SUPER_AI_TRADER_BASE_URL>/v1/sources/MAMBAFX/instructions` → SAT
   validation/storage/provenance → contract registry → execution adapter →
   operator authorization → Deriv browser execution → journal/reconciliation →
   feedback.
2. **Purchase gate (browser)** — `src/integration/purchaseGate.js` and the
   inline `index.html` script wrap `window.WebSocket`, drop every `proposal`/`buy`
   frame from any code path, allow non-purchase traffic through, emit
   `EXECUTION DELEGATED TO SUPER AI TRADER`, fail closed. `buyRiseFall` in
   `src/bazu/execution.js` throws `E_MFX_EXECUTION_DELEGATED`.
3. **Instruction client** — `src/integration/satInstructionClient.mjs`:
   validated payload, stable `instruction_id` (hash of source, symbol,
   direction, epoch), file-backed `DedupStore` written before the HTTP call,
   HTTP 202/409/400/401/403/5xx + timeout/network handling, **no Deriv
   fallback**, opt-in `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` (default off),
   bearer `MAMBAFX_API_TOKEN`.
4. **Server-side SAT communication** — `server.js` (loopback-only) hosts the
   authenticated `/api/sat/*` routes and the HMAC-signed feedback receiver
   (`/api/sat/feedback`); the browser never holds the SAT token and never talks
   to SAT directly; `satSupervisor.mjs` spawns at most one SAT child on loopback
   and reports `UNAVAILABLE` on failure.
5. **SAT authorization and purchase boundary** — SAT validates/stores with
   provenance and, after explicit operator authorization on a DEMO account,
   executes; authorization and identity gates remain mandatory.
6. **Lifecycle feedback** — the eight emitted states (`VALIDATED`,
   `NOT_EXECUTED`, `REJECTED`, `EXECUTING`, `EXECUTED`, `UNCERTAIN`,
   `CONTRACT_IDENTIFIED`, `CONTRACT_SETTLED`); `FeedbackCorrelator` correlates
   on `instruction_id` and signal id, ignores duplicate/stale/out-of-order
   events, never treats `VALIDATED` as `EXECUTED` or `UNCERTAIN` as
   `NOT_EXECUTED`; the MambaFX receiver is fail-closed and **off by default**
   (`MAMBAFX_FEEDBACK_RECEIVE_ENABLED=1`, a `MAMBAFX_FEEDBACK_SECRET` of ≥32
   characters, `MAMBAFX_FEEDBACK_MAX_SKEW_SECONDS` default 300).
7. **Fail-closed and uncertain outcomes** — no direct Deriv fallback if SAT is
   unavailable; a timeout keeps the instruction id locked; **`UNCERTAIN` is
   never automatically retried** and is not treated as `NOT_EXECUTED`.
8. **Configuration** — `SUPER_AI_TRADER_BASE_URL`, `MAMBAFX_API_TOKEN`,
   `SUPER_AI_TRADER_TIMEOUT_MS` (default 8000),
   `MAMBAFX_INSTRUCTION_SUBMIT_ENABLED` (default off); never commit tokens.

Every claim in this section was checked against the source before writing:
`purchaseGate.js`, `satInstructionClient.mjs`, `satProxy.js`,
`feedbackReceiver.mjs`, `satSupervisor.mjs`, `src/bazu/execution.js`,
`server.js`, `index.html`, and `docs/PHASE12_INSTRUCTION_ONLY.md`. No new
architecture or unimplemented capability was introduced.

---

## 4. VALIDATION RESULTS

| # | Check | Result |
| --- | --- | --- |
| 1 | Starting baseline | `main` @ `45dbca66361cdec721a037dc65de266b7dbcf1aa`; tracked tree clean; 5 untracked (`data/`×2, `src/market_data/`×3) |
| 2 | Each affected document + implementation references inspected | ✔ (evidence in §3) |
| 3 | Only the four authorized corrections made | ✔ 3 files, all `.md` |
| 4 | Re-search for obsolete direct-execution descriptions | ✔ no matches in the 3 docs (`Rise/Fall buttons place manual`, `place manual contracts`, `Stop blocks new purchases`, `runs in the browser, not as`) |
| 5 | Port reference vs implementation | ✔ `8765` in doc matches `server.py` default; `5099` removed from the doc |
| 6 | Worker URL correction | ✔ verified against `wrangler.jsonc`, `src/index.js` routes, `index.html` `BACKEND_URL`; `kenkin1122` no longer appears anywhere in the 3 docs (README **and** the SYSTEM_ARCHITECTURE.md diagram — the diagram's old URL + "contract trading" wording were corrected in the acceptance pass) |
| 7 | Purchase-gate / instruction-client docs vs implemented system | ✔ every named file, symbol, state and route verified against source |
| 8 | Documentation/link checks | no doc-link checker exists in the repo; a backtick path-existence scan of the 3 docs found every path referenced by this diff resolves; the only unresolved bare names (`bridge.js`, `dabBot.js`, `execution.js`, `riseFallDashboard.test.mjs`, `step4UnifiedLifecycle.test.mjs`, `satProxy.js` as a bare name) are pre-existing and appear in 0 lines of this diff |
| 9 | `git diff --check` | ✔ clean (exit 0, no whitespace errors) |
| 10 | Complete final diff reviewed | ✔ README.md, SYSTEM_ARCHITECTURE.md, docs/STEP4_UNIFIED_APPLICATION.md |
| 11 | No source / test / OAuth / config / market-data changed | ✔ `git diff --name-only -- src tests server.js index.html wrangler.jsonc package.json .env.example` → empty |
| 12 | Five untracked items remain untouched | ✔ `git status --porcelain=v1 -uall` untracked = exactly `data/mambafx_account_selection_seq_state.json`, `data/mambafx_identity_evidence.sqlite3`, `src/market_data/derivMarketDataBrowser.js`, `src/market_data/derivMarketDataService.mjs`, `src/market_data/eventEmitter.mjs` |

---

## 5. FINAL GIT STATUS (pre-commit)

```
$ git status --porcelain=v1 -uall
 M README.md
 M SYSTEM_ARCHITECTURE.md
 M docs/STEP4_UNIFIED_APPLICATION.md
?? data/mambafx_account_selection_seq_state.json
?? data/mambafx_identity_evidence.sqlite3
?? docs/PHASE5_MAMBAFX_DOCUMENTATION_RECONCILIATION_REPORT.md
?? src/market_data/derivMarketDataBrowser.js
?? src/market_data/derivMarketDataService.mjs
?? src/market_data/eventEmitter.mjs
```

The only new untracked item is this report. The five pre-existing untracked
items (`data/` ×2, `src/market_data/` ×3) are unchanged.

```
$ git diff --stat
 README.md                          | 47 ++++++++++++++-----
 SYSTEM_ARCHITECTURE.md             | 123 ++++++++++++++++++++++++++++++++++---
 docs/STEP4_UNIFIED_APPLICATION.md  |   1 +
 3 files changed, 171 insertions(+), 26 deletions(-)
```

Staged: none. Commits: none at report-writing time (commit/push performed only
after the acceptance verdict — see the acceptance section appended below).

---

## 6. D-5 AND D-7 — CONFIRMED UNTOUCHED

- **D-5** (SAT duplicate top-level Stage 6H/6I report copies under
  `super_ai_trader/`): not investigated or altered by this phase. No SAT
  repository file was changed.
- **D-7** (SAT `stash@{0}` on `stage5-windows`, 2026-12-15): not applied,
  popped, dropped, or inspected for content.

---

## 7. WHAT THIS PHASE DID NOT DO

- No source code, tests, OAuth/authentication, SAT execution, account-selection,
  runtime configuration, database/journal, or `src/market_data/**` change.
- No stage/commit/push at report-writing time.
- No force-push, reset, clean, checkout, restore, stash, or history rewrite.
- No new architecture or unimplemented capability documented.
- No change to Trading functionality; no Stage 6J work started.

---

## 8. INDEPENDENT READ-ONLY ACCEPTANCE AUDIT

A separate read-only audit was run on the final documentation diff before any
commit. First pass found one incomplete item:

- **First pass finding:** `SYSTEM_ARCHITECTURE.md` still contained the old
  Worker host `mambafx-backend.kenkin1122.workers.dev` and the words
  "contract trading" inside its ASCII diagram, so D-3 was only partially
  resolved. Also the README top-line framing ("automated trading bots") and the
  bot-page table still implied direct trading.
- **Correction applied:** the diagram was corrected to `mambafx-backend`
  (hostname to verify in Cloudflare dashboard), `/ws/otp` marked
  `RETIRED -> 410`, and the Deriv socket annotated `NOT purchase`; the README
  framing and bot table now say signal generation only / instruction
  submission.

**Re-audit after correction — verdict: A — ACCEPTED**

| Audit check | Result |
|---|---|
| Baseline unchanged (`HEAD` = `45dbca6…`) | ✔ |
| Changed tracked files = 3 `.md` only | ✔ `README.md`, `SYSTEM_ARCHITECTURE.md`, `docs/STEP4_UNIFIED_APPLICATION.md` |
| No non-`.md` tracked change | ✔ none |
| No staged changes | ✔ |
| `git diff --check` | ✔ clean (exit 0) |
| No change under `src/`, `tests/`, `server.js`, `index.html`, `wrangler.jsonc`, `package.json`, `.env*` | ✔ none |
| `src/market_data/**` SHA-256 unchanged vs Phase 3 | ✔ all three hash prefixes match |
| `data/` files unchanged | ✔ same two files, same sizes/timestamps |
| No obsolete phrases remain (`place manual contracts`, `Rise/Fall buttons place`, `Stop blocks new purchases`, `runs in the browser, not`, `kenkin1122`, `contract trading`) | ✔ none |
| D-1 port = `8765` matches `server.py` default | ✔ |
| D-2 instruction-only model accurate vs `purchaseGate.js`, `src/bazu/execution.js` | ✔ |
| D-3 Worker name + route list match `wrangler.jsonc` / `src/index.js` | ✔ |
| D-4 section matches `satInstructionClient.mjs`, `satProxy.js`, `feedbackReceiver.mjs`, `satSupervisor.mjs`, `docs/PHASE12_INSTRUCTION_ONLY.md` | ✔ |
| D-5 (SAT duplicates) and D-7 (SAT stash) untouched | ✔ |
| Five pre-existing untracked items preserved | ✔ |
| Only new untracked item is this report | ✔ |

**Verdict: A — ACCEPTED.**

---

## 9. GIT RELEASE (performed after the A verdict)

A single documentation-only commit containing the three modified `.md` files
and this report, pushed to `main` without force.

| Item | Value |
|---|---|
| Commit | `5d96c3e66e4180dffa408846e3fea90cb4258724` |
| Subject | `docs: Phase 5 documentation reconciliation (D-1..D-4)` |
| Files in commit | `README.md`, `SYSTEM_ARCHITECTURE.md`, `docs/STEP4_UNIFIED_APPLICATION.md`, `docs/PHASE5_MAMBAFX_DOCUMENTATION_RECONCILIATION_REPORT.md` |
| Push | `45dbca6..5d96c3e  main -> main` (no force) |
| Local `main` HEAD | `5d96c3e66e4180dffa408846e3fea90cb4258724` |
| GitHub `origin/main` | `5d96c3e66e4180dffa408846e3fea90cb4258724` (`ls-remote` confirmed) |
| Ahead / behind | `0  0` |
| Tracked working tree | clean |
| Untracked preserved | `data/` ×2 and `src/market_data/` ×3 (unchanged) |

This follow-up adds only these release pointers to this report (documentation
only); no source, test, configuration or market-data file changed.

*End of docs/PHASE5_MAMBAFX_DOCUMENTATION_RECONCILIATION_REPORT.md*
