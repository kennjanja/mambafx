/**
 * Phase 4.9 (Workstream D) - Production mock-readiness protection.
 *
 * The PreparationManager accepts a readiness verifier and, when none is
 * supplied, falls back to a MOCK verifier whose "observed" configuration is the
 * instruction itself. That is useful for isolated unit tests but it MUST NEVER
 * establish production readiness: a mock READY is configuration echoed back,
 * not evidence observed from DTrader.
 *
 * This module is the single, dependency-injection boundary that decides whether
 * a verifier may run in a given runtime classification:
 *
 *   - production (the default in server.js): a mock verifier is REFUSED and a
 *     missing verifier is REPORTED AS UNAVAILABLE. No READY is ever published
 *     and no mock evidence is accepted.
 *
 * Phase 4.9.4: production trust is fail-closed. There is no exported generic
 * capability issuer; arbitrary application modules cannot certify a supplied
 * verifier. A future trusted genuine-verifier module must be integrated
 * through a separately reviewed production change and validated at this
 * boundary.
 *   - test (explicit opt-in via a { mode: 'test' } capability object created by
 *     createTestMockVerifierInjection()): a mock verifier may be supplied for
 *     isolated tests only.
 *
 * There is NO environment variable that can silently turn production into a
 * mock-accepting runtime. The classification is an explicit runtime value
 * passed by the caller; server.js always uses the production classification.
 *
 * No I/O, no dependency on ExecutionSafety, authorizationPolicy, Playwright or
 * any purchase pathway. It never grants, arms or authorizes anything.
 */
import { createMockReadinessVerifier } from './readinessVerifier.mjs';

export const READINESS_VERIFIER_OUTCOME = Object.freeze({
  VERIFIER: 'verifier',
  UNAVAILABLE: 'unavailable',
  MOCK_REFUSED: 'mock_refused',
});

export const READINESS_VERIFIER_UNAVAILABLE = 'readiness_verifier_unavailable';
export const READINESS_VERIFIER_IS_MOCK = 'readiness_verifier_mock_forbidden';
// Phase 4.9.4: a supplied verifier in production is only accepted when it carries
// an authentic capability minted inside this module's private boundary. Absence
// of a mock flag is NOT trust.
export const READINESS_VERIFIER_UNTRUSTED = 'readiness_verifier_not_trusted';
export const READINESS_VERIFIER_CAPABILITY_MISSING = 'readiness_verifier_capability_missing';
export const READINESS_VERIFIER_GENUINE_CAPABILITY_NAME = 'genuine-readiness-verifier-v1';
// Module-private authority. A capability can only be recognised if it is an
// instance with a private brand defined in this module scope; a plain object
// (including one that copies a capability's own keys) is never trusted.
const GENUINE_CAPABILITY_AUTHORITY = Object.freeze(Symbol('mfx.genuine-readiness-verifier-authority'));
const AUTHENTIC_UNAVAILABLE_VERIFIERS = new WeakSet();
class GenuineReadinessVerifierCapability {
  #verifier;
  #authority;
  constructor(authority, verifier) {
    if (authority !== GENUINE_CAPABILITY_AUTHORITY) throw new TypeError('genuine capability authority required');
    if (!verifier || typeof verifier !== 'object' || typeof verifier.verify !== 'function') {
      throw new TypeError('genuine verifier with verify() required');
    }
    if (isMockReadinessVerifier(verifier)) throw new TypeError('a mock verifier cannot be marked genuine');
    this.#authority = authority;
    this.#verifier = Object.freeze({
      verify: verifier.verify,
      mock: verifier.mock === true,
      verifier_kind: verifier.verifier_kind || 'genuine',
    });
    this.capability = READINESS_VERIFIER_GENUINE_CAPABILITY_NAME;
    Object.freeze(this);
  }
  get verifier() {
    if (!GenuineReadinessVerifierCapability._validity(this)) throw new TypeError('invalid capability');
    return this.#verifier;
  }
  static _validity(candidate) {
    // Brand check first: do not rely on instanceof/prototype identity, which
    // a proxy or clone can resemble. Never throw for a non-capability input.
    if (!candidate || typeof candidate !== 'object') return false;
    try {
      if (!(#authority in candidate)) return false;
      return candidate.#authority === GENUINE_CAPABILITY_AUTHORITY;
    } catch {
      return false;
    }
  }
}

/** True when the supplied verifier declares itself a mock (flag or banner). */
export function isMockReadinessVerifier(verifier) {
  try {
    if (!verifier || typeof verifier !== 'object') return false;
    if (verifier.mock === true) return true;
    if (typeof verifier.banner === 'string' && /MOCK_READINESS_ONLY/i.test(verifier.banner)) return true;
    return false;
  } catch {
    return true;
  }
}

/** True when a verifier result carries mock evidence. */
export function hasMockEvidence(result) {
  try {
    if (!result || typeof result !== 'object') return false;
    const ev = result.evidence;
    if (ev && typeof ev === 'object' && ev.mock === true) return true;
    if (typeof result.banner === 'string' && /MOCK_READINESS_ONLY/i.test(result.banner)) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * The minimal verifier surface the PreparationManager consumes. It NEVER
 * reports ready=true: readiness verification is unavailable until a real
 * DTrader verifier (Phase 4.10) exists. It does not echo the instruction as
 * observation and produces no evidence that could be mistaken for verification.
 */
export function createUnavailableReadinessVerifier(reason = READINESS_VERIFIER_UNAVAILABLE) {
  const why = typeof reason === 'string' && reason ? reason : READINESS_VERIFIER_UNAVAILABLE;
  const verifier = Object.freeze({
    mock: false,
    verifier_kind: 'unavailable',
    unavailable: true,
    unavailability_reason: why,
    async verify() {
      return Object.freeze({
        ready: false,
        banner: 'READINESS_VERIFIER_UNAVAILABLE',
        verified_at: new Date().toISOString(),
        checks: Object.freeze([]),
        failure_reason: why,
        evidence: Object.freeze({
          mock: false,
          verifier_kind: 'unavailable',
          reason: why,
          note: 'No real readiness verifier is configured; readiness was not observed.',
        }),
      });
    },
  });
  AUTHENTIC_UNAVAILABLE_VERIFIERS.add(verifier);
  return verifier;
}

function isAuthenticUnavailableReadinessVerifier(candidate) {
  // The unavailable placeholder is authenticated by module-private identity in
  // a WeakSet. Public fields, clones, spreads and Proxy wrappers are not trusted.
  return Boolean(candidate && typeof candidate === 'object' && AUTHENTIC_UNAVAILABLE_VERIFIERS.has(candidate));
}

/**
 * Explicit, test-only injection capability for a mock verifier. The returned
 * object is a one-shot capability that must be passed as `opts.mockInjection`
 * (never as an environment variable) to be accepted in `mode: 'test'`.
 */
export function createTestMockVerifierInjection(mockVerifier) {
  const verifier = mockVerifier || createMockReadinessVerifier((normalized) => normalized);
  return Object.freeze({ test_only: true, mode: 'test', verifier });
}

// Phase 4.9.4: there is deliberately NO exported capability issuer. This module
// remains the sole validation boundary. A future trusted verifier implementation
// must be introduced through a separately reviewed module integration; it must
// not expose a generic "mark this object genuine" primitive.
/** True only for a capability minted inside this module's private boundary. */
export function isGenuineReadinessVerifierCapability(candidate) {
  return GenuineReadinessVerifierCapability._validity(candidate);
}
/** Return the genuine verifier carried by an authentic capability, or null. */
export function unwrapGenuineReadinessVerifier(candidate) {
  if (!GenuineReadinessVerifierCapability._validity(candidate)) return null;
  try {
    const verifier = candidate.verifier;
    return verifier && typeof verifier.verify === 'function' && !isMockReadinessVerifier(verifier)
      ? verifier
      : null;
  } catch {
    return null;
  }
}
/**
 * Resolve which verifier (if any) the preparation subsystem may use.
 *
 * @param {object} opts
 * @param {object} [opts.readinessVerifier]
 * @param {object} [opts.mockInjection]
 * @param {'production'|'test'} [opts.mode='production']
 */
export function resolveProductionReadinessVerifier(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const mode = options.mode === 'test' ? 'test' : 'production';
  const injection = options.mockInjection;
  const injectionIsValid = Boolean(injection && injection.test_only === true && injection.mode === 'test');
  const supplied = options.readinessVerifier;

  if (injection && mode === 'test' && injectionIsValid) {
    const v = supplied || injection.verifier;
    return { outcome: READINESS_VERIFIER_OUTCOME.VERIFIER, verifier: v, reason: null, mock_allowed: true };
  }
  if (injection && mode !== 'test') {
    return {
      outcome: READINESS_VERIFIER_OUTCOME.MOCK_REFUSED,
      verifier: createUnavailableReadinessVerifier(READINESS_VERIFIER_IS_MOCK),
      reason: READINESS_VERIFIER_IS_MOCK,
      mock_allowed: false,
    };
  }
  if (!supplied) {
    return {
      outcome: READINESS_VERIFIER_OUTCOME.UNAVAILABLE,
      verifier: createUnavailableReadinessVerifier(READINESS_VERIFIER_UNAVAILABLE),
      reason: READINESS_VERIFIER_UNAVAILABLE,
      mock_allowed: false,
    };
  }
  if (isMockReadinessVerifier(supplied) && mode !== 'test') {
    return {
      outcome: READINESS_VERIFIER_OUTCOME.MOCK_REFUSED,
      verifier: createUnavailableReadinessVerifier(READINESS_VERIFIER_IS_MOCK),
      reason: READINESS_VERIFIER_IS_MOCK,
      mock_allowed: false,
    };
  }
  if (mode !== 'test') {
    // Phase 4.9.4: production accepts ONLY an authentic capability minted inside
    // this module boundary, or its own fail-closed unavailable placeholder. A
    // plain object with verify(), mock:false, genuine:true, a copied capability,
    // a serialized clone, or a proxy is NOT trusted.
    if (isAuthenticUnavailableReadinessVerifier(supplied)) {
      const why = typeof supplied.unavailability_reason === 'string' && supplied.unavailability_reason
        ? supplied.unavailability_reason
        : READINESS_VERIFIER_UNAVAILABLE;
      return { outcome: READINESS_VERIFIER_OUTCOME.UNAVAILABLE, verifier: supplied, reason: why, mock_allowed: false };
    }
    const unwrapped = unwrapGenuineReadinessVerifier(supplied);
    if (!unwrapped || typeof unwrapped.verify !== 'function' || isMockReadinessVerifier(unwrapped)) {
      return {
        outcome: READINESS_VERIFIER_OUTCOME.UNAVAILABLE,
        verifier: createUnavailableReadinessVerifier(READINESS_VERIFIER_UNTRUSTED),
        reason: READINESS_VERIFIER_UNTRUSTED,
        mock_allowed: false,
      };
    }
    return { outcome: READINESS_VERIFIER_OUTCOME.VERIFIER, verifier: unwrapped, reason: null, mock_allowed: false };
  }
  return { outcome: READINESS_VERIFIER_OUTCOME.VERIFIER, verifier: supplied, reason: null, mock_allowed: false };
}

export default resolveProductionReadinessVerifier;