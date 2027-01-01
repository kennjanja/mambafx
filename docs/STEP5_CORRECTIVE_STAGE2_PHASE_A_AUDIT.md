# STEP 5 — CORRECTIVE STAGE 2 — PHASE A
# STRICTLY READ-ONLY CORRECTIVE AUDIT: D1 / E1 / SETTLEMENT ENUMERATION

**Read-only.** No file modified. Probes were run in `%TEMP%` only.

## 0. Baseline verified

| Repo | Branch | HEAD |
|---|---|---|
| SAT | `step3-sat-contract-compatibility` | `639da7ef1dcb084ae7bf6202d9ba7778afe34e1f` |
| MambaFX | `step2-mambafx-orchestrator-integration` | `50a700b014e96a36346b319676c1262824340c06` |

`super_ai_trader/lifecycle.py` SHA-256 `02F00F0F18D4D91BD4306ED1A6F880559255043DD1AF1C8BEF0F1CEE8901E790`
(matches the post-corrective audit). Previous preservation evidence:
`%TEMP%\step5_corrective_preservation_manifest.json`,
`%TEMP%\step5_corrective_git_before.txt`, `%TEMP%\step5_corrective_git_after.txt`.

## 1. Exact file / function map

| File | Function / constraint | Role |
|---|---|---|
| `super_ai_trader/lifecycle.py` | `LifecycleCoordinator._recover_missing_settlement_feedback()` (lines 42–100), called from `initialize()` line 39 | the recovery pass under review |
| `super_ai_trader/lifecycle.py` | `LifecycleCoordinator.initialize()` (lines 31–40), `_initialized` flag (line 32) | invocation guard |
| `super_ai_trader/feedback.py` | `FeedbackEvent.__init__` (`event_id = sha256(f"{event_type}:{instruction_id}:{contract_id or ''}")`) | event identity formula |
| `super_ai_trader/store.py` | `enqueue_feedback(instruction_id, event_key, payload)` — `feedback_id = sha256(event_key)`, `INSERT OR IGNORE INTO feedback_outbox` | insertion |
| `super_ai_trader/store.py` | schema `feedback_outbox(feedback_id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, ...)` | DB uniqueness |
| `super_ai_trader/store.py` | `list_settlements(limit=500)` (`ORDER BY settled_at DESC LIMIT ?`), `list_feedback(limit=500)` | enumeration |
| `super_ai_trader/contract_monitor.py` | `ContractMonitor._has_journal_proof(row)` → `verified_demo_attempt_for(journal, instruction_id, attempt_id, contract_id)` | authoritative proof gate |
| `super_ai_trader/journal_proof.py` | `verified_demo_execution_attempts`, `verified_demo_attempt_for` | authoritative proof representation |
| `super_ai_trader/store.py` | `get_contract(contract_id)`, `get_contract_by_instruction(iid)`, `get_settlement(cid)` | lookups |

## 2. D1 — Idempotency guard (independently verified)

1. **`feedback_id` vs `event_key` types/construction** (both `str`, 64-hex):
   - `event_key` (computed in recovery, lines 73–75) =
     `sha256("CONTRACT_SETTLED:<instruction_id>:<contract_id>")` — exactly the
     `FeedbackEvent.event_id` formula (`f"{event_type}:{instruction_id}:{contract_id or ''}"`).
   - `feedback_id` (stored column) = `sha256(event_key)` — see
     `Store.enqueue_feedback`: `feedback_id = sha256(str(event_key).encode("utf-8")).hexdigest()`.
   - Probe: `event_key = b3abb8ca…33f2e`, `feedback_id = cd1d20fb…a2c7` → **not equal**.
2. **Why the skip-set cannot work:** line 61–66 builds `pending_ids` from
   `row.get("feedback_id")`; line 76 tests `event_key in pending_ids` →
   always False. Dead guard. (No behavioural failure: the insert is still
   blocked by the DB unique constraint — see 3.)
3. **DB uniqueness / insertion:** `event_key TEXT NOT NULL UNIQUE` +
   `INSERT OR IGNORE INTO feedback_outbox (...)` (store.py `enqueue_feedback`).
   Probed: re-enqueue with the same `event_key` leaves the row count at 1.
   So duplicate feedback cannot be created; the guard only wasted a lookup.
4. **Smallest correct comparison:** build the skip-set from **`event_key`**
   (i.e. add `row.get("event_key")` to the set, or select only `event_key`),
   and keep comparing `event_key`. That preserves event identity exactly
   (`event_key` is the canonical id used by the outbox).
5. **Recognizing existing records without changing identity:** read
   `feedback_outbox.event_key` values (`Store.list_feedback` rows already
   expose `event_key`); no new column, no identity change, no duplicate.
   Note: `list_feedback(limit=100000)` is also a bounded query; see §4.

## 3. E1 — Journal-proof validation before recovery publishes `CONTRACT_SETTLED`

1. **Authoritative proof representation / rules** (`journal_proof.py`):
   `verified_demo_execution_attempts(journal, instruction_id)` returns
   `{attempt_id: contract_id}` only for attempts with exactly one each of
   `auto_execution_started` → `account_mode_reverified` → `purchase_clicked`
   → `execution_confirmed` in strictly increasing `journal_sequence`, with
   `verified_demo_evidence(...)` on the start/recheck/click evidence and the
   confirmation state `EXECUTED` + same `contract_id`/`attempt_id`.
   `verified_demo_attempt_for(journal, iid, attempt_id, contract_id)` returns
   the exact pair or `None` (fail-closed, requires `len(pairs) == 1`).
   Existing rule: `ContractMonitor._has_journal_proof(row)` takes the
   `attempt_id` from `row["metadata"]["purchase_confirmation"]["execution_attempt_id"]`
   and calls `verified_demo_attempt_for(journal, row.instruction_id, attempt_id, row.contract_id) is not None`.
2. **How recovery can validate before emitting:** for each settlement row
   (`contract_id`, `instruction_id`), resolve the contract row
   (`store.get_contract(contract_id)`); require it to exist and
   `contract_row["instruction_id"] == settlement.instruction_id`; obtain
   `purchase_confirmation.execution_attempt_id` from the contract metadata
   (the same field `_has_journal_proof` uses); call
   `verified_demo_attempt_for(self.journal, instruction_id, attempt_id, contract_id)`
   and require a non-None exact match. Only then proceed.
   Use the existing `ContractMonitor`/`journal_proof` API (do not invent a
   second proof path).
3. **Fail-closed for missing/malformed/conflicting/incomplete proof:** return
   `False`/skip when: contract row missing; `metadata` malformed; no
   `purchase_confirmation`; `execution_attempt_id` missing or not a `str`;
   journal proof `None` (including the malformed/gap cases where
   `verified_demo_execution_attempts` returns `{}`); contract
   `instruction_id` ≠ settlement `instruction_id`. All → skip, no emit.
4. **Identity fields consistency:** check `contract_id` (row key == settlement
   key == proof contract), `instruction_id` (row == settlement), attempt id
   non-empty string, account mode DEMO (proof already enforces verified-DEMO
   evidence). `prediction_id` may be read for metadata but the definitive
   checks are contract↔settlement↔journal proof. (Probe: contract metadata has
   `purchase_confirmation.execution_attempt_id`, `account_mode`, `contract_id`.)
5. **Never create settlement / manufacture proof:** recovery must only **read**
   (`list_settlements`, `get_contract`, `journal_proof`); it must never call
   `save_settlement`, `register_contract`, or journal `append`. The current
   code already respects this (only `feedback_outbox.enqueue`); the correction
   keeps it.

## 4. Settlement enumeration (`list_settlements(limit=10000)`)

- `Store.list_settlements(limit=500)` is `ORDER BY settled_at DESC LIMIT ?`.
  Recovery calls it with `limit=10000` → **silent truncation** above 10 000
  settlements (older rows never considered). Same for `list_feedback(100000)`.
- Minimal, storage-convention-consistent fix: add a **keyset-paginated**
  helper in `Store` (e.g. `iter_settlements(batch=1000)` using
  `WHERE (settled_at, contract_id) < (?, ?) ORDER BY settled_at DESC, contract_id DESC LIMIT ?`
  reusing the existing row decoder `_settlement_row`), or a
  `list_all_settlements()` query without a fixed cap (`LIMIT -1`).
  Keyset pagination is preferred (bounded memory, no cap, deterministic
  tie-break by `contract_id`). Same pattern for the feedback `event_key`
  read used by D1 (or select only `event_key` via a small dedicated query).
- Compatibility: purely additive `Store` methods; existing `list_settlements(limit)`
  callers unchanged.

## 5. Cross-cutting inspection

| Concern | Finding |
|---|---|
| Repeated recovery | idempotent today via DB unique `event_key` + `INSERT OR IGNORE` (probed rec1/2/3 → 1 event). After D1 fix the guard short-circuits too. |
| Concurrent coordinator init | `self._initialized` guards same instance; two instances → DB unique constraint blocks duplicates. (No cross-process lock in recovery; matches existing design, residual risk unchanged.) |
| Concurrent feedback insertion | `INSERT OR IGNORE` + PK/UNIQUE → one row. |
| Existing feedback preserved | `INSERT OR IGNORE`, never UPDATE/DELETE — preserved. |
| Transactional behaviour | `enqueue_feedback` uses `store.session()` (with db: transaction). |
| HMAC + schema | payload same shape as normal `CONTRACT_SETTLED` (`event_type/instruction_id/contract_id/outcome/source_id/metadata`), signs/verifies (probed in prior audit). |
| Crash after settlement, before feedback | the recovery pass is exactly for this; after E1 it only emits when journal proof validates. |
| `list_feedback(limit=100000)` for skip-set | bounded; replace with a dedicated `event_key` query / paginated read. |

## 6. Minimal scope conclusion

Only `super_ai_trader/lifecycle.py` (`_recover_missing_settlement_feedback`)
and additive helpers in `super_ai_trader/store.py` (complete enumeration /
keyset iteration for settlements and feedback event keys) are needed, plus new
focused tests. No MambaFX change. No execution/purchase/proposal. No proof
manufacture, no settlement write.

**STOP — Phase A complete. Awaiting Phase B plan and explicit authorization
before any modification.**
