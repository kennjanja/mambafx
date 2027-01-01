// Phase 4.8 - Category 1 preparation: records, persistence, scheduler, manager,
// mocked readiness, API handler. Uses temp dirs + mocks only; no Deriv, no
// Playwright, no privileged execution imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PREPARATION_STATES,
  ALLOWED_TRANSITIONS,
  isValidTransition,
  assertValidTransition,
  assertRecordInvariants,
  FORBIDDEN_RECORD_FIELDS,
  PreparationRecordError,
} from '../../src/preparation/models/preparationRecord.mjs';
import {
  openPreparationDatabase,
  PreparationRepository,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationScheduler } from '../../src/preparation/scheduler/preparationScheduler.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import {
  createMockReadinessVerifier,
  evaluateReadiness,
  MOCK_READINESS_BANNER,
  READINESS_CHECKS,
} from '../../src/preparation/readiness/readinessVerifier.mjs';
import { createPreparationRouter } from '../../src/preparation/api/preparationRoutes.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-1',
    strategy_id: 'LDPE_DIGIT_MATCH',
    symbol: '1HZ10V',
    contract_family: 'DIGITS',
    contract_type: 'DIGIT_MATCH',
    parameters: { target_digit: 8 },
    duration: 1,
    duration_unit: 't',
    stake: 5,
    currency: 'USD',
    account_mode: 'DEMO',
    created_at: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function tempDbPath() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite') };
}

function makeManager(opts = {}) {
  const { dir, dbPath } = tempDbPath();
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const now = typeof opts.now === 'number' ? () => opts.now : () => NOW;
  const manager = new PreparationManager({
    repository: repo,
    readinessVerifier: opts.readinessVerifier,
    now,
  });
  return {
    manager, repo, db, dir,
    cleanup() {
      try { db.close(); } catch {}
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

// ---------- D. Preparation record transitions ----------
test('D: valid lifecycle transitions exist; no execution states', () => {
  assert.ok(isValidTransition('RECEIVED', 'VALIDATING'));
  assert.ok(isValidTransition('VALIDATING', 'QUEUED'));
  assert.ok(isValidTransition('QUEUED', 'PREPARING'));
  assert.ok(isValidTransition('PREPARING', 'READY'));
  assert.ok(isValidTransition('READY', 'STALE'));
  assert.ok(isValidTransition('READY', 'EXPIRED'));
  assert.ok(isValidTransition('READY', 'CANCELLED'));
  assert.ok(!isValidTransition('READY', 'PREPARING'));
  assert.ok(!isValidTransition('EXPIRED', 'READY'));
  assert.ok(!isValidTransition('CANCELLED', 'READY'));
  // No execution states in the closed set.
  for (const forbidden of ['EXECUTING', 'EXECUTED', 'PURCHASED', 'EXECUTION_UNCERTAIN']) {
    assert.equal(PREPARATION_STATES[forbidden], undefined);
  }
});

test('D: invalid lifecycle transition throws', () => {
  assert.throws(() => assertValidTransition('RECEIVED', 'READY'), PreparationRecordError);
  assert.throws(() => assertValidTransition('CANCELLED', 'QUEUED'), PreparationRecordError);
});

test('D: forbidden/grant fields rejected on a record', () => {
  const rec = {
    preparation_id: 'p1', strategy_id: 's1', generation: 1, status: 'READY',
  };
  assert.equal(assertRecordInvariants(rec), true);
  for (const f of FORBIDDEN_RECORD_FIELDS) {
    assert.throws(() => assertRecordInvariants({ ...rec, [f]: true }), /forbidden_field_present/);
  }
});

// ---------- E. Persistence ----------
test('E: create, retrieve, history', () => {
  const { repo, cleanup } = makeManager();
  try {
    const now = new Date(NOW).toISOString();
    const rec = repo.insertRecord({
      preparation_id: 'prep-1', instruction_id: 'i1', strategy_id: 's1', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'abc',
      status: PREPARATION_STATES.RECEIVED, created_at: now, updated_at: now, expires_at: null,
    });
    assert.equal(rec.preparation_id, 'prep-1');
    assert.equal(repo.getById('prep-1').status, 'RECEIVED');
    assert.equal(repo.getLatestByInstructionId('i1').preparation_id, 'prep-1');
    assert.equal(repo.listRecent().length, 1);
  } finally { cleanup(); }
});

test('E: restart invalidation turns persisted READY into STALE', () => {
  const { repo, db, cleanup } = makeManager();
  try {
    const now = new Date(NOW).toISOString();
    repo.insertRecord({
      preparation_id: 'prep-r', instruction_id: 'i-r', strategy_id: 's1', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'abc',
      status: PREPARATION_STATES.READY, created_at: now, updated_at: now, expires_at: null,
    });
    const n = repo.invalidateReadyOnRestart({ now });
    assert.equal(n, 1);
    assert.equal(repo.getById('prep-r').status, 'STALE');
  } finally { cleanup(); }
});

test('E: duplicate idempotency key returns existing record', () => {
  const { repo, cleanup } = makeManager();
  try {
    const now = new Date(NOW).toISOString();
    repo.insertRecord({
      preparation_id: 'prep-k', instruction_id: 'i-k', strategy_id: 's1', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'abc',
      status: PREPARATION_STATES.READY, created_at: now, updated_at: now, expires_at: null,
      idempotency_key: 'idem-1',
    });
    assert.equal(repo.getByIdempotencyKey('idem-1').preparation_id, 'prep-k');
  } finally { cleanup(); }
});

test('E: generation increments on configuration change (history preserved)', () => {
  const { repo, cleanup } = makeManager();
  try {
    const now = new Date(NOW).toISOString();
    const first = repo.insertRecord({
      preparation_id: 'prep-g1', instruction_id: 'i-g', strategy_id: 's1', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'abc',
      status: PREPARATION_STATES.READY, created_at: now, updated_at: now, expires_at: null,
    });
    const next = repo.createNextGeneration(first, {
      normalized_instruction: { symbol: '1HZ50V' }, configuration_fingerprint: 'def',
      status: PREPARATION_STATES.RECEIVED,
    });
    assert.equal(next.generation, 2);
    assert.notEqual(next.preparation_id, first.preparation_id);
    assert.equal(repo.listRecent().length, 2);
  } finally { cleanup(); }
});

// ---------- F. Scheduler ----------
test('F: FIFO ordering and one-at-a-time execution', async () => {
  const order = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async (job) => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      order.push(job.preparation_id);
      await new Promise((r) => setTimeout(r, 5));
      concurrent -= 1;
      return { ready: true };
    },
  });
  const handles = ['a', 'b', 'c'].map((id) =>
    sched.enqueue({ preparation_id: id, generation: 1, normalized_instruction: {} }),
  );
  await Promise.all(handles.map((h) => h.promise));
  assert.deepEqual(order, ['a', 'b', 'c']);
  assert.equal(maxConcurrent, 1, 'never overlapping');
});

test('F: failure isolation - a failed job does not corrupt the next', async () => {
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async (job) => {
      if (job.preparation_id === 'bad') throw new Error('boom');
      return { ready: true };
    },
  });
  const bad = sched.enqueue({ preparation_id: 'bad', generation: 1, normalized_instruction: {} });
  const good = sched.enqueue({ preparation_id: 'good', generation: 1, normalized_instruction: {} });
  await assert.rejects(bad.promise, /boom/);
  const out = await good.promise;
  assert.equal(out.ready, true);
});

test('F: expiry checked before processing (expired job is not run)', async () => {
  let ran = 0;
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => { ran += 1; return { ready: true }; },
  });
  const h = sched.enqueue({
    preparation_id: 'exp', generation: 1, normalized_instruction: {},
    expires_at: new Date(NOW - 1000).toISOString(),
  });
  const out = await h.promise;
  assert.equal(out.expired, true);
  assert.equal(ran, 0);
});

test('F: cancellation of a pending job', async () => {
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => { await new Promise((r) => setTimeout(r, 10)); return { ready: true }; },
  });
  const first = sched.enqueue({ preparation_id: 'first', generation: 1, normalized_instruction: {} });
  const second = sched.enqueue({ preparation_id: 'second', generation: 1, normalized_instruction: {} });
  // cancel the second while first is running (still pending in queue)
  const cancelled = sched.cancel(second.job_id);
  assert.equal(cancelled, true);
  const outSecond = await second.promise;
  assert.equal(outSecond.cancelled, true);
  await first.promise;
});

test('F: queue status observable', async () => {
  const sched = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => ({ ready: true }),
  });
  const h = sched.enqueue({ preparation_id: 'x', generation: 1, normalized_instruction: {} });
  const status = sched.getStatus();
  assert.ok(Array.isArray(status.queue));
  await h.promise;
  await new Promise((r) => setTimeout(r, 5));
  const after = sched.getStatus();
  assert.equal(after.pending, 0);
  assert.equal(after.running, null);
});

// ---------- G. Manager ----------
test('G: manager validates, normalizes, fingerprints, persists and returns status', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const res = await manager.requestPreparation(baseInstruction());
    assert.equal(res.ok, true);
    assert.equal(res.preparation.status, 'READY');
    assert.equal(res.preparation.contract_type, 'DIGIT_MATCH');
    assert.equal(res.preparation.configuration_fingerprint.length, 64);
    assert.equal(res.preparation.generation, 1);
  } finally { cleanup(); }
});

test('G: manager returns structured validation failure (not exception)', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const res = await manager.requestPreparation(baseInstruction({ stake: -1 }));
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'validation');
    assert.match(res.reason, /stake/);
  } finally { cleanup(); }
});

test('G: manager idempotency - repeat same instruction returns duplicate_identical', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const r1 = await manager.requestPreparation(baseInstruction());
    const r2 = await manager.requestPreparation(baseInstruction());
    assert.equal(r2.disposition, 'duplicate_identical');
    assert.equal(r2.preparation.preparation_id, r1.preparation.preparation_id);
  } finally { cleanup(); }
});

test('G: manager generation increments when config changes for same instruction_id', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const r1 = await manager.requestPreparation(baseInstruction());
    const r2 = await manager.requestPreparation(baseInstruction({ parameters: { target_digit: 9 } }));
    assert.equal(r2.preparation.generation, 2);
    assert.notEqual(r2.preparation.preparation_id, r1.preparation.preparation_id);
    assert.notEqual(r2.preparation.configuration_fingerprint, r1.preparation.configuration_fingerprint);
  } finally { cleanup(); }
});

test('G: manager cancel and history', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const r = await manager.requestPreparation(baseInstruction());
    const id = r.preparation.preparation_id;
    const c = manager.cancelPreparation(id);
    assert.equal(c.ok, true);
    assert.equal(c.status, 'CANCELLED');
    assert.equal(manager.getPreparation(id).status, 'CANCELLED');
    assert.equal(manager.getHistory().length, 1);
  } finally { cleanup(); }
});

test('G: manager marks stale', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const r = await manager.requestPreparation(baseInstruction());
    const stale = manager.markStale(r.preparation.preparation_id);
    assert.equal(stale.status, 'STALE');
  } finally { cleanup(); }
});

// ---------- Mocked readiness ----------
test('Readiness: mock verifier produces structured evidence with banner', async () => {
  const observed = {
    symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH',
    direction: null, parameters: { target_digit: 8 }, selected_tick: null, duration: 1, duration_unit: 't',
    stake: 5, currency: 'USD', account_mode: 'DEMO',
  };
  const { manager, cleanup } = makeManager({
    readinessVerifier: createMockReadinessVerifier(() => observed),
  });
  try {
    const res = await manager.requestPreparation(baseInstruction());
    assert.equal(res.preparation.status, 'READY');
    assert.ok(res.preparation.readiness_evidence);
    assert.equal(res.preparation.readiness_evidence.evidence.banner, MOCK_READINESS_BANNER);
    assert.equal(res.preparation.readiness_evidence.checks.length, READINESS_CHECKS.length);
  } finally { cleanup(); }
});

test('Readiness: mismatch yields NOT_READY with failure_reason', async () => {
  const observed = { symbol: '1HZ25V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 7 }, duration: 1, duration_unit: 't', stake: 5, currency: 'USD', account_mode: 'DEMO' };
  const { manager, cleanup } = makeManager({
    readinessVerifier: createMockReadinessVerifier(() => observed),
  });
  try {
    const res = await manager.requestPreparation(baseInstruction());
    assert.equal(res.preparation.status, 'NOT_READY');
    assert.match(res.preparation.failure_reason, /symbol/);
  } finally { cleanup(); }
});

test('Readiness: REAL observed account can never be READY', () => {
  const normalized = {
    symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null,
    parameters: { target_digit: 8 }, selected_tick: null, duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
    account_mode: 'DEMO', expires_at: null, configuration_fingerprint: 'x', generation: 1,
  };
  const observed = { ...normalized, account_mode: 'REAL' };
  const r = evaluateReadiness(normalized, observed, { now: NOW });
  assert.equal(r.ready, false);
  assert.ok(r.failure_reason.includes('account_mode'));
});

// ---------- API handler (standalone) ----------
test('API: preparation router exposes preparation endpoints only', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const router = createPreparationRouter(manager);
    const submit = await router({ method: 'POST', path: '/api/preparation/requests', body: baseInstruction() });
    assert.equal(submit.status, 200);
    assert.equal(submit.body.ok, true);
    const id = submit.body.preparation.preparation_id;
    const get = await router({ method: 'GET', path: `/api/preparation/requests/${id}` });
    assert.equal(get.status, 200);
    assert.equal(get.body.preparation.preparation_id, id);
    const hist = await router({ method: 'GET', path: '/api/preparation/history' });
    assert.equal(hist.status, 200);
    const sched = await router({ method: 'GET', path: '/api/preparation/scheduler' });
    assert.equal(sched.status, 200);
    // No execution or purchase route exists.
    const execute = await router({ method: 'POST', path: '/api/preparation/execute', body: {} });
    assert.equal(execute.status, 404);
    const purchase = await router({ method: 'POST', path: '/api/preparation/purchase', body: {} });
    assert.equal(purchase.status, 404);
  } finally { cleanup(); }
});

test('API: invalid JSON body returns 400', async () => {
  const { manager, cleanup } = makeManager();
  try {
    const router = createPreparationRouter(manager);
    const res = await router({ method: 'POST', path: '/api/preparation/requests', body: '{not json' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'invalid_json');
  } finally { cleanup(); }
});