// Phase 4 — Journal replay / recovery + reconciliation persistence.
// Ported from SAT `super_ai_trader/recovery.py` (is_recoverable,
// recover_instruction_state) and journal replay semantics.
//
// Recovery never invents a successful execution and never converts an
// UNCERTAIN attempt into NOT_EXECUTED without evidence. UNCERTAIN is distinct
// from NOT_EXECUTED and is NEVER retried automatically.

import { State } from '../states.mjs';

const BOUNDARY_STATES = new Set([
  State.SUBMITTING_ORDER, State.VERIFYING_EXECUTION, State.EXECUTED, State.EXECUTION_UNCERTAIN,
]);
const BOUNDARY_EVENTS = new Set([
  'auto_execution_started', 'submitting_order', 'account_mode_reverified',
  'purchase_clicked', 'execution_confirmed', 'execution_uncertain',
]);
const TERMINAL_RECOVERY_STATES = new Set([
  State.EXECUTED, State.FAILED, State.EXECUTION_UNCERTAIN, State.CANCELLED, State.EXPIRED,
]);

/**
 * Reconstruct the last known state for one instruction from the journal and
 * compare it with the store row. Returns a plain recovery report.
 */
export function recoverInstructionState({ journal, store }, instructionId) {
  let journalEntry = null;
  try { journalEntry = journal.lastStateFor(instructionId); }
  catch (err) { journalEntry = null; /* corruption is surfaced separately */ }

  let storeRow = null;
  try {
    const row = store.getExecutionById(instructionId);
    if (row && row.instruction_id) {
      let report = row.report_json;
      if (typeof report === 'string') { try { report = JSON.parse(report); } catch { report = {}; } }
      else if (!report || typeof report !== 'object') report = {};
      storeRow = { state: row.state, report };
    }
  } catch { storeRow = null; }

  return {
    instruction_id: instructionId,
    journal_entry: journalEntry ? journalEntry.toDict() : null,
    store_row: storeRow,
    is_terminal: storeRow !== null && TERMINAL_RECOVERY_STATES.has(storeRow.state),
  };
}

/**
 * True ONLY when evidence proves the purchase boundary was not crossed.
 * Port of Recovery.is_recoverable.
 */
export function isRecoverable({ journal, store }, instructionId) {
  const recovery = recoverInstructionState({ journal, store }, instructionId);
  if (recovery.is_terminal || recovery.store_row === null) return false;
  const { state, report } = recovery.store_row;
  if (BOUNDARY_STATES.has(state)
      || report.execution_attempt_id
      || report.contract_id) {
    return false;
  }
  let entries;
  try { entries = journal.readAll(instructionId); }
  catch { return false; /* fail closed */ }
  for (const entry of entries) {
    if (BOUNDARY_EVENTS.has(entry.event)) return false;
    if (entry.state && BOUNDARY_STATES.has(entry.state)) return false;
  }
  return true;
}

/**
 * Journal-only latest-state reconstruction: replay the journal (ordered by
 * sequence) and report the last state per instruction. The journal is the
 * source of truth for crash recovery; the store is a derived cache.
 */
export function reconstructStatesFromJournal(journal, { longer = null } = {}) {
  const entries = journal.readAll();
  const byInstruction = new Map();
  for (const entry of entries) {
    if (!byInstruction.has(entry.instructionId)) byInstruction.set(entry.instructionId, []);
    byInstruction.get(entry.instructionId).push(entry);
  }
  const states = new Map();
  for (const [instructionId, list] of byInstruction) {
    let state = null;
    let contractId = null;
    let uncertain = false;
    for (const entry of list) {
      if (entry.state) state = entry.state;
      if (entry.contractId) contractId = entry.contractId;
      if (entry.event === 'execution_uncertain'
          || entry.state === State.EXECUTION_UNCERTAIN) uncertain = true;
    }
    states.set(instructionId, { state, contractId, uncertain, entryCount: list.length });
  }
  return states;
}

/**
 * Detect journal/store inconsistencies. Returns a list of findings; never
 * alters either source.
 */
export function detectInconsistencies({ journal, store }) {
  const findings = [];
  let states;
  try { states = reconstructStatesFromJournal(journal); }
  catch (err) {
    return [{ type: 'journal_corruption', detail: String(err.message || err) }];
  }
  for (const [instructionId, j] of states) {
    let row;
    try { row = store.getExecutionById(instructionId); } catch { row = null; }
    if (!row || !row.instruction_id) continue;
    if (j.state && j.state !== row.state) {
      findings.push({
        type: 'journal_store_state_mismatch',
        instruction_id: instructionId,
        journal_state: j.state,
        store_state: row.state,
      });
    }
  }
  return findings;
}

/**
 * Reconcile an UNCERTAIN attempt using read-only evidence. Never changes the
 * original execution row/journal history: appends a reconciliation event.
 * Returns { recorded, previous_state, new_state, unresolved_reason }.
 *
 * Conclusive evidence (contract_id + EXECUTED) may move UNCERTAIN -> EXECUTED;
 * otherwise the attempt stays UNCERTAIN (unresolved). It NEVER becomes
 * NOT_EXECUTED.
 */
export function reconcileUncertainAttempt({ store, journal }, {
  reconciliationId, instructionId, evidence = {}, status = null,
  contractId = null, source = 'read_only', event = 'reconciliation_checked',
}) {
  let row;
  try { row = store.getExecutionById(instructionId); } catch { row = null; }
  const previousState = row && row.instruction_id ? row.state : null;
  let newState = previousState;
  let unresolvedReason = null;

  if (previousState === State.EXECUTION_UNCERTAIN) {
    if (status === 'EXECUTED' && contractId && String(contractId).trim()) {
      newState = State.EXECUTED;
    } else if (status === 'NOT_EXECUTED_WITH_EVIDENCE' && evidence && evidence.conclusive === true) {
      // Only with conclusive evidence; the SAT model keeps UNCERTAIN distinct and
      // does not auto-convert. We deliberately DO NOT auto-move to NOT_EXECUTED.
      newState = State.EXECUTION_UNCERTAIN;
      unresolvedReason = 'not_executed_requires_conclusive_evidence';
    } else {
      newState = State.EXECUTION_UNCERTAIN;
      unresolvedReason = 'insufficient_evidence';
    }
  }

  store.recordReconciliationEvent({
    reconciliationId, instructionId, event, status: status || 'UNRESOLVED',
    evidence, contractId, source,
  });
  // Reconciliation event is append-only; the original row is not overwritten.
  // (A separate caller applies an EXECUTED transition via the state machine.)
  return { recorded: true, previous_state: previousState, new_state: newState, unresolved_reason: unresolvedReason };
}

export default { recoverInstructionState, isRecoverable, reconstructStatesFromJournal, detectInconsistencies, reconcileUncertainAttempt };
