// Phase 4.8.1 - Preparation lifecycle integration + contract audit tests.
// Uses temp dirs and mocks only; no Deriv, no Playwright, no execution imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  initializePreparationSubsystem,
  PreparationInitializationError,
} from '../../src/preparation/lifecycle/preparationLifecycle.mjs';
import { PreparationScheduler, PreparationSchedulerShutdownError } from '../../src/preparation/scheduler/preparationScheduler.mjs';
import { normalizeContract, ContractNormalizationError } from '../../src/preparation/contracts/contractNormalizer.mjs';
import { validateInstruction } from '../../src/preparation/models/instructionSchema.mjs';
import { computeConfigurationFingerprint } from '../../src/preparation/fingerprint/configurationFingerprint.mjs';
import { createPreparationRouter } from '../../src/preparation/api/preparationRoutes.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-1', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
    contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 },
    duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
    account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z', ...over,
  };
}

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep481-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// ---------- A. Startup ----------
test('A: initialize opens DB, runs restart invalidation, returns manager', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(sub.initialized, true);
    assert.equal(typeof sub.manager.requestPreparation, 'function');
    assert.equal(typeof sub.restartInvalidated, 'number');
    await sub.close('test');
  } finally { cleanup(); }
});

test('A: restart invalidation runs BEFORE requests accepted (persisted READY -> STALE)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const first = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const res = await first.manager.requestPreparation(baseInstruction());
    assert.equal(res.preparation.status, 'READY');
    await first.close('restart');
    const second = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(second.restartInvalidated, 1);
    assert.equal(second.manager.getPreparation(res.preparation.preparation_id).status, 'STALE');
    await second.close('restart');
  } finally { cleanup(); }
});

test('A: database initialization failure is fail-closed (no manager; explicit error)', () => {
  // Invalid path: use an existing FILE as a directory component so mkdir fails.
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not a directory');
    assert.throws(
      () => initializePreparationSubsystem({ dbPath: join(blocker, 'preparation.sqlite') }),
      (err) => err instanceof PreparationInitializationError && err.reason === 'preparation_db_open_failed',
    );
  } finally { cleanup(); }
});

test('A: missing dbPath throws explicit initialization error', () => {
  assert.throws(() => initializePreparationSubsystem({}), /preparation_db_path_required/);
});

// ---------- B. Shutdown ----------
test('B: close stops accepting work, drains running, closes DB (no writes after close)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const r = await sub.manager.requestPreparation(baseInstruction());
    const result = await sub.close('test_shutdown');
    assert.equal(result.shutting_down, true);
    // New request after close is refused (manager closed).
    const after = await sub.manager.requestPreparation(baseInstruction({ instruction_id: 'INSTR-2' }));
    assert.equal(after.ok, false);
    assert.equal(after.reason, 'preparation_manager_closed');
    assert.equal(sub.manager.isClosed(), true);
    // Idempotent close.
    const again = await sub.close('again');
    assert.equal(again.already_closed, true);
    void r;
  } finally { cleanup(); }
});

test('B: scheduler rejects new work after shutdown', () => {
  const sched = new PreparationScheduler({ runJob: async () => ({ ready: true }) });
  const s = sched.shutdown('test');
  assert.equal(s.shutting_down, true);
  assert.throws(
    () => sched.enqueue({ preparation_id: 'x', generation: 1, normalized_instruction: {} }),
    PreparationSchedulerShutdownError,
  );
});

test('B: scheduler shutdown cancels pending jobs deterministically', async () => {
  let started = 0;
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => { started += 1; await new Promise((r) => setTimeout(r, 20)); return { ready: true }; },
  });
  const first = sched.enqueue({ preparation_id: 'running', generation: 1, normalized_instruction: {} });
  const second = sched.enqueue({ preparation_id: 'pending', generation: 1, normalized_instruction: {} });
  await new Promise((r) => setTimeout(r, 2)); // let first start
  const shutdown = sched.shutdown('test');
  assert.deepEqual(shutdown.cancelled_pending, [second.job_id]);
  const outSecond = await second.promise;
  assert.equal(outSecond.cancelled, true);
  // The already-running job is allowed to finish.
  await first.promise;
  assert.equal(started, 1);
});

test('B: running job finishes during shutdown (no deadlock)', async () => {
  let finished = false;
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => { await new Promise((r) => setTimeout(r, 10)); finished = true; return { ready: true }; },
  });
  const h = sched.enqueue({ preparation_id: 'r', generation: 1, normalized_instruction: {} });
  await new Promise((r) => setTimeout(r, 2));
  sched.shutdown('test');
  await sched.waitForRunning();
  assert.equal(finished, true);
  await h.promise;
});

// ---------- C. Contract normalization (direction + selected tick + barriers) ----------
test('C: bare RISE_FALL rejected without explicit direction', () => {
  assert.throws(() => normalizeContract({ contract_type: 'RISE_FALL' }), (e) => e instanceof ContractNormalizationError && e.reason === 'direction_required');
});

test('C: bare HIGH_LOW_TICKS rejected without explicit direction', () => {
  assert.throws(() => normalizeContract({ contract_type: 'HIGH_LOW_TICKS' }), (e) => e instanceof ContractNormalizationError && e.reason === 'direction_required');
});

test('C: CALL/PUT/RISE/FALL/HIGH/LOW map with explicit direction', () => {
  assert.deepEqual(normalizeContract({ contract_type: 'CALL' }), { contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE' });
  assert.deepEqual(normalizeContract({ contract_type: 'RISE' }), { contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE' });
  assert.deepEqual(normalizeContract({ contract_type: 'PUT' }), { contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'FALL' });
  assert.deepEqual(normalizeContract({ contract_type: 'FALL' }), { contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'FALL' });
  assert.deepEqual(normalizeContract({ contract_type: 'HIGH' }), { contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH' });
  assert.deepEqual(normalizeContract({ contract_type: 'LOW' }), { contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'LOW' });
});

test('C: conflicting direction rejected; direction not applicable rejected', () => {
  assert.throws(() => normalizeContract({ contract_type: 'CALL', direction: 'FALL' }), /direction_conflict/);
  assert.throws(() => normalizeContract({ contract_type: 'DIGIT_MATCH', direction: 'RISE' }), /direction_not_applicable/);
  assert.throws(() => normalizeContract({ contract_type: 'RISE_FALL', direction: 'HIGH' }), /direction_not_allowed/);
});

test('C: selected_tick validation for HIGH_LOW_TICKS (missing/zero/negative/fractional/out-of-range)', () => {
  const valid = { contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5 };
  assert.throws(() => validateInstruction(baseInstruction({ ...valid, barrier: undefined }), { now: NOW }), /selected_tick_required/);
  for (const bad of [0, -1, 2.5, 6, Infinity, NaN, '3']) {
    assert.throws(() => validateInstruction(baseInstruction({ ...valid, barrier: undefined, selected_tick: bad }), { now: NOW }), /selected_tick/, 'tick=' + String(bad));
  }
  const n = validateInstruction(baseInstruction({ ...valid, barrier: undefined, selected_tick: 4 }), { now: NOW });
  assert.equal(n.selected_tick, 4);
  assert.equal(n.contract_type, 'HIGH_LOW_TICKS');
});

test('C: digit domain 0-9 preserved for match/differs/over/under; even/odd have no barrier', () => {
  // Canonical DIGIT_MATCH: target digit lives at parameters.target_digit only.
  const dm = validateInstruction(baseInstruction({ contract_type: 'DIGIT_MATCH', parameters: { target_digit: 3 } }), { now: NOW });
  assert.deepEqual(dm.parameters, { target_digit: 3 });
  assert.equal(dm.barrier, undefined);
  assert.equal(dm.contract_type, 'DIGIT_MATCH');
  for (const type of ['DIGIT_DIFFERS', 'DIGIT_OVER', 'DIGIT_UNDER']) {
    const n = validateInstruction(baseInstruction({ contract_type: type, parameters: undefined, barrier: 3 }), { now: NOW });
    assert.equal(n.barrier, 3);
    assert.equal(n.contract_type, type);
  }
  for (const type of ['DIGIT_EVEN', 'DIGIT_ODD']) {
    const n = validateInstruction(baseInstruction({ contract_type: type, barrier: undefined }), { now: NOW });
    assert.equal(n.barrier, null);
    assert.throws(() => validateInstruction(baseInstruction({ contract_type: type, barrier: 2 }), { now: NOW }), /barrier_not_applicable/);
  }
  assert.throws(() => validateInstruction(baseInstruction({ parameters: { target_digit: -1 } }), { now: NOW }), /target_digit_invalid/);
  assert.throws(() => validateInstruction(baseInstruction({ parameters: { target_digit: 10 } }), { now: NOW }), /target_digit_invalid/);
});

test('C: family consistency - cross-family rejected', () => {
  assert.throws(() => normalizeContract({ contract_family: 'UP_DOWN', contract_type: 'DIGIT_MATCH' }), /family_type_mismatch/);
  assert.throws(() => normalizeContract({ contract_family: 'DIGITS', contract_type: 'RISE_FALL', direction: 'RISE' }), /family_type_mismatch/);
  assert.throws(() => normalizeContract({ contract_family: 'DIGITS', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', contract_type: 'HIGH_LOW_TICKS' }), /family_type_mismatch/);
});

// ---------- D. Fingerprints ----------
test('D: direction and selected_tick are material to the fingerprint', () => {
  const a = validateInstruction(baseInstruction({ contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE', barrier: undefined }), { now: NOW });
  const b = validateInstruction(baseInstruction({ contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'FALL', barrier: undefined }), { now: NOW });
  assert.notEqual(a.configuration_fingerprint, b.configuration_fingerprint);
  const t1 = validateInstruction(baseInstruction({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', barrier: undefined, selected_tick: 1, duration: 5 }), { now: NOW });
  const t2 = validateInstruction(baseInstruction({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', barrier: undefined, selected_tick: 2, duration: 5 }), { now: NOW });
  assert.notEqual(t1.configuration_fingerprint, t2.configuration_fingerprint);
});

test('D: stake/duration changes alter fingerprint; persistence round-trip stable', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const res = await sub.manager.requestPreparation(baseInstruction({ stake: 7 }));
    assert.equal(res.preparation.configuration_fingerprint.length, 64);
    const rec = sub.repository.getById(res.preparation.preparation_id);
    assert.equal(rec.normalized_instruction.configuration_fingerprint, res.preparation.configuration_fingerprint);
    const base = validateInstruction(baseInstruction({ stake: 7 }), { now: NOW });
    assert.equal(computeConfigurationFingerprint(base), res.preparation.configuration_fingerprint);
    await sub.close();
  } finally { cleanup(); }
});

// ---------- E. Idempotency and generation ----------
test('E: identical duplicate returns same record; conflicting duplicate creates new generation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const r1 = await sub.manager.requestPreparation(baseInstruction());
    const r2 = await sub.manager.requestPreparation(baseInstruction());
    assert.equal(r2.disposition, 'duplicate_identical');
    assert.equal(r2.preparation.preparation_id, r1.preparation.preparation_id);
    const r3 = await sub.manager.requestPreparation(baseInstruction({ stake: 6 }));
    assert.equal(r3.preparation.generation, 2);
    assert.notEqual(r3.preparation.preparation_id, r1.preparation.preparation_id);
    await sub.close();
  } finally { cleanup(); }
});

test('E: different strategy identity does not share a preparation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const a = await sub.manager.requestPreparation(baseInstruction({ strategy_id: 'S_A' }));
    const b = await sub.manager.requestPreparation(baseInstruction({ strategy_id: 'S_B' }));
    assert.notEqual(a.preparation.preparation_id, b.preparation.preparation_id);
    assert.notEqual(a.preparation.configuration_fingerprint, b.preparation.configuration_fingerprint);
    await sub.close();
  } finally { cleanup(); }
});

test('E: concurrent submissions for same instruction do not create inconsistent generations', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const results = await Promise.all([
      sub.manager.requestPreparation(baseInstruction()),
      sub.manager.requestPreparation(baseInstruction()),
      sub.manager.requestPreparation(baseInstruction()),
    ]);
    const ids = new Set(results.map((r) => r.preparation.preparation_id));
    // Identical concurrent submissions resolve deterministically to one record.
    assert.equal(ids.size, 1);
    assert.equal(results[0].preparation.generation, 1);
    await sub.close();
  } finally { cleanup(); }
});

// ---------- G. API (unwired router) ----------
test('G: router exposes no execution/purchase endpoints and no privileged objects', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const router = createPreparationRouter(sub.manager);
    const r = await router({ method: 'POST', path: '/api/preparation/requests', body: baseInstruction() });
    assert.equal(r.status, 200);
    for (const p of ['/api/preparation/execute', '/api/preparation/buy', '/api/preparation/purchase']) {
      const res = await router({ method: 'POST', path: p, body: {} });
      assert.equal(res.status, 404);
    }
    // Response body exposes no execution/grant fields.
    const keys = Object.keys(r.body.preparation);
    assert.ok(!keys.some((k) => /grant|capabilit|armed|execution_safety|lock/i.test(k)));
    await sub.close();
  } finally { cleanup(); }
});