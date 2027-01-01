// Phase 4 — SQLite persistence tests (isolated temp databases only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openExecutionDatabase, SCHEMA_TABLES, inTransaction } from '../../src/execution/persistence/executionDatabase.mjs';
import { ExecutionRepository } from '../../src/execution/persistence/executionRepository.mjs';
import { State } from '../../src/execution/states.mjs';

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-store-'));
  const path = join(dir, 'executions.sqlite3');
  return { dir, path, repo: new ExecutionRepository(path) };
}
const inst = (id, extra = {}) => ({
  instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
  selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
  account_mode: 'DEMO', ...extra,
});

test('database initialization creates the SAT schema tables in an isolated dir', () => {
  const { path, repo } = tmpDb();
  assert.ok(existsSync(path));
  for (const t of SCHEMA_TABLES) assert.equal(repo.tableExists(t), true, `missing table ${t}`);
  repo.close();
});

test('unique constraints: duplicate instruction_id is rejected', () => {
  const { repo } = tmpDb();
  assert.equal(repo.addInstruction(inst('I-1')).added, true);
  const dup = repo.addInstruction(inst('I-1'));
  assert.equal(dup.added, false);
  assert.equal(dup.reason, 'duplicate_instruction_id');
  repo.close();
});

test('source-scoped deduplication distinguishes same-source vs cross-source collision', () => {
  const { repo } = tmpDb();
  assert.equal(repo.addInstruction(inst('I-1'), 'SRC-A').added, true);
  // same source repeating is a duplicate
  assert.equal(repo.addInstruction(inst('I-1'), 'SRC-A').reason, 'duplicate_instruction_id');
  // different source reusing the internal key is a cross-source collision (fail closed)
  const cross = repo.addInstruction(inst('I-1'), 'SRC-B');
  assert.equal(cross.added, false);
  assert.equal(cross.reason, 'cross_source_instruction_id_collision');
  // original row was not overwritten
  assert.equal(repo.getExecutionById('I-1').source_id, 'SRC-A');
  repo.close();
});

test('child instruction identity is recorded and queries work', () => {
  const { repo } = tmpDb();
  repo.addInstruction(inst('CHILD-1', { parent_instruction_id: 'PARENT-1', tick_event_id: 'TICK-9' }));
  assert.equal(repo.hasChildTickInstruction('PARENT-1', 'TICK-9'), true);
  assert.equal(repo.hasChildTickInstruction('PARENT-1', 'TICK-OTHER'), false);
  repo.close();
});

test('idempotency key uniqueness', () => {
  const { repo } = tmpDb();
  assert.equal(repo.recordIdempotencyKey('K-1', 'I-1'), true);
  assert.equal(repo.recordIdempotencyKey('K-1', 'I-1'), false); // PK collision
  assert.equal(repo.getIdempotencyKey('K-1').instruction_id, 'I-1');
  repo.close();
});

test('transaction rollback on error (no partial write)', () => {
  const { repo } = tmpDb();
  assert.throws(() => inTransaction(repo.db, () => {
    repo.db.prepare(
      'INSERT INTO executions (instruction_id, prediction_id, state, instruction_json, report_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run('TX-1', 'P', 'VALIDATED', '{}', '{}', 'now', 'now');
    throw new Error('boom');
  }), /boom/);
  assert.deepEqual(repo.getExecutionById('TX-1'), {}); // rolled back
  repo.close();
});

test('atomic state transition: claimValidated claims once', () => {
  const { repo } = tmpDb();
  repo.addInstruction(inst('I-1'));
  assert.equal(repo.claimValidated('I-1'), true);
  assert.equal(repo.claimValidated('I-1'), false); // no longer VALIDATED
  assert.equal(repo.getExecutionById('I-1').state, State.CONNECTING_TO_DERIV);
  repo.close();
});

test('releaseClaim returns a pre-purchase claim to VALIDATED', () => {
  const { repo } = tmpDb();
  repo.addInstruction(inst('I-1'));
  repo.claimValidated('I-1');
  assert.equal(repo.releaseClaim('I-1', 'retry'), true);
  assert.equal(repo.getExecutionById('I-1').state, State.VALIDATED);
  repo.close();
});

test('releaseClaim refuses to release a VERIFYING_EXECUTION (possible dispatch)', () => {
  const { repo } = tmpDb();
  repo.addInstruction(inst('I-1'));
  repo.updateExecution('I-1', State.VERIFYING_EXECUTION, { state: State.VERIFYING_EXECUTION });
  assert.equal(repo.releaseClaim('I-1'), false);
  assert.equal(repo.getExecutionById('I-1').state, State.VERIFYING_EXECUTION);
  repo.close();
});

test('reopening after simulated restart preserves data', () => {
  const { path, repo } = tmpDb();
  repo.addInstruction(inst('I-persist'));
  repo.updateExecution('I-persist', State.SUBMITTING_ORDER, { state: State.SUBMITTING_ORDER });
  repo.close();
  const repo2 = new ExecutionRepository(path);
  const row = repo2.getExecutionById('I-persist');
  assert.equal(row.state, State.SUBMITTING_ORDER);
  repo2.close();
});

test('schema migration is idempotent (reopen does not fail)', () => {
  const { path } = tmpDb();
  for (let i = 0; i < 3; i++) {
    const repo = new ExecutionRepository(path);
    assert.equal(repo.tableExists('executions'), true);
    repo.close();
  }
});

test('WAL + synchronous=FULL + busy_timeout durability settings are applied', () => {
  const { path } = tmpDb();
  const db = openExecutionDatabase(path);
  const mode = Object.values(db.prepare('PRAGMA journal_mode').get())[0];
  assert.equal(String(mode).toLowerCase(), 'wal');
  const sync = Object.values(db.prepare('PRAGMA synchronous').get())[0];
  assert.equal(Number(sync), 2); // FULL
  const busy = Object.values(db.prepare('PRAGMA busy_timeout').get())[0];
  assert.equal(Number(busy), 30000);
  db.close();
});

test('reconciliation events are append-only and queryable', () => {
  const { repo } = tmpDb();
  assert.equal(repo.recordReconciliationEvent({
    reconciliationId: 'R-1', instructionId: 'I-1', event: 'reconciliation_checked',
    status: 'UNRESOLVED', evidence: { note: 'no evidence' },
  }), true);
  assert.equal(repo.recordReconciliationEvent({
    reconciliationId: 'R-1', instructionId: 'I-1', event: 'dup', status: 'X', evidence: {},
  }), false); // PK collision
  const events = repo.listReconciliationEvents('I-1');
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'UNRESOLVED');
  repo.close();
});

test('updateExecution on unknown instruction inserts a row (SAT behavior)', () => {
  const { repo } = tmpDb();
  repo.updateExecution('NEW-1', State.VALIDATED, { state: State.VALIDATED });
  assert.equal(repo.getExecutionById('NEW-1').state, State.VALIDATED);
  repo.close();
});
