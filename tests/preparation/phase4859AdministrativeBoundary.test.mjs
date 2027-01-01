// Phase 4.8.5.9 - administrative mutation boundary hardening (LOW-1) and
// strengthened source-level mutation guard (LOW-2).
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
  ADMINISTRATIVE_TRANSITIONS,
  ADMIN_FORBIDDEN_TARGETS,
  isAdministrativeTransition,
} from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { initializePreparationSubsystem } from '../../src/preparation/lifecycle/preparationLifecycle.mjs';
import { PREPARATION_STATES, PreparationRecordError } from '../../src/preparation/models/preparationRecord.mjs';
import { validateInstruction } from '../../src/preparation/models/instructionSchema.mjs';
import { scanForProhibitedAliases } from './_mutationScanner.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-4859', strategy_id: 'LDPE_DIGIT_MATCH', symbol: '1HZ10V',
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
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep4859-'));
  return { dir, dbPath: join(dir, 'preparation.sqlite'), cleanup: () => rmTolerant(dir) };
}

/** Seed a PREPARING/QUEUED record with a valid lease + fencing token. */
function seedRecord(repo, { preparation_id = 'prep-1', status = 'PREPARING', token = 7, leaseOwner = 'OWNER-A', leaseExpiryMs = NOW + 60000, over = {} } = {}) {
  const norm = validateInstruction(baseInstruction(over), { now: NOW });
  return repo.insertRecord({
    preparation_id, instruction_id: norm.instruction_id, strategy_id: norm.strategy_id,
    generation: 1, normalized_instruction: norm,
    configuration_fingerprint: norm.configuration_fingerprint,
    status, created_at: NOW_ISO, updated_at: NOW_ISO,
    expires_at: norm.expires_at || null,
    lease_owner_id: leaseOwner, lease_acquired_at: NOW_ISO,
    lease_expires_at: new Date(leaseExpiryMs).toISOString(), fencing_token: token,
  });
}

function rawRow(db, id) {
  return db.prepare('SELECT * FROM preparations WHERE preparation_id = ?').get(id);
}

// ===========================================================================
// LOW-1 - administrative transition allow-list
// ===========================================================================

test('LOW-1: ADMINISTRATIVE_TRANSITIONS is explicit and narrow (only READY -> STALE)', () => {
  assert.deepEqual(Object.keys(ADMINISTRATIVE_TRANSITIONS), [PREPARATION_STATES.READY]);
  assert.deepEqual([...ADMINISTRATIVE_TRANSITIONS[PREPARATION_STATES.READY]], [PREPARATION_STATES.STALE]);
  assert.equal(isAdministrativeTransition(PREPARATION_STATES.PREPARING, PREPARATION_STATES.READY), false);
  assert.equal(isAdministrativeTransition(PREPARATION_STATES.READY, PREPARATION_STATES.READY), false);
  for (const forbidden of [PREPARATION_STATES.READY, PREPARATION_STATES.NOT_READY, PREPARATION_STATES.FAILED]) {
    assert.ok(ADMIN_FORBIDDEN_TARGETS.includes(forbidden), `${forbidden} is a forbidden administrative target`);
  }
});

test('LOW-1: adminUpdateStatus cannot publish READY on a valid-lease PREPARING record (direct call + evidence)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seedRecord(repo, { preparation_id: 'probe', status: PREPARATION_STATES.PREPARING, token: 7 });
    const before = rawRow(db, 'probe');
    const evidence = { banner: 'FORGED', verified_at: NOW_ISO, checks: [{ check: 'symbol', ok: true, expected: '1HZ10V', observed: '1HZ10V' }], evidence: { forged: true } };
    assert.throws(
      () => repo.adminUpdateStatus('probe', PREPARATION_STATES.READY, { readiness_evidence: evidence }),
      (err) => err instanceof PreparationRecordError && ['administrative_transition_forbidden', 'administrative_evidence_forbidden'].includes(err.reason),
    );
    // Status remains PREPARING; evidence remains null; token and lease owner unchanged.
    const after = rawRow(db, 'probe');
    assert.equal(after.status, PREPARATION_STATES.PREPARING);
    assert.equal(after.readiness_evidence_json, null);
    assert.equal(after.fencing_token, before.fencing_token);
    assert.equal(after.lease_owner_id, before.lease_owner_id);
    assert.equal(after.lease_expires_at, before.lease_expires_at);

    // Same attempt WITHOUT evidence must still be refused (allow-list).
    assert.throws(
      () => repo.adminUpdateStatus('probe', PREPARATION_STATES.READY),
      (err) => err instanceof PreparationRecordError && err.reason === 'administrative_transition_forbidden',
    );
    assert.equal(rawRow(db, 'probe').status, PREPARATION_STATES.PREPARING);
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: every administrative alias and admin method refuses READY publication', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const attempts = [
      ['adminUpdateStatus', () => repo.adminUpdateStatus('probe', PREPARATION_STATES.READY)],
      ['updateStatus alias', () => repo.updateStatus('probe', PREPARATION_STATES.READY)],
      ['adminUpdateStatus + evidence', () => repo.adminUpdateStatus('probe', PREPARATION_STATES.READY, { readiness_evidence: { banner: 'X' } })],
    ];
    for (const [label, fn] of attempts) {
      seedRecord(repo, { preparation_id: 'probe', status: PREPARATION_STATES.QUEUED, token: 7, over: { instruction_id: 'INSTR-ALIAS' } });
      assert.throws(fn, (err) => err instanceof PreparationRecordError, `${label} must refuse READY`);
      const cur = rawRow(db, 'probe');
      assert.equal(cur.status, PREPARATION_STATES.QUEUED, `${label} left status unchanged`);
      assert.equal(cur.readiness_evidence_json, null, `${label} did not write evidence`);
      db.prepare('DELETE FROM preparations WHERE preparation_id = ?').run('probe');
    }
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: administrative operations refuse NOT_READY and FAILED publication', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    for (const target of [PREPARATION_STATES.NOT_READY, PREPARATION_STATES.FAILED, PREPARATION_STATES.RECEIVED, PREPARATION_STATES.VALIDATING, PREPARATION_STATES.QUEUED, PREPARATION_STATES.PREPARING]) {
      seedRecord(repo, { preparation_id: 'probe', status: PREPARATION_STATES.QUEUED, token: 7, over: { instruction_id: `INSTR-${target}` } });
      if (target === PREPARATION_STATES.QUEUED) {
        // identical-state is an idempotent no-op; skip that case
        db.prepare('DELETE FROM preparations WHERE preparation_id = ?').run('probe');
        continue;
      }
      assert.throws(
        () => repo.adminUpdateStatus('probe', target),
        (err) => err instanceof PreparationRecordError && ['administrative_transition_forbidden', 'invalid_transition'].includes(err.reason),
        `admin -> ${target} must be refused`,
      );
      assert.equal(rawRow(db, 'probe').status, PREPARATION_STATES.QUEUED, `admin -> ${target} left status unchanged`);
      db.prepare('DELETE FROM preparations WHERE preparation_id = ?').run('probe');
    }
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: administrative evidence injection is refused (cannot manufacture verification evidence)', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seedRecord(repo, { preparation_id: 'ev', status: PREPARATION_STATES.READY, token: 7 });
    // Valid administrative edge is READY -> STALE; evidence option is still refused.
    assert.throws(
      () => repo.adminUpdateStatus('ev', PREPARATION_STATES.STALE, { readiness_evidence: { banner: 'FORGED' } }),
      (err) => err instanceof PreparationRecordError && err.reason === 'administrative_evidence_forbidden',
    );
    assert.equal(rawRow(db, 'ev').status, PREPARATION_STATES.READY, 'unchanged after refused evidence');
    // adminExpireRecord / adminCancelNonTerminal also refuse an evidence option.
    seedRecord(repo, { preparation_id: 'ev2', status: PREPARATION_STATES.PREPARING, token: 7, over: { instruction_id: 'INSTR-EV2' } });
    await assert.rejects(
      () => repo.adminExpireRecord('ev2', { readiness_evidence: { banner: 'FORGED' } }),
      (err) => err instanceof PreparationRecordError && err.reason === 'administrative_evidence_forbidden',
    );
    assert.throws(
      () => repo.adminCancelNonTerminal('ev2', { readiness_evidence: { banner: 'FORGED' } }),
      (err) => err instanceof PreparationRecordError && err.reason === 'administrative_evidence_forbidden',
    );
    assert.equal(rawRow(db, 'ev2').status, PREPARATION_STATES.PREPARING);
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: administrative operations cannot alter configuration/fingerprint, account_mode, fencing token or live lease', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seedRecord(repo, { preparation_id: 'imm', status: PREPARATION_STATES.READY, token: 9, leaseOwner: 'OWNER-A' });
    const before = rawRow(db, 'imm');
    const stale = repo.adminUpdateStatus('imm', PREPARATION_STATES.STALE, { now: '2030-01-01T00:00:00.000Z' });
    assert.equal(stale.status, PREPARATION_STATES.STALE);
    const after = rawRow(db, 'imm');
    assert.equal(after.configuration_fingerprint, before.configuration_fingerprint, 'fingerprint unchanged');
    assert.equal(after.normalized_instruction_json, before.normalized_instruction_json, 'normalized instruction unchanged');
    assert.equal(after.fencing_token, before.fencing_token, 'fencing token unchanged');
    assert.equal(after.lease_owner_id, before.lease_owner_id, 'lease owner unchanged');
    assert.equal(after.lease_expires_at, before.lease_expires_at, 'lease expiry unchanged');
    assert.equal(after.readiness_evidence_json, before.readiness_evidence_json, 'existing evidence preserved');

    // adminCancelNonTerminal / adminExpireRecord on a live-leased record: they clear
    // the lease on the terminal record (documented design) but NEVER change the
    // fencing token and never take ownership (they set owner to NULL, not to self).
    seedRecord(repo, { preparation_id: 'live', status: PREPARATION_STATES.PREPARING, token: 11, leaseOwner: 'OWNER-B', over: { instruction_id: 'INSTR-LIVE' } });
    const c = repo.adminCancelNonTerminal('live', { now: NOW_ISO });
    const liveAfter = rawRow(db, 'live');
    assert.equal(c.ok, true);
    assert.equal(liveAfter.status, PREPARATION_STATES.CANCELLED);
    assert.equal(liveAfter.fencing_token, 11, 'fencing token not altered by admin cancel');
    assert.equal(liveAfter.lease_owner_id, null, 'lease cleared on terminal cancel (not transferred to caller)');
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: READY -> STALE administrative lifecycle (markStale + restart invalidation) remains functional', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seedRecord(repo, { preparation_id: 'r1', status: PREPARATION_STATES.READY, token: 1, leaseOwner: null, over: { instruction_id: 'INSTR-R1' } });
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const stale = manager.markStale('r1');
    assert.equal(stale.status, PREPARATION_STATES.STALE);
    assert.equal(rawRow(db, 'r1').status, PREPARATION_STATES.STALE);
    await manager.close();

    // Restart invalidation via the lifecycle path still works.
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const r = await sub.manager.requestPreparation(baseInstruction({ instruction_id: 'INSTR-R2' }));
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    await sub.close('restart');
    const again = initializePreparationSubsystem({ dbPath, now: () => NOW });
    assert.ok(again.restartInvalidated >= 1);
    assert.equal(again.repository.getById(r.preparation.preparation_id).status, PREPARATION_STATES.STALE);
    await again.close('restart');
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: valid administrative cancellation and expiry remain functional; terminal rules preserved', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    // Cancel a non-terminal record (direct admin method).
    seedRecord(repo, { preparation_id: 'c1', status: PREPARATION_STATES.QUEUED, token: 1, over: { instruction_id: 'INSTR-C1' } });
    const cancelled = repo.adminCancelNonTerminal('c1', { now: NOW_ISO });
    assert.equal(cancelled.ok, true);
    assert.equal(rawRow(db, 'c1').status, PREPARATION_STATES.CANCELLED);
    // Idempotent repeated cancel.
    assert.equal(repo.adminCancelNonTerminal('c1', { now: NOW_ISO }).idempotent, true);
    // Expire a non-terminal record.
    seedRecord(repo, { preparation_id: 'e1', status: PREPARATION_STATES.QUEUED, token: 1, over: { instruction_id: 'INSTR-E1' } });
    const expired = await repo.adminExpireRecord('e1', { now: NOW_ISO });
    assert.equal(expired.ok, true);
    assert.equal(rawRow(db, 'e1').status, PREPARATION_STATES.EXPIRED);
    // Terminal records remain terminal under every administrative alias.
    for (const terminal of [PREPARATION_STATES.CANCELLED, PREPARATION_STATES.EXPIRED, PREPARATION_STATES.FAILED, PREPARATION_STATES.NOT_READY]) {
      seedRecord(repo, { preparation_id: `t-${terminal}`, status: terminal, token: 1, over: { instruction_id: `INSTR-T-${terminal}` } });
      for (const to of [PREPARATION_STATES.READY, PREPARATION_STATES.FAILED, PREPARATION_STATES.CANCELLED, PREPARATION_STATES.EXPIRED, PREPARATION_STATES.STALE, PREPARATION_STATES.QUEUED, PREPARATION_STATES.PREPARING]) {
        if (to === terminal) continue;
        assert.throws(
          () => repo.updateStatus(`t-${terminal}`, to),
          (err) => err instanceof PreparationRecordError && ['invalid_transition', 'administrative_transition_forbidden'].includes(err.reason),
          `${terminal} -> ${to} via admin alias must be rejected`,
        );
        assert.equal(rawRow(db, `t-${terminal}`).status, terminal, `${terminal} unchanged`);
      }
      // adminExpireRecord on a terminal is refused (terminal).
      if (terminal !== PREPARATION_STATES.EXPIRED) {
        const r = await repo.adminExpireRecord(`t-${terminal}`, { now: NOW_ISO });
        assert.equal(r.ok, false, `adminExpireRecord refuses terminal ${terminal}`);
      }
      // adminCancelNonTerminal on a terminal is refused.
      if (terminal !== PREPARATION_STATES.CANCELLED) {
        const r = repo.adminCancelNonTerminal(`t-${terminal}`, { now: NOW_ISO });
        assert.equal(r.ok, false, `adminCancelNonTerminal refuses terminal ${terminal}`);
      }
    }
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: owner-fenced READY publication still works, wrong token still rejected, evidence persisted', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    seedRecord(repo, { preparation_id: 'own', status: PREPARATION_STATES.PREPARING, token: 7 });
    // Wrong token cannot publish READY.
    const wrong = await repo.updateStatusFenced('own', PREPARATION_STATES.READY, { fencing_token: 6, readiness_evidence: { banner: 'FORGED' } });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.reason, 'ownership_lost');
    assert.equal(rawRow(db, 'own').status, PREPARATION_STATES.PREPARING);
    assert.equal(rawRow(db, 'own').readiness_evidence_json, null);
    // Correct token publishes READY and persists the verifier-produced evidence.
    const evidence = { banner: 'MOCK_READINESS_ONLY', verified_at: NOW_ISO, checks: [{ check: 'symbol', ok: true }], evidence: { mock: true } };
    const right = await repo.updateStatusFenced('own', PREPARATION_STATES.READY, { fencing_token: 7, readiness_evidence: evidence });
    assert.equal(right.ok, true);
    assert.equal(rawRow(db, 'own').status, PREPARATION_STATES.READY);
    assert.deepEqual(JSON.parse(rawRow(db, 'own').readiness_evidence_json), evidence);
    assert.equal(rawRow(db, 'own').lease_owner_id, null, 'lease released on terminal READY');
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: end-to-end owner READY publication via manager still works', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new PreparationRepository(db);
    const manager = new PreparationManager({ repository: repo, now: () => NOW });
    const r = await manager.requestPreparation(baseInstruction());
    assert.equal(r.preparation.status, PREPARATION_STATES.READY);
    const row = rawRow(db, r.preparation.preparation_id);
    assert.equal(row.status, PREPARATION_STATES.READY);
    assert.ok(row.readiness_evidence_json, 'verifier evidence persisted');
    assert.equal(row.preparation_ready_means, undefined); // public projection only
    await manager.close();
    db.close();
  } finally { cleanup(); }
});

test('LOW-1: valid cancellation via manager still works', async () => {
  const { dbPath, cleanup } = tmpDb();
  try {
    const sub = initializePreparationSubsystem({ dbPath, now: () => NOW });
    const r = await sub.manager.requestPreparation(baseInstruction());
    const c = sub.manager.cancelPreparation(r.preparation.preparation_id);
    assert.equal(c.ok, true);
    assert.equal(c.status, PREPARATION_STATES.CANCELLED);
    assert.equal(sub.repository.getById(r.preparation.preparation_id).status, PREPARATION_STATES.CANCELLED);
    await sub.close('shutdown');
  } finally { cleanup(); }
});

// ===========================================================================
// LOW-2 - strengthened source-level mutation guard
// ===========================================================================

function listProductionFiles() {
  const SRC = join(REPO_ROOT, 'src', 'preparation');
  const out = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith('.mjs') && !full.endsWith('preparationRepository.mjs')) out.push(full);
    }
  })(SRC);
  return out;
}

test('LOW-2 static guard: production preparation modules contain no unfenced administrative alias usage', () => {
  const violations = [];
  for (const file of listProductionFiles()) {
    const src = readFileSync(file, 'utf8');
    for (const hit of scanForProhibitedAliases(src)) {
      violations.push({ file: file.replace(REPO_ROOT, ''), name: hit.name, form: hit.form });
    }
  }
  assert.deepEqual(violations, [], `unfenced administrative alias usage found: ${JSON.stringify(violations, null, 2)}`);
});

// --- fixtures proving the scanner detects every prohibited form ---

test('LOW-2 fixtures: direct property call is detected', () => {
  assert.ok(scanForProhibitedAliases('repo.updateStatus(id, "READY");').length >= 1);
  assert.ok(scanForProhibitedAliases('this._repository.expireRecord(id);').length >= 1);
  assert.ok(scanForProhibitedAliases('mgr.cancelActiveOrReady(id);').length >= 1);
});

test('LOW-2 fixtures: destructured call is detected', () => {
  assert.ok(scanForProhibitedAliases('const { updateStatus } = repo; updateStatus(id, to);').length >= 1);
  assert.ok(scanForProhibitedAliases('const { expireRecord: mut } = repo; mut(id);').length >= 1);
});

test('LOW-2 fixtures: aliased call is detected', () => {
  assert.ok(scanForProhibitedAliases('const mutate = repo.updateStatus; mutate(id);').length >= 1);
  assert.ok(scanForProhibitedAliases('const m = repo.cancelActiveOrReady; m(id);').length >= 1);
});

test('LOW-2 fixtures: bound method is detected', () => {
  assert.ok(scanForProhibitedAliases('const f = repo.expireRecord.bind(repo); f(id);').length >= 1);
});

test('LOW-2 fixtures: bracket notation and string-literal bracket notation are detected', () => {
  assert.ok(scanForProhibitedAliases('repo["updateStatus"](id, to);').length >= 1);
  assert.ok(scanForProhibitedAliases("repo['expireRecord'](id);").length >= 1);
  assert.ok(scanForProhibitedAliases('repo[`cancelActiveOrReady`](id);').length >= 1);
});

test('LOW-2 fixtures: imported alias / re-export is detected', () => {
  assert.ok(scanForProhibitedAliases('import { updateStatus as mutate } from "./x.mjs"; mutate(id);').length >= 1);
  assert.ok(scanForProhibitedAliases('export { expireRecord } from "./x.mjs";').length >= 1);
  assert.ok(scanForProhibitedAliases('const x = 1; export const y = { cancelActiveOrReady };').length >= 1);
});

test('LOW-2 fixtures: comments and string literals containing prohibited text are NOT flagged', () => {
  assert.equal(scanForProhibitedAliases('// repo.updateStatus(id, "READY") is forbidden here').length, 0);
  assert.equal(scanForProhibitedAliases('/* repo.expireRecord(id) */ const x = 1;').length, 0);
  assert.equal(scanForProhibitedAliases('const message = "updateStatus is an alias";').length, 0);
  assert.equal(scanForProhibitedAliases('const msg = `use adminUpdateStatus, not updateStatus`;').length, 0);
  assert.equal(scanForProhibitedAliases('console.log("expireRecord");').length, 0);
});

test('LOW-2 fixtures: approved explicit administrative method calls remain allowed', () => {
  assert.equal(scanForProhibitedAliases('await repo.adminUpdateStatus(id, STATUS.STALE);').length, 0);
  assert.equal(scanForProhibitedAliases('await repo.adminExpireRecord(id, opts);').length, 0);
  assert.equal(scanForProhibitedAliases('repo.adminCancelNonTerminal(id, opts);').length, 0);
  assert.equal(scanForProhibitedAliases('await repo.updateStatusFenced(id, to, { fencing_token });').length, 0);
  assert.equal(scanForProhibitedAliases('await repo.expireIfOwned(id, { fencing_token });').length, 0);
});

test('LOW-2 fixtures: identifier use inside a template-literal expression is detected', () => {
  assert.ok(scanForProhibitedAliases('const s = `${repo.updateStatus(id, to)}`;').length >= 1);
});

// ===========================================================================
// LOW-1 via the public barrel (index.mjs exports PreparationRepository)
// ===========================================================================

test('LOW-1: the barrel-exported PreparationRepository cannot publish READY administratively', async () => {
  const { PreparationRepository: BarrelRepo } = await import('../../src/preparation/index.mjs');
  const { dbPath, cleanup } = tmpDb();
  try {
    const db = openPreparationDatabase(dbPath);
    const repo = new BarrelRepo(db);
    seedRecord(repo, { preparation_id: 'barrel', status: PREPARATION_STATES.PREPARING, token: 7 });
    assert.throws(
      () => repo.adminUpdateStatus('barrel', PREPARATION_STATES.READY, { readiness_evidence: { banner: 'FORGED' } }),
      (err) => err instanceof PreparationRecordError && ['administrative_transition_forbidden', 'administrative_evidence_forbidden'].includes(err.reason),
    );
    const row = rawRow(db, 'barrel');
    assert.equal(row.status, PREPARATION_STATES.PREPARING);
    assert.equal(row.readiness_evidence_json, null);
    assert.equal(row.fencing_token, 7);
    db.close();
  } finally { cleanup(); }
});
