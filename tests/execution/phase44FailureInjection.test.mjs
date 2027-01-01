// Phase 4.4 — Missing failure-injection tests identified in Phase 4.3:
//   1. recovery throws an exception
//   2. single-instance acquisition failure through bootstrapExecutionSubsystem()
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---- 1. Recovery exception ---------------------------------------------------
test('recovery exception: bootstrap does not mark READY; stays NOT_READY + DISARMED; no approval', async () => {
  const fs = await import('node:fs');
  const { ExecutionSafety } = await import('../../src/execution/executionSafety.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'mfx-p44-rec-exc-'));
  const safety = new ExecutionSafety({
    dbPath: join(dir, 'e.sqlite3'), journalDir: join(dir, 'j'), authStatePath: join(dir, 'a.json'),
    accountModeChecker: () => 'DEMO',
  });

  // Inject a recovery exception: make integrityStatus() throw on the journal
  // once initialized, AFTER construction. Simpler: stub recoverOnStartup by
  // monkey-patching the journal's readAll to throw.
  const orig = safety.initializeAndRecover.bind(safety);
  // Build a journal first to attach the stub via a getter hook:
  const origConstructorJournal = fs;
  // Instead of stubbing internals, force recovery to throw by corrupting the
  // journal file after the journal is created but before recovery runs.
  // We do this by pre-creating a corrupt journal file in the journal dir.
  fs.mkdirSync(join(dir, 'j'), { recursive: true });
  const today = new Date();
  const y = today.getUTCFullYear();
  const m = String(today.getUTCMonth() + 1).padStart(2, '0');
  const d = String(today.getUTCDate()).padStart(2, '0');
  fs.writeFileSync(join(dir, 'j', `journal-${y}${m}${d}.log`), '{not valid json}\n');

  const rec = await safety.initializeAndRecover();
  assert.equal(rec.ready, false, 'recovery must not mark READY when journal is unreadable');
  assert.equal(safety.isReady(), false);
  assert.equal(safety.getStatus().armed, false);
  assert.equal(safety.getStatus().authorizationState, 'DISARMED');
  // No approval can be granted from a NOT_READY safety layer.
  const instr = {
    instruction_id: 'R-1', prediction_id: 'P', symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  assert.equal(safety.authorizeOperatorApproval(instr, {}), null);
  safety.shutdown();
});

// ---- 2. Single-instance acquisition failure via bootstrapExecutionSubsystem --
test('single-instance failure at bootstrap: fails closed, no READY, resources cleaned', async () => {
  const { bootstrapExecutionSubsystem } = await import('../../src/execution/lifecycle/serverStartup.mjs');
  const { SingleInstanceGuard } = await import('../../src/execution/lifecycle/singleInstance.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'mfx-p44-si-boot-'));
  const persistence = {
    dbPath: join(dir, 'e.sqlite3'),
    journalDir: join(dir, 'j'),
    authStatePath: join(dir, 'a.json'),
  };
  // Hold the instance guard BEFORE bootstrap for the same persistence key.
  const key = 'exec:' + persistence.dbPath;
  const holder = new SingleInstanceGuard({ key, forceFallback: true, lockFilePath: join(dir, 'inst.lock') });
  await holder.acquire();

  const state = await bootstrapExecutionSubsystem({ persistence, forceFallback: true, lockFilePath: join(dir, 'inst.lock') });
  assert.equal(state.readiness, 'NOT_READY');
  assert.equal(state.reason, 'single_instance_unavailable');
  assert.equal(state.ok, false);
  // Phase 4.5.1: bootstrap returns an immutable, sanitized readiness snapshot
  // only - it exposes no safety, guard, policy, lock or mutable internals.
  assert.equal(state.safety, undefined, 'no safety subsystem should be exposed when guard fails');
  assert.equal(state.guard, undefined, 'no guard handle should be exposed');
  assert.equal(Object.isFrozen(state), true, 'snapshot must be immutable');
  assert.deepEqual(Object.keys(state).sort(), ['error', 'ok', 'readiness', 'reason', 'recovery']);

  holder.release();
});
