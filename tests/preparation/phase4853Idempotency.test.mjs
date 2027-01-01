// Phase 4.8.5.3 (R-PREP-2) - status-aware idempotency and re-preparation.
// Uses isolated temporary SQLite databases only. No Deriv, no Playwright.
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
import { createMockReadinessVerifier } from '../../src/preparation/readiness/readinessVerifier.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-IDEM', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4853-idem-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function makeAll(dbPath, opts = {}) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  let clock = NOW;
  const now = () => (typeof opts.now === 'function' ? opts.now() : clock);
  const manager = new PreparationManager({
    repository: repo,
    now,
    readinessVerifier: opts.readinessVerifier,
  });
  return { db, repo, manager, setClock: (v) => { clock = v; } };
}

function rowsFor(db, instruction_id) {
  return db.prepare('SELECT * FROM preparations WHERE instruction_id = ? ORDER BY generation').all(instruction_id);
}

// ---------- Duplicate ACTIVE instruction ----------

test('R-PREP-2: duplicate request while ACTIVE (in-flight) joins the same work; no duplicate preparation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    let verifyCalls = 0;
    const verifier = {
      async verify(normalized) {
        verifyCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return {
          ready: true, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [],
          evidence: { banner: 'MOCK' },
        };
      },
    };
    const { db, manager } = makeAll(dbPath, { readinessVerifier: verifier });
    const results = await Promise.all([
      manager.requestPreparation(baseInstruction()),
      manager.requestPreparation(baseInstruction()),
    ]);
    assert.equal(verifyCalls, 1, 'only one preparation operation ran');
    assert.equal(results[0].preparation.preparation_id, results[1].preparation.preparation_id);
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-2: a second request arriving while the first is queued joins (disposition reports in-progress)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = makeAll(dbPath);
    // Put a QUEUED record directly and check the manager sees it as active reuse.
    const nowIso = new Date(NOW).toISOString();
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    repo.insertRecord({
      preparation_id: 'queued-1', instruction_id: 'INSTR-IDEM', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.QUEUED, created_at: nowIso, updated_at: nowIso,
    });
    const res = await manager.requestPreparation(baseInstruction());
    assert.equal(res.disposition, 'duplicate_in_progress');
    assert.equal(res.preparation.preparation_id, 'queued-1');
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Duplicate READY ----------

test('R-PREP-2: duplicate READY (fresh) is reused; no new generation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager } = makeAll(dbPath);
    const r1 = await manager.requestPreparation(baseInstruction());
    assert.equal(r1.preparation.status, PREPARATION_STATES.READY);
    const r2 = await manager.requestPreparation(baseInstruction());
    assert.equal(r2.disposition, 'duplicate_identical');
    assert.equal(r2.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-2: READY record with expires_at in the future is reusable; once expired it is NOT reused', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager, repo } = makeAll(dbPath);
    const expires = new Date(NOW + 60_000).toISOString();
    const r1 = await manager.requestPreparation(baseInstruction({ expires_at: expires }));
    assert.equal(r1.preparation.status, PREPARATION_STATES.READY);
    // Still fresh -> reuse.
    const r2 = await manager.requestPreparation(baseInstruction({ expires_at: expires }));
    assert.equal(r2.disposition, 'duplicate_identical');
    assert.equal(repo.getById(r1.preparation.preparation_id).status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();

    // Reopen (restart). The persisted READY record is invalidated to STALE on
    // restart; a fresh request before its expiry must NOT reuse the invalidated
    // record and must create generation 2 while preserving the old record.
    const db2 = openPreparationDatabase(dbPath);
    const repo2 = new PreparationRepository(db2);
    repo2.invalidateReadyOnRestart({ now: new Date(NOW + 1_000).toISOString() });
    const manager2 = new PreparationManager({ repository: repo2, now: () => NOW + 1_000 });
    const r3 = await manager2.requestPreparation(baseInstruction({ expires_at: expires }));
    assert.notEqual(r3.disposition, 'duplicate_identical');
    assert.notEqual(r3.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(r3.preparation.generation, 2);
    assert.equal(rowsFor(db2, 'INSTR-IDEM').length, 2, 'old record preserved for audit');
    await manager2.close();
    db2.close();

    // After the expiry instant, a fresh request is rejected by validation
    // (instruction_expired) and can never produce a READY record from the old one.
    const db3 = openPreparationDatabase(dbPath);
    const repo3 = new PreparationRepository(db3);
    const manager3 = new PreparationManager({ repository: repo3, now: () => NOW + 120_000 });
    const r4 = await manager3.requestPreparation(baseInstruction({ expires_at: expires }));
    assert.equal(r4.ok, false);
    assert.equal(r4.reason, 'instruction_expired');
    assert.equal(repo3.getById(r1.preparation.preparation_id).status, PREPARATION_STATES.STALE, 'old record not mutated by rejected request (already STALE from restart)');
    assert.equal(rowsFor(db3, 'INSTR-IDEM').length, 2);
    await manager3.close();
    db3.close();
  } finally { cleanup(); }
});

// ---------- Terminal states do not block re-preparation ----------

for (const terminal of [
  PREPARATION_STATES.NOT_READY,
  PREPARATION_STATES.EXPIRED,
  PREPARATION_STATES.CANCELLED,
  PREPARATION_STATES.FAILED,
  PREPARATION_STATES.STALE,
]) {
  test(`R-PREP-2: ${terminal} record does not block re-preparation; new generation created and old preserved`, async () => {
    const { dbPath, cleanup } = tmpDb();
    try {
      const { db, repo, manager } = makeAll(dbPath);
      const nowIso = new Date(NOW).toISOString();
      const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
        .validateInstruction(baseInstruction(), { now: NOW });
      repo.insertRecord({
        preparation_id: `old-${terminal}`, instruction_id: 'INSTR-IDEM', strategy_id: normalized.strategy_id,
        generation: 1, normalized_instruction: normalized,
        configuration_fingerprint: normalized.configuration_fingerprint,
        status: terminal, created_at: nowIso, updated_at: nowIso,
        failure_reason: terminal.toLowerCase(),
      });
      const res = await manager.requestPreparation(baseInstruction());
      assert.equal(res.ok, true);
      assert.notEqual(res.preparation.preparation_id, `old-${terminal}`);
      assert.equal(res.preparation.generation, 2, 're-preparation creates a new generation');
      const all = rowsFor(db, 'INSTR-IDEM');
      assert.equal(all.length, 2, 'old record preserved for audit');
      assert.equal(repo.getById(`old-${terminal}`).status, terminal, 'old status untouched');
      await manager.close();
      db.close();
    } finally { cleanup(); }
  });
}

test('R-PREP-2: NOT_READY from a real verification failure can be re-prepared into a new generation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    let ready = false;
    const verifier = {
      async verify() {
        return ready
          ? { ready: true, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [], evidence: { banner: 'MOCK' } }
          : { ready: false, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [], failure_reason: 'symbol_mismatch' };
      },
    };
    const { db, manager } = makeAll(dbPath, { readinessVerifier: verifier });
    const first = await manager.requestPreparation(baseInstruction());
    assert.equal(first.preparation.status, PREPARATION_STATES.NOT_READY);
    ready = true;
    const second = await manager.requestPreparation(baseInstruction());
    assert.equal(second.preparation.status, PREPARATION_STATES.READY);
    assert.equal(second.preparation.generation, 2);
    assert.notEqual(second.preparation.preparation_id, first.preparation.preparation_id);
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 2);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Changed fingerprint creates a new generation ----------

test('R-PREP-2: a changed fingerprint creates a new generation (even when READY survives)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager } = makeAll(dbPath);
    const r1 = await manager.requestPreparation(baseInstruction({ stake: 5 }));
    assert.equal(r1.preparation.status, PREPARATION_STATES.READY);
    const r2 = await manager.requestPreparation(baseInstruction({ stake: 6 }));
    assert.notEqual(r2.preparation.configuration_fingerprint, r1.preparation.configuration_fingerprint);
    assert.equal(r2.preparation.generation, 2);
    assert.notEqual(r2.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 2);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Idempotency key is status-aware ----------

test('R-PREP-2: idempotency key reuses a READY record but does not reuse a terminal one', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = makeAll(dbPath);
    const r1 = await manager.requestPreparation(baseInstruction({ idempotency_key: 'idem-key-1' }));
    assert.equal(r1.preparation.status, PREPARATION_STATES.READY);
    const replay = await manager.requestPreparation(baseInstruction({ idempotency_key: 'idem-key-1' }));
    assert.equal(replay.disposition, 'idempotent_replay');
    assert.equal(replay.preparation.preparation_id, r1.preparation.preparation_id);
    // Cancel the record -> terminal.
    manager.cancelPreparation(r1.preparation.preparation_id);
    assert.equal(repo.getById(r1.preparation.preparation_id).status, PREPARATION_STATES.CANCELLED);
    // Same key now maps to a terminal record: must NOT silently replay/block; new generation is allowed.
    const after = await manager.requestPreparation(baseInstruction({ idempotency_key: 'idem-key-1' }));
    assert.notEqual(after.disposition, 'idempotent_replay');
    assert.notEqual(after.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(after.preparation.generation, 2);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- Concurrency of duplicate submissions ----------

test('R-PREP-2: concurrent duplicate submissions resolve consistently to a single record', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager } = makeAll(dbPath);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => manager.requestPreparation(baseInstruction())),
    );
    const ids = new Set(results.map((r) => r.preparation.preparation_id));
    assert.equal(ids.size, 1);
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-2: concurrent duplicate after a terminal state all resolve to ONE new generation (no duplicates)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = makeAll(dbPath);
    // Simulate an existing FAILED record.
    const nowIso = new Date(NOW).toISOString();
    const normalized = (await import('../../src/preparation/models/instructionSchema.mjs'))
      .validateInstruction(baseInstruction(), { now: NOW });
    repo.insertRecord({
      preparation_id: 'failed-1', instruction_id: 'INSTR-IDEM', strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.FAILED, created_at: nowIso, updated_at: nowIso,
      failure_reason: 'previous_failure',
    });
    const results = await Promise.all([
      manager.requestPreparation(baseInstruction()),
      manager.requestPreparation(baseInstruction()),
      manager.requestPreparation(baseInstruction()),
    ]);
    // All concurrent duplicates join one in-flight generation 2.
    const ids = new Set(results.map((r) => r.preparation.preparation_id));
    assert.equal(ids.size, 1, 'one re-preparation generation for concurrent duplicates');
    const all = rowsFor(db, 'INSTR-IDEM');
    assert.equal(all.length, 2, 'failed record + one new generation');
    assert.equal(Math.max(...all.map((r) => r.generation)), 2);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('R-PREP-2: duplicate submission after READY returns duplicate_identical with same id and no new generation', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, manager } = makeAll(dbPath);
    const r1 = await manager.requestPreparation(baseInstruction());
    const r2 = await manager.requestPreparation(baseInstruction());
    const r3 = await manager.requestPreparation(baseInstruction());
    assert.equal(r2.disposition, 'duplicate_identical');
    assert.equal(r3.disposition, 'duplicate_identical');
    assert.equal(r2.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(r3.preparation.preparation_id, r1.preparation.preparation_id);
    assert.equal(rowsFor(db, 'INSTR-IDEM').length, 1);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});