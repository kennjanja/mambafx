// Phase 4.8.5.7 - F-A queued expiry persistence, F-B expiry precedence over
// verifier failure, F-C complete fencing contract for mutations.
// Isolated temporary SQLite databases only. No Deriv, no Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  openPreparationDatabase,
  PreparationRepository,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { PreparationScheduler } from '../../src/preparation/scheduler/preparationScheduler.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';
import { validateInstruction } from '../../src/preparation/models/instructionSchema.mjs';
import { scanForProhibitedAliases } from './_mutationScanner.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-4857', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4857-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function openManager(dbPath, opts = {}) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({ repository: repo, now: opts.now || (() => NOW), ...opts });
  return { db, repo, manager };
}

function clock(initial) {
  let value = initial;
  return { now: () => value, set: (v) => { value = v; } };
}

function seed(repo, id, status, over = {}) {
  const norm = validateInstruction(baseInstruction({ instruction_id: over.instruction_id || 'INSTR-4857', ...(over.instr || {}) }), { now: NOW });
  return repo.insertRecord({
    preparation_id: id, instruction_id: norm.instruction_id, strategy_id: norm.strategy_id,
    generation: over.generation || 1, normalized_instruction: norm,
    configuration_fingerprint: over.fingerprint || norm.configuration_fingerprint,
    status, created_at: NOW_ISO, updated_at: NOW_ISO,
    expires_at: over.expires_at || norm.expires_at || null,
    lease_owner_id: over.lease_owner_id ?? 'OWNER-A',
    lease_acquired_at: NOW_ISO,
    lease_expires_at: over.lease_expires_at ?? new Date(NOW + 60000).toISOString(),
    fencing_token: over.fencing_token ?? 1,
  });
}

function countByStatus(db, status) {
  return db.prepare('SELECT COUNT(*) AS c FROM preparations WHERE status = ?').get(status).c;
}

// ---------- F-A: queued expiry persists EXPIRED ----------

test('F-A: a queued job that expires while another job blocks the scheduler persists EXPIRED', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let releaseBlocker; const blockerGate = new Promise((r) => { releaseBlocker = r; });
    let blockerStarted; const blockerStartedP = new Promise((r) => { blockerStarted = r; });
    const calls = { BLOCKER: 0, SECOND: 0 };
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: {
        async verify(n) {
          calls[n.instruction_id] = (calls[n.instruction_id] || 0) + 1;
          if (n.instruction_id === 'BLOCKER') { blockerStarted(); await blockerGate; }
          return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
        },
      },
    });
    const pBlocker = manager.requestPreparation(baseInstruction({ instruction_id: 'BLOCKER' }));
    await blockerStartedP;
    const pSecond = manager.requestPreparation(baseInstruction({
      instruction_id: 'SECOND', expires_at: new Date(NOW + 5000).toISOString(),
    }));
    await new Promise((r) => setTimeout(r, 25));
    const queued = db.prepare("SELECT * FROM preparations WHERE instruction_id='SECOND'").get();
    assert.equal(queued.status, PREPARATION_STATES.QUEUED, 'SECOND is queued behind the blocker');
    assert.ok(queued.fencing_token !== null, 'queued record carries a fencing token');
    // Advance the clock past SECOND's expiry while it sits queued, then release.
    c.set(NOW + 10000);
    releaseBlocker();
    const [rBlocker, rSecond] = await Promise.all([pBlocker, pSecond]);
    assert.equal(rBlocker.preparation.status, PREPARATION_STATES.READY);
    // PERSISTED status is EXPIRED (the F-A defect was QUEUED left behind).
    const final = repo.getById(queued.preparation_id);
    assert.equal(final.status, PREPARATION_STATES.EXPIRED, 'queued expiry persisted as EXPIRED');
    assert.equal(final.lease_owner_id, null, 'lease cleared on expiry');
    // Verifier invocation count for the expired queued job is exactly zero.
    assert.equal(calls.SECOND || 0, 0, 'no verifier invocation for the expired queued job');
    assert.equal(calls.BLOCKER, 1, 'blocker verified exactly once');
    // Controlled expired disposition.
    assert.equal(rSecond.ok, true, 'controlled result');
    assert.equal(rSecond.disposition, 'expired');
    assert.equal(rSecond.preparation.status, PREPARATION_STATES.EXPIRED);
    // No active record left behind.
    assert.equal(db.prepare("SELECT COUNT(*) c FROM preparations WHERE status IN ('RECEIVED','VALIDATING','QUEUED','PREPARING')").get().c, 0);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-A: after queued expiry a subsequent valid request creates a new generation and the expired one remains in history', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let releaseBlocker; const blockerGate = new Promise((r) => { releaseBlocker = r; });
    let blockerStarted; const blockerStartedP = new Promise((r) => { blockerStarted = r; });
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: {
        async verify(n) {
          if (n.instruction_id === 'BLOCKER') { blockerStarted(); await blockerGate; }
          return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
        },
      },
    });
    const pBlocker = manager.requestPreparation(baseInstruction({ instruction_id: 'BLOCKER' }));
    await blockerStartedP;
    const pSecond = manager.requestPreparation(baseInstruction({
      instruction_id: 'SECOND', expires_at: new Date(NOW + 5000).toISOString(),
    }));
    await new Promise((r) => setTimeout(r, 25));
    c.set(NOW + 10000);
    releaseBlocker();
    const [, rSecond] = await Promise.all([pBlocker, pSecond]);
    assert.equal(rSecond.disposition, 'expired');
    const expiredId = rSecond.preparation.preparation_id;
    // Re-submit the same instruction (with a fresh valid expiry -> same fingerprint
    // because expires_at is not material; use the original instruction with a
    // future expiry relative to the advanced clock).
    const again = await manager.requestPreparation(baseInstruction({
      instruction_id: 'SECOND', expires_at: new Date(NOW + 60000).toISOString(),
    }));
    assert.equal(again.ok, true);
    assert.equal(again.disposition, 'completed');
    assert.equal(again.preparation.generation, 2, 'new generation after EXPIRED');
    assert.notEqual(again.preparation.preparation_id, expiredId);
    const rows = db.prepare("SELECT preparation_id, generation, status FROM preparations WHERE instruction_id='SECOND' ORDER BY generation").all();
    assert.equal(rows.length, 2, 'expired generation preserved in history');
    assert.equal(rows[0].preparation_id, expiredId);
    assert.equal(rows[0].status, PREPARATION_STATES.EXPIRED);
    assert.equal(rows[1].status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-A: a stale queued job cannot expire a newer owner\'s record (fencing token honoured)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const norm = validateInstruction(baseInstruction({ expires_at: new Date(NOW + 5000).toISOString() }), { now: NOW });
    repo.insertRecord({
      preparation_id: 'STALE', instruction_id: norm.instruction_id, strategy_id: 'S', generation: 1,
      normalized_instruction: norm, configuration_fingerprint: norm.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: NOW_ISO, updated_at: NOW_ISO,
      expires_at: norm.expires_at, lease_owner_id: 'OLD', lease_acquired_at: NOW_ISO,
      lease_expires_at: new Date(NOW - 1).toISOString(), fencing_token: 1,
    });
    // NEW owner claims the orphan (token 2).
    const claim = await repo.claimOrphanedActive('STALE', {
      expected_fencing_token: 1, expected_status: PREPARATION_STATES.QUEUED,
      owner: { owner_id: 'NEW' }, now_ms: NOW, lease_ttl_ms: 30000,
    });
    assert.equal(claim.claimed, true);
    // OLD owner's queued job (token 1) runs the expiry callback after expiry.
    const oldManager = new PreparationManager({ repository: repo, now: () => NOW + 10000, ownerId: 'OLD' });
    const out = await oldManager._expireQueuedJob({
      preparation_id: 'STALE', generation: 1, normalized_instruction: norm,
      expires_at: norm.expires_at, fencing_token: 1,
    });
    assert.equal(out.expired, false);
    assert.equal(out.ownership_lost, true);
    const cur = repo.getById('STALE');
    assert.equal(cur.lease_owner_id, 'NEW', 'newer owner lease untouched');
    assert.equal(cur.fencing_token, claim.fencing_token, 'newer owner fencing token untouched');
    assert.equal(cur.status, PREPARATION_STATES.QUEUED, 'stale job did not change status');
    await oldManager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-A: repeated queued-expiry handling is idempotent', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const norm = validateInstruction(baseInstruction({ expires_at: new Date(NOW + 5000).toISOString() }), { now: NOW });
    repo.insertRecord({
      preparation_id: 'IDEM', instruction_id: norm.instruction_id, strategy_id: 'S', generation: 1,
      normalized_instruction: norm, configuration_fingerprint: norm.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: NOW_ISO, updated_at: NOW_ISO,
      expires_at: norm.expires_at, lease_owner_id: 'OWNER', lease_acquired_at: NOW_ISO,
      lease_expires_at: new Date(NOW + 60000).toISOString(), fencing_token: 1,
    });
    const manager = new PreparationManager({ repository: repo, now: () => NOW + 10000 });
    const first = await manager._expireQueuedJob({ preparation_id: 'IDEM', generation: 1, normalized_instruction: norm, expires_at: norm.expires_at, fencing_token: 1 });
    const second = await manager._expireQueuedJob({ preparation_id: 'IDEM', generation: 1, normalized_instruction: norm, expires_at: norm.expires_at, fencing_token: 1 });
    assert.equal(first.expired, true);
    assert.equal(second.expired, true);
    assert.equal(second.idempotent, true);
    assert.equal(repo.getById('IDEM').status, PREPARATION_STATES.EXPIRED);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-A: scheduler continues processing later valid jobs after an expiry callback', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let releaseBlocker; const blockerGate = new Promise((r) => { releaseBlocker = r; });
    let blockerStarted; const blockerStartedP = new Promise((r) => { blockerStarted = r; });
    const calls = {};
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: {
        async verify(n) {
          calls[n.instruction_id] = (calls[n.instruction_id] || 0) + 1;
          if (n.instruction_id === 'BLOCK') { blockerStarted(); await blockerGate; }
          return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
        },
      },
    });
    const pBlock = manager.requestPreparation(baseInstruction({ instruction_id: 'BLOCK' }));
    await blockerStartedP;
    const pExp = manager.requestPreparation(baseInstruction({ instruction_id: 'EXP', expires_at: new Date(NOW + 5000).toISOString() }));
    await new Promise((r) => setTimeout(r, 20));
    const pThird = manager.requestPreparation(baseInstruction({ instruction_id: 'THIRD' }));
    await new Promise((r) => setTimeout(r, 20));
    c.set(NOW + 10000);
    releaseBlocker();
    const [rBlock, rExp, rThird] = await Promise.all([pBlock, pExp, pThird]);
    assert.equal(rBlock.preparation.status, PREPARATION_STATES.READY);
    assert.equal(rExp.disposition, 'expired');
    assert.equal(rThird.disposition, 'completed');
    assert.equal(rThird.preparation.status, PREPARATION_STATES.READY);
    assert.equal(calls.THIRD, 1, 'later valid job was verified exactly once');
    assert.equal(calls.EXP || 0, 0, 'expired job never verified');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-A: concurrent cancellation and queued expiry preserve CANCELLED (terminal not rewritten)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let releaseBlocker; const blockerGate = new Promise((r) => { releaseBlocker = r; });
    let blockerStarted; const blockerStartedP = new Promise((r) => { blockerStarted = r; });
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: {
        async verify(n) {
          if (n.instruction_id === 'BLOCK') { blockerStarted(); await blockerGate; }
          return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
        },
      },
    });
    const pBlock = manager.requestPreparation(baseInstruction({ instruction_id: 'BLOCK' }));
    await blockerStartedP;
    const pExp = manager.requestPreparation(baseInstruction({ instruction_id: 'EXP', expires_at: new Date(NOW + 5000).toISOString() }));
    await new Promise((r) => setTimeout(r, 20));
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id='EXP'").get();
    c.set(NOW + 10000);
    const cancel = manager.cancelPreparation(rec.preparation_id); // CANCELLED persisted
    assert.equal(cancel.ok, true);
    assert.equal(cancel.status, PREPARATION_STATES.CANCELLED);
    releaseBlocker();
    const [rBlock, rExp] = await Promise.all([pBlock, pExp]);
    assert.equal(rBlock.preparation.status, PREPARATION_STATES.READY);
    assert.equal(rExp.disposition, 'cancelled');
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.CANCELLED, 'CANCELLED is terminal');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-A: an expiry-callback failure does not falsely report a successful database transition', async () => {
  // Scheduler-level: expireJob throws -> job FAILED (rejected), NOT resolved as expired.
  const scheduler = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => ({ ready: true }),
    expireJob: async () => { throw new Error('expire_callback_boom'); },
  });
  const handle = scheduler.enqueue({
    preparation_id: 'boom', generation: 1, normalized_instruction: {},
    expires_at: new Date(NOW - 1000).toISOString(), fencing_token: 1,
  });
  await assert.rejects(handle.promise, /expire_callback_boom/);
});

test('F-A: scheduler without an expireJob callback keeps the legacy in-memory expiry (no DB mutation) and still processes later jobs', async () => {
  let ran = 0;
  const scheduler = new PreparationScheduler({
    now: () => NOW,
    runJob: async () => { ran += 1; return { ready: true }; },
  });
  const hExp = scheduler.enqueue({ preparation_id: 'exp', generation: 1, normalized_instruction: {}, expires_at: new Date(NOW - 1000).toISOString() });
  const hGood = scheduler.enqueue({ preparation_id: 'good', generation: 1, normalized_instruction: {} });
  const out = await hExp.promise;
  assert.equal(out.expired, true);
  const outGood = await hGood.promise;
  assert.equal(outGood.ready, true);
  assert.equal(ran, 1);
});

// ---------- F-B: expiry takes precedence over verifier failure ----------

test('F-B: expired deadline + verifier rejects immediately -> persisted EXPIRED, not FAILED', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let release; const gate = new Promise((r) => { release = r; });
    let started; const startedP = new Promise((r) => { started = r; });
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: { async verify() { started(); await gate; throw new Error('boom'); } },
    });
    const pending = manager.requestPreparation(baseInstruction({ expires_at: new Date(NOW + 5000).toISOString() }));
    await startedP;
    c.set(NOW + 10000); // past expiry
    release();          // verifier rejects before the expiry timer fires
    const res = await pending;
    const rec = repo.getById(res.preparation.preparation_id);
    assert.equal(rec.status, PREPARATION_STATES.EXPIRED, 'expiry precedence over verifier error');
    assert.notEqual(rec.status, PREPARATION_STATES.FAILED);
    assert.equal(res.disposition, 'expired');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-B: expired deadline + verifier resolves ready -> EXPIRED, no readiness evidence', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let release; const gate = new Promise((r) => { release = r; });
    let started; const startedP = new Promise((r) => { started = r; });
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: { async verify() { started(); await gate; return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } }; } },
    });
    const pending = manager.requestPreparation(baseInstruction({ expires_at: new Date(NOW + 5000).toISOString() }));
    await startedP;
    c.set(NOW + 10000);
    release();
    const res = await pending;
    const rec = repo.getById(res.preparation.preparation_id);
    assert.equal(rec.status, PREPARATION_STATES.EXPIRED);
    assert.equal(rec.readiness_evidence, null, 'late readiness evidence discarded');
    assert.equal(res.disposition, 'expired');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-B: expired deadline + verifier hangs -> cooperative expiry resolves the job as EXPIRED', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    let seenSignal = null;
    const manager = new PreparationManager({
      repository: repo, now: c.now, leaseRenewMs: 5, leaseTtlMs: 60000,
      readinessVerifier: { async verify(n, ctx) { seenSignal = ctx.abortSignal; await new Promise(() => { }); return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: {} }; } },
    });
    const pending = manager.requestPreparation(baseInstruction({ expires_at: new Date(NOW + 1000).toISOString() }));
    for (let i = 0; i < 50 && seenSignal === null; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.ok(seenSignal instanceof AbortSignal);
    c.set(NOW + 2000);
    const res = await Promise.race([pending, new Promise((_, rej) => setTimeout(() => rej(new Error('expiry did not stop the hanging verifier')), 3000))]);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(seenSignal.aborted, true);
    assert.equal(res.disposition, 'expired');
    assert.equal(repo.getById(res.preparation.preparation_id).status, PREPARATION_STATES.EXPIRED);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-B: verifier rejects immediately BEFORE expiry -> FAILED (still valid, owned)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: { async verify() { throw new Error('boom'); } },
    });
    const pending = manager.requestPreparation(baseInstruction({ expires_at: new Date(NOW + 5000).toISOString() }));
    const res = await pending;
    const rec = repo.getById(res.preparation.preparation_id);
    assert.equal(rec.status, PREPARATION_STATES.FAILED, 'not expired -> verifier failure is FAILED');
    assert.equal(res.disposition, 'failed');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-B: cancellation before verifier rejection remains CANCELLED (never FAILED)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    let release; const gate = new Promise((r) => { release = r; });
    let started; const startedP = new Promise((r) => { started = r; });
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: { async verify() { started(); await gate; throw new Error('boom'); } },
    });
    const pending = manager.requestPreparation(baseInstruction());
    await startedP;
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id='INSTR-4857'").get();
    const cancel = manager.cancelPreparation(rec.preparation_id);
    assert.equal(cancel.status, PREPARATION_STATES.CANCELLED);
    release();
    const res = await pending;
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.CANCELLED);
    assert.equal(res.disposition, 'cancelled');
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-B: ownership transferred before the verifier rejects -> stale owner cannot change the new owner\'s state', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const c = clock(NOW);
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    let release; const gate = new Promise((r) => { release = r; });
    let started; const startedP = new Promise((r) => { started = r; });
    const oldManager = new PreparationManager({
      repository: repo, now: c.now, ownerId: 'OLD', leaseTtlMs: 1000, leaseRenewMs: 1e9,
      readinessVerifier: { async verify() { started(); await gate; throw new Error('late_failure'); } },
    });
    const pendingOld = oldManager.requestPreparation(baseInstruction());
    await startedP;
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id='INSTR-4857'").get();
    // New owner claims the orphan (old lease expired at NOW+5000).
    const db2 = openPreparationDatabase(dbPath);
    const repo2 = new PreparationRepository(db2);
    const newManager = new PreparationManager({ repository: repo2, now: () => NOW + 5000, ownerId: 'NEW', leaseTtlMs: 30000 });
    const claim = await repo2.claimOrphanedActive(rec.preparation_id, {
      expected_fencing_token: rec.fencing_token, expected_status: PREPARATION_STATES.PREPARING,
      owner: { owner_id: 'NEW' }, now_ms: NOW + 5000, lease_ttl_ms: 30000,
    });
    assert.equal(claim.claimed, true);
    c.set(NOW + 5000);
    release(); // old owner's verifier throws
    const resOld = await pendingOld;
    const cur = repo.getById(rec.preparation_id);
    assert.equal(cur.fencing_token, claim.fencing_token, 'new owner token intact');
    assert.equal(cur.lease_owner_id, 'NEW', 'new owner lease intact');
    assert.equal(cur.status, PREPARATION_STATES.PREPARING, 'stale owner did not rewrite state');
    assert.equal(resOld.disposition, 'ownership_lost');
    await oldManager.close();
    await newManager.close();
    db.close();
    db2.close();
  } finally { cleanup(); }
});

// ---------- F-C: complete fencing contract ----------

test('F-C: wrong fencing token cannot publish READY / NOT_READY / FAILED / EXPIRED / STALE', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const norm = validateInstruction(baseInstruction(), { now: NOW });
    repo.insertRecord({
      preparation_id: 'T', instruction_id: norm.instruction_id, strategy_id: 'S', generation: 1,
      normalized_instruction: norm, configuration_fingerprint: norm.configuration_fingerprint,
      status: PREPARATION_STATES.PREPARING, created_at: NOW_ISO, updated_at: NOW_ISO,
      lease_owner_id: 'OWNER-A', lease_acquired_at: NOW_ISO,
      lease_expires_at: new Date(NOW + 60000).toISOString(), fencing_token: 5,
    });
    for (const target of [PREPARATION_STATES.READY, PREPARATION_STATES.NOT_READY, PREPARATION_STATES.FAILED]) {
      const r = await repo.updateStatusFenced('T', target, { fencing_token: 4, now: NOW_ISO });
      assert.equal(r.ok, false, `wrong token cannot publish ${target}`);
      assert.equal(r.reason, 'ownership_lost');
    }
    const exp = await repo.expireIfOwned('T', { fencing_token: 4, now: NOW_ISO });
    assert.equal(exp.ok, false);
    assert.equal(exp.reason, 'ownership_lost');
    const st = await repo.updateStatusFenced('T', PREPARATION_STATES.STALE, { fencing_token: 4, now: NOW_ISO });
    assert.equal(st.ok, false);
    // Record unchanged.
    const cur = repo.getById('T');
    assert.equal(cur.status, PREPARATION_STATES.PREPARING);
    assert.equal(cur.fencing_token, 5);
    assert.equal(cur.lease_owner_id, 'OWNER-A');
    // Correct token CAN publish READY.
    const ok = await repo.updateStatusFenced('T', PREPARATION_STATES.READY, { fencing_token: 5, now: NOW_ISO, readiness_evidence: { banner: 'OK' } });
    assert.equal(ok.ok, true);
    assert.equal(repo.getById('T').status, PREPARATION_STATES.READY);
    db.close();
  } finally { cleanup(); }
});

test('F-C: wrong token cannot renew or release a lease', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seed(repo, 'L', PREPARATION_STATES.PREPARING);
    const renew = await repo.renewLease('L', { fencing_token: 999, now_ms: NOW });
    const release = await repo.releaseLease('L', { fencing_token: 999, now_ms: NOW });
    assert.equal(renew.ok, false);
    assert.equal(release.ok, false);
    assert.equal(repo.getById('L').lease_expires_at, new Date(NOW + 60000).toISOString(), 'lease unchanged');
    const okRenew = await repo.renewLease('L', { fencing_token: 1, now_ms: NOW + 1000 });
    assert.equal(okRenew.ok, true);
    db.close();
  } finally { cleanup(); }
});

test('F-C: administrative cancellation is explicitly distinguished from owner writes and preserves terminal rules', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seed(repo, 'ADM', PREPARATION_STATES.PREPARING);
    // The administrative cancel does not require a fencing token...
    assert.equal(typeof repo.adminCancelNonTerminal, 'function');
    const cancel = repo.adminCancelNonTerminal('ADM', { now: NOW_ISO });
    assert.equal(cancel.ok, true);
    assert.equal(cancel.status, PREPARATION_STATES.CANCELLED);
    // ...but cannot overwrite an existing terminal state.
    seed(repo, 'TERM', PREPARATION_STATES.FAILED, { instruction_id: 'INSTR-TERM', fingerprint: 'fp-term' });
    const cannot = repo.adminCancelNonTerminal('TERM', { now: NOW_ISO });
    assert.equal(cannot.ok, false);
    assert.equal(cannot.reason, 'cannot_cancel_failed');
    assert.equal(repo.getById('TERM').status, PREPARATION_STATES.FAILED);
    // Repeated admin cancel is idempotent.
    const again = repo.adminCancelNonTerminal('ADM', { now: NOW_ISO });
    assert.equal(again.ok, true);
    assert.equal(again.idempotent, true);
    db.close();
  } finally { cleanup(); }
});

test('F-C: normal manager cancellation remains functional and idempotent', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = openManager(dbPath);
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    const c1 = manager.cancelPreparation(r.preparation.preparation_id);
    const c2 = manager.cancelPreparation(r.preparation.preparation_id);
    assert.equal(c1.ok, true);
    assert.equal(c1.status, PREPARATION_STATES.CANCELLED);
    assert.equal(c2.ok, true);
    assert.equal(c2.status, PREPARATION_STATES.CANCELLED);
    assert.equal(repo.getById(r.preparation.preparation_id).status, PREPARATION_STATES.CANCELLED);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-C: normal orphan recovery remains functional (fenced claim + fenced expiry/requeue)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seed(repo, 'ORPH', PREPARATION_STATES.QUEUED, { instruction_id: 'INSTR-ORPH', fingerprint: 'fp-orph', lease_expires_at: new Date(NOW - 1000).toISOString() });
    const calls = { n: 0 };
    const manager = new PreparationManager({ repository: repo, now: () => NOW, readinessVerifier: { async verify() { calls.n += 1; return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: {} }; } } });
    const r = await manager.recoverOrphanedPreparation('ORPH', { now: NOW });
    assert.equal(r.recovered, true);
    assert.equal(r.action, 'requeued');
    assert.equal(calls.n, 1, 'fresh verification ran once');
    assert.equal(repo.getById('ORPH').status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-C: restart invalidation (READY -> STALE administrative) remains correct', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seed(repo, 'R', PREPARATION_STATES.READY, { instruction_id: 'INSTR-R', fingerprint: 'fp-r' });
    const n = repo.invalidateReadyOnRestart({ now: NOW_ISO });
    assert.equal(n, 1);
    assert.equal(repo.getById('R').status, PREPARATION_STATES.STALE);
    // markStale on a READY record uses the explicit admin path.
    seed(repo, 'R2', PREPARATION_STATES.READY, { instruction_id: 'INSTR-R2', fingerprint: 'fp-r2' });
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const stale = manager.markStale('R2');
    assert.equal(stale.status, PREPARATION_STATES.STALE);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-C source audit: no owner path calls unfenced/administrative mutation methods directly', () => {
  const SRC = join(REPO_ROOT, 'src', 'preparation');
  function walk(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...walk(full));
      else if (full.endsWith('.mjs')) out.push(full);
    }
    return out;
  }
  const files = walk(SRC).filter((f) => !f.endsWith('preparationRepository.mjs'));
  const violations = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    // Phase 4.8.5.9 (LOW-2): tokenizer-based scan (comments/strings ignored) that
    // detects direct, destructured, aliased, bound and bracket-notation uses of
    // the unfenced administrative aliases.
    for (const hit of scanForProhibitedAliases(src)) {
      violations.push({ file: file.replace(REPO_ROOT, ''), name: hit.name, form: hit.form });
    }
  }
  assert.deepEqual(violations, [], `no direct unfenced mutation outside the repository: ${JSON.stringify(violations)}`);
});
