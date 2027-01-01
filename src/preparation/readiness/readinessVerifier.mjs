/**
 * Phase 4.8 - Category 1 readiness verifier (MOCK ONLY).
 *
 * Defines the readiness-verifier INTERFACE plus a MOCK implementation used by
 * the preparation scheduler/manager and by tests.
 *
 * IMMPORTANT:
 *   MOCK_READINESS_ONLY - NOT VERIFIED AGAINST DTRADER
 *
 * A mocked READY result does NOT prove that a browser/DTrader page is
 * configured. Real browser verification is Category 2 and is explicitly NOT
 * implemented in Phase 4.8. This module performs no browser interaction and
 * has no dependency on Playwright or any privileged execution module.
 */

export const MOCK_READINESS_BANNER = 'MOCK_READINESS_ONLY - NOT VERIFIED AGAINST DTRADER';

/**
 * The list of checks a readiness verifier reports on. Each check maps one
 * configuration dimension of the normalized instruction.
 */
export const READINESS_CHECKS = Object.freeze([
  'symbol',
  'contract_family',
  'contract_type',
  'direction',
  'barrier',
  'target_digit',
  'selected_tick',
  'duration',
  'stake',
  'currency',
  'account_mode',
  'expiry',
  'generation',
  'configuration_fingerprint',
]);

/**
 * Structured readiness result.
 * @typedef {object} ReadinessResult
 * @property {boolean} ready
 * @property {string} banner
 * @property {string} verified_at
 * @property {Array<{check:string, ok:boolean, expected:any, observed:any}>} checks
 * @property {string|null} failure_reason
 * @property {object} evidence
 */

function makeCheck(check, ok, expected, observed) {
  return { check, ok: Boolean(ok), expected, observed };
}

/**
 * Compare an "observed" configuration snapshot against the normalized
 * instruction. Pure function: no I/O.
 *
 * @param {object} normalized - normalized instruction (from instructionSchema)
 * @param {object} observed   - a snapshot the verifier claims to have observed
 * @param {object} [ctx]      - { now, expectedGeneration, currentGeneration }
 * @returns {ReadinessResult}
 */
export function evaluateReadiness(normalized, observed, ctx = {}) {
  const now = typeof ctx.now === 'number' ? ctx.now : Date.now();
  const banner = MOCK_READINESS_BANNER;
  const checks = [];

  const obs = observed || {};

  checks.push(makeCheck('symbol', obs.symbol === normalized.symbol, normalized.symbol, obs.symbol));

  checks.push(
    makeCheck(
      'contract_family',
      obs.contract_family === normalized.contract_family,
      normalized.contract_family,
      obs.contract_family,
    ),
  );

  checks.push(
    makeCheck(
      'contract_type',
      obs.contract_type === normalized.contract_type,
      normalized.contract_type,
      obs.contract_type,
    ),
  );

  checks.push(
    makeCheck('direction', obs.direction === normalized.direction, normalized.direction, obs.direction),
  );

  const isDigitMatch = String(normalized.contract_family || '').toUpperCase() === 'DIGITS'
    && String(normalized.contract_type || '').toUpperCase() === 'DIGIT_MATCH';
  if (isDigitMatch) {
    // Canonical DIGIT_MATCH identity lives at parameters.target_digit; a
    // top-level barrier is not applicable and must remain null.
    const expectedDigit = normalized.parameters && normalized.parameters.target_digit !== undefined
      ? normalized.parameters.target_digit : null;
    const observedDigit = obs.parameters && obs.parameters.target_digit !== undefined
      ? obs.parameters.target_digit : (obs.barrier !== undefined ? obs.barrier : null);
    checks.push(makeCheck('target_digit', observedDigit === expectedDigit, expectedDigit, observedDigit));
    checks.push(makeCheck('barrier', obs.barrier === null || obs.barrier === undefined, null, obs.barrier));
  } else {
    checks.push(makeCheck('barrier', obs.barrier === normalized.barrier, normalized.barrier, obs.barrier));
  }

  // Canonical DIGIT_MATCH omits barrier/selected_tick keys (undefined), while
  // observations may report them as null; null and omitted are equivalent here.
  const tickExpected = normalized.selected_tick === undefined ? null : normalized.selected_tick;
  const tickObserved = obs.selected_tick === undefined ? null : obs.selected_tick;
  checks.push(
    makeCheck(
      'selected_tick',
      tickObserved === tickExpected,
      tickExpected,
      tickObserved,
    ),
  );

  checks.push(
    makeCheck(
      'duration',
      obs.duration === normalized.duration && obs.duration_unit === normalized.duration_unit,
      { duration: normalized.duration, duration_unit: normalized.duration_unit },
      { duration: obs.duration, duration_unit: obs.duration_unit },
    ),
  );

  checks.push(makeCheck('stake', obs.stake === normalized.stake, normalized.stake, obs.stake));

  checks.push(makeCheck('currency', obs.currency === normalized.currency, normalized.currency, obs.currency));

  // Account mode: DEMO is the only mode a preparation may be READY for.
  // A REAL account can never become READY for preparation-as-execution-eligible.
  const accountModeOk =
    normalized.account_mode === 'DEMO' && obs.account_mode === 'DEMO';
  checks.push(
    makeCheck('account_mode', accountModeOk, 'DEMO', obs.account_mode),
  );

  // Expiry check.
  let expiryOk = true;
  if (normalized.expires_at) {
    expiryOk = Date.parse(normalized.expires_at) > now;
  }
  checks.push(makeCheck('expiry', expiryOk, normalized.expires_at, new Date(now).toISOString()));

  // Generation check (current generation must match expected, if provided).
  const expectedGeneration =
    ctx.expectedGeneration !== undefined ? ctx.expectedGeneration : normalized.generation;
  const currentGeneration = ctx.currentGeneration !== undefined ? ctx.currentGeneration : expectedGeneration;
  const generationOk =
    expectedGeneration === undefined || currentGeneration === expectedGeneration;
  checks.push(makeCheck('generation', generationOk, expectedGeneration, currentGeneration));

  // Configuration fingerprint check.
  const fingerprintOk =
    ctx.currentFingerprint === undefined
      ? true
      : ctx.currentFingerprint === normalized.configuration_fingerprint;
  checks.push(
    makeCheck(
      'configuration_fingerprint',
      fingerprintOk,
      normalized.configuration_fingerprint,
      ctx.currentFingerprint === undefined ? normalized.configuration_fingerprint : ctx.currentFingerprint,
    ),
  );

  const failed = checks.filter((c) => !c.ok);
  const ready = failed.length === 0;

  return {
    ready,
    banner,
    verified_at: new Date(now).toISOString(),
    checks,
    failure_reason: ready ? null : failed.map((c) => c.check).join(','),
    evidence: {
      mock: true,
      banner,
      note: 'Mock readiness only - not verified against DTrader.',
    },
  };
}

/**
 * A readiness verifier is any object with:
 *   verify(normalizedInstruction, ctx) -> ReadinessResult | Promise<ReadinessResult>
 *
 * This factory creates a MOCK verifier driven by an injectable `observed`
 * snapshot provider (a function returning the observed config). It performs
 * no I/O.
 */
export function createMockReadinessVerifier(observedProvider) {
  if (typeof observedProvider !== 'function') {
    throw new TypeError('observedProvider must be a function returning an observed snapshot');
  }
  return Object.freeze({
    mock: true,
    banner: MOCK_READINESS_BANNER,
    async verify(normalized, ctx = {}) {
      const observed =
        typeof ctx.observed !== 'undefined' ? ctx.observed : await observedProvider(normalized, ctx);
      return evaluateReadiness(normalized, observed, ctx);
    },
  });
}