// Phase 4 — Recovery, UNCERTAIN handling, reconciliation, and verified-DEMO proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ExecutionJournal } from '../../src/execution/journal/executionJournal.mjs';
import { ExecutionRepository } from '../../src/execution/persistence/executionRepository.mjs';
import {
  recoverInstructionState, isRecoverable, reconstructStatesFromJournal,
  detectInconsistencies, reconcileUncertainAttempt,
} from '../../src/execution/recovery/journalRecovery.mjs';
import { recoverOnStartup } from '../../src/execution/recovery/executionRecovery.mjs';
import { verifiedDemoExecutionAttempts, verifiedDemoEvidence } from '../../src/execution/recovery/journalProof.mjs';
import { State } from '../../src/execution/states.mjs';

function env() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-recovery-'));
  const journalDir = join(dir, 'journal');
  const dbPath = join(dir, 'executions.sqlite3');
  const journal = new ExecutionJournal(journalDir);
  const store = new ExecutionRepository(dbPath);
  return { dir, journalDir, dbPath, journal, store };
}

const inst = (id) => ({
  instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
  selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't', account_mode: 'DEMO',
});

// --- journal replay + reconstruction ----------------------------------------
test('journal replay reconstructs the latest state per instruction', () => {
  const { journal } = env();
  journal.append('I-1', 'auto_execution_started', 'SUBMITTING_ORDER', {});
  journal.append('I-1', 'purchase_clicked', 'SUBMITTING_ORDER', {});
  journal.append('I-2', 'validated', 'VALIDATED', {});
  const states = reconstructStatesFromJournal(journal);
  assert.equal(states.get('I-1').state, 'SUBMITTING_ORDER');
  assert.equal(states.get('I-2').state, 'VALIDATED');
});

test('replaying the same journal twice is idempotent (no duplicate records)', () => {
  const { journal } = env();
  journal.append('I-1', 'a', 'VALIDATED', {});
  journal.append('I-1', 'b', 'SUBMITTING_ORDER', {});
  const first = journal.readAll().length;
  const s1 = reconstructStatesFromJournal(journal);
  const s2 = reconstructStatesFromJournal(journal);
  assert.equal(journal.readAll().length, first);
  assert.equal(s1.get('I-1').state, s2.get('I-1').state);
});

test('isRecoverable true only when evidence proves the purchase boundary was not crossed', () => {
  const { journal, store } = env();
  store.addInstruction(inst('I-1'));
  // Only pre-purchase states in journal → recoverable
  journal.append('I-1', 'validated', 'VALIDATED', {});
  assert.equal(isRecoverable({ journal, store }, 'I-1'), true);
  // A boundary event makes it non-recoverable
  journal.append('I-1', 'purchase_clicked', 'SUBMITTING_ORDER', {});
  assert.equal(isRecoverable({ journal, store }, 'I-1'), false);
});

test('isRecoverable false for UNCERTAIN instruction', () => {
  const { journal, store } = env();
  store.addInstruction(inst('I-u'));
  store.updateExecution('I-u', State.EXECUTION_UNCERTAIN, { state: State.EXECUTION_UNCERTAIN });
  journal.append('I-u', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  assert.equal(isRecoverable({ journal, store }, 'I-u'), false);
});

// --- UNCERTAIN state ---------------------------------------------------------
test('UNCERTAIN persists across restart and is not converted to NOT_EXECUTED', () => {
  const { dir, journalDir, dbPath, journal, store } = env();
  store.addInstruction(inst('I-unc'));
  store.updateExecution('I-unc', State.EXECUTION_UNCERTAIN, { state: State.EXECUTION_UNCERTAIN });
  journal.append('I-unc', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  store.close();

  // Simulated restart: fresh instances over the same durable files.
  const journal2 = new ExecutionJournal(journalDir);
  const store2 = new ExecutionRepository(dbPath);
  const recovered = recoverInstructionState({ journal: journal2, store: store2 }, 'I-unc');
  assert.equal(recovered.store_row.state, State.EXECUTION_UNCERTAIN);
  assert.equal(recovered.store_row.state === 'NOT_EXECUTED', false);
  assert.equal(isRecoverable({ journal: journal2, store: store2 }, 'I-unc'), false); // never auto-retried
  store2.close();
});

test('UNCERTAIN is never automatically retried (deduplicator blocks re-authorization)', async () => {
  const { ExecutionDeduplicator } = await import('../../src/execution/deduplication/executionDeduplicator.mjs');
  const { journal, store } = env();
  journal.append('I-unc', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  const dedup = new ExecutionDeduplicator(store, journal);
  assert.equal(dedup.isConsumed('I-unc'), true);
  assert.equal(dedup.authorizeAttempt('I-unc'), null);
});

test('missing contract ID remains unresolved (no invented result)', () => {
  const { journal, store } = env();
  store.addInstruction(inst('I-m'));
  store.updateExecution('I-m', State.EXECUTION_UNCERTAIN, { state: State.EXECUTION_UNCERTAIN });
  journal.append('I-m', 'purchase_clicked', 'SUBMITTING_ORDER', {});
  const r = recoverInstructionState({ journal, store }, 'I-m');
  assert.equal(r.store_row.state, State.EXECUTION_UNCERTAIN);
  assert.equal(r.store_row.report.contract_id ?? null, null);
});

// --- reconciliation ----------------------------------------------------------
test('reconciliation event is recorded and original execution row is not overwritten', () => {
  const { store } = env();
  store.addInstruction(inst('I-r'));
  store.updateExecution('I-r', State.EXECUTION_UNCERTAIN, { state: State.EXECUTION_UNCERTAIN });
  const out = reconcileUncertainAttempt({ store, journal: null }, {
    reconciliationId: 'REC-1', instructionId: 'I-r', evidence: { checked: 'open_contracts' },
    status: 'UNRESOLVED', source: 'read_only',
  });
  assert.equal(out.recorded, true);
  assert.equal(out.previous_state, State.EXECUTION_UNCERTAIN);
  assert.equal(out.new_state, State.EXECUTION_UNCERTAIN);
  assert.equal(out.unresolved_reason, 'insufficient_evidence');
  // Original row untouched.
  assert.equal(store.getExecutionById('I-r').state, State.EXECUTION_UNCERTAIN);
  assert.equal(store.listReconciliationEvents('I-r').length, 1);
});

test('reconciliation with conclusive EXECUTED evidence reports EXECUTED transition', () => {
  const { store } = env();
  store.addInstruction(inst('I-e'));
  store.updateExecution('I-e', State.EXECUTION_UNCERTAIN, { state: State.EXECUTION_UNCERTAIN });
  const out = reconcileUncertainAttempt({ store }, {
    reconciliationId: 'REC-2', instructionId: 'I-e',
    evidence: { contract: 'C-123' }, status: 'EXECUTED', contractId: 'C-123',
  });
  assert.equal(out.new_state, State.EXECUTED);
  assert.equal(out.unresolved_reason, null);
});

test('conflicting evidence is not silently overwritten (events accumulate)', () => {
  const { store } = env();
  store.addInstruction(inst('I-c'));
  store.updateExecution('I-c', State.EXECUTION_UNCERTAIN, { state: State.EXECUTION_UNCERTAIN });
  reconcileUncertainAttempt({ store }, { reconciliationId: 'R-A', instructionId: 'I-c', status: 'UNRESOLVED', evidence: { a: 1 } });
  reconcileUncertainAttempt({ store }, { reconciliationId: 'R-B', instructionId: 'I-c', status: 'UNRESOLVED', evidence: { b: 2 } });
  const events = store.listReconciliationEvents('I-c');
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((e) => e.reconciliation_id), ['R-A', 'R-B']);
  assert.equal(store.getExecutionById('I-c').state, State.EXECUTION_UNCERTAIN);
});

// --- startup recovery --------------------------------------------------------
test('recoverOnStartup replays clean journal, reports uncertain attempts, never authorizes retry', () => {
  const { journal, store } = env();
  journal.append('I-unc', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  const res = recoverOnStartup({ journal, store });
  assert.equal(res.journal_clean, true);
  assert.equal(res.retry_authorized, false);
  assert.ok(res.uncertain_attempts.some((u) => u.instruction_id === 'I-unc'));
});

test('recoverOnStartup reports journal corruption fail-closed', () => {
  const { dir, journal, store } = env();
  journal.append('I-1', 'ok', 'VALIDATED', {});
  // Corrupt the journal file.
  const f = readdirSync(join(dir, 'journal')).find((n) => n.startsWith('journal-'));
  appendFileSync(join(dir, 'journal', f), '{broken json\n');
  const res = recoverOnStartup({ journal, store });
  assert.equal(res.journal_clean, false);
  assert.equal(res.retry_authorized, false);
  assert.ok(res.findings.some((x) => x.type === 'journal_corruption'));
});

test('detectInconsistencies reports journal/store state mismatch', () => {
  const { journal, store } = env();
  store.addInstruction(inst('I-mis'));
  store.updateExecution('I-mis', State.SUBMITTING_ORDER, { state: State.SUBMITTING_ORDER });
  journal.append('I-mis', 'validated', 'VALIDATED', {});
  const findings = detectInconsistencies({ journal, store });
  assert.ok(findings.some((f) => f.type === 'journal_store_state_mismatch' && f.instruction_id === 'I-mis'));
});

// --- verified DEMO proof -----------------------------------------------------
test('verifiedDemoEvidence requires consistent DEMO evidence', () => {
  assert.equal(verifiedDemoEvidence({ account_mode: 'DEMO', account_mode_verified: true, dom_account_mode: 'DEMO', source: 'live_dom', url_account_mode: 'DEMO', url_and_dom_agree: true }), true);
  assert.equal(verifiedDemoEvidence({ account_mode: 'REAL', account_mode_verified: true, dom_account_mode: 'REAL', source: 'live_dom', url_account_mode: 'REAL', url_and_dom_agree: true }), false);
  assert.equal(verifiedDemoEvidence(null), false);
});

test('verifiedDemoExecutionAttempts requires a complete ordered 4-event proof', () => {
  const { journal } = env();
  const attempt = randomUUID(); // v4
  const id = 'I-proof';
  const demEv = { account_mode: 'DEMO', account_mode_verified: true, dom_account_mode: 'DEMO', source: 'live_dom', url_account_mode: 'DEMO', url_and_dom_agree: true };
  const verification = { account_mode: 'DEMO', account_mode_verified: true, account_mode_evidence: demEv };
  journal.append(id, 'auto_execution_started', 'SUBMITTING_ORDER', { execution_attempt_id: attempt, verification }, { executionAttemptId: attempt });
  journal.append(id, 'account_mode_reverified', 'SUBMITTING_ORDER', { execution_attempt_id: attempt, account_mode_evidence: demEv }, { executionAttemptId: attempt });
  journal.append(id, 'purchase_clicked', 'VERIFYING_EXECUTION', { execution_attempt_id: attempt, account_mode_evidence: demEv }, { executionAttemptId: attempt });
  journal.append(id, 'execution_confirmed', 'EXECUTED', { execution_status: 'EXECUTED', contract_id: 'C-9', execution_attempt_id: attempt }, { contractId: 'C-9', executionAttemptId: attempt });
  const pairs = verifiedDemoExecutionAttempts(journal, id);
  assert.equal(pairs[attempt], 'C-9');
});

test('verifiedDemoExecutionAttempts returns {} for an incomplete proof', () => {
  const { journal } = env();
  const attempt = randomUUID();
  journal.append('I-incomplete', 'purchase_clicked', 'VERIFYING_EXECUTION', { execution_attempt_id: attempt }, { executionAttemptId: attempt });
  assert.deepEqual(verifiedDemoExecutionAttempts(journal, 'I-incomplete'), {});
});
