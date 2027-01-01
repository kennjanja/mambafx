// Phase 4.2 / 4.4.1 / 4.5.1 - Submission-lock ownership enforcement in ExecutionSafety.
//
// Phase 4.5.1: the submission lock is a private field of ExecutionSafety and is
// bound to the policy at construction. It is no longer reachable from outside
// (`safety.submissionLock` is undefined). All ownership tests below therefore
// exercise the PUBLIC ExecutionSafety interface with fabricated / missing /
// stale / foreign handles, which must always be refused.
//
// Phase 4.4.1 (C2): operator approval / arming is DISABLED (no verified human
// authentication). No grant exists to be admitted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionSafety, isOperatorApprovalEnabled } from '../../src/execution/executionSafety.mjs';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';
function env() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-p42-lockown-'));
  return { dbPath: join(dir, 'executions.sqlite3'), journalDir: join(dir, 'journal'), authStatePath: join(dir, 'auth_state.json') };
}
function makeInst(id) {
  return {
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 120000).toISOString(),
  };
}
async function readySafety() {
  const safety = new ExecutionSafety({ ...env(), accountModeChecker: () => 'DEMO' });
  await safety.initializeAndRecover();
  return safety;
}
test('the authoritative submission lock is not reachable from the public safety object', async () => {
  const safety = await readySafety();
  assert.equal(safety.submissionLock, undefined);
  assert.equal(safety._submissionLock, undefined);
  assert.equal(Object.keys(safety).length, 0);
  const desc = Object.getOwnPropertyDescriptor(safety, 'submissionLock');
  assert.equal(desc, undefined);
  safety.shutdown();
});
test('no operator grant exists to present (approval disabled), so no lock handle can admit one', async () => {
  const safety = await readySafety();
  assert.equal(safety.isReady(), true);
  assert.equal(isOperatorApprovalEnabled(), false);
  const grant = safety.authorizeOperatorApproval(makeInst('L-1'), { operatorId: 'op-1' });
  assert.equal(grant, null);
  // The final gate refuses null/forged handles and any fabricated grant object.
  assert.equal(safety.permitsSubmission(null, null), false);
  assert.equal(safety.permitsSubmission(grant, null), false);
  assert.equal(safety.permitsSubmission(grant, {}), false);
  assert.equal(safety.permitsSubmission({ instruction_id: 'L-1', mode: 'operator' }, {}), false);
  safety.shutdown();
});
test('a live handle from an unrelated lock cannot admit a fabricated grant', async () => {
  const safety = await readySafety();
  const foreignLock = new SubmissionLock('foreign');
  await foreignLock.withLock(async (handle) => {
    assert.equal(safety.permitsSubmission(null, handle), false);
    assert.equal(safety.permitsSubmission({ instruction_id: 'L-2', mode: 'operator' }, handle), false);
    assert.equal(safety.permitsSubmission({ instruction_id: 'L-2', mode: 'autonomous' }, handle), false);
  });
  safety.shutdown();
});
test('markDispatched requires live ownership and never admits a fabricated grant', async () => {
  const safety = await readySafety();
  const fake = { instruction_id: 'L-3', mode: 'operator' };
  assert.equal(safety.markDispatched(fake, null), false);
  assert.equal(safety.markDispatched(fake, {}), false);
  const foreignLock = new SubmissionLock('foreign');
  await foreignLock.withLock(async (handle) => {
    assert.equal(safety.markDispatched(fake, handle), false);
    assert.equal(safety.permitsSubmission(fake, handle), false);
  });
  assert.equal(safety.permitsSubmission(fake, null), false);
  safety.shutdown();
});
test('a stale handle cannot be used after lock release/re-acquire', async () => {
  const safety = await readySafety();
  const foreignLock = new SubmissionLock('foreign');
  let stale;
  await foreignLock.withLock(async (h) => { stale = h; });
  const h2 = await foreignLock.acquire();
  assert.equal(safety.permitsSubmission({ instruction_id: 'L-4' }, stale), false);
  assert.equal(safety.permitsSubmission({ instruction_id: 'L-4' }, h2), false);
  h2.release();
  safety.shutdown();
});
test('autonomous authorization is unreachable while DISARMED (policy never arms)', async () => {
  const safety = await readySafety();
  assert.equal(safety.arm('operator'), false);
  assert.equal(safety.getStatus().armed, false);
  assert.equal(safety.authorizeAutonomous(makeInst('L-5')), null);
  safety.shutdown();
});
