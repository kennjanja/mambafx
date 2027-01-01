// Phase 4.5.1 - Authoritative execution boundary attack suite.
//
// Exercises ACTUAL public application interfaces against the authoritative
// execution subsystem. Every one of the 14 attack categories is tested by
// driving real objects (ExecutionSafety, AuthorizationPolicy via its public
// surface, SubmissionLock, bootstrapExecutionSubsystem + getExecutionReadiness)
// and asserting fail-closed behaviour. Static source searches are used only to
// support, never replace, the behavioural tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ExecutionSafety, createExecutionSafety, isOperatorApprovalEnabled,
} from '../../src/execution/executionSafety.mjs';
import {
  AuthorizationPolicy, instructionFingerprint,
} from '../../src/execution/authorization/authorizationPolicy.mjs';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';
import * as barrel from '../../src/execution/index.mjs';
import * as serverStartup from '../../src/execution/lifecycle/serverStartup.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function tmp() { return mkdtempSync(join(tmpdir(), 'mfx-p451-')); }
function env() {
  const dir = tmp();
  return {
    dir,
    dbPath: join(dir, 'e.sqlite3'),
    journalDir: join(dir, 'journal'),
    authStatePath: join(dir, 'auth.json'),
  };
}
function makeInst(id, over = {}) {
  return {
    instruction_id: id, prediction_id: 'P-' + id, symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 120000).toISOString(), ...over,
  };
}
async function liveSafety(opts = {}) {
  const e = env();
  const safety = new ExecutionSafety({
    dbPath: e.dbPath, journalDir: e.journalDir, authStatePath: e.authStatePath,
    accountModeChecker: () => 'DEMO', ...opts,
  });
  const recovery = await safety.initializeAndRecover();
  return { safety, recovery, env: e };
}
// Build a policy directly (unit-level) with a lock bound at construction. A
// test may also obtain its private control facade only via the owner-only
// hand-off, mirroring what ExecutionSafety does internally.
function policyWithBoundLock(id = 'C5') {
  const lock = new SubmissionLock('test-bound');
  const p = new AuthorizationPolicy({
    statePath: join(tmp(), `${id}.json`), accountModeChecker: () => 'DEMO', submissionLock: lock,
  });
  p.load();
  p.arm('operator');
  return { lock, p };
}
function makeGrant(p, id, over = {}) {
  const inst = makeInst(id, over);
  return { inst, grant: p.authorize(inst, () => () => true) };
}

// ===========================================================================
// 1. safety._policy is inaccessible
// ===========================================================================
test('1. safety._policy is inaccessible and no public policy internals exist', async () => {
  const { safety } = await liveSafety();
  assert.equal(safety._policy, undefined, '_policy must be inaccessible');
  assert.equal('_policy' in safety, false, '_policy must not be an own/inherited property');
  assert.equal(Object.getOwnPropertyDescriptor(safety, '_policy'), undefined);
  assert.equal(safety.policy, undefined);
  // No public getter for any execution internal.
  for (const name of ['submissionLock', '_submissionLock', 'deduplicator', 'repository', 'journal', 'guard', 'recovery', 'state']) {
    assert.equal(safety[name], undefined, `internal ${name} must not be exposed`);
  }
  // No own enumerable state at all (private fields are not own properties).
  assert.deepEqual(Object.keys(safety).sort(), []);
  assert.deepEqual(Object.getOwnPropertyNames(safety), []);
  // Status is read-only and contains no object references.
  const status = safety.getStatus();
  for (const v of Object.values(status)) {
    assert.ok(v === null || typeof v !== 'object', 'getStatus must not leak objects');
  }
  safety.shutdown();
});

// ===========================================================================
// 2. Application callers cannot mutate the authoritative policy
// ===========================================================================
test('2. application callers cannot mutate the authoritative policy', async () => {
  const { safety } = await liveSafety();
  // Attempts to inject private fields / methods all fail (private fields are not
  // writable from outside; no setters exist).
  try { safety._policy = { arm: () => true }; } catch { /* ignore */ }
  try { safety.policy = {}; } catch { /* ignore */ }
  try { safety.submissionLock = {}; } catch { /* ignore */ }
  try { safety.arm = () => true; } catch { /* ignore */ }
  // The authoritative state is unchanged and arm() still fails closed.
  assert.equal(safety.getStatus().armed, false);
  assert.equal(safety.getStatus().authorizationState, 'DISARMED');
  // Even a method overridden on the instance cannot change safety guard status.
  const armed = safety.arm('op');
  assert.equal(armed, false);
  assert.equal(safety.getStatus().armed, false);
  // authorizeAutonomous cannot mint anything while DISARMED.
  assert.equal(safety.authorizeAutonomous(makeInst('MU-1')), null);
  assert.equal(safety.getStatus().generation, 0);
  safety.shutdown();
});

// ===========================================================================
// 3. setOwnershipVerifier() is absent
// ===========================================================================
test('3. setOwnershipVerifier() is absent from the policy and safety objects', async () => {
  const { safety } = await liveSafety();
  assert.equal(safety.setOwnershipVerifier, undefined);
  const lock = new SubmissionLock('x');
  const p = new AuthorizationPolicy({
    statePath: join(tmp(), 'a.json'), accountModeChecker: () => 'DEMO', submissionLock: lock,
  });
  assert.equal(p.setOwnershipVerifier, undefined, 'policy must not expose setOwnershipVerifier');
  assert.equal('setOwnershipVerifier' in p, false);
  // The authority-bearing helper is not exported from the barrel.
  assert.equal('handOffPrivilegedControl' in barrel, false);
  // And it is not reachable via the module namespace of executionSafety.
  const safetyMod = await import('../../src/execution/executionSafety.mjs');
  assert.equal('setOwnershipVerifier' in safetyMod, false);
  safety.shutdown();
});

// ===========================================================================
// 4. Bootstrap exposes readiness only
// ===========================================================================
test('4. bootstrapExecutionSubsystem returns an immutable readiness snapshot only', async () => {
  const e = env();
  const persistence = { dbPath: e.dbPath, journalDir: e.journalDir, authStatePath: e.authStatePath };
  const snapshot = await serverStartup.bootstrapExecutionSubsystem({
    persistence, forceFallback: true, lockFilePath: join(e.dir, 'inst.lock'),
  });
  assert.equal(Object.isFrozen(snapshot), true, 'snapshot must be immutable');
  // Permitted keys only.
  const allowed = new Set(['ok', 'readiness', 'reason', 'error', 'recovery']);
  for (const key of Object.keys(snapshot)) assert.ok(allowed.has(key), `unexpected bootstrap key ${key}`);
  // Forbidden live handles must not be present.
  for (const forbidden of ['safety', 'guard', 'policy', 'lock', 'submissionLock', 'deduplicator', 'repository', 'journal', 'state']) {
    assert.equal(snapshot[forbidden], undefined, `bootstrap must not expose ${forbidden}`);
  }
  // No object in the snapshot is anything other than a frozen summary, and
  // the snapshot is serializable (no circular/live references).
  const json = JSON.stringify(snapshot);
  assert.ok(json.length > 0);
  if (snapshot.recovery !== null) {
    assert.equal(Object.isFrozen(snapshot.recovery), true);
    assert.equal(snapshot.recovery.retry_authorized, false);
    assert.equal(typeof snapshot.recovery.ready, 'boolean');
  }
  // getExecutionReadiness is read-only and exposes no policy internals.
  const readiness = serverStartup.getExecutionReadiness();
  assert.equal(typeof readiness.readiness, 'string');
  if (readiness.safety) {
    for (const value of Object.values(readiness.safety)) {
      assert.ok(value === null || typeof value !== 'object');
    }
  }
  serverStartup.shutdownExecutionSubsystem();
  // The module namespace exposes no policy class.
  assert.equal('AuthorizationPolicy' in serverStartup, false);
  assert.equal('ExecutionSafety' in serverStartup, false);
});

// ===========================================================================
// 5. Foreign synthetic grants are rejected
// ===========================================================================
test('5. foreign synthetic grants are rejected', async () => {
  const { lock, p } = policyWithBoundLock('foreign');
  // A grant minted by this policy, but presented to a DIFFERENT policy that
  // shares the same submission lock.
  const { grant } = makeGrant(p, 'FG-1');
  assert.ok(grant);
  const other = new AuthorizationPolicy({
    statePath: join(tmp(), 'other.json'), accountModeChecker: () => 'DEMO', submissionLock: lock,
  });
  other.load(); other.arm('operator');
  await lock.withLock(async (h) => {
    assert.equal(other.permitsSubmission(grant, h), false, 'foreign-policy grant must be rejected');
    assert.equal(other.markDispatched(grant, h), false);
    assert.equal(other.consume(grant, 'FG-1', grant.fingerprint), false);
    // The originating policy still accepts its own grant with a live handle.
    assert.equal(p.permitsSubmission(grant, h), true);
  });
  // Also rejected when presented to the authoritative safety subsystem.
  const { safety } = await liveSafety();
  const foreignLock = new SubmissionLock('foreign-safety');
  await foreignLock.withLock(async (h) => {
    assert.equal(safety.permitsSubmission(grant, h), false);
    assert.equal(safety.markDispatched(grant, h), false);
    assert.equal(safety.consume(grant, 'FG-1', grant.fingerprint), false);
  });
  safety.shutdown();
});

// ===========================================================================
// 6. Forged grants are rejected
// ===========================================================================
test('6. forged grants are rejected', async () => {
  const { lock, p } = policyWithBoundLock('forged');
  const { inst, grant } = makeGrant(p, 'FR-1');
  assert.ok(grant);
  const fingerprint = instructionFingerprint(inst);
  const forgeries = [
    // Structural copy that looks identical but was never minted by the policy.
    { ...grant, fingerprint, instruction_id: 'FR-1', generation: grant.generation },
    Object.freeze({ ...grant }),
    // Reconstructed from public fields only.
    {
      instruction_id: 'FR-1', generation: grant.generation, expires_at: grant.expires_at,
      fingerprint, account_mode: 'DEMO', mode: 'autonomous',
      matches: () => true,
    },
    // Object with the right shape + a capability that would return true.
    { instruction_id: 'FR-1', generation: grant.generation, fingerprint,
      expires_at: new Date(Date.now() + 60000), mode: 'autonomous', capability: () => true },
    // Null / primitives.
    null, undefined, 0, 'grant', true,
  ];
  await lock.withLock(async (h) => {
    for (const forged of forgeries) {
      assert.equal(p.permitsSubmission(forged, h), false, 'forged grant must be rejected by permitsSubmission');
      assert.equal(p.markDispatched(forged, h), false, 'forged grant must be rejected by markDispatched');
    }
    // consume rejects forgeries too (instructionId / fingerprint cannot help).
    for (const forged of forgeries) {
      assert.equal(p.consume(forged, 'FR-1', fingerprint), false, 'forged grant must be rejected by consume');
    }
    // The genuine grant still works (proving the assertions above are meaningful).
    assert.equal(p.permitsSubmission(grant, h), true);
  });
});

// ===========================================================================
// 7. Copied grants are rejected
// ===========================================================================
test('7. copied grants are rejected', async () => {
  const { lock, p } = policyWithBoundLock('copied');
  const { inst, grant } = makeGrant(p, 'CP-1');
  assert.ok(grant);
  const fp = instructionFingerprint(inst);
  // 7a. Shallow copy - different object identity -> not in provenance WeakSet.
  const shallowCopy = Object.assign({}, grant);
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(shallowCopy, h), false, 'copied grant must be rejected');
    assert.equal(p.markDispatched(shallowCopy, h), false);
    assert.equal(p.consume(shallowCopy, 'CP-1', fp), false);
  });
  // 7b. A pre-consume copy survives the genuine grant being consumed: it must
  //     still never be admitted (provenance is by identity).
  const savedCopy = Object.assign({}, grant);
  assert.equal(p.consume(grant, 'CP-1', fp), true);
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), false, 'consumed grant must be rejected');
    assert.equal(p.permitsSubmission(savedCopy, h), false, 'copied consumed grant must be rejected');
  });
  // 7c. A fresh genuine grant is unaffected by the copied one.
  const { grant: fresh } = makeGrant(p, 'CP-2');
  assert.ok(fresh);
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(fresh, h), true);
    assert.equal(p.permitsSubmission(savedCopy, h), false);
  });
});

// ===========================================================================
// 8. Foreign grants remain rejected even with a genuine live lock handle
// ===========================================================================
test('8. foreign grant rejected even with a genuine live lock handle', async () => {
  const sharedLock = new SubmissionLock('shared-live');
  const pOwner = new AuthorizationPolicy({
    statePath: join(tmp(), 'owner.json'), accountModeChecker: () => 'DEMO', submissionLock: sharedLock,
  });
  const pForeign = new AuthorizationPolicy({
    statePath: join(tmp(), 'foreign2.json'), accountModeChecker: () => 'DEMO', submissionLock: sharedLock,
  });
  pOwner.load(); pOwner.arm('operator');
  pForeign.load(); pForeign.arm('operator');
  const grant = pOwner.authorize(makeInst('FL-1'), () => () => true);
  assert.ok(grant);
  // Acquire a genuine, live handle for the SAME lock instance the foreign
  // policy is bound to. Ownership verification succeeds; provenance fails.
  await sharedLock.withLock(async (h) => {
    assert.equal(sharedLock.verifyOwnership(h), true, 'handle is genuinely live');
    assert.equal(pForeign.permitsSubmission(grant, h), false);
    assert.equal(pForeign.markDispatched(grant, h), false);
    assert.equal(pForeign.consume(grant, 'FL-1', grant.fingerprint), false);
  });
  // Also: present a live handle from the safety's own lock is not possible from
  // outside (lock is private), so a foreign safety lock cannot help either.
  const { safety } = await liveSafety();
  const attackerLock = new SubmissionLock('attacker');
  await attackerLock.withLock(async (h) => {
    assert.equal(safety.permitsSubmission(grant, h), false);
    assert.equal(safety.markDispatched(grant, h), false);
  });
  safety.shutdown();
});

// ===========================================================================
// 9. Generation mismatch is rejected
// ===========================================================================
test('9. generation mismatch is rejected', async () => {
  const { lock, p } = policyWithBoundLock('gen');
  const { grant } = makeGrant(p, 'GEN-1');
  assert.ok(grant);
  const genAtMint = grant.generation;
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), true);
  });
  // Disarm bumps generation -> stale grant must be rejected.
  p.disarm('operator');
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), false, 'stale generation must be rejected');
    assert.equal(p.markDispatched(grant, h), false);
  });
  // Re-arm bumps generation again -> the old grant remains rejected.
  p.arm('operator');
  assert.ok(p.generation > genAtMint);
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), false, 'old generation must remain rejected after re-arm');
    assert.equal(p.consume(grant, 'GEN-1', grant.fingerprint), false);
  });
});

// ===========================================================================
// 10. Grant reuse is rejected
// ===========================================================================
test('10. grant reuse is rejected (single-use)', async () => {
  const { lock, p } = policyWithBoundLock('reuse');
  const { inst, grant } = makeGrant(p, 'RU-1');
  const fp = instructionFingerprint(inst);
  assert.ok(grant);
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), true);
    assert.equal(p.markDispatched(grant, h), true);
  });
  // Consume once.
  assert.equal(p.consume(grant, 'RU-1', fp), true);
  // Reuse after consume is rejected everywhere.
  await lock.withLock(async (h) => {
    assert.equal(p.permitsSubmission(grant, h), false, 'reused grant must be rejected');
    assert.equal(p.markDispatched(grant, h), false);
    assert.equal(p.consume(grant, 'RU-1', fp), false);
  });
  // Re-minting for the same instruction is refused (process lifetime).
  assert.equal(p.authorize(inst, () => () => true), null);
});

// ===========================================================================
// 11. Wrong instruction fingerprint is rejected
// ===========================================================================
test('11. wrong instruction fingerprint is rejected', async () => {
  const { lock, p } = policyWithBoundLock('fp');
  const { inst, grant } = makeGrant(p, 'FP-1');
  assert.ok(grant);
  const realFp = instructionFingerprint(inst);
  const altered = instructionFingerprint({ ...inst, stake: '999.00' });
  assert.notEqual(altered, realFp);
  await lock.withLock(async (h) => {
    // Wrong fingerprint at consume is rejected.
    assert.equal(p.consume(grant, 'FP-1', altered), false);
    // Wrong fingerprint with the right id: the grant is still not consumed.
    assert.equal(p.consume(grant, 'FP-1', 'deadbeef'), false);
    // A structural copy carrying a wrong fingerprint is rejected.
    const withWrongFp = Object.freeze({ ...grant, fingerprint: altered });
    assert.equal(p.permitsSubmission(withWrongFp, h), false);
    // The genuine grant still passes (fingerprint checks are not accidentally blocking it).
    assert.equal(p.permitsSubmission(grant, h), true);
  });
});

// ===========================================================================
// 12. REAL-mode grants are rejected
// ===========================================================================
test('12. REAL-mode grants are rejected', async () => {
  // Policy whose account-mode checker says REAL: authorize refuses and mints nothing.
  {
    const lock = new SubmissionLock('real');
    const p = new AuthorizationPolicy({
      statePath: join(tmp(), 'real.json'), accountModeChecker: () => 'REAL', submissionLock: lock,
    });
    p.load(); p.arm('operator');
    assert.equal(p.authorize(makeInst('REAL-1'), () => () => true), null);
    // Declared REAL is refused even when checker says DEMO.
    const lock2 = new SubmissionLock('real2');
    const p2 = new AuthorizationPolicy({
      statePath: join(tmp(), 'real2.json'), accountModeChecker: () => 'DEMO', submissionLock: lock2,
    });
    p2.load(); p2.arm('operator');
    assert.equal(p2.authorize(makeInst('REAL-2', { account_mode: 'REAL' }), () => () => true), null);
    // account_mode is absent / arbitrary -> still refused when checker says REAL.
    await lock.withLock(async (h) => {
      assert.equal(p.permitsSubmission({ instruction_id: 'REAL-1', mode: 'autonomous', generation: 1 }, h), false);
    });
  }
  // Authoritative safety with REAL mode checker: arm is disabled, autonomous
  // authorize returns null, no grant can ever exist.
  const { safety } = await liveSafety({ accountModeChecker: () => 'REAL' });
  assert.equal(safety.arm('operator'), false);
  assert.equal(safety.authorizeAutonomous(makeInst('REAL-3')), null);
  assert.equal(safety.authorizeOperatorApproval(makeInst('REAL-4'), { operatorId: 'op' }), null);
  assert.equal(safety.getStatus().armed, false);
  safety.shutdown();
});

// ===========================================================================
// 13. Missing, forged, foreign and released lock handles are rejected
// ===========================================================================
test('13. missing, forged, foreign and released lock handles are rejected', async () => {
  const { lock, p } = policyWithBoundLock('handles');
  const { grant } = makeGrant(p, 'HL-1');
  assert.ok(grant);
  // --- missing ---
  assert.equal(p.permitsSubmission(grant), false);
  assert.equal(p.permitsSubmission(grant, null), false);
  assert.equal(p.permitsSubmission(grant, undefined), false);
  assert.equal(p.markDispatched(grant), false);
  assert.equal(p.markDispatched(grant, null), false);
  // --- forged ---
  for (const forged of [{}, { _active: true }, { _lock: lock, _active: true }, Object.create(null), 0, 'x', true, () => {}]) {
    assert.equal(p.permitsSubmission(grant, forged), false, 'forged handle must be rejected');
    assert.equal(p.markDispatched(grant, forged), false);
  }
  // --- foreign (live handle of a different lock) ---
  const foreign = new SubmissionLock('foreign-handle');
  const fh = await foreign.acquire();
  assert.equal(p.permitsSubmission(grant, fh), false, 'foreign live handle must be rejected');
  assert.equal(p.markDispatched(grant, fh), false);
  fh.release();
  // --- released (own lock handle after release) ---
  const h = await lock.acquire();
  assert.equal(p.permitsSubmission(grant, h), true, 'live own handle accepted');
  h.release();
  assert.equal(p.permitsSubmission(grant, h), false, 'released handle must be rejected');
  assert.equal(p.markDispatched(grant, h), false);
  // --- stale (previous owner after a new acquisition) ---
  const h1 = await lock.acquire();
  let stale = h1;
  const p2 = lock.acquire().then((h2) => { h2.release(); return h2; });
  h1.release();
  const h2 = await p2;
  assert.equal(p.permitsSubmission(grant, stale), false, 'stale handle must be rejected');
  // the grant itself is still intact and passes under a live handle
  await lock.withLock(async (h3) => {
    assert.equal(p.permitsSubmission(grant, h3), true);
  });
});

// ===========================================================================
// 14. Startup/restart remains DISARMED, operator approval disabled, no grant,
//     readiness accurate
// ===========================================================================
test('14. startup/restart remains DISARMED, operator approval disabled, no grant issued, readiness accurate', async () => {
  const e = env();
  // First boot.
  {
    const s1 = new ExecutionSafety({
      dbPath: e.dbPath, journalDir: e.journalDir, authStatePath: e.authStatePath,
      accountModeChecker: () => 'DEMO',
    });
    const rec = await s1.initializeAndRecover();
    assert.equal(rec.ready, true);
    assert.equal(s1.isReady(), true);
    assert.equal(s1.getStatus().armed, false);
    assert.equal(s1.getStatus().authorizationState, 'DISARMED');
    assert.equal(s1.getStatus().generation, 0);
    assert.equal(isOperatorApprovalEnabled(), false);
    assert.equal(s1.arm('operator', { operatorId: 'op', authenticated: true }), false);
    assert.equal(s1.authorizeOperatorApproval(makeInst('RS-1'), { operatorId: 'op' }), null);
    assert.equal(s1.authorizeAutonomous(makeInst('RS-2')), null);
    s1.shutdown();
  }
  // Simulate persisting ARMED evidence to try to influence the restart.
  try {
    writeFileSync(e.authStatePath, JSON.stringify({
      format: 'sait-authorization-1', state: 'ARMED', generation: 9, armed_by: 'forged',
    }), 'utf8');
  } catch { /* ignore if path unavailable */ }
  // Restart via the bootstrap path; readiness must be accurate and still DISARMED.
  const snap = await serverStartup.bootstrapExecutionSubsystem({
    persistence: { dbPath: e.dbPath, journalDir: e.journalDir, authStatePath: e.authStatePath },
    accountModeChecker: () => 'DEMO',
    forceFallback: true,
    lockFilePath: join(e.dir, 'inst.lock'),
  });
  assert.equal(snap.ok, true);
  assert.equal(snap.readiness, 'READY');
  assert.equal(Object.isFrozen(snap), true);
  const readiness = serverStartup.getExecutionReadiness();
  assert.equal(readiness.readiness, 'READY');
  assert.ok(readiness.safety);
  assert.equal(readiness.safety.armed, false);
  assert.equal(readiness.safety.authorizationState, 'DISARMED');
  assert.equal(readiness.safety.generation, 0);
  assert.equal(isOperatorApprovalEnabled(), false);
  // No grant was issued anywhere on the authoritative subsystem.
  assert.equal(barrel.isOperatorApprovalEnabled(), false);
  // Readiness becomes NOT_READY after shutdown (no stale READY left behind).
  serverStartup.shutdownExecutionSubsystem();
  const after = serverStartup.getExecutionReadiness();
  assert.equal(after.readiness, 'NOT_READY');
  assert.equal(after.reason, 'not_bootstrapped');
});

// ===========================================================================
// Supporting static checks (support only; behaviour is covered above)
// ===========================================================================
test('authoritative sources contain no public _policy or setOwnershipVerifier', () => {
  const safety = readFileSync(join(ROOT, 'src', 'execution', 'executionSafety.mjs'), 'utf8');
  const policy = readFileSync(join(ROOT, 'src', 'execution', 'authorization', 'authorizationPolicy.mjs'), 'utf8');
  assert.equal(/this\._policy\b/.test(safety), false, 'no public this._policy');
  assert.equal(/setOwnershipVerifier/.test(policy.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')), false,
    'setOwnershipVerifier must be removed from code');
  // Owner-only hand-off helper is NOT re-exported from the barrel.
  assert.equal('handOffPrivilegedControl' in barrel, false);
  assert.equal('isAuthoritativeGrant' in barrel, false);
  // Barrel exports no policy / mutable authority surface.
  for (const forbidden of ['AuthorizationPolicy', 'handOffPrivilegedControl', 'isAuthoritativeGrant', '_PRIVILEGED']) {
    assert.equal(forbidden in barrel, false, `barrel must not export ${forbidden}`);
  }
  // Phase 4.5.3: the hand-off / provenance helpers are no longer exported from
  // their own module either (module-internal only).
  assert.equal(/export\s+function\s+handOffPrivilegedControl/.test(policy), false, 'handOffPrivilegedControl must not be exported');
  assert.equal(/export\s+function\s+isAuthoritativeGrant/.test(policy), false, 'isAuthoritativeGrant must not be exported');
});
