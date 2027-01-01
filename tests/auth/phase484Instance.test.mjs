// Phase 4.8.4 - Single-instance guard + preparation DB UNIQUE migration tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApplicationInstanceGuard, applicationInstanceKey } from '../../src/auth/appInstance.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

function tmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-inst484-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('Instance: first acquires, second refused, release allows re-acquire', async () => {
  const { dir, cleanup } = tmpDir();
  try {
    const g1 = createApplicationInstanceGuard({ dataDir: dir });
    const g2 = createApplicationInstanceGuard({ dataDir: dir });
    assert.equal(await g1.acquire(), true);
    await assert.rejects(() => g2.acquire(), (e) => e && e.code === 'already_running');
    g1.release();
    assert.equal(await g2.acquire(), true);
    g2.release();
  } finally { cleanup(); }
});

test('Instance: key is stable and normalized', () => {
  const a = applicationInstanceKey('C:\\Data\\MambaFX');
  const b = applicationInstanceKey('c:/data/mambafx/');
  assert.equal(a, b);
});

test('Preparation DB: UNIQUE(instruction_id, generation) constraint enforced', () => {
  const { dir, cleanup } = tmpDir();
  const db = openPreparationDatabase(join(dir, 'prep.sqlite'));
  try {
    const repo = new PreparationRepository(db);
    const now = new Date().toISOString();
    repo.insertRecord({
      preparation_id: 'p1', instruction_id: 'i1', strategy_id: 's', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'f',
      status: PREPARATION_STATES.RECEIVED, created_at: now, updated_at: now, expires_at: null,
    });
    // Same (instruction_id, generation) must fail at DB level.
    assert.throws(() => repo.insertRecord({
      preparation_id: 'p2', instruction_id: 'i1', strategy_id: 's', generation: 1,
      normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'f',
      status: PREPARATION_STATES.RECEIVED, created_at: now, updated_at: now, expires_at: null,
    }));
    // Different generation allowed.
    repo.insertRecord({
      preparation_id: 'p3', instruction_id: 'i1', strategy_id: 's', generation: 2,
      normalized_instruction: { symbol: '1HZ25V' }, configuration_fingerprint: 'g',
      status: PREPARATION_STATES.RECEIVED, created_at: now, updated_at: now, expires_at: null,
    });
    assert.equal(repo.listRecent().length, 2);
  } finally { db.close(); cleanup(); }
});

test('Preparation DB: migration is idempotent on reopen', () => {
  const { dir, cleanup } = tmpDir();
  const dbPath = join(dir, 'prep.sqlite');
  let db = openPreparationDatabase(dbPath);
  db.close();
  // Reopen should not fail (unique index already exists).
  db = openPreparationDatabase(dbPath);
  try {
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_prep_instruction_generation'").get();
    assert.ok(idx);
  } finally { db.close(); cleanup(); }
});