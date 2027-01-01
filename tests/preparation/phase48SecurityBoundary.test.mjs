// Phase 4.8 - Category 1 preparation security boundary tests.
//
// Static import-boundary scan + behavioral assertions proving the preparation
// subsystem cannot reach privileged execution capability. No Deriv, no
// Playwright, no live browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import * as prep from '../../src/preparation/index.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { FORBIDDEN_RECORD_FIELDS, PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PREP_ROOT = join(__dirname, '..', '..', 'src', 'preparation');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const FORBIDDEN_IMPORTS = [
  'executionSafety',
  'authorizationPolicy',
  'playwright',
  'playwright-core',
  'chromium',
  'puppeteer',
  'purchaseGate',
  'satInstructionClient',
  'satSignalBridge',
  'satProxy',
  'derivExecution',
  'src/execution/',
  "../execution/",
];

const NOW = Date.parse('2026-01-02T00:00:00.000Z');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-SEC', strategy_id: 'S', symbol: '1HZ10V',
    contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 },
    duration: 1, duration_unit: 't', stake: 5, currency: 'USD',
    account_mode: 'DEMO', created_at: '2026-01-01T00:00:00.000Z', ...over,
  };
}

function makeManager() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-prep-sec-'));
  const db = openPreparationDatabase(join(dir, 'prep.sqlite'));
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({ repository: repo, now: () => NOW });
  return manager;
}

// ---------- Static import boundary ----------
test('Security: preparation modules import no privileged/execution/Playwright module', () => {
  const files = walk(PREP_ROOT);
  assert.ok(files.length >= 8, 'preparation modules present');
  const violations = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    // Find import/from/dynamic import specifiers.
    const specifiers = [];
    const importRe = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
    let m;
    while ((m = importRe.exec(src)) !== null) specifiers.push(m[1]);
    for (const spec of specifiers) {
      for (const forbidden of FORBIDDEN_IMPORTS) {
        if (spec.includes(forbidden)) {
          violations.push({ file: file.replace(PREP_ROOT, 'src/preparation'), spec, forbidden });
        }
      }
    }
  }
  assert.deepEqual(violations, [], 'no forbidden imports in preparation modules');
});

test('Security: preparation modules do not reference ExecutionSafety/authorize/grant symbols', () => {
  const files = walk(PREP_ROOT);
  const badPatterns = [
    /ExecutionSafety/,
    /authorizeAutonomous/,
    /authorizeOperatorApproval/,
    /permitsSubmission/,
    /markDispatched/,
    /createExecutionSafety/,
    /handOffPrivilegedControl/,
    /new\s+WebSocket/,
    /\.send\s*\(\s*\{\s*(buy|proposal)/,
  ];
  const hits = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    // Strip block/line comments so documentation references don't false-positive.
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    for (const re of badPatterns) {
      if (re.test(stripped)) hits.push({ file: file.replace(PREP_ROOT, 'src/preparation'), pattern: String(re) });
    }
  }
  assert.deepEqual(hits, [], 'no privileged symbol usage in preparation modules');
});

// ---------- Behavioral security boundaries ----------
test('Security 1: preparation barrel exposes no authority/execution function', () => {
  const names = Object.keys(prep);
  for (const name of names) {
    assert.ok(!/authorize/i.test(name), `no authorize export: ${name}`);
    assert.ok(!/arm/i.test(name), `no arm export: ${name}`);
    assert.ok(!/grant/i.test(name), `no grant export: ${name}`);
    assert.ok(!/executionSafety/i.test(name), `no ExecutionSafety export: ${name}`);
    assert.ok(!/purchase/i.test(name.replace('PREPARATION', '')), `no purchase export: ${name}`);
  }
});

test('Security 2: manager has no purchase/authorize method', () => {
  const manager = makeManager();
  for (const forbidden of ['purchase', 'execute', 'authorize', 'arm', 'submitExecution', 'mintGrant']) {
    assert.equal(typeof manager[forbidden], 'undefined', `manager.${forbidden} must not exist`);
  }
});

test('Security 3: preparation record never contains grant/capability fields (public projection)', async () => {
  const manager = makeManager();
  const res = await manager.requestPreparation(baseInstruction());
  const rec = res.preparation;
  for (const f of FORBIDDEN_RECORD_FIELDS) {
    assert.ok(!Object.prototype.hasOwnProperty.call(rec, f), `record must not have ${f}`);
  }
  // Explicit semantic reminder present.
  assert.equal(rec.preparation_ready_means, 'configuration_verified_only_not_execution_authorized');
});

test('Security 4: READY preparation is not an authorization artifact', async () => {
  const manager = makeManager();
  const res = await manager.requestPreparation(baseInstruction());
  assert.equal(res.preparation.status, PREPARATION_STATES.READY);
  // The public projection exposes no grant/capability/token field.
  const keys = Object.keys(res.preparation);
  assert.ok(!keys.some((k) => /grant|capabilit|authoriz|token|lock/i.test(k)));
});

test('Security 5: different fingerprints are not treated as equivalent (generation/history)', async () => {
  const manager = makeManager();
  const r1 = await manager.requestPreparation(baseInstruction());
  const r2 = await manager.requestPreparation(baseInstruction({ stake: 6 }));
  assert.notEqual(r1.preparation.configuration_fingerprint, r2.preparation.configuration_fingerprint);
  assert.equal(r2.preparation.generation, 2);
});

test('Security 6: stale preparation is not READY', async () => {
  const manager = makeManager();
  const r = await manager.requestPreparation(baseInstruction());
  const stale = manager.markStale(r.preparation.preparation_id);
  assert.equal(stale.status, 'STALE');
  assert.notEqual(stale.status, 'READY');
});

test('Security 7: wrong generation is not current (manager keeps latest generation)', async () => {
  const manager = makeManager();
  const r1 = await manager.requestPreparation(baseInstruction());
  await manager.requestPreparation(baseInstruction({ stake: 7 }));
  // The first record remains generation 1 (historical); the manager's latest query is gen 2.
  assert.equal(r1.preparation.generation, 1);
  const history = manager.getHistory();
  assert.ok(history.some((h) => h.generation === 2));
});

test('Security 8: REAL account mode never yields READY (readiness refuses)', async () => {
  const manager = makeManager();
  const res = await manager.requestPreparation(baseInstruction({ account_mode: 'REAL' }));
  assert.equal(res.preparation.status, 'NOT_READY');
});

test('Security 9: persisted READY becomes STALE on restart invalidation', async () => {
  const manager = makeManager();
  const res = await manager.requestPreparation(baseInstruction());
  assert.equal(res.preparation.status, 'READY');
  const invalidated = manager.invalidateReadyOnRestart();
  assert.equal(invalidated, 1);
  assert.equal(manager.getPreparation(res.preparation.preparation_id).status, 'STALE');
});

test('Security 10: startup DISARMED / UNCERTAIN no-retry properties are not touched by preparation', async () => {
  // Preparation exports neither execution state nor a retry/uncertain path.
  assert.equal(PREPARATION_STATES.EXECUTION_UNCERTAIN, undefined);
  assert.equal(PREPARATION_STATES.DISARMED, undefined);
  const names = Object.keys(prep);
  assert.ok(!names.some((n) => /uncertain/i.test(n)), 'no UNCERTAIN concept in preparation');
  assert.ok(!names.some((n) => /disarm|arm/i.test(n)), 'no arm/disarm concept in preparation');
});