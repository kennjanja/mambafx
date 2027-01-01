// Phase 4 — Deduplication + single-use capability tests (ported from SAT
// dedup.py behavior). Uses isolated temp journal + temp SQLite DB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionJournal, JournalCorruptionError } from '../../src/execution/journal/executionJournal.mjs';
import { ExecutionRepository } from '../../src/execution/persistence/executionRepository.mjs';
import { ExecutionDeduplicator } from '../../src/execution/deduplication/executionDeduplicator.mjs';
import { SingleUseCapabilityRegistry } from '../../src/execution/deduplication/singleUseCapability.mjs';
import { State } from '../../src/execution/states.mjs';

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-dedup-'));
  const journal = new ExecutionJournal(join(dir, 'journal'));
  const store = new ExecutionRepository(join(dir, 'executions.sqlite3'));
  return { dir, journal, store, dedup: new ExecutionDeduplicator(store, journal) };
}

function recordValidated(store, id) {
  store.addInstruction({
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25',
    contract_type: 'HIGH', selected_tick: 1, stake: '1.00', currency: 'USD',
    duration: 5, duration_unit: 't', account_mode: 'DEMO',
  });
}

// --- consumption rules (the purchase boundary) -----------------------------
test('a fresh VALIDATED instruction is not consumed', () => {
  const { store, dedup } = makeEnv();
  recordValidated(store, 'I-1');
  assert.equal(dedup.isConsumed('I-1'), false);
});

test('journal purchase_clicked event consumes the instruction permanently', () => {
  const { journal, dedup } = makeEnv();
  journal.append('I-1', 'purchase_clicked', 'SUBMITTING_ORDER', {});
  assert.equal(dedup.isConsumed('I-1'), true);
});

test('journal execution_uncertain event consumes the instruction', () => {
  const { journal, dedup } = makeEnv();
  journal.append('I-1', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  assert.equal(dedup.isConsumed('I-1'), true);
});

test('journal contract_id consumes the instruction (confirmed receipt)', () => {
  const { journal, dedup } = makeEnv();
  journal.append('I-1', 'execution_confirmed', 'EXECUTED', {}, { contractId: 'C-777' });
  assert.equal(dedup.isConsumed('I-1'), true);
});

test('store SUBMITTING_ORDER/VERIFYING/EXECUTED/UNCERTAIN states consume', () => {
  for (const state of [State.SUBMITTING_ORDER, State.VERIFYING_EXECUTION, State.EXECUTED, State.EXECUTION_UNCERTAIN]) {
    const { store, dedup } = makeEnv();
    recordValidated(store, 'I-1');
    store.updateExecution('I-1', state, { state });
    assert.equal(dedup.isConsumed('I-1'), true, `state ${state} must consume`);
  }
});

test('store report carrying a contract_id consumes', () => {
  const { store, dedup } = makeEnv();
  recordValidated(store, 'I-1');
  store.updateExecution('I-1', State.VERIFYING_EXECUTION, { contract_id: 'C-1' });
  assert.equal(dedup.isConsumed('I-1'), true);
});

test('pre-click intent (submitting_order/auto_execution_started) is NOT dispatch evidence', () => {
  const { journal, store, dedup } = makeEnv();
  recordValidated(store, 'I-1');
  journal.append('I-1', 'submitting_order', 'SUBMITTING_ORDER', {});
  journal.append('I-1', 'auto_execution_started', 'SUBMITTING_ORDER', {});
  // Store returned to VALIDATED proves a conclusive NOT_ATTEMPTED.
  store.updateExecution('I-1', State.VALIDATED, { state: State.VALIDATED });
  assert.equal(dedup.isConsumed('I-1'), false);
  assert.ok(dedup.authorizeAttempt('I-1')); // re-claimable with fresh authorization
});

test('pre-click intent with unresolved SUBMITTING_ORDER store stays consumed', () => {
  const { journal, store, dedup } = makeEnv();
  recordValidated(store, 'I-1');
  journal.append('I-1', 'submitting_order', 'SUBMITTING_ORDER', {});
  store.updateExecution('I-1', State.SUBMITTING_ORDER, { state: State.SUBMITTING_ORDER });
  assert.equal(dedup.isConsumed('I-1'), true);
});

test('journal corruption fails closed (treated as consumed)', () => {
  const { journal, dedup, dir } = makeEnv();
  // Corrupt the journal file.
  journal.append('I-OTHER', 'noop', null, {});
  const f = readdirSync(join(dir, 'journal')).find((n) => n.startsWith('journal-'));
  writeFileSync(join(dir, 'journal', f), '{not valid json}\n', { flag: 'a' });
  // Any read throwing must fail closed.
  assert.equal(dedup.isConsumed('I-1'), true);
});

// --- single-use capability --------------------------------------------------
test('authorizeAttempt issues a single-use capability; consume once', () => {
  const { dedup } = makeEnv();
  const cap = dedup.authorizeAttempt('I-1');
  assert.ok(cap);
  assert.equal(dedup.consumeAttemptAuthorization('I-1', cap), true);
  assert.equal(dedup.consumeAttemptAuthorization('I-1', cap), false);
});

test('authorizeAttempt refuses a dispatch-consumed instruction', () => {
  const { journal, dedup } = makeEnv();
  journal.append('I-1', 'purchase_clicked', 'SUBMITTING_ORDER', {});
  assert.equal(dedup.authorizeAttempt('I-1'), null);
});

test('cancelAttemptAuthorization drops an unconsumed capability', () => {
  const { dedup } = makeEnv();
  const cap = dedup.authorizeAttempt('I-1');
  dedup.cancelAttemptAuthorization('I-1', cap);
  assert.equal(dedup.consumeAttemptAuthorization('I-1', cap), false);
});

test('capability is bound to exactly one instruction', () => {
  const { dedup } = makeEnv();
  const cap = dedup.authorizeAttempt('I-1');
  assert.equal(dedup.consumeAttemptAuthorization('I-2', cap), false);
});

// --- restart persistence ----------------------------------------------------
test('duplicate detection persists across a simulated restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-dedup-restart-'));
  const journalDir = join(dir, 'journal');
  const dbPath = join(dir, 'executions.sqlite3');
  {
    const journal = new ExecutionJournal(journalDir);
    const store = new ExecutionRepository(dbPath);
    journal.append('I-9', 'purchase_clicked', 'SUBMITTING_ORDER', {});
    store.close();
  }
  // New process-scoped instances reading the same durable files.
  const journal2 = new ExecutionJournal(journalDir);
  const store2 = new ExecutionRepository(dbPath);
  const dedup2 = new ExecutionDeduplicator(store2, journal2);
  assert.equal(dedup2.isConsumed('I-9'), true);
  assert.equal(dedup2.authorizeAttempt('I-9'), null);
  store2.close();
});

test('persistent store rejects a duplicate instruction across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-store-restart-'));
  const dbPath = join(dir, 'executions.sqlite3');
  const inst = { instruction_id: 'I-dup', prediction_id: 'P', symbol: 'R_25', contract_type: 'HIGH', selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't', account_mode: 'DEMO' };
  {
    const store = new ExecutionRepository(dbPath);
    assert.equal(store.addInstruction(inst).added, true);
    store.close();
  }
  const store2 = new ExecutionRepository(dbPath);
  const res = store2.addInstruction(inst);
  assert.equal(res.added, false);
  assert.equal(res.reason, 'duplicate_instruction_id');
  store2.close();
});

// --- single-use capability registry ----------------------------------------
test('SingleUseCapabilityRegistry issues one capability per instruction', () => {
  const reg = new SingleUseCapabilityRegistry();
  const cap = reg.issue('I-1');
  assert.ok(cap);
  assert.equal(reg.issue('I-1'), null); // one per instruction
  assert.equal(reg.consume('I-1'), true);
  assert.equal(reg.consume('I-1'), false);
});
