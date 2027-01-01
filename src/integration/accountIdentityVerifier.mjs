/**
 * STEP 6 Stage 3 — Node-side INDEPENDENT account-identity evidence verifier.
 *
 * The Node/MambaFX side must NEVER trust a browser or frontend assertion merely
 * because it came back from an endpoint. It independently verifies every
 * received evidence record:
 *
 *   - provider + schema version (closed schema; unknown fields rejected)
 *   - login-id provenance / completeness (no inferred security field)
 *   - DEMO/REAL + is_virtual agreement
 *   - currency
 *   - BrowserOwner identity (owner_id + session_generation)
 *   - observation sequence monotonicity + stable-observation policy (2 stable,
 *     independent observations, interval elapsed, no account/session switch)
 *   - timestamp skew + expiry (freshness)
 *   - HMAC-SHA256 cryptographic integrity (recomputed independently)
 *   - replay protection (durable)
 *   - revocation (durable)
 *   - account/session consistency
 *
 * Conflicting, incomplete, stale or unverifiable evidence results in
 * UNAVAILABLE or REJECTED. Evidence validity is NEVER execution authorization.
 *
 * Uses only Node built-ins (node:crypto, node:sqlite). No new dependency.
 */
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const EVIDENCE_SCHEMA_VERSION = 'mfx.deriv.account_identity.evidence.v1';
export const PROVIDER = 'DERIV';
export const SECRET_ENV = 'DERIV_IDENTITY_EVIDENCE_SECRET';
export const MIN_SECRET_LENGTH = 32;
export const DEFAULT_MAX_SKEW_MS = 5000;
export const REQUIRED_STABLE_OBSERVATIONS = 2;
export const DEFAULT_STABLE_INTERVAL_MS = 1000;

export const EVIDENCE_FIELDS = Object.freeze([
  'schema_version', 'provider', 'evidence_id', 'login_id', 'account_mode',
  'is_virtual', 'currency', 'owner_id', 'session_generation', 'observation_seq',
  'observed_at_ms', 'expires_at_ms', 'stable_observation_count', 'provenance',
  'session_status', 'revocation', 'signature',
]);
const EVIDENCE_FIELD_SET = new Set(EVIDENCE_FIELDS);
const ACCOUNT_MODES = new Set(['DEMO', 'REAL', 'UNVERIFIED']);
const SESSION_STATUSES = new Set(['ACTIVE', 'UNAVAILABLE']);

const STATUS = Object.freeze({
  VERIFIED: 'VERIFIED',
  UNAVAILABLE: 'UNAVAILABLE',
  REJECTED: 'REJECTED',
});

/** Timing-safe string compare (lengths must match). */
export function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}

/** Deterministic canonical JSON identical to the Python signer. */
function _sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(_sortKeysDeep);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => {
      const aa = Array.from(a).map((ch) => ch.codePointAt(0));
      const bb = Array.from(b).map((ch) => ch.codePointAt(0));
      for (let i = 0; i < Math.min(aa.length, bb.length); i += 1) {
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
  // Must match Python json.dumps(..., sort_keys=True, separators=(',',':'), ensure_ascii=True):
  //  * keys sorted by Unicode CODE POINT, recursively (nested dicts included)
  //  * non-ASCII escaped as \uXXXX (lowercase hex), like ensure_ascii=True
  const withoutSig = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'signature') continue;
    withoutSig[k] = v;
  }
  const ordered = _sortKeysDeep(withoutSig);
  return JSON.stringify(ordered)
    .replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
/** HMAC-SHA256 hex over canonical payload (without the signature key). */
export function signEvidencePayload(secret, payload) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error('signing_secret_unavailable');
  }
  const body = canonicalJson(payload);
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(body, 'utf8').digest('hex');
}

/** Closed-schema validation (returns { ok, reason }). */
export function validateEvidenceSchema(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  const keys = Object.keys(evidence);
  for (const k of keys) {
    if (!EVIDENCE_FIELD_SET.has(k)) return { ok: false, reason: `unexpected_field:${k}` };
  }
  for (const k of EVIDENCE_FIELDS) {
    if (!(k in evidence)) return { ok: false, reason: `missing_field:${k}` };
  }
  if (evidence.schema_version !== EVIDENCE_SCHEMA_VERSION) return { ok: false, reason: 'invalid_schema_version' };
  if (evidence.provider !== PROVIDER) return { ok: false, reason: 'invalid_provider' };
  for (const key of ['evidence_id', 'owner_id']) {
    if (typeof evidence[key] !== 'string' || !evidence[key] || evidence[key].length > 128) {
      return { ok: false, reason: `invalid_${key}` };
    }
  }
  if (typeof evidence.login_id !== 'string' || !evidence.login_id || evidence.login_id.length > 64) {
    return { ok: false, reason: 'invalid_login_id' };
  }
  if (!ACCOUNT_MODES.has(evidence.account_mode)) return { ok: false, reason: 'invalid_account_mode' };
  if (evidence.is_virtual !== null && typeof evidence.is_virtual !== 'boolean') {
    return { ok: false, reason: 'invalid_is_virtual' };
  }
  if (evidence.currency !== null && (typeof evidence.currency !== 'string' || evidence.currency.length < 3 || evidence.currency.length > 5)) {
    return { ok: false, reason: 'invalid_currency' };
  }
  for (const key of ['session_generation', 'observation_seq', 'stable_observation_count']) {
    if (!Number.isInteger(evidence[key]) || evidence[key] < 0) return { ok: false, reason: `invalid_${key}` };
  }
  for (const key of ['observed_at_ms', 'expires_at_ms']) {
    if (!Number.isInteger(evidence[key]) || evidence[key] <= 0) return { ok: false, reason: `invalid_${key}` };
  }
  if (evidence.expires_at_ms <= evidence.observed_at_ms) return { ok: false, reason: 'invalid_expiry' };
  if (!SESSION_STATUSES.has(evidence.session_status)) return { ok: false, reason: 'invalid_session_status' };
  if (typeof evidence.provenance !== 'string' || !evidence.provenance || evidence.provenance.length > 128) {
    return { ok: false, reason: 'invalid_provenance' };
  }
  const rev = evidence.revocation;
  if (!rev || typeof rev !== 'object' || Array.isArray(rev)) return { ok: false, reason: 'invalid_revocation' };
  const revKeys = Object.keys(rev).sort();
  if (revKeys.length !== 2 || revKeys[0] !== 'reason' || revKeys[1] !== 'revoked') {
    return { ok: false, reason: 'invalid_revocation' };
  }
  if (typeof rev.revoked !== 'boolean') return { ok: false, reason: 'invalid_revocation' };
  if (rev.reason !== null && typeof rev.reason !== 'string') return { ok: false, reason: 'invalid_revocation' };
  if (typeof evidence.signature !== 'string' || evidence.signature.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(evidence.signature)) {
    return { ok: false, reason: 'invalid_signature' };
  }
  return { ok: true, reason: 'ok' };
}

/** Durable revocation + replay + stable-anchor store (node:sqlite). */
export class IdentityEvidenceStore {
  constructor(dbPath) {
    if (!dbPath || typeof dbPath !== 'string') throw new Error('db_path_required');
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode=WAL');
    this.db.exec('PRAGMA synchronous=FULL');
    this.db.exec('PRAGMA busy_timeout=30000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS identity_revocations (
        revocation_id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        subject TEXT NOT NULL,
        reason TEXT NOT NULL,
        revoked_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS identity_replay (
        evidence_id TEXT PRIMARY KEY,
        first_seen_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS identity_stable_anchor (
        owner_id TEXT PRIMARY KEY,
        session_generation INTEGER NOT NULL,
        login_id TEXT NOT NULL,
        account_mode TEXT NOT NULL,
        is_virtual INTEGER,
        currency TEXT,
        observation_seq INTEGER NOT NULL,
        observed_at_ms INTEGER NOT NULL,
        stable_observation_count INTEGER NOT NULL
      );
    `);
  }

  close() { try { this.db.close(); } catch { /* ignore */ } }

  isSessionRevoked(ownerId, generation) {
    const row = this.db.prepare(
      "SELECT reason FROM identity_revocations WHERE scope='session' AND subject=? ORDER BY revoked_at_ms DESC LIMIT 1",
    ).get(`${ownerId}:${generation}`);
    return row ? row.reason : null;
  }

  isAccountRevoked(loginId) {
    const row = this.db.prepare(
      "SELECT reason FROM identity_revocations WHERE scope='account' AND subject=? ORDER BY revoked_at_ms DESC LIMIT 1",
    ).get(String(loginId).toUpperCase());
    return row ? row.reason : null;
  }

  revokeSession(ownerId, generation, reason, atMs = Date.now()) {
    this.db.prepare(
      'INSERT INTO identity_revocations (revocation_id, scope, subject, reason, revoked_at_ms) VALUES (?,?,?,?,?)',
    ).run(randomUUID(), 'session', `${ownerId}:${generation}`, String(reason), atMs);
  }

  revokeAccount(loginId, reason, atMs = Date.now()) {
    this.db.prepare(
      'INSERT INTO identity_revocations (revocation_id, scope, subject, reason, revoked_at_ms) VALUES (?,?,?,?,?)',
    ).run(randomUUID(), 'account', String(loginId).toUpperCase(), String(reason), atMs);
  }

  revokeEvidence(evidenceId, reason, atMs = Date.now()) {
    this.db.prepare(
      "INSERT INTO identity_revocations (revocation_id, scope, subject, reason, revoked_at_ms) VALUES (?,?,?,?,?)",
    ).run(randomUUID(), 'evidence', String(evidenceId), String(reason), atMs);
  }

  isEvidenceRevoked(evidenceId) {
    const row = this.db.prepare(
      "SELECT reason FROM identity_revocations WHERE scope='evidence' AND subject=? ORDER BY revoked_at_ms DESC LIMIT 1",
    ).get(String(evidenceId));
    return row ? row.reason : null;
  }

  /** Returns true when this evidence_id was already seen (replay). */
  seenReplay(evidenceId) {
    return !!this.db.prepare('SELECT 1 AS x FROM identity_replay WHERE evidence_id=?').get(String(evidenceId));
  }

  recordReplay(evidenceId, atMs = Date.now()) {
    this.db.prepare(
      'INSERT OR IGNORE INTO identity_replay (evidence_id, first_seen_ms) VALUES (?,?)',
    ).run(String(evidenceId), atMs);
  }

  getAnchor(ownerId) {
    return this.db.prepare('SELECT * FROM identity_stable_anchor WHERE owner_id=?').get(String(ownerId)) || null;
  }

  saveAnchor(ownerId, anchor) {
    this.db.prepare(`
      INSERT OR REPLACE INTO identity_stable_anchor
        (owner_id, session_generation, login_id, account_mode, is_virtual, currency,
         observation_seq, observed_at_ms, stable_observation_count)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(
      String(ownerId), anchor.session_generation, anchor.login_id, anchor.account_mode,
      anchor.is_virtual === null ? null : (anchor.is_virtual ? 1 : 0), anchor.currency,
      anchor.observation_seq, anchor.observed_at_ms, anchor.stable_observation_count,
    );
  }

  clearAnchor(ownerId) {
    this.db.prepare('DELETE FROM identity_stable_anchor WHERE owner_id=?').run(String(ownerId));
  }
}

function _sameIdentity(anchor, ev) {
  const aV = anchor.is_virtual === null || anchor.is_virtual === undefined ? null : !!anchor.is_virtual;
  const eV = ev.is_virtual === null ? null : !!ev.is_virtual;
  return (
    Number(anchor.session_generation) === ev.session_generation &&
    anchor.login_id === ev.login_id &&
    anchor.account_mode === ev.account_mode &&
    aV === eV &&
    (anchor.currency ?? null) === (ev.currency ?? null)
  );
}

/**
 * Independent verifier. Construct with a durable store and the shared secret
 * (resolved separately by Node — never trusted from the payload).
 *
 * verify(evidence, { nowMs, enforceStable }) -> { status, reason, ... }
 */
/**
 * STEP 6 Stage 4A — preparation binding check (additive, non-authorizing).
 *
 * The evidence record is a CLOSED-schema carrier: no new field is added to the
 * signed payload. Instead the caller supplies a separate `binding` describing
 * the preparation context it expects the evidence to belong to. This helper
 * fails closed when the evidence's observed account identity does not match the
 * binding's expected identity, and when a preparation-scoped assertion is
 * incomplete. A binding NEVER upgrades carrier integrity (HMAC) into
 * authoritative Deriv identity: `DERIV_ACCOUNT_IDENTITY` stays UNAVAILABLE.
 *
 * binding fields (all optional; any provided field is enforced strictly):
 *   - target_account_id / target_account_type / target_currency  -> must equal
 *     the evidence's login_id / account_mode / currency.
 *   - owner_id / session_generation                              -> must equal
 *     the evidence's owner_id / session_generation.
 *   - preparation_id / preparation_fingerprint / contract_family /
 *     execution_attempt_id                                      -> prep-scoped
 *     expectations; when supplied they must be non-empty strings and, if a
 *     preparation record is provided (`preparation`), must match it exactly.
 */
export function checkPreparationBinding(evidence, binding, preparation = null) {
  const b = binding && typeof binding === 'object' ? binding : null;
  if (!b) return { ok: true, reason: 'no_binding_requested' };
  const ev = evidence && typeof evidence === 'object' ? evidence : null;
  if (!ev) return { ok: false, reason: 'preparation_binding_no_evidence' };

  const isStr = (v) => typeof v === 'string';
  const isInt = (v) => Number.isInteger(v);

  // STEP 6 Stage 4A Corrective 1 (F-1): STRICT type validation. A supplied
  // binding value MUST be a primitive string (or integer for
  // session_generation). Arrays, objects with custom toString(), numbers,
  // booleans, String wrapper objects and null/undefined (where a value is
  // supplied) are MALFORMED and fail closed — never silently coerced.
  const malformed = (field) => ({ ok: false, reason: `preparation_binding_malformed:${field}` });

  // --- strict field type checks (only for supplied, non-undefined fields) ---
  const stringFields = [
    'target_account_id', 'target_account_type', 'target_currency', 'owner_id',
    'preparation_id', 'preparation_fingerprint', 'contract_family', 'execution_attempt_id',
  ];
  for (const field of stringFields) {
    if (field in b && b[field] !== undefined) {
      if (!isStr(b[field])) return malformed(field);
    }
  }
  if ('session_generation' in b && b.session_generation !== undefined) {
    if (!isInt(b.session_generation)) return malformed('session_generation');
  }

  // --- exact account-identity comparison (no fallback) ---
  if ('target_account_id' in b && b.target_account_id !== undefined) {
    const wantId = b.target_account_id.trim().toUpperCase();
    const gotId = String(ev.login_id || '').trim().toUpperCase();
    if (!wantId) return malformed('target_account_id');
    if (!gotId) return { ok: false, reason: 'preparation_binding_missing:target_account_id' };
    if (gotId !== wantId) return { ok: false, reason: 'preparation_target_account_mismatch' };
  }
  if ('target_account_type' in b && b.target_account_type !== undefined) {
    const wantType = b.target_account_type.trim().toUpperCase();
    const gotType = String(ev.account_mode || '').trim().toUpperCase();
    if (!wantType) return malformed('target_account_type');
    if (gotType !== wantType) return { ok: false, reason: 'preparation_target_account_type_mismatch' };
  }
  if ('target_currency' in b && b.target_currency !== undefined) {
    const wantCcy = b.target_currency.trim().toUpperCase();
    const gotCcy = String(ev.currency || '').trim().toUpperCase();
    if (!wantCcy) return malformed('target_currency');
    if (gotCcy !== wantCcy) return { ok: false, reason: 'preparation_target_currency_mismatch' };
  }
  if ('owner_id' in b && b.owner_id !== undefined) {
    if (!b.owner_id) return malformed('owner_id');
    if (String(ev.owner_id) !== b.owner_id) return { ok: false, reason: 'preparation_owner_id_mismatch' };
  }
  if ('session_generation' in b && b.session_generation !== undefined) {
    if (Number(ev.session_generation) !== b.session_generation) {
      return { ok: false, reason: 'preparation_session_generation_mismatch' };
    }
  }

  // --- preparation-scoped expectations ---
  const prepKeys = ['preparation_id', 'preparation_fingerprint', 'contract_family', 'execution_attempt_id'];
  const prep = preparation && typeof preparation === 'object' ? preparation : null;
  for (const k of prepKeys) {
    if (k in b && b[k] !== undefined) {
      if (!b[k]) return { ok: false, reason: `preparation_binding_empty:${k}` };
      if (prep && k in prep && prep[k] != null && String(prep[k]) !== b[k]) {
        return { ok: false, reason: `preparation_fingerprint_mismatch:${k}` };
      }
    }
  }
  if (prep) {
    if (typeof prep.preparation_id !== 'string' || !prep.preparation_id
        || typeof prep.preparation_fingerprint !== 'string' || !prep.preparation_fingerprint) {
      return { ok: false, reason: 'preparation_binding_missing:preparation_record' };
    }
  }
  return { ok: true, reason: 'preparation_binding_ok' };
}

export class AccountIdentityVerifier {
  constructor({ store, secret, clock = () => Date.now(), maxSkewMs = DEFAULT_MAX_SKEW_MS, stableIntervalMs = DEFAULT_STABLE_INTERVAL_MS } = {}) {
    if (!store) throw new Error('store_required');
    this.store = store;
    this.secret = secret || '';
    this.clock = clock;
    this.maxSkewMs = maxSkewMs;
    this.stableIntervalMs = stableIntervalMs;
  }

  _result(status, reason, extra = {}) {
    return { status, reason, execution_authorized: false, purchase_capability: false, ...extra };
  }

  verify(evidence, { nowMs = null, enforceStable = true, preparationBinding = null, preparation = null } = {}) {
    const now = nowMs !== null ? nowMs : this.clock();

    // 1) schema (closed) — unknown/missing/conflicting fields rejected.
    const schema = validateEvidenceSchema(evidence);
    if (!schema.ok) return this._result(STATUS.REJECTED, schema.reason);

    // 2) secret must be configured server-side (fail closed).
    if (typeof this.secret !== 'string' || this.secret.length < MIN_SECRET_LENGTH) {
      return this._result(STATUS.UNAVAILABLE, 'verification_key_unavailable');
    }

    // 3) signature (independent HMAC recomputation, timing-safe).
    const expected = signEvidencePayload(this.secret, evidence);
    if (!timingSafeEqualString(expected, evidence.signature.toLowerCase())) {
      return this._result(STATUS.REJECTED, 'signature_invalid');
    }

    // 4) fail-closed UNAVAILABLE evidence is never accepted as valid identity.
    if (evidence.session_status === 'UNAVAILABLE' || evidence.revocation.revoked === true) {
      return this._result(STATUS.UNAVAILABLE, evidence.revocation.reason || 'evidence_unavailable');
    }
    if (evidence.login_id === 'UNAVAILABLE' || evidence.account_mode === 'UNVERIFIED') {
      return this._result(STATUS.UNAVAILABLE, 'identity_unavailable');
    }
    if (typeof evidence.is_virtual !== 'boolean' || !evidence.currency) {
      return this._result(STATUS.UNAVAILABLE, 'identity_incomplete');
    }
    // 5) mode/virtual agreement.
    if ((evidence.account_mode === 'DEMO') !== evidence.is_virtual) {
      return this._result(STATUS.REJECTED, 'conflicting_account_mode');
    }

    // 6) freshness + skew + expiry.
    const observed = evidence.observed_at_ms;
    const expires = evidence.expires_at_ms;
    if (observed - now > this.maxSkewMs) return this._result(STATUS.REJECTED, 'clock_skew_observed_future');
    if (expires <= now) return this._result(STATUS.REJECTED, 'evidence_expired');
    if (now - observed > expires - observed) return this._result(STATUS.REJECTED, 'evidence_stale');

    // 7) durable revocation (account / session / evidence).
    const acctRev = this.store.isAccountRevoked(evidence.login_id);
    if (acctRev) return this._result(STATUS.UNAVAILABLE, `account_revoked:${acctRev}`);
    const sessRev = this.store.isSessionRevoked(evidence.owner_id, evidence.session_generation);
    if (sessRev) return this._result(STATUS.UNAVAILABLE, `session_revoked:${sessRev}`);
    const evRev = this.store.isEvidenceRevoked(evidence.evidence_id);
    if (evRev) return this._result(STATUS.UNAVAILABLE, `evidence_revoked:${evRev}`);

    // 8) replay protection (durable) — a replayed evidence_id is rejected.
    if (this.store.seenReplay(evidence.evidence_id)) {
      return this._result(STATUS.REJECTED, 'replay_detected');
    }

    // 9) stable-observation policy + switch detection.
    const anchor = this.store.getAnchor(evidence.owner_id);
    let stableCount = evidence.stable_observation_count;
    let bootstrap = false;
    if (anchor) {
      const anchorGen = Number(anchor.session_generation);
      if (anchorGen !== evidence.session_generation) {
        // Session changed BETWEEN observations — account switch/session reset.
        // Durably revoke the previous session's evidence and fail closed.
        this.store.revokeSession(evidence.owner_id, anchorGen, 'session_changed_between_observations', now);
        this.store.clearAnchor(evidence.owner_id);
        return this._result(STATUS.REJECTED, 'session_changed_between_observations');
      }
      if (!_sameIdentity(anchor, evidence)) {
        // Account/mode/currency/virtual changed between observations.
        this.store.revokeAccount(evidence.login_id, 'account_changed_between_observations', now);
        if (anchor.login_id && anchor.login_id !== evidence.login_id) {
          this.store.revokeAccount(anchor.login_id, 'account_switched', now);
        }
        this.store.clearAnchor(evidence.owner_id);
        return this._result(STATUS.REJECTED, 'account_switched_between_observations');
      }
      // Independence: strictly increasing sequence AND interval elapsed.
      const seq = Number(anchor.observation_seq);
      if (!(evidence.observation_seq > seq)) {
        return this._result(STATUS.REJECTED, 'observation_not_independent');
      }
      const delta = evidence.observed_at_ms - Number(anchor.observed_at_ms);
      if (delta < 0) return this._result(STATUS.REJECTED, 'observation_out_of_order');
      if (delta < this.stableIntervalMs) {
        // Too soon to count as a second independent stable observation.
        if (enforceStable && stableCount >= REQUIRED_STABLE_OBSERVATIONS && evidence.stable_observation_count >= REQUIRED_STABLE_OBSERVATIONS) {
          return this._result(STATUS.REJECTED, 'stable_interval_not_elapsed');
        }
        stableCount = Math.min(stableCount, 1);
      } else {
        stableCount = Math.min(Number(anchor.stable_observation_count) + 1, REQUIRED_STABLE_OBSERVATIONS);
      }
    } else {
      // PKG-A cold-store bootstrap: this is a genuinely signed, fresh, non-revoked
      // first observation against a COLD anchor. Persist it as a BOOTSTRAP anchor
      // with stableCount = 1 (the declared count is never trusted to grant
      // stability) and return UNAVAILABLE / bootstrap_anchor_established.
      bootstrap = true;
      stableCount = 1;
    }

    // The declared stable count must be consistent (cannot exceed computed).
    // On a cold bootstrap the declared count is NOT used to grant stability:
    // the bootstrap anchor is persisted with stableCount = 1 below.
    if (!bootstrap && Number(evidence.stable_observation_count) > stableCount) {
      return this._result(STATUS.REJECTED, 'stable_observation_count_inflated');
    }

    // STEP 6 Stage 4A — preparation binding (additive, non-authorizing). A
    // binding mismatch fails closed BEFORE the durable anchor/replay is
    // advanced, so an unbindable evidence cannot become sticky. Never promotes
    // carrier integrity into authoritative Deriv identity.
    const bind = checkPreparationBinding(evidence, preparationBinding, preparation);
    if (!bind.ok) {
      return this._result(STATUS.REJECTED, bind.reason, {
        login_id_masked: maskLogin(evidence.login_id),
        account_mode: evidence.account_mode,
        currency: evidence.currency,
      });
    }

    // Record replay + advance the durable anchor only AFTER all checks pass.
    // Atomic bootstrap guard: a concurrent first record that already established
    // the anchor must not be overwritten by a losing race.
    this.store.recordReplay(evidence.evidence_id, now);
    if (bootstrap && this.store.getAnchor(evidence.owner_id)) {
      return this._result(STATUS.UNAVAILABLE, 'bootstrap_anchor_already_established');
    }
    this.store.saveAnchor(evidence.owner_id, {
      session_generation: evidence.session_generation,
      login_id: evidence.login_id,
      account_mode: evidence.account_mode,
      is_virtual: evidence.is_virtual ? 1 : 0,
      currency: evidence.currency,
      observation_seq: evidence.observation_seq,
      observed_at_ms: evidence.observed_at_ms,
      stable_observation_count: stableCount,
    });

    const stableOk = !bootstrap && stableCount >= REQUIRED_STABLE_OBSERVATIONS
      && Number(evidence.stable_observation_count) >= REQUIRED_STABLE_OBSERVATIONS;
    if (bootstrap) {
      return this._result(STATUS.UNAVAILABLE, 'bootstrap_anchor_established', {
        stable_observation_count: stableCount,
        login_id_masked: maskLogin(evidence.login_id),
        account_mode: evidence.account_mode,
        is_virtual: evidence.is_virtual,
        currency: evidence.currency,
      });
    }
    if (enforceStable && !stableOk) {
      return this._result(STATUS.UNAVAILABLE, 'insufficient_stable_observations', {
        stable_observation_count: stableCount,
        login_id_masked: maskLogin(evidence.login_id),
        account_mode: evidence.account_mode,
        is_virtual: evidence.is_virtual,
        currency: evidence.currency,
      });
    }

    return this._result(STATUS.VERIFIED, 'verified', {
      evidence_id: evidence.evidence_id,
      login_id_masked: maskLogin(evidence.login_id),
      owner_id: evidence.owner_id,
      session_generation: evidence.session_generation,
      observation_seq: evidence.observation_seq,
      account_mode: evidence.account_mode,
      is_virtual: evidence.is_virtual,
      currency: evidence.currency,
      stable_observation_count: stableCount,
      observed_at_ms: evidence.observed_at_ms,
      expires_at_ms: evidence.expires_at_ms,
      provenance: evidence.provenance,
    });
  }

  /** Durable revocation: account switch / disconnect / crash / expiry / ownership lost. */
  revokeSession(ownerId, generation, reason) { this.store.revokeSession(ownerId, generation, reason); }
  revokeAccount(loginId, reason) { this.store.revokeAccount(loginId, reason); }
  revokeEvidence(evidenceId, reason) { this.store.revokeEvidence(evidenceId, reason); }
}

export function maskLogin(loginId) {
  if (!loginId || typeof loginId !== 'string') return null;
  const s = loginId.trim();
  if (s.length <= 4) return '*'.repeat(s.length);
  return `${s.slice(0, 2)}${'*'.repeat(s.length - 4)}${s.slice(-2)}`;
}

export { STATUS as IDENTITY_STATUS };
