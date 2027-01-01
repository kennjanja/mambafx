// Phase 4.9 (Workstream B) - Startup orphan recovery.
// Verifies: recoverOrphans:true is enabled at startup; recovery runs and is
// awaited before listen(); expired orphan active rows are recovered with a new
// fencing token; a VALID lease is never stolen; a stale owner cannot publish
// READY; recovery never executes/authorizes; failures fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { initializePreparationSubsystem } from '../../src/preparation/lifecycle/preparationLifecycle.mjs';
import { validateInstruction } from '../../src/preparation/models/instructionSchema.mjs';
import { readFileSync } from 'node:fs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
function rmTolerant(dir) { for (let i = 0; i < 5; i += 1) { try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* */ } } }
function tmp() { const dir = mkdtempSync(join(tmpdir(), 'mfx49-rec-')); return { dir, dbPath: join(dir, 'preparation.sqlite') }; }
function instr(over = {}) {
  return { instruction_id: 'P49-REC', strategy_id: 'S', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 5, currency: 'USD', account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z', ...over };
}
function seedOrphan(dbPath, { status = 'PREPARING', leaseExp, token = 7, owner = 'OWNER-A' } = {}) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const norm = validateInstruction(instr(), { now: NOW });
  repo.insertRecord({ preparation_id: 'P49-ORPHAN', instruction_id: 'I-ORPHAN', strategy_id: 'S', generation: 1, normalized_instruction: norm, configuration_fingerprint: 'fp-orphan', status, created_at: NOW_ISO, updated_at: NOW_ISO, lease_owner_id: owner, lease_acquired_at: NOW_ISO, lease_expires_at: new Date(leaseExp).toISOString(), fencing_token: token });
  db.close();
}

test('B1: initializePreparationSubsystem({ recoverOrphans:true }) enables recovery and awaits it; expired orphan is recovered', async () => {
  const { dir, dbPath } = tmp();
  try {
    seedOrphan(dbPath, { leaseExp: Date.now() - 5000 });
    const prep = initializePreparationSubsystem({ dbPath, recoverOrphans: true, mode: 'production', now: () => Date.now() });
    assert.ok(prep.recovery && typeof prep.recovery.then === 'function', 'recovery promise must be exposed');
    const outcome = await prep.recovery;
    assert.equal(outcome.discovered, 1, 'one orphan discovered');
    assert.ok(outcome.recovered >= 1, 'expired orphan must be recovered');
    await prep.close();
  } finally { rmTolerant(dir); }
});

test('B2: a valid lease belonging to a live owner is NOT stolen by recovery', async () => {
  const { dir, dbPath } = tmp();
  try {
    seedOrphan(dbPath, { leaseExp: Date.now() + 60000 });
    const prep = initializePreparationSubsystem({ dbPath, recoverOrphans: true, mode: 'production', now: () => Date.now() });
    const outcome = await prep.recovery;
    assert.equal(outcome.discovered, 0, 'valid lease must not be discovered as an orphan');
    const db = openPreparationDatabase(dbPath);
    const row = db.prepare('SELECT status, lease_owner_id, fencing_token FROM preparations WHERE preparation_id=?').get('P49-ORPHAN');
    db.close();
    assert.equal(row.lease_owner_id, 'OWNER-A', 'owner must remain unchanged');
    assert.equal(row.fencing_token, 7, 'fencing token must remain unchanged');
    await prep.close();
  } finally { rmTolerant(dir); }
});

test('B3: stale owner cannot publish READY after recovery issues a new fencing token', async () => {
  const { dir, dbPath } = tmp();
  try {
    seedOrphan(dbPath, { leaseExp: Date.now() - 5000, token: 7 });
    const prep = initializePreparationSubsystem({ dbPath, recoverOrphans: true, mode: 'production', now: () => Date.now() });
    await prep.recovery;
    const db = openPreparationDatabase(dbPath);
    const row = db.prepare('SELECT fencing_token FROM preparations WHERE preparation_id=?').get('P49-ORPHAN');
    assert.ok(row.fencing_token > 7, 'recovery must issue a new fencing token');
    const repo = new PreparationRepository(db);
    const stale = await repo.updateStatusFenced('P49-ORPHAN', 'READY', { fencing_token: 7, now: NOW_ISO, readiness_evidence: { banner: 'X' } });
    assert.equal(stale.ok, false, 'stale owner write must be refused');
    assert.equal(stale.reason, 'ownership_lost');
    db.close();
    await prep.close();
  } finally { rmTolerant(dir); }
});

test('B4: recovery does not authorize or activate execution (no grant, status not READY)', async () => {
  const { dir, dbPath } = tmp();
  try {
    seedOrphan(dbPath, { leaseExp: Date.now() - 5000 });
    const prep = initializePreparationSubsystem({ dbPath, recoverOrphans: true, mode: 'production', now: () => Date.now() });
    await prep.recovery;
    const db = openPreparationDatabase(dbPath);
    const row = db.prepare('SELECT status FROM preparations WHERE preparation_id=?').get('P49-ORPHAN');
    db.close();
    assert.notEqual(row.status, 'READY', 'recovery must never imply READY');
    await prep.close();
  } finally { rmTolerant(dir); }
});

test('B5: startup wiring enables recoverOrphans:true and awaits recovery before listen()', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const recIdx = src.indexOf('recoverOrphans: true');
  const recoveryAwaitIdx = src.indexOf('await prep.recovery');
  const listenIdx = src.indexOf('__mfxServer.listen(');
  assert.ok(recIdx > 0, 'server must pass recoverOrphans: true');
  assert.ok(recoveryAwaitIdx > 0, 'server must await recovery');
  assert.ok(listenIdx > 0, 'server must call listen');
  assert.ok(recoveryAwaitIdx < listenIdx, 'recovery must be awaited before listen()');
});

test('B6: recovery failure fails closed via the startup cleanup path', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const failIdx = src.indexOf('preparation_recovery_failed');
  assert.ok(failIdx > 0, 'server must fail closed on recovery failure');
  const cleanupIdx = src.indexOf("__mfxStartupCleanup('preparation_recovery_failed'");
  assert.ok(cleanupIdx > 0, 'recovery failure must invoke the startup cleanup path');
});