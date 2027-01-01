/**
 * STEP 6 Stage 4A — focused tests for SAFE production-readiness infrastructure
 * hardening (preparation binding + production trust boundary + carrier vs
 * identity distinction).
 *
 * Every test explicitly distinguishes HMAC carrier integrity (what the evidence
 * verifier proves) from authoritative Deriv account identity (UNAVAILABLE).
 *
 * Run: node --test tests/integration/step6Stage4AReadinessHardening.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AccountIdentityVerifier, IdentityEvidenceStore, EVIDENCE_SCHEMA_VERSION,
  signEvidencePayload, IDENTITY_STATUS, checkPreparationBinding,
} from '../../src/integration/accountIdentityVerifier.mjs';
import {
  resolveProductionReadinessVerifier, READINESS_VERIFIER_OUTCOME,
  READINESS_VERIFIER_GENUINE_CAPABILITY_NAME, createTestMockVerifierInjection,
  isGenuineReadinessVerifierCapability, unwrapGenuineReadinessVerifier,
} from '../../src/preparation/readiness/productionReadinessGuard.mjs';

const SECRET = 'S'.repeat(48);
const NOW = 1_700_000_000_000;

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-4a-'));
  const db = join(dir, 'id.sqlite3');
  const store = new IdentityEvidenceStore(db);
  return { dir, store, cleanup() { try { store.close(); } catch { /* ignore */ } try { rmSync(dir, { recursive: true, force: true }); } catch { /* win */ } } };
}
function payload(over = {}) {
  return {
    schema_version: EVIDENCE_SCHEMA_VERSION,
    provider: 'DERIV',
    evidence_id: Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2),
    login_id: 'CR1234',
    account_mode: 'DEMO',
    is_virtual: true,
    currency: 'USD',
    owner_id: 'owner-1',
    session_generation: 1,
    observation_seq: 1,
    observed_at_ms: NOW,
    expires_at_ms: NOW + 30_000,
    stable_observation_count: 1,
    provenance: 'browser_live_account_api',
    session_status: 'ACTIVE',
    revocation: { revoked: false, reason: null },
    ...over,
  };
}
function sign(obj, secret = SECRET) {
  const p = { ...obj }; delete p.signature;
  return { ...p, signature: signEvidencePayload(secret, p) };
}
function makeVerifier(store, opts = {}) {
  return new AccountIdentityVerifier({ store, secret: SECRET, clock: () => NOW, ...opts });
}

// --- Production trust boundary ----------------------------------------------

test('production rejects a mock verifier (mock flag)', () => {
  const mock = { mock: true, async verify() { return { ready: true }; } };
  const r = resolveProductionReadinessVerifier({ readinessVerifier: mock, mode: 'production' });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.MOCK_REFUSED);
  assert.equal(r.mock_allowed, false);
});

test('production refuses a mock/test injection unless mode is test', () => {
  const inj = createTestMockVerifierInjection({ mock: true, async verify() { return {}; } });
  const rProd = resolveProductionReadinessVerifier({ mockInjection: inj });
  assert.equal(rProd.outcome, READINESS_VERIFIER_OUTCOME.MOCK_REFUSED);
  const rTest = resolveProductionReadinessVerifier({ mockInjection: inj, mode: 'test' });
  assert.equal(rTest.outcome, READINESS_VERIFIER_OUTCOME.VERIFIER);
});

test('production has no exported generic capability issuer', () => {
  const fake = Object.freeze({
    capability: READINESS_VERIFIER_GENUINE_CAPABILITY_NAME,
    verifier: { verify() { return { ready: true }; }, mock: false },
  });
  assert.equal(isGenuineReadinessVerifierCapability(fake), false);
  assert.equal(unwrapGenuineReadinessVerifier(fake), null);
  const r = resolveProductionReadinessVerifier({ readinessVerifier: fake });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.UNAVAILABLE);
});

test('serialized/copied capability is NOT trusted in production', () => {
  const fakeClone = JSON.parse(JSON.stringify({
    capability: READINESS_VERIFIER_GENUINE_CAPABILITY_NAME, verifier: { verify: 'x' },
  }));
  assert.equal(isGenuineReadinessVerifierCapability(fakeClone), false);
  const r = resolveProductionReadinessVerifier({ readinessVerifier: fakeClone });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.UNAVAILABLE);
  assert.equal(r.mock_allowed, false);
});

test('production with no verifier reports UNAVAILABLE and never READY', async () => {
  const r = resolveProductionReadinessVerifier({});
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.UNAVAILABLE);
  const res = await r.verifier.verify();
  assert.equal(res.ready, false);
});

// --- Preparation binding (additive, non-authorizing) ------------------------

test('no binding requested -> checkPreparationBinding ok', () => {
  assert.equal(checkPreparationBinding(payload(), null).ok, true);
});

test('preparation binding matches when evidence identity agrees', () => {
  const ev = payload({ login_id: 'CR1234', account_mode: 'DEMO', currency: 'USD', owner_id: 'owner-1', session_generation: 1 });
  const prep = { preparation_id: 'prep-1', preparation_fingerprint: 'fp-1' };
  const r = checkPreparationBinding(ev, {
    preparation_id: 'prep-1', preparation_fingerprint: 'fp-1', contract_family: 'DIGITS',
    target_account_id: 'CR1234', target_account_type: 'DEMO', target_currency: 'USD',
    owner_id: 'owner-1', session_generation: 1,
  }, prep);
  assert.equal(r.ok, true);
});

test('preparation fingerprint mismatch rejected', () => {
  const ev = payload({});
  const prep = { preparation_id: 'prep-1', preparation_fingerprint: 'fp-1' };
  const r = checkPreparationBinding(ev, { preparation_id: 'prep-1', preparation_fingerprint: 'fp-2' }, prep);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^preparation_fingerprint_mismatch/);
});

test('empty preparation-scoped binding value rejected', () => {
  const ev = payload({});
  const r = checkPreparationBinding(ev, { preparation_id: '' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /^preparation_binding_empty/);
});

test('target account id/type/currency mismatch rejected', () => {
  const ev = payload({ login_id: 'CR9999', account_mode: 'DEMO', currency: 'USD' });
  assert.equal(checkPreparationBinding(ev, { target_account_id: 'CR1234' }).reason, 'preparation_target_account_mismatch');
  assert.equal(checkPreparationBinding(ev, { target_account_type: 'REAL' }).ok, false);
  assert.equal(checkPreparationBinding(ev, { target_currency: 'EUR' }).reason, 'preparation_target_currency_mismatch');
});

test('owner_id / session_generation binding mismatch rejected', () => {
  const ev = payload({ owner_id: 'owner-1', session_generation: 2 });
  assert.equal(checkPreparationBinding(ev, { owner_id: 'owner-2' }).reason, 'preparation_owner_id_mismatch');
  assert.equal(checkPreparationBinding(ev, { session_generation: 1 }).reason, 'preparation_session_generation_mismatch');
});

test('verify() enforces preparationBinding and fails closed before advancing anchor', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ login_id: 'CR1234', account_mode: 'DEMO', currency: 'USD' }));
    const r = v.verify(e, { preparationBinding: { target_account_id: 'CR9999' } });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.match(r.reason, /^preparation_target_account_mismatch/);
    assert.equal(t.store.seenReplay(e.evidence_id), false);
    assert.equal(t.store.getAnchor(e.owner_id), null);
  } finally { t.cleanup(); }
});

test('verify() passes preparationBinding when identity agrees', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e1 = sign(payload({ observation_seq: 1, observed_at_ms: NOW }));
    const e2 = sign(payload({ observation_seq: 2, observed_at_ms: NOW + 1000, stable_observation_count: 2 }));
    const binding = { target_account_id: 'CR1234', target_account_type: 'DEMO', target_currency: 'USD', owner_id: 'owner-1', session_generation: 1 };
    v.verify(e1, { preparationBinding: binding });
    const r = v.verify(e2, { preparationBinding: binding });
    assert.equal(r.status, IDENTITY_STATUS.VERIFIED);
  } finally { t.cleanup(); }
});

test('carrier integrity (HMAC) is NOT authoritative Deriv identity', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e1 = sign(payload({ observation_seq: 1, observed_at_ms: NOW }));
    const e2 = sign(payload({ observation_seq: 2, observed_at_ms: NOW + 1000, stable_observation_count: 2 }));
    v.verify(e1);
    const r = v.verify(e2);
    assert.equal(r.status, IDENTITY_STATUS.VERIFIED);
    assert.equal(r.execution_authorized, false);
    assert.equal(r.purchase_capability, false);
  } finally { t.cleanup(); }
});

test('invalid HMAC rejected (carrier tampering)', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const good = sign(payload({ observation_seq: 1 }));
    const tampered = { ...good, login_id: 'CR9999' };
    const r = v.verify(tampered);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'signature_invalid');
  } finally { t.cleanup(); }
});

test('missing evidence secret -> UNAVAILABLE (fail closed)', () => {
  const t = tmpStore();
  try {
    const v = new AccountIdentityVerifier({ store: t.store, secret: '', clock: () => NOW });
    const r = v.verify(sign(payload({ observation_seq: 1 })));
    assert.equal(r.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.equal(r.reason, 'verification_key_unavailable');
  } finally { t.cleanup(); }
});

test('Stage A-D regression: production guard fails closed with no capability issuer', () => {
  const r = resolveProductionReadinessVerifier({ readinessVerifier: { verify() {} } });
  assert.equal(r.outcome, READINESS_VERIFIER_OUTCOME.UNAVAILABLE);
});


// --- STEP 6 Stage 4A Corrective 1 (F-1): strict type validation -------------
// Malformed supplied binding values must fail closed with
// `preparation_binding_malformed:<field>` (never coerced with String()/Number()).

const MALFORMED_CASES = [
  ['array account id', { target_account_id: ['CR1234'] }, 'target_account_id'],
  ['object account id (custom toString)', { target_account_id: { toString: () => 'CR1234' } }, 'target_account_id'],
  ['number account id', { target_account_id: 1234 }, 'target_account_id'],
  ['String wrapper account id', { target_account_id: new String('CR1234') }, 'target_account_id'],
  ['non-string account type', { target_account_type: true }, 'target_account_type'],
  ['non-string currency', { target_currency: ['USD'] }, 'target_currency'],
  ['non-string owner id', { owner_id: 42 }, 'owner_id'],
  ['non-integer session generation', { session_generation: 1.5 }, 'session_generation'],
  ['numeric-string session generation', { session_generation: '1' }, 'session_generation'],
  ['malformed preparation id', { preparation_id: ['prep-1'] }, 'preparation_id'],
  ['malformed preparation fingerprint', { preparation_fingerprint: 7 }, 'preparation_fingerprint'],
  ['malformed contract family', { contract_family: true }, 'contract_family'],
  ['malformed execution attempt id', { execution_attempt_id: { toString: () => 'a1' } }, 'execution_attempt_id'],
  ['null supplied account id', { target_account_id: null }, 'target_account_id'],
];

for (const [name, binding, field] of MALFORMED_CASES) {
  test(`F-1 strict type: ${name} fails closed`, () => {
    const ev = payload({ login_id: 'CR1234', account_mode: 'DEMO', currency: 'USD', owner_id: 'owner-1', session_generation: 1 });
    const r = checkPreparationBinding(ev, binding);
    assert.equal(r.ok, false);
    assert.equal(r.reason, `preparation_binding_malformed:${field}`);
  });
}

test('F-1: audit reproduction — array and custom-toString bindings now fail closed', () => {
  const ev = payload({ login_id: 'CR1234' });
  const arr = checkPreparationBinding(ev, { target_account_id: ['CR1234'] });
  assert.equal(arr.ok, false);
  assert.equal(arr.reason, 'preparation_binding_malformed:target_account_id');
  const obj = checkPreparationBinding(ev, { target_account_id: { toString: () => 'CR1234' } });
  assert.equal(obj.ok, false);
  assert.equal(obj.reason, 'preparation_binding_malformed:target_account_id');
});

test('F-1: valid string/integer bindings still succeed', () => {
  const ev = payload({ login_id: 'CR1234', account_mode: 'DEMO', currency: 'USD', owner_id: 'owner-1', session_generation: 2 });
  const r = checkPreparationBinding(ev, {
    target_account_id: 'CR1234', target_account_type: 'DEMO', target_currency: 'USD',
    owner_id: 'owner-1', session_generation: 2,
    preparation_id: 'prep-1', preparation_fingerprint: 'fp-1', contract_family: 'DIGITS', execution_attempt_id: 'a1',
  });
  assert.equal(r.ok, true);
});

test('F-1: correctly typed but unequal values keep existing mismatch outcomes', () => {
  const ev = payload({ login_id: 'CR1234', account_mode: 'DEMO', currency: 'USD', owner_id: 'owner-1', session_generation: 1 });
  assert.equal(checkPreparationBinding(ev, { target_account_id: 'CR9999' }).reason, 'preparation_target_account_mismatch');
  assert.equal(checkPreparationBinding(ev, { target_account_type: 'REAL' }).reason, 'preparation_target_account_type_mismatch');
  assert.equal(checkPreparationBinding(ev, { target_currency: 'EUR' }).reason, 'preparation_target_currency_mismatch');
  assert.equal(checkPreparationBinding(ev, { owner_id: 'owner-2' }).reason, 'preparation_owner_id_mismatch');
  assert.equal(checkPreparationBinding(ev, { session_generation: 9 }).reason, 'preparation_session_generation_mismatch');
});

test('F-1: malformed binding does not advance replay or anchor state', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ login_id: 'CR1234', observation_seq: 1 }));
    const r = v.verify(e, { preparationBinding: { target_account_id: ['CR1234'] } });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'preparation_binding_malformed:target_account_id');
    assert.equal(t.store.seenReplay(e.evidence_id), false);
    assert.equal(t.store.getAnchor('owner-1'), null);
  } finally { t.cleanup(); }
});

test('F-1: a later correctly bound verification still succeeds after malformed attempt', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e1 = sign(payload({ observation_seq: 1, observed_at_ms: NOW }));
    const r1 = v.verify(e1, { preparationBinding: { target_account_id: ['CR1234'] } });
    assert.equal(r1.status, IDENTITY_STATUS.REJECTED);
    // same evidence, now correctly typed binding -> proceeds normally (not poisoned)
    const r2 = v.verify(e1, { preparationBinding: { target_account_id: 'CR1234' } });
    assert.equal(r2.status, IDENTITY_STATUS.UNAVAILABLE); // first stable observation pending
    const e2 = sign(payload({ observation_seq: 2, observed_at_ms: NOW + 1000, stable_observation_count: 2 }));
    const r3 = v.verify(e2, { preparationBinding: { target_account_id: 'CR1234' } });
    assert.equal(r3.status, IDENTITY_STATUS.VERIFIED);
  } finally { t.cleanup(); }
});
