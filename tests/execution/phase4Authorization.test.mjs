// Phase 4 — Authorization policy tests (ported from SAT test_authorization.py).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthorizationPolicy, DISARMED, ARMED, instructionFingerprint,
  EV_ARMED, EV_DISARMED, EV_GRANTED, EV_REFUSED, EV_CONSUMED,
} from '../../src/execution/authorization/authorizationPolicy.mjs';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';
// Phase 4.5.1: ownership is bound at construction time via a real
// SubmissionLock. There is no setOwnershipVerifier() hook anymore. The tests
// below use a live lock handle obtained from the bound lock, exactly like the
// authoritative subsystem does.
let CURRENT_LOCK = null;
async function withLiveHandle(lock, fn) {
  return lock.withLock(async (h) => fn(h));
}

function tmpDir() { return mkdtempSync(join(tmpdir(), 'mfx-auth-')); }

function makeInstruction(overrides = {}) {
  const now = new Date();
  return {
    instruction_id: 'AUTH-001',
    prediction_id: 'P-AUTH-001',
    symbol: 'R_25',
    contract_type: 'HIGH',
    selected_tick: 2,
    stake: '1.00',
    currency: 'USD',
    duration: 5,
    duration_unit: 't',
    account_mode: 'DEMO',
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 120000).toISOString(),
    ...overrides,
  };
}

class FakeJournal {
  constructor(fail = false) { this.events = []; this.fail = fail; }
  append(instructionId, event, state, detail) {
    if (this.fail) throw new Error('journal unavailable');
    this.events.push({ instruction_id: instructionId, event, state, detail });
  }
  names() { return this.events.map((e) => e.event); }
}

class CapabilityFactory {
  constructor(refuse = false) { this.refuse = refuse; this.minted = new Set(); this.consumed = new Set(); }
  make() {
    return (instructionId) => {
      if (this.refuse || this.minted.has(instructionId)) return null;
      this.minted.add(instructionId);
      const factory = this;
      const consume = () => {
        if (factory.consumed.has(instructionId)) return false;
        factory.consumed.add(instructionId);
        return true;
      };
      return consume;
    };
  }
}

function policy(statePath, journal = new FakeJournal(), checker = () => 'DEMO', lock = null) {
  // Phase 4.5.1: the authoritative SubmissionLock is bound AT CONSTRUCTION.
  // There is no setOwnershipVerifier() hook anymore. Each policy gets a fresh
  // real lock; permitsSubmission/markDispatched require a LIVE handle from it.
  const submissionLock = lock || new SubmissionLock('test-auth');
  CURRENT_LOCK = submissionLock;
  const p = new AuthorizationPolicy({ statePath, journal, accountModeChecker: checker, submissionLock });
  p.load();
  return p;
}
// The "valid handle" helper: acquire the bound lock, run fn(handle), release.
async function withHandle(fn) {
  return CURRENT_LOCK.withLock(async (h) => fn(h));
}

// 1. startup
test('application starts DISARMED', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  assert.equal(p.state, DISARMED);
  assert.equal(p.isArmed, false);
});

test('persisted ARMED evidence does not restore authority', () => {
  const dir = tmpDir();
  const statePath = join(dir, 'state.json');
  writeFileSync(statePath, JSON.stringify({
    format: 'sait-authorization-1', state: 'ARMED', generation: 9,
    armed_at: '2026-01-01T00:00:00+00:00', armed_by: 'operator', boot_id: 'previous',
  }));
  const p = new AuthorizationPolicy({ statePath, accountModeChecker: () => 'DEMO' });
  const evidence = p.load();
  assert.equal(p.state, DISARMED);
  assert.equal(evidence.state, 'ARMED'); // evidence only
  assert.equal(p.authorize(makeInstruction(), new CapabilityFactory().make()), null);
});

test('corrupt state file fails closed', () => {
  const statePath = join(tmpDir(), 'state.json');
  writeFileSync(statePath, '{ this is not json');
  const p = new AuthorizationPolicy({ statePath, accountModeChecker: () => 'DEMO' });
  p.load();
  assert.equal(p.state, DISARMED);
  assert.equal(p.authorize(makeInstruction(), new CapabilityFactory().make()), null);
});

test('unrecognised state file fails closed', () => {
  const statePath = join(tmpDir(), 'state.json');
  writeFileSync(statePath, JSON.stringify({ format: 'something-else' }));
  const p = new AuthorizationPolicy({ statePath, accountModeChecker: () => 'DEMO' });
  p.load();
  assert.equal(p.state, DISARMED);
});

// 2-3. arm / disarm
test('explicit arming works', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  assert.equal(p.arm('operator'), true);
  assert.equal(p.state, ARMED);
  assert.equal(p.generation, 1);
});

test('disarming works and bumps generation', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const before = p.generation;
  p.disarm('operator');
  assert.equal(p.state, DISARMED);
  assert.ok(p.generation > before);
});

test('re-arming does not revive old grants', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const grant = p.authorize(makeInstruction(), new CapabilityFactory().make());
  assert.ok(grant);
  p.disarm();
  p.arm();
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h), false);
  });
});

// authorization validation
test('disarmed policy refuses authorization', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  assert.equal(p.authorize(makeInstruction(), new CapabilityFactory().make()), null);
});

test('armed policy mints a single-use grant bound to the instruction fingerprint', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const inst = makeInstruction();
  const grant = p.authorize(inst, new CapabilityFactory().make());
  assert.ok(grant);
  assert.equal(grant.instruction_id, 'AUTH-001');
  assert.equal(grant.fingerprint, instructionFingerprint(inst));
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h), true);
  });
});

test('grant does not match a different instruction or altered parameters', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const inst = makeInstruction();
  const grant = p.authorize(inst, new CapabilityFactory().make());
  assert.equal(grant.matches('AUTH-001', instructionFingerprint(inst)), true);
  assert.equal(grant.matches('AUTH-002', instructionFingerprint(inst)), false);
  assert.equal(grant.matches('AUTH-001', instructionFingerprint({ ...inst, stake: '2.00' })), false);
});

test('one grant per instruction for the process lifetime (re-mint refused)', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const cf = new CapabilityFactory();
  // Fix the instruction's expires_at so the fingerprint is stable across calls.
  const inst = makeInstruction({ expires_at: new Date(Date.now() + 120000).toISOString() });
  const fp = instructionFingerprint(inst);
  const g1 = p.authorize(inst, cf.make());
  assert.ok(g1);
  // consume it, then try to mint again for the same instruction
  assert.equal(p.consume(g1, 'AUTH-001', fp), true);
  const g2 = p.authorize(inst, cf.make());
  assert.equal(g2, null);
});

test('expired authorization is refused', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const expired = makeInstruction({ expires_at: new Date(Date.now() - 1000).toISOString() });
  assert.equal(p.authorize(expired, new CapabilityFactory().make()), null);
});

test('REAL account mode is rejected', () => {
  const p = policy(join(tmpDir(), 'state.json'), new FakeJournal(), () => 'REAL');
  p.arm();
  assert.equal(p.authorize(makeInstruction(), new CapabilityFactory().make()), null);
  // declared REAL rejected even if checker says DEMO
  const p2 = policy(join(tmpDir(), 'state2.json'), new FakeJournal(), () => 'DEMO');
  p2.arm();
  assert.equal(p2.authorize(makeInstruction({ account_mode: 'REAL' }), new CapabilityFactory().make()), null);
});

test('unverifiable account mode fails closed', () => {
  const p = policy(join(tmpDir(), 'state.json'), new FakeJournal(), () => { throw new Error('boom'); });
  p.arm();
  assert.equal(p.authorize(makeInstruction(), new CapabilityFactory().make()), null);
});

// consumption
test('consume is single-use', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const inst = makeInstruction();
  const cf = new CapabilityFactory();
  const grant = p.authorize(inst, cf.make());
  const fp = instructionFingerprint(inst);
  assert.equal(p.consume(grant, 'AUTH-001', fp), true);
  assert.equal(p.consume(grant, 'AUTH-001', fp), false);
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h), false);
  });
});

test('consume rejects wrong instruction_id or fingerprint', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const inst = makeInstruction();
  const grant = p.authorize(inst, new CapabilityFactory().make());
  assert.equal(p.consume(grant, 'OTHER', instructionFingerprint(inst)), false);
  assert.equal(p.consume(grant, 'AUTH-001', 'deadbeef'), false);
  // grant is still valid because neither mismatched call consumed it
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h), true);
  });
});

// expiry
test('grant expiry is capped at MAX_GRANT_TTL', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const farFuture = makeInstruction({ expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() });
  const grant = p.authorize(farFuture, new CapabilityFactory().make());
  const now = new Date();
  assert.ok(grant.expires_at.getTime() <= now.getTime() + 5 * 60 * 1000 + 1000);
});

test('permitsSubmission false after grant expiry', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const inst = makeInstruction({ expires_at: new Date(Date.now() + 1000).toISOString() });
  const grant = p.authorize(inst, new CapabilityFactory().make());
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h, new Date(Date.now() + 5000)), false);
  });
});

// invalidation / revocation
test('disarm invalidates outstanding grants immediately', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const grant = p.authorize(makeInstruction(), new CapabilityFactory().make());
  p.disarm('operator');
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h), false);
  });
});

test('cancel drops an unconsumed grant', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const grant = p.authorize(makeInstruction(), new CapabilityFactory().make());
  p.cancel('AUTH-001');
  await withHandle((h) => {
    assert.equal(p.permitsSubmission(grant, h), false);
  });
});

// operator approval (Phase 17 / Phase 4.4.1 C2: DISABLED)
test('operator approval is disabled: no verifier registration hook and no grant (fail closed)', () => {
  const p = policy(join(tmpDir(), 'state.json'));
  assert.equal(p.state, DISARMED);
  // There is no operator-identity verifier installation hook anymore.
  assert.equal(p.setOperatorIdentityVerifier, undefined);
  assert.equal(p.registerTrustedOperatorToken, undefined);
  // A fabricated identity/proof object cannot mint a grant.
  assert.equal(p.authorizeOperatorApproval(makeInstruction(), new CapabilityFactory().make(), null, null, {}), null);
  assert.equal(p.authorizeOperatorApproval(makeInstruction(), new CapabilityFactory().make(), null, null, { operatorId: 'op-1', authed: true }), null);
  assert.equal(p.authorizeOperatorApproval(makeInstruction(), new CapabilityFactory().make(), null, null, () => true), null);
});
test('operator approval remains refused even after arm() (approval is disabled, not armed-gated)', () => {
  const p = policy(join(tmpDir(), 'state.json'), new FakeJournal(), () => 'DEMO');
  p.arm();
  assert.equal(p.state, ARMED);
  assert.equal(p.authorizeOperatorApproval(makeInstruction(), new CapabilityFactory().make(), null, null, { operatorId: 'op-1' }), null);
});
test('operator approval refusal is journaled (absence of authority is auditable)', () => {
  const journal = new FakeJournal();
  const p = policy(join(tmpDir(), 'state.json'), journal);
  assert.equal(p.authorizeOperatorApproval(makeInstruction(), new CapabilityFactory().make(), null, null, {}), null);
  assert.ok(journal.names().includes(EV_REFUSED));
});
// audit events
test('authorization transitions are journaled', () => {
  const journal = new FakeJournal();
  const p = policy(join(tmpDir(), 'state.json'), journal);
  p.arm('operator');
  assert.ok(journal.names().includes(EV_ARMED));
  const inst = makeInstruction();
  const grant = p.authorize(inst, new CapabilityFactory().make());
  assert.ok(journal.names().includes(EV_GRANTED));
  p.consume(grant, 'AUTH-001', instructionFingerprint(inst));
  assert.ok(journal.names().includes(EV_CONSUMED));
  p.disarm();
  assert.ok(journal.names().includes(EV_DISARMED));
});

test('refusals are journaled (absence of action is auditable)', () => {
  const journal = new FakeJournal();
  const p = policy(join(tmpDir(), 'state.json'), journal);
  // disarmed refusal
  p.authorize(makeInstruction(), new CapabilityFactory().make());
  assert.ok(journal.names().includes(EV_REFUSED));
});

test('journal failure never breaks authorization', () => {
  const p = policy(join(tmpDir(), 'state.json'), new FakeJournal(true));
  p.arm();
  const grant = p.authorize(makeInstruction(), new CapabilityFactory().make());
  assert.ok(grant); // audit failure does not prevent the policy working
});

// dispatch tracking
test('markDispatched survives disarm (possibly-dispatched is never forgotten)', async () => {
  const p = policy(join(tmpDir(), 'state.json'));
  p.arm();
  const grant = p.authorize(makeInstruction(), new CapabilityFactory().make());
  await withHandle((h) => { assert.equal(p.markDispatched(grant, h), true); });
  p.disarm();
  assert.equal(p.hasDispatched('AUTH-001'), true);
  assert.equal(p.isDispatchedGrant(grant), true);
});

test('evidence file is written on arm/disarm', () => {
  const dir = tmpDir();
  const statePath = join(dir, 'state.json');
  const p = policy(statePath);
  p.arm();
  assert.ok(existsSync(statePath));
  const evidence = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(evidence.format, 'sait-authorization-1');
  assert.equal(evidence.state, 'ARMED');
});
