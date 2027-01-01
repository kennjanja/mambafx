// Phase 4 — Native duplicate-execution prevention.
// Ported from SAT `super_ai_trader/dedup.py`.
//
// Authoritative sources: the append-only journal and the SQLite store. An
// in-memory cache is only an optimisation; persistent evidence is what decides.
// Any read failure is FAIL-CLOSED (treated as CONSUMED — cannot rule out a
// purchase).
//
// The purchase boundary (single authoritative definition):
// An instruction is CONSUMED when there is positive evidence a purchase click
// may have been dispatched:
//   * a journal `purchase_clicked` or `execution_uncertain` event;
//   * a store state SUBMITTING_ORDER (unresolved), VERIFYING_EXECUTION,
//     EXECUTED or EXECUTION_UNCERTAIN;
//   * a confirmed receipt: a journal `contract_id`, or a store report carrying
//     one.
// Pre-click lifecycle events (`auto_execution_started`, `submitting_order`) are
// NOT dispatch evidence: they prove intent to start, not a click. When the
// store has returned the instruction to VALIDATED they prove a conclusive
// NOT_ATTEMPTED and the instruction is re-claimable with a fresh authorization.

import { State } from '../states.mjs';

export class DuplicateExecutionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DuplicateExecutionError';
  }
}

const DISPATCH_STATES = new Set([
  State.SUBMITTING_ORDER, State.VERIFYING_EXECUTION, State.EXECUTED, State.EXECUTION_UNCERTAIN,
]);
const DISPATCH_EVENTS = new Set(['purchase_clicked', 'execution_uncertain']);
const PRECLICK_EVENTS = new Set(['auto_execution_started', 'submitting_order']);
const PRECLICK_STATES = new Set([State.SUBMITTING_ORDER]);
const KNOWN_STATES = new Set(Object.values(State));

function safeParseReport(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch { return {}; }
  }
  return {};
}

export class ExecutionDeduplicator {
  constructor(store, journal) {
    this.store = store;
    this.journal = journal;
    this._cache = new Set();
    this._attemptAuthorizations = new Map(); // opaque capability object -> instructionId
  }

  /** Return true if this instruction has already entered the purchase process. */
  isConsumed(instructionId) {
    return this._isConsumed(instructionId);
  }

  _isConsumed(instructionId) {
    if (this._cache.has(instructionId)) return true;

    // Journal: confirmed receipt (contract_id). Corruption raises → fail closed.
    let entries;
    try {
      if (this.journal.contractIdsFor(instructionId).length) {
        this._cache.add(instructionId);
        return true;
      }
      entries = this.journal.readAll(instructionId);
    } catch {
      this._cache.add(instructionId);
      return true;
    }

    let dispatchEvidence = false;
    let preclickEvidence = false;
    for (const entry of entries) {
      if (DISPATCH_EVENTS.has(entry.event)) { dispatchEvidence = true; break; }
      if (PRECLICK_EVENTS.has(entry.event)) { preclickEvidence = true; continue; }
      if (entry.state && KNOWN_STATES.has(entry.state)) {
        if (DISPATCH_STATES.has(entry.state)) { dispatchEvidence = true; break; }
        if (PRECLICK_STATES.has(entry.state)) preclickEvidence = true;
      }
    }

    let row;
    try { row = this.store.getExecutionById(instructionId); }
    catch { this._cache.add(instructionId); return true; }
    let storeState = null;
    if (row && row.instruction_id) {
      storeState = row.state;
      if (DISPATCH_STATES.has(storeState)) { this._cache.add(instructionId); return true; }
      const report = safeParseReport(row.report_json);
      if (report.contract_id) { this._cache.add(instructionId); return true; }
    }

    if (dispatchEvidence) { this._cache.add(instructionId); return true; }

    if (preclickEvidence || PRECLICK_STATES.has(storeState)) {
      // Provisional consumption: released only when the store proves VALIDATED.
      if (storeState === State.VALIDATED) return false;
      this._cache.add(instructionId);
      return true;
    }
    return false;
  }

  /** Return true ONLY if a purchase click may have been dispatched. */
  _isDispatchConsumed(instructionId) {
    let entries;
    try {
      if (this.journal.contractIdsFor(instructionId).length) return true;
      entries = this.journal.readAll(instructionId);
    } catch {
      return true;
    }
    for (const entry of entries) {
      if (DISPATCH_EVENTS.has(entry.event)) return true;
      if (PRECLICK_EVENTS.has(entry.event)) continue;
      if (entry.state && KNOWN_STATES.has(entry.state)) {
        if (DISPATCH_STATES.has(entry.state)) return true;
      }
    }
    let row;
    try { row = this.store.getExecutionById(instructionId); }
    catch { return true; }
    if (row && row.instruction_id) {
      if (DISPATCH_STATES.has(row.state)) return true;
      const report = safeParseReport(row.report_json);
      if (report.contract_id) return true;
    }
    return false;
  }

  /** Issue a single-use in-process capability for a previously unconsumed attempt. */
  authorizeAttempt(instructionId) {
    if (this._isDispatchConsumed(instructionId)) return null;
    const authorization = {};
    this._attemptAuthorizations.set(authorization, instructionId);
    return authorization;
  }

  /** Consume the exact one-use capability issued before this attempt was recorded. */
  consumeAttemptAuthorization(instructionId, authorization) {
    if (!this._attemptAuthorizations.has(authorization)) return false;
    const bound = this._attemptAuthorizations.get(authorization);
    this._attemptAuthorizations.delete(authorization);
    return bound === instructionId;
  }

  cancelAttemptAuthorization(instructionId, authorization) {
    if (this._attemptAuthorizations.get(authorization) === instructionId) {
      this._attemptAuthorizations.delete(authorization);
    }
  }

  /** True only when the journal has verified DEMO receipt evidence. */
  isExecuted(instructionId) {
    return this._confirmedContractId(instructionId) !== null;
  }

  _confirmedContractId(instructionId) {
    // Verified-DEMO proof is implemented in recovery/journalProof; the caller
    // injects it when needed. Without proof this returns null (fail-closed).
    if (typeof this.verifyDemoAttempt === 'function') {
      const pair = this.verifyDemoAttempt(instructionId);
      return pair ? pair[1] : null;
    }
    return null;
  }

  alreadyExecutedResult(instructionId) {
    const contractId = this._confirmedContractId(instructionId);
    return {
      execution_status: contractId ? 'EXECUTED' : 'UNCERTAIN',
      contract_id: contractId,
      execution_attempt_id: null,
      errors: contractId ? [] : ['prior_attempt_consumed_without_confirmation'],
      duplicate_suppressed: true,
    };
  }
}

export default ExecutionDeduplicator;
