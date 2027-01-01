// Phase 4 — Native execution repository (Store port).
// Ported from SAT `super_ai_trader/store.py` methods used by authorization,
// deduplication, reconciliation and recovery.

import { openExecutionDatabase, utcNow } from './executionDatabase.mjs';
import { State } from '../states.mjs';

function rowToObject(row) {
  if (!row) return {};
  return { ...row };
}

export class ExecutionRepository {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = openExecutionDatabase(dbPath);
  }

  close() {
    if (this.db) { try { this.db.close(); } catch { /* ignore */ } this.db = null; }
  }

  // -------------------------------------------------------------- executions
  /**
   * Record a validated instruction (source-scoped dedup). Returns { added, reason }.
   * Port of Store.add_instruction_detailed.
   */
  addInstruction(instruction, sourceId = null) {
    const now = utcNow();
    const instructionId = instruction.instruction_id;
    const report = {
      instruction_id: instructionId,
      state: State.VALIDATED,
      execution_status: 'NOT_EXECUTED',
      message: 'Validated and recorded; no trade has been placed.',
    };
    const src = sourceId || instruction.source_id || null;
    if (src !== null) report.source_id = src;

    try {
      const tx = this.db.exec.bind(this.db);
      tx('BEGIN IMMEDIATE');
      try {
        if (src !== null) {
          const seen = this.db.prepare(
            'SELECT internal_instruction_id FROM source_instruction_keys WHERE source_id = ? AND instruction_id = ?',
          ).get(src, instructionId);
          if (seen) { this.db.exec('ROLLBACK'); return { added: false, reason: 'duplicate_instruction_id' }; }
        }
        const existing = this.db.prepare(
          'SELECT source_id FROM executions WHERE instruction_id = ?',
        ).get(instructionId);
        if (existing) {
          if (src !== null && existing.source_id === src) {
            this.db.exec('ROLLBACK'); return { added: false, reason: 'duplicate_instruction_id' };
          }
          if (src !== null && existing.source_id !== null && existing.source_id !== undefined) {
            this.db.exec('ROLLBACK'); return { added: false, reason: 'cross_source_instruction_id_collision' };
          }
          this.db.exec('ROLLBACK'); return { added: false, reason: 'duplicate_instruction_id' };
        }
        this.db.prepare(
          `INSERT INTO executions
           (instruction_id, prediction_id, state, instruction_json, report_json, created_at, updated_at, source_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          instructionId, instruction.prediction_id, String(State.VALIDATED),
          JSON.stringify(instruction), JSON.stringify(report), now, now, src,
        );
        if (src !== null) {
          this.db.prepare(
            `INSERT INTO source_instruction_keys (source_id, instruction_id, internal_instruction_id, created_at)
             VALUES (?, ?, ?, ?)`,
          ).run(src, instructionId, instructionId, now);
        }
        const parentId = instruction.parent_instruction_id;
        const tickEventId = instruction.tick_event_id;
        if (typeof parentId === 'string' && parentId.trim()
            && typeof tickEventId === 'string' && tickEventId.trim()) {
          this.db.prepare(
            `INSERT INTO child_instruction_keys (parent_instruction_id, tick_event_id, instruction_id, created_at)
             VALUES (?, ?, ?, ?)`,
          ).run(parentId, tickEventId, instructionId, now);
        }
        this.db.exec('COMMIT');
        return { added: true, reason: 'recorded' };
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE') || String(err.message || '').includes('PRIMARY')) {
        return { added: false, reason: 'duplicate_instruction_id' };
      }
      throw err;
    }
  }

  addInstructionBool(instruction, sourceId = null) {
    return this.addInstruction(instruction, sourceId).added;
  }

  sourceInstructionExists(sourceId, instructionId) {
    const row = this.db.prepare(
      'SELECT 1 AS one FROM source_instruction_keys WHERE source_id = ? AND instruction_id = ?',
    ).get(sourceId, instructionId);
    return !!row;
  }

  listSourceInstructionKeys(sourceId = null) {
    if (sourceId === null) {
      return this.db.prepare('SELECT * FROM source_instruction_keys ORDER BY created_at ASC').all().map(rowToObject);
    }
    return this.db.prepare(
      'SELECT * FROM source_instruction_keys WHERE source_id = ? ORDER BY created_at ASC',
    ).all(sourceId).map(rowToObject);
  }

  updateExecution(instructionId, state, report) {
    const now = utcNow();
    const nextReport = { ...(report || {}) };
    nextReport.state = String(state);
    nextReport.updated_at = now;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(
        'SELECT instruction_json, prediction_id FROM executions WHERE instruction_id = ?',
      ).get(instructionId);
      if (!row) {
        this.db.prepare(
          `INSERT INTO executions
           (instruction_id, prediction_id, state, instruction_json, report_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          instructionId, String(nextReport.prediction_id || ''), String(state),
          JSON.stringify(nextReport), JSON.stringify(nextReport), now, now,
        );
      } else {
        this.db.prepare(
          'UPDATE executions SET state = ?, report_json = ?, updated_at = ? WHERE instruction_id = ?',
        ).run(String(state), JSON.stringify(nextReport), now, instructionId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    return true;
  }

  claimValidated(instructionId) {
    const now = utcNow();
    let claimed = false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(
        'SELECT report_json FROM executions WHERE instruction_id = ? AND state = ?',
      ).get(instructionId, String(State.VALIDATED));
      if (!row) { this.db.exec('ROLLBACK'); return false; }
      let report;
      try { report = JSON.parse(row.report_json || '{}'); } catch { report = {}; }
      report.state = String(State.CONNECTING_TO_DERIV);
      report.worker_claimed_at = now;
      const cur = this.db.prepare(
        'UPDATE executions SET state = ?, report_json = ?, updated_at = ? WHERE instruction_id = ? AND state = ?',
      ).run(String(State.CONNECTING_TO_DERIV), JSON.stringify(report), now, instructionId, String(State.VALIDATED));
      claimed = cur.changes === 1;
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    return claimed;
  }

  releaseClaim(instructionId, reason = '') {
    const now = utcNow();
    const releasable = [
      String(State.CONNECTING_TO_DERIV), String(State.VERIFYING_ACCOUNT),
      String(State.VERIFYING_CONTRACT), String(State.SUBMITTING_ORDER),
    ];
    let released = false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(
        `SELECT report_json FROM executions WHERE instruction_id = ? AND state IN (?, ?, ?, ?)`,
      ).get(instructionId, ...releasable);
      if (!row) { this.db.exec('ROLLBACK'); return false; }
      let report;
      try { report = JSON.parse(row.report_json || '{}'); } catch { report = {}; }
      report.state = String(State.VALIDATED);
      report.worker_wait_reason = reason;
      report.worker_released_at = now;
      const cur = this.db.prepare(
        `UPDATE executions SET state = ?, report_json = ?, updated_at = ?
         WHERE instruction_id = ? AND state IN (?, ?, ?, ?)`,
      ).run(String(State.VALIDATED), JSON.stringify(report), now, instructionId, ...releasable);
      released = cur.changes === 1;
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    return released;
  }

  getExecutionById(instructionId) {
    const row = this.db.prepare('SELECT * FROM executions WHERE instruction_id = ?').get(instructionId);
    return row ? rowToObject(row) : {};
  }

  listExecutions(limit = 50) {
    return this.db.prepare('SELECT * FROM executions ORDER BY created_at DESC LIMIT ?')
      .all(limit).map(rowToObject);
  }

  listOpenExecutions() {
    return this.db.prepare('SELECT * FROM executions WHERE state = ?').all(String(State.VALIDATED))
      .map(rowToObject);
  }

  hasChildTickInstruction(parentInstructionId, tickEventId) {
    const row = this.db.prepare(
      'SELECT 1 AS one FROM child_instruction_keys WHERE parent_instruction_id = ? AND tick_event_id = ?',
    ).get(parentInstructionId, tickEventId);
    return !!row;
  }

  // ------------------------------------------------------- journal (SQLite cache)
  recordJournalEntry(entryId, instructionId, event, state, report, contractId = null, error = null) {
    const now = utcNow();
    try {
      this.db.prepare(
        'INSERT INTO execution_journal VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(entryId, instructionId, event, state, JSON.stringify(report || {}), contractId, error, now);
      return true;
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE') || String(err.message || '').includes('PRIMARY')) return false;
      throw err;
    }
  }

  // ------------------------------------------------------------- idempotency
  recordIdempotencyKey(key, instructionId, contractId = null) {
    const now = utcNow();
    try {
      const cur = this.db.prepare(
        'INSERT OR IGNORE INTO idempotency_keys VALUES (?, ?, ?, ?)',
      ).run(key, instructionId, contractId, now);
      return cur.changes === 1;
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE') || String(err.message || '').includes('PRIMARY')) return false;
      throw err;
    }
  }

  getIdempotencyKey(key) {
    const row = this.db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(key);
    return row ? rowToObject(row) : {};
  }

  // ----------------------------------------------------------- reconciliation
  recordReconciliationEvent({
    reconciliationId, instructionId, executionAttemptId = null, event, status,
    evidence = {}, contractId = null, tradeRefId = null, settlementPnl = null, source = null,
  }) {
    const now = utcNow();
    try {
      this.db.prepare(
        `INSERT INTO reconciliation_events
         (reconciliation_id, instruction_id, execution_attempt_id, event, status, contract_id,
          trade_ref_id, settlement_pnl, source, evidence_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        reconciliationId, instructionId, executionAttemptId, event, status, contractId,
        tradeRefId, settlementPnl, source, JSON.stringify(evidence || {}), now,
      );
      return true;
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE') || String(err.message || '').includes('PRIMARY')) return false;
      throw err;
    }
  }

  listReconciliationEvents(instructionId = null) {
    if (instructionId) {
      return this.db.prepare(
        'SELECT * FROM reconciliation_events WHERE instruction_id = ? ORDER BY created_at ASC',
      ).all(instructionId).map(rowToObject);
    }
    return this.db.prepare('SELECT * FROM reconciliation_events ORDER BY created_at ASC').all().map(rowToObject);
  }

  // ------------------------------------------------------------- misc reads
  tableExists(name) {
    const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
    return !!row;
  }
}

export default ExecutionRepository;
