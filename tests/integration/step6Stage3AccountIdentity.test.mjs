/**
 * STEP 6 Stage 3 — MambaFX (Node) focused tests for the independent account-
 * identity evidence verifier + broker. Fixtures validate CODE BEHAVIOUR ONLY.
 *
 * Run: node --test tests/integration/step6Stage3AccountIdentity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';

import {
  AccountIdentityVerifier, IdentityEvidenceStore, EVIDENCE_SCHEMA_VERSION,
  signEvidencePayload, validateEvidenceSchema, IDENTITY_STATUS, canonicalJson,
} from '../../src/integration/accountIdentityVerifier.mjs';
import { AccountIdentityBroker } from '../../src/integration/accountIdentityBroker.mjs';

const SECRET = 'S'.repeat(48);
const NOW = 1_700_000_000_000;

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-id-'));
  const db = join(dir, 'id.sqlite3');
  const store = new IdentityEvidenceStore(db);
  const extraStores = [];
  const track = (s) => { extraStores.push(s); return s; };
  const cleanup = () => {
    for (const s of [store, ...extraStores]) { try { s.close(); } catch { /* ignore */ } }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort on Windows */ }
  };
  return { dir, db, store, track, cleanup };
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
  const p = { ...obj };
  delete p.signature;
  return { ...p, signature: signEvidencePayload(secret, p) };
}

function makeVerifier(store, opts = {}) {
  return new AccountIdentityVerifier({ store, secret: SECRET, clock: () => NOW, ...opts });
}

test('valid DEMO identity: two stable independent observations -> VERIFIED', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e1 = sign(payload({ observation_seq: 1, observed_at_ms: NOW }));
    const e2 = sign(payload({ observation_seq: 2, observed_at_ms: NOW + 1000, stable_observation_count: 2 }));
    const r1 = v.verify(e1);
    assert.equal(r1.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.equal(r1.reason, 'insufficient_stable_observations');
    const r2 = v.verify(e2);
    assert.equal(r2.status, IDENTITY_STATUS.VERIFIED);
    assert.equal(r2.account_mode, 'DEMO');
    assert.equal(r2.is_virtual, true);
    assert.equal(r2.execution_authorized, false);
    assert.equal(r2.purchase_capability, false);
  } finally { t.cleanup(); }
});

test('REAL account is classified REAL (not DEMO)', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ account_mode: 'REAL', is_virtual: false }));
    const r = v.verify(e, { enforceStable: false });
    assert.equal(r.status, IDENTITY_STATUS.VERIFIED);
    assert.equal(r.account_mode, 'REAL');
  } finally { t.cleanup(); }
});

test('is_virtual conflict rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ account_mode: 'DEMO', is_virtual: false }));
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'conflicting_account_mode');
  } finally { t.cleanup(); }
});

test('forged signature rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload());
    e.signature = '0'.repeat(64);
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'signature_invalid');
  } finally { t.cleanup(); }
});

test('tampered payload rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload());
    e.login_id = 'CR9999';
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'signature_invalid');
  } finally { t.cleanup(); }
});

test('wrong secret rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload(), 'X'.repeat(48));
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'signature_invalid');
  } finally { t.cleanup(); }
});

test('unknown security-critical field rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign({ ...payload(), execution_authorized: true });
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.match(r.reason, /unexpected_field/);
  } finally { t.cleanup(); }
});

test('missing field rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const p = payload(); delete p.is_virtual;
    const r = v.verify(sign(p));
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.match(r.reason, /missing_field/);
  } finally { t.cleanup(); }
});

test('malformed schema rejected', () => {
  assert.equal(validateEvidenceSchema('not-an-object').ok, false);
  assert.equal(validateEvidenceSchema(null).ok, false);
});

test('replay of the same evidence_id rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ observation_seq: 1 }));
    v.verify(e, { enforceStable: false });
    const r = v.verify(e, { enforceStable: false });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'replay_detected');
  } finally { t.cleanup(); }
});

test('out-of-order observation rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    v.verify(sign(payload({ observation_seq: 5, observed_at_ms: NOW })), { enforceStable: false });
    const r = v.verify(sign(payload({ observation_seq: 3, observed_at_ms: NOW + 2000 })), { enforceStable: false });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'observation_not_independent');
  } finally { t.cleanup(); }
});

test('duplicate observation (same seq) rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    v.verify(sign(payload({ observation_seq: 1, observed_at_ms: NOW })), { enforceStable: false });
    const r = v.verify(sign(payload({ observation_seq: 1, observed_at_ms: NOW + 1000 })), { enforceStable: false });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'observation_not_independent');
  } finally { t.cleanup(); }
});

test('too-soon second observation does not count as stable', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    v.verify(sign(payload({ observation_seq: 1, observed_at_ms: NOW })), { enforceStable: false });
    const r = v.verify(sign(payload({ observation_seq: 2, observed_at_ms: NOW + 200 })));
    assert.equal(r.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.equal(r.reason, 'insufficient_stable_observations');
  } finally { t.cleanup(); }
});

test('stale / expired evidence rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store, { clock: () => NOW + 60_000 });
    const e = sign(payload({ observed_at_ms: NOW, expires_at_ms: NOW + 30_000 }));
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'evidence_expired');
  } finally { t.cleanup(); }
});

test('excessive clock skew (future observed_at) rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ observed_at_ms: NOW + 60_000, expires_at_ms: NOW + 90_000 }));
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'clock_skew_observed_future');
  } finally { t.cleanup(); }
});

test('session change between observations rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    v.verify(sign(payload({ observation_seq: 1, session_generation: 1 })), { enforceStable: false });
    const r = v.verify(sign(payload({ observation_seq: 2, session_generation: 2, observed_at_ms: NOW + 2000 })), { enforceStable: false });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'session_changed_between_observations');
  } finally { t.cleanup(); }
});

test('account switch between observations rejected + durable revoke', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    v.verify(sign(payload({ observation_seq: 1, login_id: 'CR1111' })), { enforceStable: false });
    const r = v.verify(sign(payload({ observation_seq: 2, login_id: 'CR2222', observed_at_ms: NOW + 2000 })), { enforceStable: false });
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'account_switched_between_observations');
    // durable revocation survives a fresh store/verifier (restart)
    const v2 = makeVerifier(t.track(new IdentityEvidenceStore(t.db)));
    const r2 = v2.verify(sign(payload({ observation_seq: 3, login_id: 'CR2222', observed_at_ms: NOW + 3000 })), { enforceStable: false });
    assert.equal(r2.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.match(r2.reason, /account_revoked/);
  } finally { t.cleanup(); }
});

test('revoked session blocks new evidence', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    v.revokeSession('owner-1', 1, 'browser_disconnect_stop');
    const r = v.verify(sign(payload()));
    assert.equal(r.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.match(r.reason, /session_revoked/);
  } finally { t.cleanup(); }
});

test('UNAVAILABLE evidence never accepted as verified', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ session_status: 'UNAVAILABLE', login_id: 'UNAVAILABLE', account_mode: 'UNVERIFIED', is_virtual: null, currency: null, revocation: { revoked: true, reason: 'missing_login_id' } }));
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.notEqual(r.status, IDENTITY_STATUS.VERIFIED);
  } finally { t.cleanup(); }
});

test('missing secret fails closed to UNAVAILABLE', () => {
  const t = tmpStore();
  try {
    const v = new AccountIdentityVerifier({ store: t.store, secret: '', clock: () => NOW });
    const r = v.verify(sign(payload()));
    assert.equal(r.status, IDENTITY_STATUS.UNAVAILABLE);
    assert.equal(r.reason, 'verification_key_unavailable');
  } finally { t.cleanup(); }
});

test('inflated stable_observation_count rejected', () => {
  const t = tmpStore();
  try {
    const v = makeVerifier(t.store);
    const e = sign(payload({ stable_observation_count: 2 }));
    const r = v.verify(e);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'stable_observation_count_inflated');
  } finally { t.cleanup(); }
});

test('canonical JSON matches Python signer ordering', () => {
  // Sorted keys, no signature key, compact separators.
  const obj = { b: 1, a: 2, signature: 'x' };
  assert.equal(canonicalJson(obj), '{"a":2,"b":1}');
});

// ---- Broker: transport + independent verification path ----

function fakeFetch(responses) {
  let i = 0;
  return async () => {
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return { ok: r.status === 200, status: r.status, json: async () => r.body };
  };
}

test('broker: disabled by default -> UNAVAILABLE', async () => {
  const t = tmpStore();
  try {
    const broker = new AccountIdentityBroker({ baseUrl: 'http://127.0.0.1:8765', token: 't', secret: SECRET, store: t.store, enabled: false });
    const r = await broker.establish();
    assert.equal(r.ok, false);
    assert.equal(r.status, IDENTITY_STATUS.UNAVAILABLE);
  } finally { t.cleanup(); }
});

test('broker: non-loopback target rejected', async () => {
  const t = tmpStore();
  try {
    const broker = new AccountIdentityBroker({ baseUrl: 'http://evil.example:8765', token: 't', secret: SECRET, store: t.store, enabled: true });
    const r = await broker.establish();
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'non_loopback_target');
  } finally { t.cleanup(); }
});

test('broker: establishes VERIFIED after two independent signed observations', async () => {
  const t = tmpStore();
  try {
    const e1 = sign(payload({ observation_seq: 1, observed_at_ms: NOW, stable_observation_count: 1 }));
    const e2 = sign(payload({ observation_seq: 2, observed_at_ms: NOW + 1000, stable_observation_count: 2 }));
    const broker = new AccountIdentityBroker({
      baseUrl: 'http://127.0.0.1:8765', token: 't', secret: SECRET, store: t.store, enabled: true,
      clock: () => NOW, fetchImpl: fakeFetch([{ status: 200, body: e1 }, { status: 200, body: e2 }]),
    });
    const r = await broker.establish({ sleepImpl: async () => { } });
    assert.equal(r.ok, true);
    assert.equal(r.status, IDENTITY_STATUS.VERIFIED);
    assert.equal(r.execution_authorized, false);
    assert.equal(r.account_mode, 'DEMO');
  } finally { t.cleanup(); }
});

test('broker: rejected response is fail-closed', async () => {
  const t = tmpStore();
  try {
    const bad = sign(payload()); bad.signature = '0'.repeat(64);
    const broker = new AccountIdentityBroker({
      baseUrl: 'http://127.0.0.1:8765', token: 't', secret: SECRET, store: t.store, enabled: true,
      clock: () => NOW, fetchImpl: fakeFetch([{ status: 200, body: bad }]),
    });
    const r = await broker.establish({ sleepImpl: async () => { } });
    assert.equal(r.ok, false);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
  } finally { t.cleanup(); }
});

test('broker: unauthorized (401) fail-closed', async () => {
  const t = tmpStore();
  try {
    const broker = new AccountIdentityBroker({
      baseUrl: 'http://127.0.0.1:8765', token: 't', secret: SECRET, store: t.store, enabled: true,
      clock: () => NOW, fetchImpl: fakeFetch([{ status: 401, body: { error: 'unauthorized' } }]),
    });
    const r = await broker.establish({ sleepImpl: async () => { } });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'unauthorized');
  } finally { t.cleanup(); }
});

test('broker: response claiming execution authority rejected', async () => {
  const t = tmpStore();
  try {
    const evil = sign(payload()); evil.execution_authorized = true;
    const broker = new AccountIdentityBroker({
      baseUrl: 'http://127.0.0.1:8765', token: 't', secret: SECRET, store: t.store, enabled: true,
      clock: () => NOW, fetchImpl: fakeFetch([{ status: 200, body: evil }]),
    });
    const r = await broker.verifyOnce(evil);
    assert.equal(r.status, IDENTITY_STATUS.REJECTED);
    assert.equal(r.reason, 'unexpected_capability_claim');
  } finally { t.cleanup(); }
});

test('HMAC matches the Python-style secret over canonical JSON', () => {
  const e = payload({ observation_seq: 7 });
  delete e.signature;
  const pyEquivalent = canonicalJson(e);
  const expected = createHmac('sha256', Buffer.from(SECRET, 'utf8')).update(pyEquivalent, 'utf8').digest('hex');
  assert.equal(signEvidencePayload(SECRET, e), expected);
});
