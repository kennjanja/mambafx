// Phase 4 — Fail-closed proof of verified-DEMO execution attempts.
// Ported from SAT `super_ai_trader/journal_proof.py` + `account_evidence.py`.

import { State } from '../states.mjs';

const PROOF_EVENTS = new Set([
  'auto_execution_started', 'account_mode_reverified',
  'purchase_clicked', 'execution_confirmed',
]);

/** True only for independently verified DEMO evidence (both URL+DOM and DOM+API shapes). */
export function verifiedDemoEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object') return false;
  if (evidence.account_mode !== 'DEMO') return false;
  if (evidence.account_mode_verified !== true || evidence.dom_account_mode !== 'DEMO') return false;
  const source = evidence.source;
  if (source === 'live_dom') {
    return evidence.url_account_mode === 'DEMO' && evidence.url_and_dom_agree === true;
  }
  if (source === 'live_dom_api') {
    return evidence.api_account_mode === 'DEMO' && evidence.login_id_matches === true;
  }
  return false;
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuidV4(value) {
  return typeof value === 'string' && UUID_V4_RE.test(value);
}

/**
 * Return a map of attemptId -> contractId proven by ordered journal events.
 * Fail-closed: any malformed record / sequence gap yields {}.
 */
export function verifiedDemoExecutionAttempts(journal, instructionId) {
  if (typeof instructionId !== 'string' || !instructionId) return {};
  const events = {};
  const seenSequences = new Set();
  let instructionHasUnorderedEvent = false;
  try {
    const entries = journal.readAll(); // strict: throws on corruption
    // Validate sequence contiguity.
    for (const entry of entries) {
      if (entry.journalSequence !== null && entry.journalSequence !== undefined) {
        if (typeof entry.journalSequence !== 'number' || entry.journalSequence < 1
            || seenSequences.has(entry.journalSequence) || !Number.isInteger(entry.journalSequence)) {
          return {};
        }
        seenSequences.add(entry.journalSequence);
      }
    }
    if (seenSequences.size) {
      const sorted = [...seenSequences].sort((a, b) => a - b);
      for (let n = 1; n <= sorted[sorted.length - 1]; n++) {
        if (sorted[n - 1] !== n) return {};
      }
    }
    for (const entry of entries) {
      if (!PROOF_EVENTS.has(entry.event)) continue;
      const recInstructionId = entry.instructionId;
      const attemptId = entry.executionAttemptId;
      if (recInstructionId === instructionId) {
        if (entry.journalSequence === null || entry.journalSequence === undefined
            || typeof attemptId !== 'string' || !attemptId || !isUuidV4(attemptId)) {
          instructionHasUnorderedEvent = true;
        }
      }
      if (typeof recInstructionId !== 'string' || typeof attemptId !== 'string' || !attemptId) continue;
      if (!isUuidV4(attemptId)) continue;
      if (!events[attemptId]) {
        events[attemptId] = { instruction_id: recInstructionId, starts: [], rechecks: [], clicks: [], confirmations: [] };
      }
      const attempt = events[attemptId];
      if (attempt.instruction_id !== recInstructionId) attempt.instruction_id = null;
      const key = {
        auto_execution_started: 'starts',
        account_mode_reverified: 'rechecks',
        purchase_clicked: 'clicks',
        execution_confirmed: 'confirmations',
      }[entry.event];
      if (typeof entry.journalSequence === 'number') {
        attempt[key].push({ sequence: entry.journalSequence, entry });
      }
    }
  } catch {
    return {};
  }
  if (instructionHasUnorderedEvent) return {};

  const verified = {};
  for (const [attemptId, attempt] of Object.entries(events)) {
    if (attempt.instruction_id !== instructionId) continue;
    const { starts, rechecks, clicks, confirmations } = attempt;
    if (starts.length !== 1 || rechecks.length !== 1 || clicks.length !== 1 || confirmations.length !== 1) continue;
    const [startS, start] = [starts[0].sequence, starts[0].entry];
    const [recheckS, recheck] = [rechecks[0].sequence, rechecks[0].entry];
    const [clickS, click] = [clicks[0].sequence, clicks[0].entry];
    const [confirmS, confirmation] = [confirmations[0].sequence, confirmations[0].entry];
    if (!(startS < recheckS && recheckS < clickS && clickS < confirmS)) continue;

    const startReport = start.report;
    const verification = startReport && startReport.verification;
    const domEvidence = verification && verification.account_mode_evidence;
    if (start.state !== State.SUBMITTING_ORDER
        || start.contractId !== null
        || !startReport || typeof startReport !== 'object'
        || startReport.execution_attempt_id !== attemptId
        || !verification || typeof verification !== 'object'
        || verification.account_mode !== 'DEMO'
        || verification.account_mode_verified !== true
        || !verifiedDemoEvidence(domEvidence)) continue;

    const recheckReport = recheck.report;
    const recheckEvidence = recheckReport && recheckReport.account_mode_evidence;
    const clickReport = click.report;
    const clickEvidence = clickReport && clickReport.account_mode_evidence;
    if (!(recheck.state === State.SUBMITTING_ORDER
          && recheckReport && typeof recheckReport === 'object'
          && recheckReport.execution_attempt_id === attemptId
          && verifiedDemoEvidence(recheckEvidence)
          && click.state === State.VERIFYING_EXECUTION
          && clickReport && typeof clickReport === 'object'
          && clickReport.execution_attempt_id === attemptId
          && verifiedDemoEvidence(clickEvidence))) continue;

    const confirmationReport = confirmation.report;
    const contractId = confirmation.contractId;
    if (confirmation.state !== State.EXECUTED
        || typeof contractId !== 'string' || !contractId.trim()
        || !confirmationReport || typeof confirmationReport !== 'object'
        || confirmationReport.execution_status !== 'EXECUTED'
        || confirmationReport.contract_id !== contractId
        || confirmationReport.execution_attempt_id !== attemptId) continue;

    verified[attemptId] = contractId;
  }
  return verified;
}

export function verifiedDemoContractIds(journal, instructionId) {
  return new Set(Object.values(verifiedDemoExecutionAttempts(journal, instructionId)));
}

export function verifiedDemoAttemptFor(journal, instructionId, {
  executionAttemptId = null, contractId = null,
} = {}) {
  let pairs = verifiedDemoExecutionAttempts(journal, instructionId);
  if (executionAttemptId !== null) {
    if (typeof executionAttemptId !== 'string') return null;
    pairs = Object.fromEntries(Object.entries(pairs).filter(([a]) => a === executionAttemptId));
  }
  if (contractId !== null) {
    if (typeof contractId !== 'string') return null;
    pairs = Object.fromEntries(Object.entries(pairs).filter(([, c]) => c === contractId));
  }
  const keys = Object.keys(pairs);
  if (keys.length !== 1) return null;
  return [keys[0], pairs[keys[0]]];
}

export default { verifiedDemoEvidence, verifiedDemoExecutionAttempts, verifiedDemoContractIds, verifiedDemoAttemptFor };
