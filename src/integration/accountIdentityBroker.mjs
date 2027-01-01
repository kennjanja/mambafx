/**
 * STEP 6 Stage 3 — Node-side account-identity evidence BROKER.
 *
 * Fetches signed identity evidence from SAT's authenticated loopback endpoint
 * (GET /v1/browser/identity-evidence, bearer auth) and feeds it to the
 * INDEPENDENT AccountIdentityVerifier. It never trusts the endpoint's mere
 * response: every record is verified cryptographically (HMAC over the canonical
 * payload with a Node-side secret), schema-checked, freshness-checked and
 * checked against durable replay/revocation state.
 *
 * The broker owns the stable-observation loop: it polls the endpoint at the
 * configured interval and returns an aggregated identity status only once TWO
 * independent stable observations verify. Until then the status is UNAVAILABLE.
 *
 * Uses only Node built-ins (fetch, crypto, sqlite). No new dependency.
 * Evidence validity is NEVER execution authorization.
 */
import { AccountIdentityVerifier, IdentityEvidenceStore, IDENTITY_STATUS } from './accountIdentityVerifier.mjs';

export const IDENTITY_EVIDENCE_PATH = '/v1/browser/identity-evidence';

export function isLoopbackUrl(url) {
  try {
    const u = new URL(url);
    const host = (u.hostname || '').toLowerCase();
    return host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === 'localhost';
  } catch {
    return false;
  }
}

const SENSITIVE_KEYS = new Set(['cookies', 'cookie', 'token', 'password', 'secret', 'authorization', 'access_token']);

function stripSensitive(value) {
  if (Array.isArray(value)) return value.map(stripSensitive);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(String(k).toLowerCase())) continue;
      out[k] = stripSensitive(v);
    }
    return out;
  }
  return value;
}

export class AccountIdentityBroker {
  constructor({ baseUrl, token, secret, store, fetchImpl = fetch, clock = () => Date.now(),
    enabled = false, stableIntervalMs = 1000, maxAttempts = 2, timeoutMs = 5000 } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '');
    this.token = token || '';
    this.secret = secret || '';
    this.fetchImpl = fetchImpl;
    this.clock = clock;
    this.enabled = enabled;
    this.stableIntervalMs = stableIntervalMs;
    this.maxAttempts = maxAttempts;
    this.timeoutMs = timeoutMs;
    this.store = store || null;
    this.verifier = store ? new AccountIdentityVerifier({ store, secret: this.secret, clock, stableIntervalMs }) : null;
    this._lastRaw = null;
  }

  /** Fetch one signed evidence record (fail closed on any transport error). */
  async fetchEvidence() {
    if (!this.enabled) return { ok: false, error: 'identity_evidence_disabled' };
    if (!isLoopbackUrl(this.baseUrl)) return { ok: false, error: 'non_loopback_target' };
    if (!this.token) return { ok: false, error: 'missing_token' };
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${IDENTITY_EVIDENCE_PATH}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout ? AbortSignal.timeout(this.timeoutMs) : undefined,
      });
      if (!res || typeof res.ok !== 'boolean') return { ok: false, error: 'invalid_transport' };
      if (res.status === 401) return { ok: false, error: 'unauthorized' };
      if (res.status === 403) return { ok: false, error: 'loopback_only' };
      if (!res.ok) return { ok: false, error: `http_${res.status}` };
      const body = await res.json();
      return { ok: true, evidence: stripSensitive(body) };
    } catch (e) {
      return { ok: false, error: 'transport_error' };
    }
  }

  /**
   * Verify a single raw evidence record through the independent verifier and
   * return its status. Rejects any record claiming execution authority.
   */
  verifyOnce(evidence) {
    if (!this.verifier) return { status: IDENTITY_STATUS.UNAVAILABLE, reason: 'verifier_unavailable', execution_authorized: false, purchase_capability: false };
    if (evidence && (evidence.execution_authorized === true || evidence.purchase_capability === true)) {
      return { status: IDENTITY_STATUS.REJECTED, reason: 'unexpected_capability_claim', execution_authorized: false, purchase_capability: false };
    }
    return this.verifier.verify(evidence);
  }

  /**
   * Obtain two independent stable observations by polling the endpoint. Only
   * returns VERIFIED once the second independent observation verifies. Any
   * non-verifying / conflicting observation makes the result UNAVAILABLE or
   * REJECTED (fail closed). Never returns execution authority.
   */
  async establish({ nowMs = null, sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    if (!this.enabled) return { ok: false, status: IDENTITY_STATUS.UNAVAILABLE, reason: 'identity_evidence_disabled', execution_authorized: false };
    if (!this.verifier) return { ok: false, status: IDENTITY_STATUS.UNAVAILABLE, reason: 'verifier_unavailable', execution_authorized: false };

    let last = null;
    for (let attempt = 0; attempt < Math.max(2, this.maxAttempts); attempt += 1) {
      const fetched = await this.fetchEvidence();
      if (!fetched.ok) return { ok: false, status: IDENTITY_STATUS.UNAVAILABLE, reason: fetched.error, execution_authorized: false };
      const result = this.verifyOnce(fetched.evidence);
      last = result;
      if (result.status === IDENTITY_STATUS.REJECTED) {
        return { ok: false, ...result };
      }
      if (result.status === IDENTITY_STATUS.VERIFIED) {
        return { ok: true, ...result };
      }
      // UNAVAILABLE (e.g. only one stable observation yet) -> wait + retry once.
      if (attempt + 1 < this.maxAttempts) {
        await sleepImpl(this.stableIntervalMs);
      }
    }
    return { ok: false, status: IDENTITY_STATUS.UNAVAILABLE, reason: (last && last.reason) || 'identity_unavailable', execution_authorized: false };
  }
}

export function createAccountIdentityStore(dbPath) {
  return new IdentityEvidenceStore(dbPath);
}
