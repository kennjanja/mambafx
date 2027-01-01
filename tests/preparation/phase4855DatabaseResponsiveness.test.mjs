// Phase 4.8.5.5 (F-5) - reduce synchronous database blocking.
// Holds a SQLite write lock from a SEPARATE Node.js process and proves the
// event loop stays responsive while the database operation fails/succeeds
// within a documented bounded period. Isolated temporary SQLite databases only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

import {
  openPreparationDatabase,
  PreparationRepository,
  PreparationConcurrencyError,
  withBusyRetryAsync,
  DEFAULT_BUSY_TIMEOUT_MS,
  DEFAULT_OPERATION_DEADLINE_MS,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_URL = pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'persistence', 'preparationRepository.mjs')).href;
const MGR_URL = pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'manager', 'preparationManager.mjs')).href;

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-RESP', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4855-resp-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

/** A separate process that acquires a BEGIN IMMEDIATE write lock for `holdMs`. */
function lockHolderScript() {
  return `
    const { DatabaseSync } = require('node:sqlite');
    const [dbPath, holdMs] = process.argv.slice(2);
    const db = new DatabaseSync(dbPath, { timeout: 5000 });
    db.exec('PRAGMA busy_timeout=5000');
    db.exec('BEGIN IMMEDIATE');
    db.exec("INSERT INTO preparations (preparation_id, instruction_id, strategy_id, generation, normalized_instruction_json, configuration_fingerprint, status, created_at, updated_at) VALUES ('locker','LOCKER','S',1,'{}','lock-fp','RECEIVED','${NOW_ISO}','${NOW_ISO}')");
    process.stdout.write('locked');
    setTimeout(() => {
      try { db.exec('ROLLBACK'); } catch {}
      db.close();
      process.exit(0);
    }, Number(holdMs));
  `;
}

async function startLockHolder(dir, dbPath, holdMs) {
  const script = join(dir, 'lockHolder.cjs');
  writeFileSync(script, lockHolderScript(), 'utf8');
  const child = spawn(process.execPath, [script, dbPath, String(holdMs)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`lock holder did not lock: ${err}`)), 8000);
    child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
  });
  const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  return { child, exited };
}

// ---------- F-5.1 - defaults are short ----------

test('F-5: preparation busy_timeout is SHORT (not 30s) and the operation deadline is bounded', () => {
  assert.ok(DEFAULT_BUSY_TIMEOUT_MS <= 1000, `busy_timeout ${DEFAULT_BUSY_TIMEOUT_MS}ms is short`);
  assert.ok(DEFAULT_OPERATION_DEADLINE_MS <= 5000, `operation deadline ${DEFAULT_OPERATION_DEADLINE_MS}ms is bounded`);
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const row = db.prepare('PRAGMA busy_timeout').get();
    const val = Number(Object.values(row)[0]);
    assert.ok(val <= 1000, `PRAGMA busy_timeout is short (${val}ms), not 30000ms`);
    db.close();
  } finally { cleanup(); }
});

// ---------- F-5.2 - event-loop heartbeat during a cross-process write lock ----------

test('F-5: event-loop heartbeat stays responsive while another process holds a SQLite write lock; DB op fails within the bounded deadline; no partial rows', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    // Create schema and open the connection BEFORE the holder takes the lock
    // (schema migration itself needs the write lock).
    const seed = openPreparationDatabase(dbPath);
    seed.close();
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const holder = await startLockHolder(dir, dbPath, 3000);

    // Heartbeat: count event-loop ticks while the contended DB operation runs.
    let heartbeats = 0;
    let maxGap = 0;
    let last = Date.now();
    const interval = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      heartbeats += 1;
    }, 10);

    const t0 = Date.now();
    let error = null;
    try {
      await repo.submitOrJoinActive({
        instruction_id: 'INSTR-RESP',
        configuration_fingerprint: 'fp-resp',
        record: {
          preparation_id: 'resp-1', instruction_id: 'INSTR-RESP', strategy_id: 'S', generation: 1,
          normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp-resp',
          status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO, expires_at: null,
        },
        owner: { owner_id: 'owner-resp' },
        now_ms: NOW,
        deadlineMs: 1500,
        attempts: 6,
        baseDelayMs: 15,
        maxDelayMs: 60,
      });
    } catch (err) {
      error = err;
    }
    const elapsed = Date.now() - t0;
    clearInterval(interval);

    // The operation FAILED SAFELY (typed busy error) within a documented bound.
    assert.ok(error, 'the contended operation failed under the held lock');
    assert.ok(error instanceof PreparationConcurrencyError, `typed concurrency error (got ${error && error.name}: ${error && error.reason})`);
    assert.equal(error.reason, 'preparation_db_busy');
    assert.ok(elapsed < 4000, `bounded completion: ${elapsed}ms (< 4000ms)`);
    // Event loop remained responsive: heartbeats fired throughout the call and
    // the largest gap between ticks is far below the old 30s synchronous wait.
    assert.ok(heartbeats >= 5, `event loop stayed responsive (heartbeats=${heartbeats})`);
    assert.ok(maxGap < 600, `no long event-loop stall (maxGap=${maxGap}ms)`);

    // No partial rows committed by the failed attempt.
    const rows = db.prepare('SELECT * FROM preparations').all();
    assert.equal(rows.length, 0, 'no partial preparation row from the failed write');

    await holder.exited;
    db.close();

    // After the lock is released the SAME allocation succeeds (bounded recovery).
    const db2 = openPreparationDatabase(dbPath);
    const repo2 = new PreparationRepository(db2);
    const ok = await repo2.submitOrJoinActive({
      instruction_id: 'INSTR-RESP',
      configuration_fingerprint: 'fp-resp',
      record: {
        preparation_id: 'resp-2', instruction_id: 'INSTR-RESP', strategy_id: 'S', generation: 1,
        normalized_instruction: { symbol: '1HZ10V' }, configuration_fingerprint: 'fp-resp',
        status: PREPARATION_STATES.RECEIVED, created_at: NOW_ISO, updated_at: NOW_ISO, expires_at: null,
      },
      owner: { owner_id: 'owner-resp' },
      now_ms: NOW,
    });
    assert.equal(ok.created, true);
    assert.equal(ok.record.generation, 1);
    db2.close();
  } finally { cleanup(); }
});

test('F-5: manager requestPreparation stays responsive and returns a controlled failure (not a hang) under a held write lock', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    seed.close();
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const holder = await startLockHolder(dir, dbPath, 3000);

    let heartbeats = 0;
    const interval = setInterval(() => { heartbeats += 1; }, 10);
    const t0 = Date.now();
    const res = await manager.requestPreparation(baseInstruction());
    const elapsed = Date.now() - t0;
    clearInterval(interval);
    assert.equal(res.ok, false, 'controlled failure, not an exception');
    assert.equal(res.stage, 'persistence');
    assert.equal(res.reason, 'preparation_db_busy');
    assert.ok(elapsed < 4000, `bounded manager failure: ${elapsed}ms (< 4000ms)`);
    assert.ok(heartbeats >= 5, `event loop stayed responsive during the manager call (heartbeats=${heartbeats})`);
    assert.equal(db.prepare('SELECT * FROM preparations').all().length, 0, 'no partial row');
    await holder.exited;
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

// ---------- F-5.3 - async retry yields and succeeds when a lock is released ----------

test('F-5: withBusyRetryAsync yields to the event loop between attempts and succeeds after a short lock release', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = openPreparationDatabase(dbPath);
    const b = openPreparationDatabase(dbPath);
    // Fast-fail on b so the retry loop's async backoff is what does the waiting
    // (proves yielding rather than a blocking busy_timeout spin).
    b.exec('PRAGMA busy_timeout=0');
    // Hold the write lock on connection A (same process, separate connection).
    a.exec('BEGIN IMMEDIATE');
    setTimeout(() => { try { a.exec('ROLLBACK'); } catch { /* ignore */ } }, 300);
    let ticks = 0;
    const heartbeat = setInterval(() => { ticks += 1; }, 5);
    const out = await withBusyRetryAsync(b, () => 'committed', {
      attempts: 40, baseDelayMs: 10, maxDelayMs: 20, deadlineMs: 2000,
    });
    clearInterval(heartbeat);
    assert.equal(out, 'committed');
    // The lock is released ~300ms after acquisition; many event-loop ticks must
    // have occurred while the async retry waited (no blocking spin).
    assert.ok(ticks >= 10, `event loop yielded during retry backoff (ticks=${ticks})`);
    a.close();
    b.close();
  } finally { cleanup(); }
});

test('F-5: a committed transaction is never retried (fn runs exactly once on success)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    let runs = 0;
    const out = await withBusyRetryAsync(db, () => {
      runs += 1;
      return 'ok';
    }, { attempts: 5, baseDelayMs: 1, maxDelayMs: 2 });
    assert.equal(out, 'ok');
    assert.equal(runs, 1, 'committed transaction was not retried');
    db.close();
  } finally { cleanup(); }
});

test('F-5: withBusyRetryAsync returns a typed preparation_db_busy error within the total deadline', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = openPreparationDatabase(dbPath);
    const b = openPreparationDatabase(dbPath);
    a.exec('BEGIN IMMEDIATE');
    const t0 = Date.now();
    let error = null;
    try {
      await withBusyRetryAsync(b, () => 'never', { attempts: 100, baseDelayMs: 20, maxDelayMs: 50, deadlineMs: 300 });
    } catch (err) { error = err; }
    const elapsed = Date.now() - t0;
    assert.ok(error instanceof PreparationConcurrencyError);
    assert.equal(error.reason, 'preparation_db_busy');
    assert.ok(elapsed < 1500, `deadline honoured: ${elapsed}ms (expected ~300-600ms)`);
    try { a.exec('ROLLBACK'); } catch { /* ignore */ }
    a.close();
    b.close();
  } finally { cleanup(); }
});
