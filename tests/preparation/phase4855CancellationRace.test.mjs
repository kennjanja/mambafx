// Phase 4.8.5.5 (F-2) - cancellation during active verification.
// Isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  openPreparationDatabase,
  PreparationRepository,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-CANCEL', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4855-cancel-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function openManager(dbPath, opts = {}) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({ repository: repo, now: opts.now || (() => NOW), ...opts });
  return { db, repo, manager };
}

function row(db, id) {
  return db.prepare('SELECT * FROM preparations WHERE preparation_id = ?').get(id);
}

function allRows(db) {
  return db.prepare('SELECT * FROM preparations ORDER BY generation ASC').all();
}

/** Verifier that blocks until released; optionally cooperative with AbortSignal. */
function blockingVerifier({ cooperative = false, ready = true } = {}) {
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  let started;
  const startedP = new Promise((r) => { started = r; });
  const seenSignals = [];
  return {
    get calls() { return calls; },
    get seenSignals() { return seenSignals; },
    waitStarted: () => startedP,
    release: () => release(),
    async verify(normalized, ctx) {
      calls += 1;
      seenSignals.push(ctx && ctx.abortSignal);
      started();
      if (cooperative && ctx && ctx.abortSignal) {
        await new Promise((resolve) => {
          if (ctx.abortSignal.aborted) return resolve();
          ctx.abortSignal.addEventListener('abort', () => resolve(), { once: true });
          gate.then(() => resolve());
        });
        if (ctx.abortSignal.aborted) {
          return { ready, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' }, aborted: true };
        }
      } else {
        await gate;
      }
      return { ready, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
    },
  };
}

// ---------- C. Cancellation ----------

test('F-2: cancel BEFORE verification starts (queued) -> CANCELLED, verifier never called, caller gets controlled result', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const verifier = blockingVerifier();
    const { db, manager } = openManager(dbPath, { readinessVerifier: verifier });
    // Hold the scheduler's single slot with a first job so the second stays QUEUED.
    const first = manager.requestPreparation(baseInstruction({ instruction_id: 'BLOCKER' }));
    await verifier.waitStarted();
    // Submit the target: it will be enqueued behind the running job.
    const target = manager.requestPreparation(baseInstruction({ instruction_id: 'TARGET' }));
    // Give it a tick to be persisted + queued.
    await new Promise((r) => setTimeout(r, 20));
    const queued = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'TARGET'").get();
    assert.equal(queued.status, PREPARATION_STATES.QUEUED, 'target is QUEUED waiting behind the blocker');
    const cancel = manager.cancelPreparation(queued.preparation_id);
    assert.equal(cancel.ok, true);
    assert.equal(cancel.status, PREPARATION_STATES.CANCELLED);
    // Release the blocker.
    verifier.release();
    const [firstRes, targetRes] = await Promise.all([first, target]);
    assert.equal(firstRes.preparation.status, PREPARATION_STATES.READY);
    // The target's verifier was never invoked (only the blocker ran once).
    assert.equal(verifier.calls, 1, 'verifier called once (for the blocker only)');
    assert.equal(row(db, queued.preparation_id).status, PREPARATION_STATES.CANCELLED, 'final persisted state CANCELLED');
    assert.equal(targetRes.ok, true, 'controlled result (not a rejection)');
    assert.equal(targetRes.disposition, 'cancelled');
    assert.equal(targetRes.preparation.status, PREPARATION_STATES.CANCELLED);
    assert.notEqual(targetRes.preparation.status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-2: cancel WHILE verifier is blocked -> CANCELLED persisted, late verifier result discarded, no READY, no unhandled rejection', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const verifier = blockingVerifier({ cooperative: false });
    const { db, manager } = openManager(dbPath, { readinessVerifier: verifier });
    let unhandled = 0;
    const onUnhandled = () => { unhandled += 1; };
    process.on('unhandledRejection', onUnhandled);
    try {
      const pending = manager.requestPreparation(baseInstruction());
      await verifier.waitStarted();
      const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-CANCEL'").get();
      assert.equal(rec.status, PREPARATION_STATES.PREPARING, 'verifier is running (PREPARING)');
      // Cancel while the verifier is blocked.
      const cancel = manager.cancelPreparation(rec.preparation_id);
      assert.equal(cancel.ok, true);
      assert.equal(cancel.status, PREPARATION_STATES.CANCELLED);
      // Persisted immediately as CANCELLED.
      assert.equal(row(db, rec.preparation_id).status, PREPARATION_STATES.CANCELLED);
      // Release the verifier so it returns ready:true; the result MUST be discarded.
      verifier.release();
      const res = await pending;
      assert.equal(res.ok, true, 'caller received a controlled result');
      assert.equal(res.disposition, 'cancelled');
      assert.equal(res.preparation.status, PREPARATION_STATES.CANCELLED);
      // Persisted final state remains CANCELLED (never READY, never FAILED).
      const final = row(db, rec.preparation_id);
      assert.equal(final.status, PREPARATION_STATES.CANCELLED);
      assert.equal(final.readiness_evidence_json, null, 'no readiness evidence written after cancellation');
      assert.equal(allRows(db).length, 1);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(unhandled, 0, 'no unhandled rejection');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-2: cancel immediately BEFORE verifier completes (cooperative abort) -> CANCELLED, no READY', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const verifier = blockingVerifier({ cooperative: true });
    const { db, manager } = openManager(dbPath, { readinessVerifier: verifier });
    const pending = manager.requestPreparation(baseInstruction());
    await verifier.waitStarted();
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-CANCEL'").get();
    assert.equal(rec.status, PREPARATION_STATES.PREPARING);
    // Cancel and release in the same turn: cancellation lands first, the
    // verifier then completes (ready:true) - its result must be discarded.
    const cancel = manager.cancelPreparation(rec.preparation_id);
    verifier.release();
    const res = await pending;
    assert.equal(cancel.ok, true);
    assert.equal(res.disposition, 'cancelled');
    assert.equal(res.preparation.status, PREPARATION_STATES.CANCELLED);
    assert.equal(row(db, rec.preparation_id).status, PREPARATION_STATES.CANCELLED);
    assert.notEqual(row(db, rec.preparation_id).status, PREPARATION_STATES.READY);
    assert.ok(verifier.seenSignals[0] instanceof AbortSignal, 'verifier received an AbortSignal');
    assert.equal(verifier.seenSignals[0].aborted, true, 'signal aborted on cancellation');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-2: duplicate cancellation is safe and idempotent', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager } = openManager(dbPath);
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    const c1 = manager.cancelPreparation(r.preparation.preparation_id);
    const c2 = manager.cancelPreparation(r.preparation.preparation_id);
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    assert.equal(c1.status, PREPARATION_STATES.CANCELLED);
    assert.equal(c2.status, PREPARATION_STATES.CANCELLED);
    assert.equal(row(db, r.preparation.preparation_id).status, PREPARATION_STATES.CANCELLED);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-2: a terminal CANCELLED record is never rewritten to FAILED by a late failure handler', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    // Verifier THROWS after the record was cancelled while running.
    let calls = 0;
    let release;
    const gate = new Promise((r) => { release = r; });
    let started;
    const startedP = new Promise((r) => { started = r; });
    const throwingVerifier = {
      async verify() {
        calls += 1;
        started();
        await gate;
        throw new Error('verifier_exploded_after_cancel');
      },
    };
    const { db, repo, manager } = openManager(dbPath, { readinessVerifier: throwingVerifier });
    const pending = manager.requestPreparation(baseInstruction());
    await startedP;
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-CANCEL'").get();
    const cancel = manager.cancelPreparation(rec.preparation_id);
    assert.equal(cancel.ok, true);
    release();
    const res = await pending;
    assert.equal(res.ok, true);
    assert.equal(res.disposition, 'cancelled');
    // Final persisted state MUST be CANCELLED, not FAILED.
    const final = repo.getById(rec.preparation_id);
    assert.equal(final.status, PREPARATION_STATES.CANCELLED);
    assert.notEqual(final.status, PREPARATION_STATES.FAILED);
    // Attempting to move CANCELLED -> FAILED directly is rejected (terminal).
    assert.throws(
      () => repo.updateStatus(rec.preparation_id, PREPARATION_STATES.FAILED),
      (err) => ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
    );
    assert.equal(calls, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-2: cancellation persisted by another manager/process is respected by the running owner', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const verifier = blockingVerifier();
    const a = openManager(dbPath, { readinessVerifier: verifier });
    const b = openManager(dbPath);
    const pending = a.manager.requestPreparation(baseInstruction());
    await verifier.waitStarted();
    const rec = a.db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-CANCEL'").get();
    assert.equal(rec.status, PREPARATION_STATES.PREPARING);
    // Manager B (a different manager on the same DB) cancels the record.
    const cancel = await b.manager.cancelPreparation(rec.preparation_id);
    assert.equal(cancel.ok, true);
    verifier.release();
    const res = await pending;
    assert.equal(res.disposition, 'cancelled');
    assert.equal(a.repo.getById(rec.preparation_id).status, PREPARATION_STATES.CANCELLED);
    await a.manager.close();
    await b.manager.close();
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});
