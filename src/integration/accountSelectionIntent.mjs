/**
 * STEP 6 Stage 3 — Stage A: account-selection INTENT emitter (MambaFX side).
 *
 * Emits a signed, replay-resistant ACCOUNT_SELECTION_INTENT to SAT when the
 * operator selects a Deriv account in the existing MambaFX integration. It
 * reuses the existing OAuth-authenticated identity/account source (the Worker
 * account enumeration / the SPA-selected account) and NEVER creates another
 * OAuth integration or a second Deriv connection.
 *
 * HARD BOUNDARIES (Stage A)
 * -------------------------
 *  - A signal proves the ORIGIN AND INTEGRITY of the selection INTENT. It does
 *    NOT prove the independent identity of the active Deriv browser account. The
 *    target is an ACCOUNT_SELECTION_INTENT (a *requested* account), never a
 *    VERIFIED_DERIV_ACCOUNT_IDENTITY. DERIV_ACCOUNT_IDENTITY remains UNAVAILABLE.
 *  - Never includes OAuth access tokens, refresh tokens, cookies, session tokens
 *    or any secret other than the HMAC key (which never leaves this process).
 *  - No browser navigation, no click, no account switching, no proposal, no
 *    purchase, no execution authority.
 *  - Signing uses canonical JSON identical to the SAT Stage 3 evidence signer
 *    (sorted keys by code point, compact separators, ensure_ascii).
 *  - Uses only Node built-ins (node:crypto). No new dependency.
 */
import { createHmac, randomUUID } from 'node:crypto';

export const INTENT_SCHEMA_VERSION = 'mfx.deriv.account_selection_intent.v1';
export const PROVIDER = 'DERIV';
export const SIGNAL_TYPE = 'ACCOUNT_SELECTION_INTENT';

/** Shared HMAC secret for the MAMBAFX->SAT selection-intent signal (server-side only). */
export const SECRET_ENV = 'ACCOUNT_SELECTION_INTENT_SECRET';
export const MIN_SECRET_LENGTH = 32;

/** SAT ingress path for the selection intent (Stage A). */
export const SAT_INTENT_PATH = '/v1/browser/account-selection-intent';

/** Closed schema field set (must match account_selection_intent.py). */
export const INTENT_FIELDS = Object.freeze([
  'schema_version', 'provider', 'signal_type', 'event_id', 'nonce', 'account_id',
  'account_type', 'currency', 'source_generation', 'event_seq', 'issued_at_ms', 'signature',
]);

const ACCOUNT_ID_RE = /^[A-Z0-9_-]{1,64}$/;
const ACCOUNT_TYPES = new Set(['demo', 'real']);

/** Deterministic canonical JSON identical to the Python signer (ensure_ascii). */
function _sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(_sortKeysDeep);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => {
      const aa = Array.from(a).map((ch) => ch.codePointAt(0));
      const bb = Array.from(b).map((ch) => ch.codePointAt(0));
      const n = Math.min(aa.length, bb.length);
      for (let i = 0; i < n; i += 1) {
        if (aa[i] !== bb[i]) return aa[i] - bb[i];
      }
      return aa.length - bb.length;
    });
    const out = {};
    for (const k of keys) out[k] = _sortKeysDeep(value[k]);
    return out;
  }
  return value;
}

export function canonicalJson(payload) {
  const withoutSig = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'signature') continue;
    withoutSig[k] = v;
  }
  const ordered = _sortKeysDeep(withoutSig);
  return JSON.stringify(ordered).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function resolveIntentSecret(explicit) {
  const raw = String(explicit !== undefined ? explicit : (process.env[SECRET_ENV] || '')).trim();
  return raw.length >= MIN_SECRET_LENGTH ? raw : '';
}

export function signIntentPayload(secret, payload) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error('intent_signing_secret_unavailable');
  }
  const body = canonicalJson(payload);
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(body, 'utf8').digest('hex');
}

/**
 * Build (but do not send) a signed ACCOUNT_SELECTION_INTENT.
 *
 * target: { account_id, account_type?, currency?, source_generation?, event_seq?, event_id?, nonce?, issued_at_ms? }
 * Returns { ok, reason } or { ok: true, signal }.
 * Fail-closed: invalid fields are rejected, never silently repaired.
 */
export function buildAccountSelectionIntent(target, secret, opts = {}) {
  const s = typeof secret === 'string' ? secret : '';
  if (s.length < MIN_SECRET_LENGTH) return { ok: false, reason: 'signing_secret_unavailable' };
  if (!target || typeof target !== 'object') return { ok: false, reason: 'invalid_target' };
  const accountId = typeof target.account_id === 'string' ? target.account_id.trim() : '';
  if (!ACCOUNT_ID_RE.test(accountId)) return { ok: false, reason: 'invalid_account_id' };
  let accountType = target.account_type === undefined ? null : target.account_type;
  if (accountType !== null) {
    if (typeof accountType !== 'string') return { ok: false, reason: 'invalid_account_type' };
    accountType = accountType.toLowerCase();
    if (!ACCOUNT_TYPES.has(accountType)) return { ok: false, reason: 'invalid_account_type' };
  }
  let currency = target.currency === undefined || target.currency === null ? null : target.currency;
  if (currency !== null) {
    if (typeof currency !== 'string') return { ok: false, reason: 'invalid_currency' };
    currency = currency.toUpperCase();
    if (!/^[A-Z]{3,5}$/.test(currency)) return { ok: false, reason: 'invalid_currency' };
  }
  const sourceGeneration = Number.isInteger(target.source_generation) && target.source_generation >= 0
    ? target.source_generation : (Number.isInteger(opts.source_generation) && opts.source_generation >= 0 ? opts.source_generation : 0);
  const eventSeq = Number.isInteger(target.event_seq) && target.event_seq >= 1
    ? target.event_seq : (Number.isInteger(opts.event_seq) && opts.event_seq >= 1 ? opts.event_seq : 1);
  const issuedAtMs = Number.isInteger(target.issued_at_ms) ? target.issued_at_ms : (Number.isInteger(opts.issued_at_ms) ? opts.issued_at_ms : Date.now());
  const eventId = typeof target.event_id === 'string' && target.event_id.trim()
    ? target.event_id.trim() : (opts.event_id || randomUUID().replace(/-/g, ''));
  const nonce = typeof target.nonce === 'string' && target.nonce.trim()
    ? target.nonce.trim() : (opts.nonce || randomUUID());

  const payload = {
    schema_version: INTENT_SCHEMA_VERSION,
    provider: PROVIDER,
    signal_type: SIGNAL_TYPE,
    event_id: eventId,
    nonce,
    account_id: accountId,
    account_type: accountType,
    currency,
    source_generation: sourceGeneration,
    event_seq: eventSeq,
    issued_at_ms: issuedAtMs,
  };
  payload.signature = signIntentPayload(s, payload);
  return { ok: true, signal: payload };
}

/**
 * POST a signed intent to SAT's loopback ingress with bearer auth + HMAC.
 * Returns { ok, status, body }. Sends the intent ONLY; never navigates/switches.
 */
export async function sendAccountSelectionIntent(target, opts = {}) {
  const secret = resolveIntentSecret(opts.secret);
  const built = buildAccountSelectionIntent(target, secret, opts);
  if (!built.ok) return { ok: false, reason: built.reason, status: 0, body: { error: built.reason } };
  const baseUrl = String(opts.baseUrl || process.env.SUPER_AI_TRADER_BASE_URL || process.env.SUPER_AI_TRADER_URL || '').replace(/\/+$/, '');
  const token = String(opts.token || process.env.SUPER_AI_TRADER_TOKEN || '');
  if (!baseUrl) return { ok: false, reason: 'sat_base_url_unavailable', status: 0, body: { error: 'sat_base_url_unavailable' } };
  if (typeof fetch !== 'function') return { ok: false, reason: 'fetch_unavailable', status: 0, body: { error: 'fetch_unavailable' } };
  const url = baseUrl + SAT_INTENT_PATH;
  const body = JSON.stringify(built.signal);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token,
    },
    body,
  });
  let parsed = {};
  try { parsed = await res.json(); } catch { parsed = {}; }
  return { ok: res.ok, status: res.status, body: parsed, signal: built.signal };
}

export const __test__ = { ACCOUNT_ID_RE, ACCOUNT_TYPES };
