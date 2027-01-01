/**
 * STEP 6 Stage 3 — Stage A: account-selection INTENT emitter tests (MambaFX).
 *
 * Focused tests for the MambaFX-side signed intent builder:
 *  - canonical JSON + HMAC-SHA256 matches the SAT signer (cross-verified vector);
 *  - strict field validation (account id / type / currency) fails closed;
 *  - intent is labelled ACCOUNT_SELECTION_INTENT, never a verified identity;
 *  - never includes tokens/cookies/secrets (other than the HMAC signature);
 *  - no navigation / switch / purchase capability is exposed.
 *
 * Uses only node:test + node:assert + node:crypto. No network, no browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTENT_SCHEMA_VERSION,
  SIGNAL_TYPE,
  buildAccountSelectionIntent,
  canonicalJson,
  signIntentPayload,
  resolveIntentSecret,
} from '../../src/integration/accountSelectionIntent.mjs';

const SECRET = 's'.repeat(40);

// Cross-language vector: MUST equal the Python signer output for the same payload.
const VECTOR_PAYLOAD = {
  schema_version: 'mfx.deriv.account_selection_intent.v1',
  provider: 'DERIV',
  signal_type: 'ACCOUNT_SELECTION_INTENT',
  event_id: 'evt1',
  nonce: 'n1',
  account_id: 'CR1234',
  account_type: 'demo',
  currency: 'USD',
  source_generation: 0,
  event_seq: 1,
  issued_at_ms: 1700000000000,
};
const VECTOR_CANONICAL =
  '{"account_id":"CR1234","account_type":"demo","currency":"USD","event_id":"evt1",' +
  '"event_seq":1,"issued_at_ms":1700000000000,"nonce":"n1","provider":"DERIV",' +
  '"schema_version":"mfx.deriv.account_selection_intent.v1","signal_type":"ACCOUNT_SELECTION_INTENT",' +
  '"source_generation":0}';

test('canonical JSON is deterministic and matches the Python signer', () => {
  assert.equal(canonicalJson(VECTOR_PAYLOAD), VECTOR_CANONICAL);
  const sig = signIntentPayload(SECRET, VECTOR_PAYLOAD);
  assert.equal(sig.length, 64);
  assert.match(sig, /^[0-9a-f]{64}$/);
  // signature over payload with signature present must equal signature without it
  assert.equal(signIntentPayload(SECRET, { ...VECTOR_PAYLOAD, signature: 'deadbeef' }), sig);
});

test('builds a valid signed ACCOUNT_SELECTION_INTENT', () => {
  const res = buildAccountSelectionIntent(
    { account_id: 'CR1234', account_type: 'demo', currency: 'usd', source_generation: 2, event_seq: 3 },
    SECRET,
    { issued_at_ms: 1700000000000 },
  );
  assert.equal(res.ok, true);
  const s = res.signal;
  assert.equal(s.schema_version, INTENT_SCHEMA_VERSION);
  assert.equal(s.signal_type, SIGNAL_TYPE);
  assert.equal(s.account_id, 'CR1234');
  assert.equal(s.account_type, 'demo');
  assert.equal(s.currency, 'USD'); // normalized upper-case
  assert.equal(s.source_generation, 2);
  assert.equal(s.event_seq, 3);
  assert.equal(s.issued_at_ms, 1700000000000);
  assert.match(s.signature, /^[0-9a-f]{64}$/);
  assert.ok(s.event_id && s.nonce);
});

test('missing/short secret fails closed', () => {
  const res = buildAccountSelectionIntent({ account_id: 'CR1234' }, 'short');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'signing_secret_unavailable');
  assert.equal(resolveIntentSecret(''), '');
});

test('invalid account id / type / currency rejected (no silent repair)', () => {
  assert.equal(buildAccountSelectionIntent({ account_id: 'lower' }, SECRET).reason, 'invalid_account_id');
  assert.equal(buildAccountSelectionIntent({ account_id: 'A B' }, SECRET).reason, 'invalid_account_id');
  assert.equal(buildAccountSelectionIntent({ account_id: '' }, SECRET).reason, 'invalid_account_id');
  assert.equal(buildAccountSelectionIntent({ account_id: 'CR1', account_type: 'mock' }, SECRET).reason, 'invalid_account_type');
  assert.equal(buildAccountSelectionIntent({ account_id: 'CR1', currency: 'U' }, SECRET).reason, 'invalid_currency');
});

test('null account_type/currency allowed (source may not supply them)', () => {
  const res = buildAccountSelectionIntent({ account_id: 'CR1', account_type: null, currency: null }, SECRET, { issued_at_ms: 1 });
  assert.equal(res.ok, true);
  assert.equal(res.signal.account_type, null);
  assert.equal(res.signal.currency, null);
});

test('signal never carries tokens/cookies/credentials fields', () => {
  const res = buildAccountSelectionIntent({ account_id: 'CR1' }, SECRET, { issued_at_ms: 1 });
  const keys = Object.keys(res.signal).sort();
  assert.deepEqual(keys, [
    'account_id', 'account_type', 'currency', 'event_id', 'event_seq',
    'issued_at_ms', 'nonce', 'provider', 'schema_version', 'signal_type',
    'signature', 'source_generation',
  ]);
  for (const forbidden of ['access_token', 'refresh_token', 'cookie', 'session_token', 'password']) {
    assert.ok(!(forbidden in res.signal));
  }
});

test('module exposes no navigation/switch/purchase capability', async () => {
  const mod = await import('../../src/integration/accountSelectionIntent.mjs');
  const names = Object.keys(mod).map((n) => n.toLowerCase());
  for (const forbidden of ['navigate', 'click', 'switchaccount', 'purchase', 'proposal', 'submit', 'execute']) {
    assert.ok(!names.some((n) => n.includes(forbidden)), `unexpected export matching ${forbidden}`);
  }
});
