// Phase 4 — Performance measurement test (process.hrtime.bigint(), UTC).
// Measures the hot paths of the migrated primitives. Runs against isolated
// temp files; reports sample sizes and measured latencies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthorizationPolicy } from '../../src/execution/authorization/authorizationPolicy.mjs';
import { ExecutionJournal } from '../../src/execution/journal/executionJournal.mjs';
import { ExecutionRepository } from '../../src/execution/persistence/executionRepository.mjs';
import { ExecutionDeduplicator } from '../../src/execution/deduplication/executionDeduplicator.mjs';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';
import { reconstructStatesFromJournal } from '../../src/execution/recovery/journalRecovery.mjs';

function hrMs(fn) {
  const t0 = process.hrtime.bigint();
  fn();
  const t1 = process.hrtime.bigint();
  return Number(t1 - t0) / 1e6;
}

function makeInst(id) {
  return {
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 120000).toISOString(),
  };
}

test('measured latencies (informational, N=200) are within sane bounds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-perf-'));
  const journal = new ExecutionJournal(join(dir, 'journal'));
  const store = new ExecutionRepository(join(dir, 'executions.sqlite3'));
  const policy = new AuthorizationPolicy({
    statePath: join(dir, 'auth.json'), journal, accountModeChecker: () => 'DEMO',
  });
  policy.load();
  policy.arm();

  const N = 200;
  const results = {};

  // Authorization validation (permitsSubmission) latency.
  policy.arm();
  const inst = makeInst('P-1');
  let n = 0;
  const grant = policy.authorize(inst, () => () => true);
  results.authorizationValidateMs = [];
  for (let i = 0; i < N; i++) results.authorizationValidateMs.push(hrMs(() => policy.permitsSubmission(grant)));

  // Deduplication lookup latency.
  const dedup = new ExecutionDeduplicator(store, journal);
  store.addInstruction(makeInst('D-0'));
  results.dedupLookupMs = [];
  for (let i = 0; i < N; i++) results.dedupLookupMs.push(hrMs(() => dedup.isConsumed('D-0')));

  // Journal append latency.
  results.journalAppendMs = [];
  for (let i = 0; i < N; i++) results.journalAppendMs.push(hrMs(() => journal.append(`P-J-${i}`, 'evt', 'VALIDATED', {})));

  // Persistence (SQLite) transaction latency.
  results.persistenceInsertMs = [];
  for (let i = 0; i < N; i++) results.persistenceInsertMs.push(hrMs(() => store.addInstruction(makeInst(`P-DB-${i}`))));

  // Lock acquisition latency.
  const lock = new SubmissionLock('perf');
  results.lockAcquireMs = [];
  for (let i = 0; i < N; i++) {
    const h = await lock.acquire();
    results.lockAcquireMs.push(0); // measured below
    h.release();
  }
  results.lockAcquireMs = [];
  for (let i = 0; i < N; i++) {
    const t0 = process.hrtime.bigint();
    const h = await lock.acquire();
    const t1 = process.hrtime.bigint();
    h.release();
    results.lockAcquireMs.push(Number(t1 - t0) / 1e6);
  }

  // Recovery (journal replay) latency over the appended journal.
  results.recoveryReplayMs = [];
  for (let i = 0; i < 10; i++) results.recoveryReplayMs.push(hrMs(() => reconstructStatesFromJournal(journal)));

  const summary = {};
  for (const [k, arr] of Object.entries(results)) {
    const sorted = [...arr].sort((a, b) => a - b);
    summary[k] = {
      n: arr.length,
      medianMs: sorted[Math.floor(sorted.length / 2)],
      p95Ms: sorted[Math.floor(sorted.length * 0.95)],
      maxMs: sorted[sorted.length - 1],
    };
  }
  // Print a compact machine-readable summary for the report.
  console.log('PHASE4_PERF ' + JSON.stringify({
    node: process.version, platform: process.platform, arch: process.arch,
    atUtc: new Date().toISOString(), summary,
  }));
  // Sane bounds: operations are not blocking the event loop in a pathological way.
  assert.ok(summary.authorizationValidateMs.p95Ms < 5);
  assert.ok(summary.dedupLookupMs.p95Ms < 50);
  store.close();
});
