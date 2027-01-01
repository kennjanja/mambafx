// Phase 4.8.5.3 (R-PREP-3) - central ALLOWED_TRANSITIONS enforcement.
// Uses isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PREPARATION_STATES,
  ALLOWED_TRANSITIONS,
  TERMINAL_STATES,
  isValidTransition,
  PreparationRecordError,
} from '../../src/preparation/models/preparationRecord.mjs';
import {
  openPreparationDatabase,
  PreparationRepository,
  PreparationConcurrencyError,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { initializePreparationSubsystem } from '../../src/preparation/lifecycle/preparationLifecycle.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-TRANS', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
    contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 },
    duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
    account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z', ...over,
  };
}

function rmTolerant(dir) {
  for (let i = 0; i < 5; i += 1) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* WAL release */ }
  }
}

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4853-trans-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function makeRepo(dbPath) {
  const db = openPreparationDatabase(dbPath);
  return { db, repo: new PreparationRepository(db) };
}

let seedSeq = 0;
// Phase 4.8.5.9 (LOW-1): the administrative path (repo.updateStatus) is now
// limited to READY -> STALE. The generic ALLOWED_TRANSITIONS table is exercised
// through the OWNER-fenced path (updateStatusFenced) against a seeded token.
const SEED_TOKEN = 4242;
function seed(repo, status, over = {}) {
  seedSeq += 1;
  const uniq = over.preparation_id || `p-${status}-${seedSeq}`;
  return repo.insertRecord({
    preparation_id: uniq,
    instruction_id: over.instruction_id || `INSTR-SEED-${seedSeq}`,
    strategy_id: 'S',
    generation: over.generation || 1,
    normalized_instruction: { symbol: '1HZ10V' },
    configuration_fingerprint: over.configuration_fingerprint || 'fp',
    status,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    expires_at: over.expires_at || null,
    fencing_token: SEED_TOKEN,
  });
}

/** Owner-fenced transition (only allowed transition-table path after LOW-1). */
async function fencedUpdate(repo, id, to, opts = {}) {
  const r = await repo.updateStatusFenced(id, to, { fencing_token: SEED_TOKEN, ...opts });
  if (!r.ok) {
    if (r.reason === 'invalid_transition') {
      throw new PreparationRecordError('invalid_transition', { preparation_id: id, to });
    }
    throw new Error(`fenced update refused: ${r.reason}`);
  }
  return r.record;
}

// ---------- Every permitted transition ----------

test('R-PREP-3: every permitted transition in ALLOWED_TRANSITIONS is accepted and persisted (owner-fenced path)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const permitted = [];
    for (const [from, tos] of Object.entries(ALLOWED_TRANSITIONS)) {
      for (const to of tos) permitted.push([from, to]);
    }
    assert.ok(permitted.length >= 15, 'transition table is non-trivial');
    for (const [from, to] of permitted) {
      assert.equal(isValidTransition(from, to), true, `${from} -> ${to} must be allowed`);
      const rec = seed(repo, from, { preparation_id: `t-${from}-${to}` });
      const updated = await fencedUpdate(repo, rec.preparation_id, to, { now: NOW_ISO });
      assert.equal(updated.status, to, `${from} -> ${to} persisted`);
      assert.equal(repo.getById(rec.preparation_id).status, to, `${from} -> ${to} read back`);
    }
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: transition table is closed (every state has an explicit entry; no execution state)', () => {
  for (const state of Object.values(PREPARATION_STATES)) {
    assert.ok(Object.prototype.hasOwnProperty.call(ALLOWED_TRANSITIONS, state), `table has ${state}`);
    for (const target of ALLOWED_TRANSITIONS[state]) {
      assert.ok(PREPARATION_STATES[target], `target ${target} is a known preparation state`);
    }
  }
  assert.equal(ALLOWED_TRANSITIONS.RECEIVED.includes('READY'), false);
  assert.equal(ALLOWED_TRANSITIONS.FAILED.length, 0);
  assert.equal(ALLOWED_TRANSITIONS.CANCELLED.length, 0);
  assert.equal(ALLOWED_TRANSITIONS.EXPIRED.length, 0);
  assert.equal(ALLOWED_TRANSITIONS.NOT_READY.length, 0);
});

// ---------- Every forbidden transition ----------

test('R-PREP-3: every forbidden transition is rejected with typed PreparationRecordError(invalid_transition) and leaves state unchanged', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const states = Object.values(PREPARATION_STATES);
    let forbiddenCount = 0;
    for (const from of states) {
      for (const to of states) {
        if (from === to) continue; // identical is idempotent no-op (tested separately)
        if (isValidTransition(from, to)) continue;
        forbiddenCount += 1;
        const rec = seed(repo, from, { preparation_id: `f-${from}-${to}` });
        // Owner-fenced path: a forbidden transition is invalid_transition.
        await assert.rejects(
          () => fencedUpdate(repo, rec.preparation_id, to, { now: NOW_ISO }),
          (err) => err instanceof PreparationRecordError && err.reason === 'invalid_transition',
          `${from} -> ${to} must be rejected`,
        );
        // Administrative path: forbidden transitions are also refused (either
        // administrative_transition_forbidden or invalid_transition).
        assert.throws(
          () => repo.updateStatus(rec.preparation_id, to, { now: NOW_ISO }),
          (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
          `${from} -> ${to} must be rejected administratively too`,
        );
        assert.equal(repo.getById(rec.preparation_id).status, from, `${from} -> ${to} left state unchanged`);
      }
    }
    assert.ok(forbiddenCount > 60, `checked a broad set of forbidden transitions (${forbiddenCount})`);
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: representative forbidden transitions rejected (FAILED/CANCELLED/EXPIRED/NOT_READY -> READY)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    for (const from of TERMINAL_STATES) {
      const rec = seed(repo, from);
      await assert.rejects(
        () => fencedUpdate(repo, rec.preparation_id, PREPARATION_STATES.READY),
        (err) => err instanceof PreparationRecordError && err.reason === 'invalid_transition',
      );
      assert.throws(
        () => repo.updateStatus(rec.preparation_id, PREPARATION_STATES.READY),
        (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
      );
      assert.equal(repo.getById(rec.preparation_id).status, from, 'terminal state not overwritten');
    }
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: terminal states cannot be silently overwritten by any target', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    for (const terminal of TERMINAL_STATES) {
      for (const to of Object.values(PREPARATION_STATES)) {
        if (to === terminal) continue;
        const rec = seed(repo, terminal);
        assert.throws(
          () => repo.updateStatus(rec.preparation_id, to),
          (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
          `${terminal} -> ${to} must be rejected`,
        );
        assert.equal(repo.getById(rec.preparation_id).status, terminal);
      }
    }
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: repeated identical update is an idempotent no-op (does not rewrite terminal state or evidence)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    const rec = seed(repo, PREPARATION_STATES.FAILED);
    const before = repo.getById(rec.preparation_id);
    const again = repo.updateStatus(rec.preparation_id, PREPARATION_STATES.FAILED, {
      now: '2030-01-01T00:00:00.000Z',
      failure_reason: 'should_not_overwrite',
    });
    assert.equal(again.status, PREPARATION_STATES.FAILED);
    const after = repo.getById(rec.preparation_id);
    assert.equal(after.updated_at, before.updated_at, 'identical transition is a no-op');
    assert.equal(after.failure_reason, before.failure_reason, 'evidence not rewritten');
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: unknown target status is rejected (status_invalid)', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    const rec = seed(repo, PREPARATION_STATES.QUEUED);
    assert.throws(
      () => repo.updateStatus(rec.preparation_id, 'EXECUTING'),
      (err) => err instanceof PreparationRecordError && err.reason === 'status_invalid',
    );
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.QUEUED);
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: updateStatus on a missing record throws preparation_not_found', () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    assert.throws(() => repo.updateStatus('missing', PREPARATION_STATES.QUEUED), /preparation_not_found/);
    db.close();
  } finally { cleanup(); }
});

// ---------- Concurrent conflicting transitions ----------

test('R-PREP-3: sequential conflicting transition from READY is rejected once state has moved', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { repo, db } = makeRepo(dbPath);
    const rec = seed(repo, PREPARATION_STATES.READY);
    // First transition READY -> STALE succeeds (administrative path permitted for READY -> STALE).
    const first = repo.updateStatus(rec.preparation_id, PREPARATION_STATES.STALE);
    assert.equal(first.status, PREPARATION_STATES.STALE);
    // A competing transition that is only valid from READY (READY -> NOT_READY)
    // must now be rejected because STALE has no edge to NOT_READY.
    assert.throws(
      () => repo.updateStatus(rec.preparation_id, PREPARATION_STATES.NOT_READY),
      (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
    );
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.STALE);
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: two repositories on one DB racing the same transition leave one committed, valid state', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = makeRepo(dbPath);
    const b = makeRepo(dbPath);
    const rec = seed(a.repo, PREPARATION_STATES.READY);
    // Both race READY -> STALE. Both may report success (idempotent identical
    // target); state must end STALE, never something invalid.
    const attempt = (repo) => {
      try { return { ok: true, status: repo.updateStatus(rec.preparation_id, PREPARATION_STATES.STALE).status }; }
      catch (err) { return { ok: false, reason: err.reason }; }
    };
    const results = await Promise.all([
      Promise.resolve().then(() => attempt(a.repo)),
      Promise.resolve().then(() => attempt(b.repo)),
    ]);
    assert.ok(results.some((r) => r.ok), 'at least one transition committed');
    for (const r of results) {
      if (!r.ok) assert.ok(['invalid_transition', 'preparation_concurrent_status_change'].includes(r.reason), `unexpected reason ${r.reason}`);
    }
    const final = a.repo.getById(rec.preparation_id).status;
    assert.equal(final, PREPARATION_STATES.STALE);
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

// ---------- Lifecycle-specific transitions through the manager ----------

test('R-PREP-3: restart invalidation READY -> STALE is preserved', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const r = await sub.manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, 'READY');
    await sub.close('restart');
    const again = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.equal(again.restartInvalidated, 1);
    assert.equal(again.manager.getPreparation(r.preparation.preparation_id).status, 'STALE');
    await again.close('restart');
  } finally { cleanup(); }
});

test('R-PREP-3: expiry transitions QUEUED -> EXPIRED and an expired job never becomes READY', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    // A record that is already expired at request time is rejected by validation
    // (instruction_expired). Test the scheduler/executor path directly with a
    // record that expires before the job executes.
    const rec = seed(repo, PREPARATION_STATES.QUEUED, {
      expires_at: new Date(NOW - 1000).toISOString(),
    });
    const out = await manager._executePreparationJob({
      preparation_id: rec.preparation_id,
      generation: rec.generation,
      normalized_instruction: rec.normalized_instruction,
      fencing_token: SEED_TOKEN,
    });
    assert.equal(out.expired, true);
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.EXPIRED);
    assert.notEqual(repo.getById(rec.preparation_id).status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: cancellation of a READY record is allowed and persisted', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, 'READY');
    const c = manager.cancelPreparation(r.preparation.preparation_id);
    assert.equal(c.ok, true);
    assert.equal(c.status, PREPARATION_STATES.CANCELLED);
    assert.equal(repo.getById(r.preparation.preparation_id).status, PREPARATION_STATES.CANCELLED);
    // Cannot cancel again into a different state; already-cancelled is idempotent.
    const again = manager.cancelPreparation(r.preparation.preparation_id);
    assert.equal(again.ok, true);
    assert.equal(again.status, PREPARATION_STATES.CANCELLED);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-3: FAILED preparation is terminal (cannot become READY via updateStatus)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo } = makeRepo(dbPath);
    // A valid path to FAILED is the owner-fenced QUEUED -> FAILED path.
    const rec = seed(repo, PREPARATION_STATES.QUEUED);
    const failed = await fencedUpdate(repo, rec.preparation_id, PREPARATION_STATES.FAILED, {
      failure_reason: 'simulated_failure',
    });
    assert.equal(failed.status, PREPARATION_STATES.FAILED);
    assert.throws(
      () => repo.updateStatus(rec.preparation_id, PREPARATION_STATES.READY),
      (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
    );
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.FAILED);
    // READY -> FAILED is itself not an allowed edge from READY (no silent downgrade).
    const readyRec = seed(repo, PREPARATION_STATES.READY);
    assert.throws(
      () => repo.updateStatus(readyRec.preparation_id, PREPARATION_STATES.FAILED),
      (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
    );
    assert.equal(repo.getById(readyRec.preparation_id).status, PREPARATION_STATES.READY);
    db.close();
  } finally { cleanup(); }
});