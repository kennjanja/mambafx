// Phase 4.9 (Workstream D) - Production mock-readiness protection.
// Production must never silently use the mock verifier; mock evidence can never
// publish READY; explicit test-mode injection is the only place a mock is allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveProductionReadinessVerifier, READINESS_VERIFIER_OUTCOME,
  createUnavailableReadinessVerifier, createTestMockVerifierInjection,
  isMockReadinessVerifier, hasMockEvidence,
  READINESS_VERIFIER_UNAVAILABLE, READINESS_VERIFIER_IS_MOCK,
} from '../../src/preparation/readiness/productionReadinessGuard.mjs';
import { createMockReadinessVerifier } from '../../src/preparation/readiness/readinessVerifier.mjs';
import { initializePreparationSubsystem } from '../../src/preparation/lifecycle/preparationLifecycle.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';

function rmTolerant(dir) { for (let i = 0; i < 5; i += 1) { try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* */ } } }
function instr(over = {}) {
  return { instruction_id: 'P49-D-' + Math.random().toString(36).slice(2), strategy_id: 'S', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 5, currency: 'USD', account_mode: 'DEMO', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30000).toISOString(), ...over };
}

test('D1: production with no verifier -> UNAVAILABLE (never the silent mock)', () => {
  const r = resolveProductionReadinessVerifier({ mode: 'production' });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.UNAVAILABLE);
  assert.equal(r.reason, READINESS_VERIFIER_UNAVAILABLE);
  assert.notEqual(r.verifier.mock, true);
});

test('D2: production mock verifier -> REFUSED, replaced by unavailable verifier that never reports ready', async () => {
  const mock = createMockReadinessVerifier((normalized) => ({ symbol: normalized.symbol }));
  assert.equal(isMockReadinessVerifier(mock), true);
  const r = resolveProductionReadinessVerifier({ mode: 'production', readinessVerifier: mock });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.MOCK_REFUSED);
  assert.equal(r.reason, READINESS_VERIFIER_IS_MOCK);
  const res = await r.verifier.verify({});
  assert.equal(res.ready, false, 'refused verifier must never report ready');
});

test('D3: unavailable verifier never claims ready and produces no mock evidence', async () => {
  const v = createUnavailableReadinessVerifier();
  const res = await v.verify({});
  assert.equal(res.ready, false);
  assert.equal(res.failure_reason, READINESS_VERIFIER_UNAVAILABLE);
  assert.equal(hasMockEvidence(res), false);
  assert.deepEqual(res.checks, []);
});

test('D4: mock evidence attempting to publish READY is blocked in productionMode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-d4-'));
  try {
    const db = openPreparationDatabase(join(dir, 'p.sqlite'));
    const repo = new PreparationRepository(db);
    let called = 0;
    const mockVerifier = { mock: true, async verify() { called += 1; return { ready: true, banner: 'MOCK_READINESS_ONLY', verified_at: new Date().toISOString(), checks: [], evidence: { mock: true } }; } };
    const m = new PreparationManager({ repository: repo, productionMode: true, readinessVerifier: mockVerifier });
    const r = await m.requestPreparation(instr());
    assert.equal(called, 0, 'a mock verifier in production mode must not even be invoked');
    const db2 = db.prepare('SELECT status FROM preparations').all();
    assert.ok(db2.every((row) => row.status !== 'READY'), 'READY must never be published from mock evidence');
    await m.close(); db.close();
    assert.ok(r !== undefined);
  } finally { rmTolerant(dir); }
});

test('D5: mock evidence is blocked even if a mock result is returned in production mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-d5-'));
  try {
    const db = openPreparationDatabase(join(dir, 'p.sqlite'));
    const repo = new PreparationRepository(db);
    // A verifier that does not self-declare as mock but returns mock evidence.
    // Phase 4.9.3 F-04: in production mode a plain verifier without the authentic module-issued
    // capability is untrusted (not merely "not mock"), so it is never invoked at all.
    let sneakyCalls = 0;
    const sneaky = { async verify() { sneakyCalls += 1; return { ready: true, banner: 'MOCK_READINESS_ONLY', verified_at: new Date().toISOString(), checks: [], evidence: { mock: true } }; } };
    const m = new PreparationManager({ repository: repo, productionMode: true, readinessVerifier: sneaky });
    assert.equal(hasMockEvidence(await sneaky.verify()), true);
    await m.requestPreparation(instr());
    assert.equal(sneakyCalls, 1, 'sneaky verifier only invoked by the test assertion above, never by the manager');
    const rows = db.prepare('SELECT status, readiness_evidence_json ev, failure_reason FROM preparations').all();
    assert.ok(rows.every((row) => row.status !== 'READY' && row.failure_reason === 'readiness_verifier_not_trusted'), 'untrusted evidence must never persist as READY');
    assert.ok(rows.every((row) => !row.ev || !row.ev.includes('MOCK_READINESS_ONLY')), 'mock evidence must never persist');
    await m.close(); db.close();
  } finally { rmTolerant(dir); }
});

// Phase 4.9.4 security boundary: no public capability issuer exists, and no
// ordinary object, string, clone, proxy, mock or unavailable-shaped object can
// create production trust.
test('Phase 4.9.4: capability issuer is not publicly exported; no exported guard API certifies a caller verifier', async () => {
  const guard = await import('../../src/preparation/readiness/productionReadinessGuard.mjs');
  assert.equal(Object.prototype.hasOwnProperty.call(guard, 'createGenuineReadinessVerifierCapability'), false);
  assert.equal('createGenuineReadinessVerifierCapability' in guard, false);
  const fresh = await import('../../src/preparation/readiness/productionReadinessGuard.mjs?phase494=1');
  assert.equal('createGenuineReadinessVerifierCapability' in fresh, false);
  const verifier = { async verify() { return { ready: true, banner: 'PRODUCTION_READINESS', verified_at: new Date().toISOString(), checks: [], evidence: {} }; } };
  for (const [name, value] of Object.entries(guard)) {
    if (typeof value !== 'function') continue;
    try {
      const out = value(verifier);
      assert.equal(guard.isGenuineReadinessVerifierCapability(out), false);
    } catch {
      // A rejecting/validating export is acceptable; minting one is not.
    }
  }
  assert.equal(guard.isGenuineReadinessVerifierCapability({ capability: 'genuine-readiness-verifier-v1' }), false);
  assert.equal(guard.unwrapGenuineReadinessVerifier({ capability: 'genuine-readiness-verifier-v1' }), null);
});

test('Phase 4.9.4: forged, copied, wrapped and serialized capability forms are refused in production', async () => {
  const { isGenuineReadinessVerifierCapability, unwrapGenuineReadinessVerifier } = await import('../../src/preparation/readiness/productionReadinessGuard.mjs');
  let calls = 0;
  const verifier = { async verify() { calls += 1; return { ready: true, banner: 'PRODUCTION_READINESS', verified_at: new Date().toISOString(), checks: [], evidence: {} }; } };
  const capShape = Object.freeze({ capability: 'genuine-readiness-verifier-v1' });
  const forgedCandidates = [
    { genuine: true, capability: 'genuine-readiness-verifier-v1', verify: verifier.verify },
    { mock: false, capability: 'genuine-readiness-verifier-v1', verify: verifier.verify },
    'genuine-readiness-verifier-v1',
    capShape,
    { ...capShape },
    Object.assign(Object.create(null), capShape),
    JSON.parse(JSON.stringify(capShape)),
    new Proxy(capShape, {}),
    Object.defineProperty({}, 'capability', { value: 'genuine-readiness-verifier-v1', enumerable: true }),
  ];
  for (const forged of forgedCandidates) {
    assert.equal(isGenuineReadinessVerifierCapability(forged), false);
    assert.equal(unwrapGenuineReadinessVerifier(forged), null);
    const r = resolveProductionReadinessVerifier({ mode: 'production', readinessVerifier: forged });
    assert.notEqual(r.outcome, READINESS_VERIFIER_OUTCOME.VERIFIER, 'forged capability must not be accepted');
    assert.equal(r.reason, 'readiness_verifier_not_trusted');
  }
  assert.equal(calls, 0);
});

test('Phase 4.9.4: direct production-mode PreparationManager rejects a plain verifier and never publishes READY', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-f04-'));
  try {
    const db = openPreparationDatabase(join(dir, 'p.sqlite'));
    const repo = new PreparationRepository(db);
    let calls = 0;
    const plain = { async verify() { calls += 1; return { ready: true, banner: 'PRODUCTION_READINESS', verified_at: new Date().toISOString(), checks: [], evidence: {} }; } };
    const m = new PreparationManager({ repository: repo, productionMode: true, readinessVerifier: plain });
    const r = await m.requestPreparation({ instruction_id: 'f04-1', strategy_id: 's', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 1, currency: 'USD', account_mode: 'DEMO', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30000).toISOString() });
    assert.equal(calls, 0, 'a plain verifier must never be invoked in production mode');
    assert.notEqual(r && r.status, 'READY');
    const row = db.prepare('SELECT status, failure_reason FROM preparations').get();
    assert.equal(row.status, 'NOT_READY');
    assert.equal(row.failure_reason, 'readiness_verifier_not_trusted');
    await m.close(); db.close();
  } finally { rmTolerant(dir); }
});

test('Phase 4.9.4: direct production-mode PreparationManager rejects a forged unavailable-shaped verifier', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-unavail-spoof-'));
  try {
    const db = openPreparationDatabase(join(dir, 'p.sqlite'));
    const repo = new PreparationRepository(db);
    let calls = 0;
    const fakeUnavailable = {
      mock: false, unavailable: true, verifier_kind: 'unavailable', unavailability_reason: 'not_a_real_placeholder',
      async verify() { calls += 1; return { ready: true, banner: 'NON_MOCK', verified_at: new Date().toISOString(), checks: [], evidence: { mock: false } }; },
    };
    const m = new PreparationManager({ repository: repo, productionMode: true, readinessVerifier: fakeUnavailable });
    const r = await m.requestPreparation({ instruction_id: 'f04-unavail-1', strategy_id: 's', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 1, currency: 'USD', account_mode: 'DEMO', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30000).toISOString() });
    assert.equal(calls, 0, 'a forged unavailable placeholder must never be invoked');
    assert.notEqual(r && r.status, 'READY');
    const row = db.prepare('SELECT status, failure_reason FROM preparations').get();
    assert.equal(row.status, 'NOT_READY');
    assert.equal(row.failure_reason, 'readiness_verifier_not_trusted');
    await m.close(); db.close();
  } finally { rmTolerant(dir); }
});

test('Phase 4.9.4: a proxied or copied authentic unavailable placeholder cannot inject a verifier', async () => {
  const { createUnavailableReadinessVerifier } = await import('../../src/preparation/readiness/productionReadinessGuard.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-proxy-unavail-'));
  try {
    const db = openPreparationDatabase(join(dir, 'p.sqlite'));
    const repo = new PreparationRepository(db);
    let calls = 0;
    const fakeVerify = async () => { calls += 1; return { ready: true, banner: 'PRODUCTION_READINESS', verified_at: new Date().toISOString(), checks: [], evidence: {} }; };
    const authentic = createUnavailableReadinessVerifier();
    const proxy = new Proxy(authentic, { get(target, prop, receiver) { return prop === 'verify' ? fakeVerify : Reflect.get(target, prop, receiver); } });
    const copy = { ...authentic, verify: fakeVerify };
    for (const candidate of [proxy, copy]) {
      const r = resolveProductionReadinessVerifier({ mode: 'production', readinessVerifier: candidate });
      assert.notEqual(r.outcome, READINESS_VERIFIER_OUTCOME.VERIFIER);
      assert.equal(r.reason, 'readiness_verifier_not_trusted');
      const m = new PreparationManager({ repository: repo, productionMode: true, readinessVerifier: candidate });
      const req = await m.requestPreparation({ instruction_id: 'proxy-unavail-' + calls, strategy_id: 's', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 1, currency: 'USD', account_mode: 'DEMO', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30000).toISOString() });
      assert.notEqual(req && req.status, 'READY');
      await m.close();
    }
    assert.equal(calls, 0, 'proxied/copied unavailable placeholder must never invoke injected verify');
    db.close();
  } finally { rmTolerant(dir); }
});

test('Phase 4.9.4: a mock verifier wrapped as non-mock is refused in production and never invoked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-wrapped-mock-'));
  try {
    const db = openPreparationDatabase(join(dir, 'p.sqlite'));
    const repo = new PreparationRepository(db);
    let calls = 0;
    const wrappedMock = {
      mock: false,
      async verify() { calls += 1; return { ready: true, banner: 'MOCK_READINESS_ONLY', verified_at: new Date().toISOString(), checks: [], evidence: { mock: true } }; },
    };
    const r = resolveProductionReadinessVerifier({ mode: 'production', readinessVerifier: wrappedMock });
    assert.notEqual(r.outcome, READINESS_VERIFIER_OUTCOME.VERIFIER);
    assert.equal(r.reason, 'readiness_verifier_not_trusted');
    assert.equal(calls, 0);
    const m = new PreparationManager({ repository: repo, productionMode: true, readinessVerifier: wrappedMock });
    await m.requestPreparation({ instruction_id: 'wrapped-mock-1', strategy_id: 's', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 1, currency: 'USD', account_mode: 'DEMO', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30000).toISOString() });
    assert.equal(calls, 0, 'wrapped mock must never be invoked in production');
    const row = db.prepare('SELECT status, failure_reason FROM preparations').get();
    assert.notEqual(row.status, 'READY');
    assert.equal(row.failure_reason, 'readiness_verifier_not_trusted');
    await m.close(); db.close();
  } finally { rmTolerant(dir); }
});

test('D6: production lifecycle with no verifier reports verifier unavailable and never READY', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx49-d6-'));
  try {
    const prep = initializePreparationSubsystem({ dbPath: join(dir, 'preparation.sqlite'), mode: 'production', now: () => Date.now() });
    assert.equal(prep.readiness_verifier_unavailable, true);
    assert.equal(prep.readiness_verifier_outcome, 'unavailable');
    const r = await prep.manager.requestPreparation(instr());
    assert.notEqual(r && r.status, 'READY', 'production must not publish READY without a real verifier');
    await prep.close();
  } finally { rmTolerant(dir); }
});

test('D7: explicit test-mode mock injection is accepted only when test-only capability is presented', () => {
  const inj = createTestMockVerifierInjection();
  const r = resolveProductionReadinessVerifier({ mode: 'test', mockInjection: inj });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.VERIFIER);
  assert.equal(r.mock_allowed, true);
  // In production the same injection is refused.
  const p = resolveProductionReadinessVerifier({ mode: 'production', mockInjection: inj });
  assert.equal(p.outcome, READINESS_VERIFIER_OUTCOME.MOCK_REFUSED);
  assert.equal(p.mock_allowed, false);
});