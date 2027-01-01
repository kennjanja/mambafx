// Phase 4.4 (C5) / 4.5.1 - Submission-lock ownership enforced at the
// authoritative policy/dispatch boundary.
//
// Phase 4.5.1 hardening:
//   * setOwnershipVerifier() was REMOVED. The authoritative SubmissionLock is
//     bound to the AuthorizationPolicy AT CONSTRUCTION (`submissionLock` opt).
//   * A policy constructed without a lock fails closed (no handle accepted).
//   * Grants carry private WeakSet provenance; foreign / forged / copied /
//     stale / reused grants are refused by permitsSubmission(), markDispatched()
//     and consume().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthorizationPolicy } from '../../src/execution/authorization/authorizationPolicy.mjs';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';
import { ExecutionSafety } from '../../src/execution/executionSafety.mjs';
function tmp() { return mkdtempSync(join(tmpdir(), 'mfx-p44-c5-')); }
function makeInst(id) {
  return {
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 120000).toISOString(),
  };
}
function policyWithLock() {
  const lock = new SubmissionLock('test');
  const p = new AuthorizationPolicy({
    statePath: join(tmp(), 'a.json'), accountModeChecker: () => 'DEMO', submissionLock: lock,
  });
  p.load();
  p.arm('operator');
  const grant = p.authorize(makeInst('C5-1'), () => () => true);
  return { lock, p, grant };
}
test('AuthorizationPolicy no longer exposes setOwnershipVerifier()', () => {
  const lock = new SubmissionLock('test');
  const p = new AuthorizationPolicy({
    statePath: join(tmp(), 'a.json'), accountModeChecker: () => 'DEMO', submissionLock: lock,
  });
  assert.equal(p.setOwnershipVerifier, undefined, 'setOwnershipVerifier must be removed');
  assert.equal(typeof p.permitsSubmission, 'function');
  assert.equal(typeof p.markDispatched, 'function');
});
test('direct policy-level permitsSubmission without a handle is rejected', () => {
  const { p, grant } = policyWithLock();
  assert.ok(grant);
  assert.equal(p.permitsSubmission(grant), false);          // no handle
  assert.equal(p.permitsSubmission(grant, null), false);
  assert.equal(p.permitsSubmission(grant, {}), false);       // forged handle
});
test('direct policy-level markDispatched without a handle is rejected', () => {
  const { p, grant } = policyWithLock();
  assert.equal(p.markDispatched(grant), false);
  assert.equal(p.markDispatched(grant, {}), false);
  assert.equal(p.hasDispatched('C5-1'), false);
});
test('a handle from another lock is rejected', async () => {
  const { p, grant } = policyWithLock();
  const other = new SubmissionLock('other');
  const otherHandle = await other.acquire();
  assert.equal(p.permitsSubmission(grant, otherHandle), false);
  assert.equal(p.markDispatched(grant, otherHandle), false);
  otherHandle.release();
});
test('a released handle is rejected', async () => {
  const { lock, p, grant } = policyWithLock();
  const h = await lock.acquire();
  assert.equal(p.permitsSubmission(grant, h), true); // valid live handle
  h.release();
  assert.equal(p.permitsSubmission(grant, h), false); // released handle rejected
  assert.equal(p.markDispatched(grant, h), false);
});
test('a valid live handle succeeds where authorization is otherwise valid', async () => {
  const { lock, p, grant } = policyWithLock();
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), true);
    assert.equal(p.markDispatched(grant, h), true);
  });
  assert.equal(p.hasDispatched('C5-1'), true);
});
test('policy constructed without a bound lock fails closed (no verifier install path)', () => {
  const p = new AuthorizationPolicy({ statePath: join(tmp(), 'a.json'), accountModeChecker: () => 'DEMO' });
  assert.equal(p.setOwnershipVerifier, undefined);
  p.load();
  p.arm('operator');
  const grant = p.authorize(makeInst('C5-2'), () => () => true);
  assert.ok(grant);
  const other = new SubmissionLock('unrelated');
  assert.equal(p.permitsSubmission(grant, { anything: true }), false);
  assert.equal(p.markDispatched(grant, { anything: true }), false);
});
test('a live handle from an unrelated lock cannot be used even for a genuine grant of a lockless policy', async () => {
  const p = new AuthorizationPolicy({ statePath: join(tmp(), 'a.json'), accountModeChecker: () => 'DEMO' });
  p.load();
  p.arm('operator');
  const grant = p.authorize(makeInst('C5-2b'), () => () => true);
  const other = new SubmissionLock('unrelated');
  await other.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), false);
    assert.equal(p.markDispatched(grant, h), false);
  });
});
test('ExecutionSafety: no authorization grant exists while operator approval is disabled, so ownership cannot admit one', async () => {
  const dir = tmp();
  const safety = new ExecutionSafety({
    dbPath: join(dir, 'e.sqlite3'), journalDir: join(dir, 'j'), authStatePath: join(dir, 'a.json'),
    accountModeChecker: () => 'DEMO',
  });
  await safety.initializeAndRecover();
  assert.equal(safety.isReady(), true);
  // Phase 4.4.1 (C2): approval disabled and arm() is a fail-closed no-op.
  assert.equal(safety.arm('operator'), false);
  assert.equal(safety.authorizeOperatorApproval(makeInst('C5-3'), { operatorId: 'op' }), null);
  assert.equal(safety.authorizeAutonomous(makeInst('C5-3')), null);
  // Ownership cannot admit any fabricated grant, even inside a live lock.
  const forged = { instruction_id: 'C5-3', generation: 0, mode: 'operator', expires_at: new Date(Date.now() + 60000) };
  assert.equal(safety.permitsSubmission(forged, null), false);
  safety.shutdown();
});
test('ExecutionSafety exposes no policy / lock internals and rejects forged handle', async () => {
  const dir = tmp();
  const safety = new ExecutionSafety({
    dbPath: join(dir, 'e.sqlite3'), journalDir: join(dir, 'j'), authStatePath: join(dir, 'a.json'),
    accountModeChecker: () => 'DEMO',
  });
  await safety.initializeAndRecover();
  assert.equal(safety._policy, undefined, 'private policy must not be reachable');
  assert.equal(safety.submissionLock, undefined, 'private lock must not be reachable');
  assert.equal(Object.keys(safety).length, 0, 'no public own enumerable state');
  assert.equal(safety.permitsSubmission({}, {}), false);
  assert.equal(safety.permitsSubmission({}, null), false);
  safety.shutdown();
});
test('two independently constructed policies cannot share grant provenance', () => {
  const lock = new SubmissionLock('shared');
  const p1 = new AuthorizationPolicy({ statePath: join(tmp(), 'a1.json'), accountModeChecker: () => 'DEMO', submissionLock: lock });
  const p2 = new AuthorizationPolicy({ statePath: join(tmp(), 'a2.json'), accountModeChecker: () => 'DEMO', submissionLock: lock });
  p1.load(); p1.arm('operator');
  p2.load(); p2.arm('operator');
  const grant = p1.authorize(makeInst('C5-4'), () => () => true);
  assert.ok(grant);
  // Same instruction, same lock, but a grant minted by p1 is NOT authoritative for p2.
  assert.equal(p2.permitsSubmission(grant, { fake: true }), false);
  return lock.withLock(async (h) => {
    assert.equal(p2.permitsSubmission(grant, h), false, 'foreign-policy grant must be refused even with a live lock handle');
    assert.equal(p2.markDispatched(grant, h), false);
    assert.equal(p2.consume(grant, 'C5-4', grant.fingerprint), false);
  });
});
