// Phase 4.9 (Workstream E) - Execution persistence initialization WITHOUT activation.
// Persistence under the canonical data dir is initialized, but execution stays
// DISARMED: no grants, no arming, no authorization, REAL refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bootstrapExecutionSubsystem, getExecutionReadiness, shutdownExecutionSubsystem,
  EXECUTION_READINESS,
} from '../../src/execution/lifecycle/serverStartup.mjs';
import { isOperatorApprovalEnabled, createExecutionSafety } from '../../src/execution/executionSafety.mjs';

// Phase 4.9.3 F-03: bounded cleanup retries (5 x 100 ms) - Windows briefly holds SQLite WAL/SHM handles.
async function rmTolerant(dir) { for (let i = 0; i < 5; i += 1) { try { rmSync(dir, { recursive: true, force: true }); return; } catch { await new Promise((r) => setTimeout(r, 100)); } } }
function persistPaths(dir) {
  return { persistence: { dbPath: join(dir, 'execution.sqlite'), journalDir: join(dir, 'execution-journal') } };
}

test('E1: canonical persistence initializes and execution infrastructure reports READY while DISARMED', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-e1-'));
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'execution-journal'), { recursive: true });
    const snap = await bootstrapExecutionSubsystem(persistPaths(dir));
    assert.equal(snap.ok, true, 'bootstrap should succeed with persistence: ' + JSON.stringify(snap && snap.error));
    const ready = getExecutionReadiness();
    assert.equal(ready.readiness, EXECUTION_READINESS.READY, 'infrastructure readiness after persistence init');
    // DISARMED boundary: readiness is NOT authorization.
    assert.equal(ready.safety.armed, false, 'must remain DISARMED');
    assert.equal(ready.safety.authorizationState, 'DISARMED');
    assert.equal(isOperatorApprovalEnabled(), false, 'operator approval remains disabled');
    shutdownExecutionSubsystem();
  } finally { await rmTolerant(dir); }
});

test('E2: persistence is not activation - safety.arm() returns false, no grant can be minted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-e2-'));
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'execution-journal'), { recursive: true });
    await bootstrapExecutionSubsystem(persistPaths(dir));
    const safety = createExecutionSafety({ dbPath: join(dir, 'execution.sqlite'), journalDir: join(dir, 'execution-journal') });
    await safety.initializeAndRecover();
    assert.equal(safety.arm('operator', { any: 'proof' }), false, 'arm() must always return false');
    assert.equal(safety.authorizeOperatorApproval({}), null, 'operator approval must yield no grant');
    const status = safety.getStatus();
    assert.equal(status.armed, false, 'armed must remain false after persistence init');
    assert.equal(status.authorizationState, 'DISARMED');
    safety.shutdown();
    shutdownExecutionSubsystem();
  } finally { await rmTolerant(dir); }
});

test('E3: server.js wires canonical execution persistence under paths.dataDir without any account-mode checker', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.ok(src.includes("join(paths.dataDir, 'execution.sqlite')"), 'must use canonical data dir for execution db');
  assert.ok(src.includes("join(paths.dataDir, 'execution-journal')"), 'must use canonical data dir for journal');
  assert.ok(src.includes('persistence: { dbPath: __execDbPath, journalDir: __execJournalDir }'), 'must pass persistence options to bootstrap');
  // No account-mode checker / no fake DEMO inference.
  assert.ok(!/accountModeChecker\s*:\s*\(\)\s*=>\s*'DEMO'/.test(src), 'must not forge a DEMO account-mode checker');
  assert.ok(!src.includes('accountModeChecker'), 'server must not claim account-mode verification');
});

test('E4: shutdownExecutionSubsystem releases persistence resources and resets live state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-e4-'));
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'execution-journal'), { recursive: true });
    await bootstrapExecutionSubsystem(persistPaths(dir));
    assert.equal(getExecutionReadiness().readiness, EXECUTION_READINESS.READY);
    shutdownExecutionSubsystem();
    const after = getExecutionReadiness();
    assert.equal(after.readiness, EXECUTION_READINESS.NOT_READY, 'shutdown must drop readiness');
  } finally { await rmTolerant(dir); }
});