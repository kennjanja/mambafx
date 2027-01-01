// Phase 4.8.5.5 (F-3) - expiration during active verification.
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
import {
  PREPARATION_STATES,
  ALLOWED_TRANSITIONS,
  isValidTransition,
} from '../../src/preparation/models/preparationRecord.mjs';
import { validateInstruction } from '../../src/preparation/models/instructionSchema.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-EXP', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4855-exp-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function clock(initial) {
  let value = initial;
  return { now: () => value, set: (v) => { value = v; }, advance: (d) => { value += d; } };
}

function row(db, id) {
  return db.prepare('SELECT * FROM preparations WHERE preparation_id = ?').get(id);
}

// ---------- F-3.1 - explicit PREPARING -> EXPIRED transition ----------

test('F-3: PREPARING -> EXPIRED is an explicit allowed transition; EXPIRED stays terminal', () => {
  assert.equal(isValidTransition(PREPARATION_STATES.PREPARING, PREPARATION_STATES.EXPIRED), true);
  assert.ok(ALLOWED_TRANSITIONS.PREPARING.includes(PREPARATION_STATES.EXPIRED));
  assert.equal(ALLOWED_TRANSITIONS.EXPIRED.length, 0, 'EXPIRED is terminal');
  assert.equal(isValidTransition(PREPARATION_STATES.EXPIRED, PREPARATION_STATES.READY), false);
  assert.equal(isValidTransition(PREPARATION_STATES.PREPARING, PREPARATION_STATES.READY), true);
});

test('F-3: repository persists PREPARING -> EXPIRED and refuses EXPIRED -> READY/FAILED', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const normalized = validateInstruction(baseInstruction(), { now: NOW });
    repo.insertRecord({
      preparation_id: 'exp-1', instruction_id: 'INSTR-EXP', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.PREPARING, created_at: NOW_ISO, updated_at: NOW_ISO,
    });
    const expired = await repo.adminExpireRecord('exp-1', { now: NOW_ISO, failure_reason: 'preparation_expired' });
    assert.equal(expired.status, PREPARATION_STATES.EXPIRED);
    assert.equal(repo.getById('exp-1').status, PREPARATION_STATES.EXPIRED);
    for (const target of [PREPARATION_STATES.READY, PREPARATION_STATES.NOT_READY, PREPARATION_STATES.FAILED, PREPARATION_STATES.CANCELLED]) {
      assert.throws(
        () => repo.updateStatus('exp-1', target),
        (err) => ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
        `EXPIRED -> ${target} must be rejected`,
      );
    }
    assert.equal(repo.getById('exp-1').status, PREPARATION_STATES.EXPIRED);
    db.close();
  } finally { cleanup(); }
});

// ---------- F-3.2 - expire before verifier starts ----------

test('F-3: instruction that expires BEFORE the verifier starts -> EXPIRED, verifier never called (scheduler path)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    let calls = 0;
    const manager = new PreparationManager({
      repository: repo,
      now: () => NOW,
      readinessVerifier: { async verify() { calls += 1; return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [] }; } },
    });
    const normalized = validateInstruction(baseInstruction({ expires_at: new Date(NOW + 1000).toISOString() }), { now: NOW });
    // Pre-seed a QUEUED record whose expiry is already in the past at execution time.
    repo.insertRecord({
      preparation_id: 'exp-before', instruction_id: 'INSTR-EXP', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: NOW_ISO, updated_at: NOW_ISO,
      expires_at: new Date(NOW - 1000).toISOString(),
      fencing_token: 1,
    });
    // Call the job handler with the record's fencing token (as the owner would).
    const out = await manager._executePreparationJob({
      preparation_id: 'exp-before', generation: 1,
      normalized_instruction: normalized, expires_at: new Date(NOW - 1000).toISOString(), fencing_token: 1,
    });
    assert.equal(out.expired, true);
    assert.equal(calls, 0, 'verifier was never invoked');
    const final = repo.getById('exp-before');
    assert.equal(final.status, PREPARATION_STATES.EXPIRED, 'persisted EXPIRED');
    assert.notEqual(final.status, PREPARATION_STATES.FAILED);
    assert.notEqual(final.status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- F-3.3 - expire DURING verification ----------

test('F-3: instruction expires WHILE verifier is blocked -> EXPIRED persisted, late ready result discarded, no READY', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const c = clock(NOW);
    let release;
    const gate = new Promise((r) => { release = r; });
    let started;
    const startedP = new Promise((r) => { started = r; });
    let calls = 0;
    const verifier = {
      async verify() {
        calls += 1;
        started();
        await gate;
        return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
      },
    };
    const manager = new PreparationManager({ repository: repo, now: c.now, readinessVerifier: verifier });
    const expiresAt = new Date(NOW + 5_000).toISOString();
    const pending = manager.requestPreparation(baseInstruction({ expires_at: expiresAt }));
    await startedP;
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-EXP'").get();
    assert.equal(rec.status, PREPARATION_STATES.PREPARING, 'verifier is running');
    // Advance the clock past expiry while the verifier is still running, and
    // release the verifier so it returns ready:true: that result must be discarded.
    c.set(NOW + 10_000);
    release();
    const res = await pending;
    assert.equal(res.ok, true, 'controlled result');
    assert.equal(res.disposition, 'expired');
    assert.equal(res.preparation.status, PREPARATION_STATES.EXPIRED);
    const final = repo.getById(rec.preparation_id);
    assert.equal(final.status, PREPARATION_STATES.EXPIRED);
    assert.notEqual(final.status, PREPARATION_STATES.READY);
    assert.notEqual(final.status, PREPARATION_STATES.FAILED);
    assert.equal(final.readiness_evidence, null, 'late readiness evidence discarded');
    assert.equal(calls, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-3: expiry immediately BEFORE verifier completion (no clock advance gap) -> EXPIRED, no READY', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const c = clock(NOW);
    let release;
    const gate = new Promise((r) => { release = r; });
    let started;
    const startedP = new Promise((r) => { started = r; });
    const verifier = {
      async verify() {
        started();
        await gate;
        return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
      },
    };
    const manager = new PreparationManager({ repository: repo, now: c.now, readinessVerifier: verifier });
    const expiresAt = new Date(NOW + 5_000).toISOString();
    const pending = manager.requestPreparation(baseInstruction({ expires_at: expiresAt }));
    await startedP;
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-EXP'").get();
    // Set the clock EXACTLY to the expiry instant (<= means expired) then release.
    c.set(Date.parse(expiresAt));
    release();
    const res = await pending;
    assert.equal(res.disposition, 'expired');
    assert.equal(repo.getById(rec.preparation_id).status, PREPARATION_STATES.EXPIRED);
    assert.notEqual(repo.getById(rec.preparation_id).status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- F-3.4 - cooperative expiry abort ----------

test('F-3: a verifier that honours AbortSignal is cooperatively aborted on expiry', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const c = clock(NOW);
    let seenSignal = null;
    let calls = 0;
    const verifier = {
      async verify(normalized, ctx) {
        calls += 1;
        seenSignal = ctx.abortSignal;
        // Never resolves on its own; only the cooperative abort stops waiting.
        await new Promise(() => { });
        return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [] };
      },
    };
    const manager = new PreparationManager({
      repository: repo, now: c.now, readinessVerifier: verifier, leaseRenewMs: 5, leaseTtlMs: 30_000,
    });
    const expiresAt = new Date(NOW + 1_000).toISOString();
    const pending = manager.requestPreparation(baseInstruction({ expires_at: expiresAt }));
    // Wait until the verifier has been called (signal captured).
    for (let i = 0; i < 50 && seenSignal === null; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.ok(seenSignal instanceof AbortSignal, 'verifier got an AbortSignal');
    assert.equal(seenSignal.aborted, false);
    // Advance the clock past expiry: the manager's expiry timer aborts the
    // cooperative token and records EXPIRED without waiting for the verifier.
    c.set(NOW + 2_000);
    const res = await Promise.race([
      pending,
      new Promise((_, rej) => setTimeout(() => rej(new Error('expiry did not stop the job promptly')), 3000)),
    ]);
    // The abort listener fires synchronously with the timer; give any pending
    // microtask a turn before the final assertion.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(seenSignal.aborted, true, 'signal aborted when the instruction expired');
    assert.equal(res.disposition, 'expired');
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-EXP'").get();
    assert.equal(rec.status, PREPARATION_STATES.EXPIRED);
    assert.equal(calls, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- F-3.5 - failure handler respects terminal states ----------

test('F-3: a verifier that throws AFTER the record expired does NOT rewrite EXPIRED to FAILED', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const c = clock(NOW);
    let release;
    const gate = new Promise((r) => { release = r; });
    let started;
    const startedP = new Promise((r) => { started = r; });
    const manager = new PreparationManager({
      repository: repo, now: c.now,
      readinessVerifier: {
        async verify() {
          started();
          await gate;
          throw new Error('verifier_exploded_after_expiry');
        },
      },
    });
    const expiresAt = new Date(NOW + 5_000).toISOString();
    const pending = manager.requestPreparation(baseInstruction({ expires_at: expiresAt }));
    await startedP;
    const rec = db.prepare("SELECT * FROM preparations WHERE instruction_id = 'INSTR-EXP'").get();
    // Expire the record durably (e.g. by a sweeper or another manager).
    const exp = await repo.expireRecord(rec.preparation_id, { now: new Date(NOW + 10_000).toISOString() });
    assert.equal(exp.ok, true);
    assert.equal(exp.status, PREPARATION_STATES.EXPIRED);
    release(); // verifier throws now
    const res = await pending;
    assert.equal(res.disposition, 'expired');
    const final = repo.getById(rec.preparation_id);
    assert.equal(final.status, PREPARATION_STATES.EXPIRED, 'terminal EXPIRED not rewritten to FAILED');
    assert.notEqual(final.status, PREPARATION_STATES.FAILED);
    assert.notEqual(final.status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});
