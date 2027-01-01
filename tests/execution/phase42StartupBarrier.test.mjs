// Phase 4.2 — Startup recovery barrier tests (isolated temp dirs only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, appendFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionSafety, isOperatorApprovalEnabled } from '../../src/execution/executionSafety.mjs';
import { ExecutionJournal } from '../../src/execution/journal/executionJournal.mjs';
import { ExecutionRepository } from '../../src/execution/persistence/executionRepository.mjs';

function env() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-p42-start-'));
  return {
    dir,
    persistence: {
      dbPath: join(dir, 'executions.sqlite3'),
      journalDir: join(dir, 'journal'),
      authStatePath: join(dir, 'auth_state.json'),
    },
  };
}

function makeInst(id) {
  return {
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 120000).toISOString(),
  };
}

test('successful startup recovery establishes readiness and stays DISARMED', async () => {
  const { persistence } = env();
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, true);
  assert.equal(safety.isReady(), true);
  assert.equal(safety.getStatus().armed, false);
  assert.equal(safety.getStatus().authorizationState, 'DISARMED');
  safety.shutdown();
});

test('corrupt journal blocks readiness (fail closed)', async () => {
  const { dir, persistence } = env();
  const j = new ExecutionJournal(persistence.journalDir);
  j.append('I-1', 'validated', 'VALIDATED', {});
  const f = readdirSync(persistence.journalDir).find((n) => n.startsWith('journal-'));
  appendFileSync(join(persistence.journalDir, f), '{broken json\n');
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, false);
  assert.equal(safety.isReady(), false);
  assert.equal(safety.getReadinessReason(), 'journal_corrupt');
  safety.shutdown();
});

test('invalid journal sequence blocks readiness', async () => {
  const { persistence } = env();
  const j = new ExecutionJournal(persistence.journalDir);
  j.append('I-1', 'a', 'VALIDATED', {});
  j.append('I-2', 'b', 'VALIDATED', {});
  // Corrupt the sequence of the second entry to a gap (1, 5).
  const f = readdirSync(persistence.journalDir).find((n) => n.startsWith('journal-'));
  const { readFileSync, writeFileSync } = await import('node:fs');
  const path = join(persistence.journalDir, f);
  const lines = readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  lines[1].journal_sequence = 5;
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, false);
  safety.shutdown();
});

test('database initialization failure blocks readiness', async () => {
  const { dir } = env();
  const badDb = join(dir, 'no-such-dir', 'deep', 'executions.sqlite3');
  // Use a directory path as the DB path so open fails.
  const safety = new ExecutionSafety({
    dbPath: dir, // a directory, not a file -> sqlite open fails
    journalDir: join(dir, 'journal'),
    accountModeChecker: () => 'DEMO',
  });
  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, false);
  assert.match(String(rec.reason), /persistence_init_failed/);
  safety.shutdown();
});

test('unresolved UNCERTAIN blocks readiness (never auto-retried)', async () => {
  const { persistence } = env();
  const j = new ExecutionJournal(persistence.journalDir);
  const store = new ExecutionRepository(persistence.dbPath);
  store.addInstruction(makeInst('I-unc'));
  store.updateExecution('I-unc', 'EXECUTION_UNCERTAIN', { state: 'EXECUTION_UNCERTAIN' });
  j.append('I-unc', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  store.close();
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, false);
  assert.equal(safety.getReadinessReason(), 'unresolved_uncertain');
  assert.equal(safety.isConsumed('I-unc'), true);
  safety.shutdown();
});

test('journal/store state mismatch blocks readiness', async () => {
  const { persistence } = env();
  const j = new ExecutionJournal(persistence.journalDir);
  const store = new ExecutionRepository(persistence.dbPath);
  store.addInstruction(makeInst('I-mis'));
  store.updateExecution('I-mis', 'SUBMITTING_ORDER', { state: 'SUBMITTING_ORDER' });
  j.append('I-mis', 'validated', 'VALIDATED', {});
  store.close();
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, false);
  assert.equal(safety.getReadinessReason(), 'journal_store_inconsistent');
  safety.shutdown();
});

test('a NOT_READY safety layer refuses operator approval (and approval is disabled)', async () => {
  const { persistence } = env();
  const j = new ExecutionJournal(persistence.journalDir);
  j.append('I-unc', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  await safety.initializeAndRecover();
  assert.equal(safety.isReady(), false);
  // Operator approval is disabled entirely (Phase 4.4.1 / C2): no authenticator
  // can be installed and a fabricated identity object grants nothing.
  assert.equal(isOperatorApprovalEnabled(), false);
  const grant = safety.authorizeOperatorApproval(makeInst('X-1'), { operatorId: 'op-1' });
  assert.equal(grant, null);
  assert.equal(safety.arm('operator', { operatorId: 'op-1' }), false);
  assert.equal(safety.getStatus().armed, false);
  safety.shutdown();
});
