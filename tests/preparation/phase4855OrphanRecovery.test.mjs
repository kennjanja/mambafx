// Phase 4.8.5.5 (F-4) - recovery of orphaned ACTIVE preparation records.
// Isolated temporary SQLite databases only. No Deriv, no Playwright.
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
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { initializePreparationSubsystem } from '../../src/preparation/lifecycle/preparationLifecycle.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';
import { validateInstruction } from '../../src/preparation/models/instructionSchema.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_URL = pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'persistence', 'preparationRepository.mjs')).href;
const MGR_URL = pathToFileURL(join(REPO_ROOT, 'src', 'preparation', 'manager', 'preparationManager.mjs')).href;

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-ORPH', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4855-orph-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

function openManager(dbPath, opts = {}) {
  const db = openPreparationDatabase(dbPath);
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({ repository: repo, now: opts.now || (() => NOW), ...opts });
  return { db, repo, manager };
}

function seedActive(repo, { preparation_id, status, lease_owner_id, lease_expires_at, fencing_token, expires_at = null, over = {} }) {
  const normalized = validateInstruction(baseInstruction(over), { now: NOW });
  return repo.insertRecord({
    preparation_id,
    instruction_id: normalized.instruction_id,
    strategy_id: normalized.strategy_id,
    generation: 1,
    normalized_instruction: normalized,
    configuration_fingerprint: normalized.configuration_fingerprint,
    status,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    expires_at,
    lease_owner_id: lease_owner_id ?? null,
    lease_acquired_at: lease_owner_id ? NOW_ISO : null,
    lease_expires_at: lease_expires_at ?? null,
    fencing_token: fencing_token ?? null,
    ...over.extra,
  });
}

function rows(db) {
  return db.prepare('SELECT * FROM preparations ORDER BY generation ASC').all();
}

function verifierThat(countRef, opts = {}) {
  return {
    async verify() {
      countRef.calls += 1;
      await new Promise((r) => setTimeout(r, opts.delayMs || 20));
      return { ready: true, banner: 'MOCK', verified_at: NOW_ISO, checks: [], evidence: { banner: 'MOCK' } };
    },
  };
}

// ---------- E. Recovery ----------

test('F-4: restart with an orphaned QUEUED record -> recovered, re-verified fresh, READY only after verification', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    // Owner died: lease expired long ago.
    seedActive(seedRepo, {
      preparation_id: 'orph-queued', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'dead-owner', lease_expires_at: new Date(NOW - 60_000).toISOString(), fencing_token: 7,
    });
    seed.close();

    const calls = { calls: 0 };
    const sub = initializePreparationSubsystem({
      dbPath, now: () => NOW, recoverOrphans: true, readinessVerifier: verifierThat(calls),
    });
    // Restart alone must NOT make it READY.
    assert.equal(sub.repository.getById('orph-queued').status, PREPARATION_STATES.QUEUED);
    const recovery = await sub.recovery;
    assert.equal(recovery.discovered, 1);
    assert.equal(recovery.recovered, 1);
    assert.equal(calls.calls, 1, 'fresh verification ran exactly once for the recovered record');
    const rec = sub.repository.getById('orph-queued');
    assert.equal(rec.status, PREPARATION_STATES.READY, 'READY only after fresh verification');
    assert.equal(rec.fencing_token, 8, 'recovery issued a NEW fencing token');
    assert.equal(rows(sub.db).length, 1, 'no duplicate active record created');
    await sub.close('restart');
  } finally { cleanup(); }
});

test('F-4: restart with an orphaned PREPARING record -> reset to QUEUED and re-verified fresh', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    seedActive(seedRepo, {
      preparation_id: 'orph-prep', status: PREPARATION_STATES.PREPARING,
      lease_owner_id: 'dead-owner', lease_expires_at: new Date(NOW - 1).toISOString(), fencing_token: 3,
    });
    seed.close();
    const calls = { calls: 0 };
    const sub = initializePreparationSubsystem({
      dbPath, now: () => NOW, recoverOrphans: true, readinessVerifier: verifierThat(calls),
    });
    const recovery = await sub.recovery;
    assert.equal(recovery.recovered, 1);
    assert.equal(calls.calls, 1, 'a fresh verification ran (restart is not verification)');
    const rec = sub.repository.getById('orph-prep');
    assert.equal(rec.status, PREPARATION_STATES.READY);
    assert.ok(rec.fencing_token > 3);
    await sub.close('restart');
  } finally { cleanup(); }
});

test('F-4: restart with an expired orphaned QUEUED record -> EXPIRED, never requeued, verifier never called', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    seedActive(seedRepo, {
      preparation_id: 'orph-expired', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'dead-owner', lease_expires_at: new Date(NOW - 60_000).toISOString(), fencing_token: 2,
      expires_at: new Date(NOW - 1000).toISOString(),
    });
    seed.close();
    const calls = { calls: 0 };
    const sub = initializePreparationSubsystem({
      dbPath, now: () => NOW, recoverOrphans: true, readinessVerifier: verifierThat(calls),
    });
    const recovery = await sub.recovery;
    assert.equal(recovery.discovered, 1);
    assert.equal(calls.calls, 0, 'expired instruction is NOT requeued / verified');
    const rec = sub.repository.getById('orph-expired');
    assert.equal(rec.status, PREPARATION_STATES.EXPIRED);
    assert.notEqual(rec.status, PREPARATION_STATES.READY);
    await sub.close('restart');
  } finally { cleanup(); }
});

test('F-4: a CANCELLED record remains terminal and is never recovered', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    const normalized = validateInstruction(baseInstruction(), { now: NOW });
    seedRepo.insertRecord({
      preparation_id: 'cancelled-1', instruction_id: normalized.instruction_id, strategy_id: normalized.strategy_id,
      generation: 1, normalized_instruction: normalized,
      configuration_fingerprint: normalized.configuration_fingerprint,
      status: PREPARATION_STATES.CANCELLED, created_at: NOW_ISO, updated_at: NOW_ISO,
      failure_reason: 'cancelled',
    });
    seed.close();
    const calls = { calls: 0 };
    const sub = initializePreparationSubsystem({
      dbPath, now: () => NOW, recoverOrphans: true, readinessVerifier: verifierThat(calls),
    });
    const recovery = await sub.recovery;
    assert.equal(recovery.discovered, 0, 'CANCELLED is not an ACTIVE orphan');
    assert.equal(calls.calls, 0);
    assert.equal(sub.repository.getById('cancelled-1').status, PREPARATION_STATES.CANCELLED);
    await sub.close('restart');
  } finally { cleanup(); }
});

test('F-4: a record with a VALID lease (live owner) is NEVER stolen', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const a = openManager(dbPath);
    seedActive(a.repo, {
      preparation_id: 'live-owner', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'live-owner-id', lease_expires_at: new Date(NOW + 60_000).toISOString(), fencing_token: 1,
    });
    const b = openManager(dbPath);
    const orphans = b.manager.discoverOrphaned({ now: NOW });
    assert.equal(orphans.length, 0, 'valid lease -> not orphaned');
    const attempt = await b.manager.recoverOrphanedPreparation('live-owner', { now: NOW });
    assert.equal(attempt.recovered, false);
    assert.equal(attempt.reason, 'lease_valid');
    assert.equal(a.repo.getById('live-owner').lease_owner_id, 'live-owner-id', 'owner unchanged');
    await a.manager.close();
    await b.manager.close();
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

test('F-4: two managers on one DB attempting simultaneous recovery -> exactly ONE recovery execution', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    seedActive(seedRepo, {
      preparation_id: 'race-orphan', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'dead', lease_expires_at: new Date(NOW - 60_000).toISOString(), fencing_token: 1,
    });
    seed.close();
    const calls = { calls: 0 };
    const a = openManager(dbPath, { readinessVerifier: verifierThat(calls, { delayMs: 40 }) });
    const b = openManager(dbPath, { readinessVerifier: verifierThat(calls, { delayMs: 40 }) });
    const [ra, rb] = await Promise.all([
      a.manager.recoverOrphanedPreparations({ now: NOW }),
      b.manager.recoverOrphanedPreparations({ now: NOW }),
    ]);
    const totalRecovered = ra.recovered + rb.recovered;
    assert.equal(totalRecovered, 1, `exactly one manager recovered the record (a=${ra.recovered}, b=${rb.recovered})`);
    assert.equal(calls.calls, 1, 'exactly one recovery verification execution');
    assert.equal(a.repo.getById('race-orphan').status, PREPARATION_STATES.READY);
    await a.manager.close();
    await b.manager.close();
    a.db.close();
    b.db.close();
  } finally { cleanup(); }
});

test('F-4: previous owner cannot publish READY after recovery ownership transfers', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const { db, repo, manager } = openManager(dbPath);
    // Original owner holds fencing token 1 but its lease expired.
    seedActive(repo, {
      preparation_id: 'takeover', status: PREPARATION_STATES.PREPARING,
      lease_owner_id: 'old-owner', lease_expires_at: new Date(NOW - 1000).toISOString(), fencing_token: 1,
    });
    // Old owner attempts to publish READY with token 1 -> refused (expired lease
    // is not, by itself, proof of losing ownership; but a reclaim has moved on).
    const claim = await repo.claimOrphanedActive('takeover', {
      expected_fencing_token: 1, expected_status: PREPARATION_STATES.PREPARING,
      owner: { owner_id: manager.ownerId }, now_ms: NOW, lease_ttl_ms: 30000,
    });
    assert.equal(claim.claimed, true);
    const staleReady = await repo.updateStatusFenced('takeover', PREPARATION_STATES.READY, {
      now: NOW_ISO, fencing_token: 1, readiness_evidence: { banner: 'MOCK' },
    });
    assert.equal(staleReady.ok, false);
    assert.equal(staleReady.reason, 'ownership_lost');
    assert.equal(repo.getById('takeover').status, PREPARATION_STATES.PREPARING, 'no READY from stale owner');
    // Current owner (new token) is required for any further write.
    const newReady = await repo.updateStatusFenced('takeover', PREPARATION_STATES.READY, {
      now: NOW_ISO, fencing_token: claim.fencing_token, readiness_evidence: { banner: 'MOCK' },
    });
    assert.equal(newReady.ok, true);
    assert.equal(repo.getById('takeover').status, PREPARATION_STATES.READY);
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('F-4: recovery is idempotent - a second recovery pass finds nothing left to do', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    seedActive(seedRepo, {
      preparation_id: 'idem-orphan', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'dead', lease_expires_at: new Date(NOW - 60_000).toISOString(), fencing_token: 1,
    });
    seed.close();
    const calls = { calls: 0 };
    const sub = initializePreparationSubsystem({
      dbPath, now: () => NOW, recoverOrphans: true, readinessVerifier: verifierThat(calls),
    });
    const first = await sub.recovery;
    assert.equal(first.recovered, 1);
    assert.equal(calls.calls, 1);
    // Second pass: record is READY (not ACTIVE) -> nothing discovered.
    const second = await sub.manager.recoverOrphanedPreparations({ now: NOW });
    assert.equal(second.discovered, 0);
    assert.equal(second.recovered, 0);
    assert.equal(calls.calls, 1, 'no second verification');
    assert.equal(sub.repository.getById('idem-orphan').status, PREPARATION_STATES.READY);
    await sub.close('restart');
  } finally { cleanup(); }
});

test('F-4: recovery never creates a duplicate active record', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    seedActive(seedRepo, {
      preparation_id: 'no-dup', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'dead', lease_expires_at: new Date(NOW - 60_000).toISOString(), fencing_token: 1,
    });
    seed.close();
    const calls = { calls: 0 };
    const sub = initializePreparationSubsystem({
      dbPath, now: () => NOW, recoverOrphans: true, readinessVerifier: verifierThat(calls),
    });
    await sub.recovery;
    assert.equal(rows(sub.db).length, 1, 'still exactly one row (same preparation_id)');
    assert.equal(rows(sub.db)[0].preparation_id, 'no-dup');
    await sub.close('restart');
  } finally { cleanup(); }
});

// ---------- F-4 CROSS-PROCESS simultaneous recovery ----------

test('F-4 CROSS-PROCESS: two Node.js processes recover the same orphan simultaneously -> exactly one recovery execution', async () => {
  const { dir, dbPath, cleanup } = tmpDb();
  try {
    const seed = openPreparationDatabase(dbPath);
    const seedRepo = new PreparationRepository(seed);
    seedActive(seedRepo, {
      preparation_id: 'cross-orphan', status: PREPARATION_STATES.QUEUED,
      lease_owner_id: 'dead', lease_expires_at: new Date(NOW - 60_000).toISOString(), fencing_token: 1,
    });
    seed.close();

    const worker = join(dir, 'recoverWorker.mjs');
    writeFileSync(worker, `
      import { openPreparationDatabase, PreparationRepository } from ${JSON.stringify(REPO_URL)};
      import { PreparationManager } from ${JSON.stringify(MGR_URL)};
      import { writeFileSync, readdirSync } from 'node:fs';
      const [dbPath, tag, outFile, barrierDir, barrierName, expected] = process.argv.slice(2);
      const NOW = Date.parse('2026-01-02T00:00:00.000Z');
      const db = openPreparationDatabase(dbPath);
      const repo = new PreparationRepository(db);
      let verifyCalls = 0;
      const verifier = { async verify() {
        verifyCalls += 1;
        await new Promise((r) => setTimeout(r, 120));
        return { ready: true, banner: 'MOCK', verified_at: new Date(NOW).toISOString(), checks: [], evidence: { banner: 'MOCK' } };
      } };
      const manager = new PreparationManager({ repository: repo, now: () => NOW, readinessVerifier: verifier, ownerId: 'recovery-' + tag });
      writeFileSync(barrierDir + '/' + barrierName + '-' + tag, 'ready');
      const start = Date.now();
      while (true) {
        const arrived = readdirSync(barrierDir).filter((f) => f.startsWith(barrierName + '-')).length;
        if (arrived >= Number(expected)) break;
        if (Date.now() - start > 15000) break;
        await new Promise((r) => setTimeout(r, 5));
      }
      const recovery = await manager.recoverOrphanedPreparations({ now: NOW });
      writeFileSync(outFile, JSON.stringify({ tag, verifyCalls, recovery }));
      await manager.close();
      db.close();
      process.exit(0);
    `, 'utf8');

    const outs = [join(dir, 'rec-a.json'), join(dir, 'rec-b.json')];
    const run = (tag, out) => new Promise((resolve) => {
      const child = spawn(process.execPath, [worker, dbPath, tag, out, dir, 'rbar', '2'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (code) => resolve({ code, err }));
    });
    const res = await Promise.all([run('A', outs[0]), run('B', outs[1])]);
    for (const r of res) assert.equal(r.code, 0, `worker failed: ${r.err}`);
    const { readFileSync } = await import('node:fs');
    const a = JSON.parse(readFileSync(outs[0], 'utf8'));
    const b = JSON.parse(readFileSync(outs[1], 'utf8'));
    assert.equal(a.recovery.recovered + b.recovery.recovered, 1, `exactly one process recovered (A=${a.recovery.recovered}, B=${b.recovery.recovered})`);
    assert.equal(a.verifyCalls + b.verifyCalls, 1, `exactly one actual recovery verification (A=${a.verifyCalls}, B=${b.verifyCalls})`);
    const db = openPreparationDatabase(dbPath);
    const row = db.prepare("SELECT * FROM preparations WHERE preparation_id = 'cross-orphan'").get();
    assert.equal(row.status, PREPARATION_STATES.READY);
    assert.ok(row.fencing_token > 1, 'fencing token advanced');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM preparations WHERE status IN ('RECEIVED','VALIDATING','QUEUED','PREPARING')").get().c, 0);
    db.close();
  } finally { cleanup(); }
});
