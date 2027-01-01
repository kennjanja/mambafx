// Phase 4.4.1 — Operator authorization boundary tests (C2).
//
// Phase 4.4.1 REMOVED the public authenticator-installation path entirely.
// Operator approval is DISABLED pending genuine human authentication: there
// is no application-callable function that installs, registers or replaces an
// authenticator, no caller-supplied callback / role / identity object can
// establish operator identity, isOperatorApprovalEnabled() always returns
// false, and both arm() and authorizeOperatorApproval() fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as executionSafetyModule from '../../src/execution/executionSafety.mjs';
import { ExecutionSafety, isOperatorApprovalEnabled } from '../../src/execution/executionSafety.mjs';

function env() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-p44-op-'));
  return {
    dir,
    persistence: {
      dbPath: join(dir, 'executions.sqlite3'),
      journalDir: join(dir, 'journal'),
      authStatePath: join(dir, 'auth_state.json'),
    },
  };
}
function makeInst(id, over = {}) {
  return {
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 120000).toISOString(), ...over,
  };
}
// Fabricated 'identities' that arbitrary code might try to present.
const FABRICATED_PROOFS = [
  null, undefined, {}, 'operator', 'op-1',
  { operatorId: 'op-1' },
  { operatorId: 'fake', authenticated: true, role: 'admin' },
  Object.freeze({ __testAuthenticatedOperator: true }),
  { verify: () => ({ operatorId: 'attacker' }) },
  { operatorId: 'op-1', verify: () => ({ operatorId: 'op-1' }) },
];
async function readySafety(opts = {}) {
  const { persistence } = env();
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO', ...opts });
  await safety.initializeAndRecover();
  return { safety, persistence };
}

test('no application-callable authenticator installation function exists', () => {
  assert.equal('installOperatorAuthenticator' in executionSafetyModule, false);
  assert.equal(typeof executionSafetyModule.installOperatorAuthenticator, 'undefined');
  assert.equal(typeof executionSafetyModule.createOperatorControl, 'undefined');
  assert.equal(typeof executionSafetyModule.isTrustedOperatorToken, 'undefined');
  assert.equal(typeof executionSafetyModule.registerTrustedOperatorToken, 'undefined');
  assert.equal(typeof globalThis.installOperatorAuthenticator, 'undefined');
});

test('the execution barrel does not expose an authenticator registration API', async () => {
  const barrel = await import('../../src/execution/index.mjs');
  assert.equal('installOperatorAuthenticator' in barrel, false);
  assert.equal('createOperatorControl' in barrel, false);
  assert.equal('registerTrustedOperatorToken' in barrel, false);
  assert.equal('setOperatorIdentityVerifier' in barrel, false);
  assert.equal('AuthorizationPolicy' in barrel, false);
  assert.equal(typeof barrel.isOperatorApprovalEnabled, 'function');
});

test('an arbitrary module cannot enable operator approval', async () => {
  const { safety } = await readySafety();
  assert.equal(safety.isReady(), true);
  const before = Object.keys(executionSafetyModule).sort();
  assert.equal(safety.setOperatorIdentityVerifier, undefined);
  assert.equal(safety.installOperatorAuthenticator, undefined);
  assert.equal(safety.registerTrustedOperatorToken, undefined);
  assert.equal(typeof safety.verifyOperatorIdentity, 'undefined');
  assert.equal(isOperatorApprovalEnabled(), false);
  assert.deepEqual(Object.keys(executionSafetyModule).sort(), before);
  safety.shutdown();
});

test('fabricated operator objects cannot authorize execution', async () => {
  const { safety } = await readySafety();
  assert.equal(safety.isReady(), true);
  let i = 0;
  for (const proof of FABRICATED_PROOFS) {
    assert.equal(safety.authorizeOperatorApproval(makeInst('FAB-' + (i++)), proof), null);
  }
  safety.shutdown();
});

test('authorizeOperatorApproval() returns no grant while authentication is unavailable', async () => {
  const { safety } = await readySafety();
  assert.equal(safety.authorizeOperatorApproval(makeInst('X-1'), null), null);
  assert.equal(safety.authorizeOperatorApproval(makeInst('X-2'), { operatorId: 'op-1' }), null);
  assert.equal(safety.authorizeOperatorApproval(makeInst('X-3')), null);
  assert.equal(safety.getStatus().armed, false);
  assert.equal(safety.getStatus().authorizationState, 'DISARMED');
  safety.shutdown();
});

test('arm() cannot activate execution authorization', async () => {
  const { safety } = await readySafety();
  assert.equal(safety.arm('operator'), false);
  assert.equal(safety.arm('operator', { operatorId: 'op-1' }), false);
  assert.equal(safety.arm('operator', { authenticated: true }), false);
  assert.equal(safety.getStatus().armed, false);
  assert.equal(safety.getStatus().authorizationState, 'DISARMED');
  assert.equal(safety.getStatus().generation, 0);
  safety.shutdown();
});

test('startup remains DISARMED (fresh instance, and across restart)', async () => {
  const { persistence } = env();
  const s1 = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  const rec = await s1.initializeAndRecover();
  assert.equal(rec.ready, true);
  assert.equal(s1.getStatus().armed, false);
  assert.equal(s1.getStatus().authorizationState, 'DISARMED');
  s1.shutdown();
  const s2 = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  await s2.initializeAndRecover();
  assert.equal(s2.getStatus().armed, false);
  assert.equal(s2.getStatus().authorizationState, 'DISARMED');
  assert.equal(isOperatorApprovalEnabled(), false);
  s2.shutdown();
});

test('authorized autonomous execution is unreachable while DISARMED (REAL still rejected)', async () => {
  const { persistence } = env();
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'REAL' });
  await safety.initializeAndRecover();
  assert.equal(safety.getStatus().armed, false);
  const inst = makeInst('X-real');
  assert.equal(safety.authorizeAutonomous(inst), null);
  assert.equal(safety.authorizeOperatorApproval(inst, { operatorId: 'op-1' }), null);
  safety.shutdown();
});

test('deduplicator-backed capability cannot be bypassed for an UNCERTAIN instruction', async () => {
  const { persistence } = env();
  const { ExecutionJournal } = await import('../../src/execution/journal/executionJournal.mjs');
  const { ExecutionRepository } = await import('../../src/execution/persistence/executionRepository.mjs');
  const j = new ExecutionJournal(persistence.journalDir);
  const store = new ExecutionRepository(persistence.dbPath);
  store.addInstruction(makeInst('I-unc'));
  store.updateExecution('I-unc', 'EXECUTION_UNCERTAIN', { state: 'EXECUTION_UNCERTAIN' });
  j.append('I-unc', 'execution_uncertain', 'EXECUTION_UNCERTAIN', {});
  store.close();
  const safety = new ExecutionSafety({ ...persistence, accountModeChecker: () => 'DEMO' });
  await safety.initializeAndRecover();
  assert.equal(safety.isReady(), false);
  assert.equal(safety.authorizeOperatorApproval(makeInst('I-unc'), { operatorId: 'op-1' }), null);
  safety.shutdown();
});
