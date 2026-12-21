/**
 * Phase 4.8 - Category 1 (preparation-only) canonical contract registry.
 *
 * PURE DATA / VALIDATION REGISTRY. No dependency on ExecutionSafety,
 * authorizationPolicy, Playwright or any purchase pathway. Describes WHAT
 * contract configurations the preparation layer understands; never HOW to
 * purchase them.
 *
 * Canonical vocabulary:
 *   DIGITS   : DIGIT_MATCH, DIGIT_DIFFERS, DIGIT_OVER, DIGIT_UNDER, DIGIT_EVEN, DIGIT_ODD
 *   UP_DOWN  : RISE_FALL
 *   HIGH_LOW : HIGH_LOW_TICKS
 */

export const CONTRACT_FAMILIES = Object.freeze({
  DIGITS: 'DIGITS',
  UP_DOWN: 'UP_DOWN',
  HIGH_LOW: 'HIGH_LOW',
});

export const CONTRACT_TYPES = Object.freeze({
  DIGIT_MATCH: 'DIGIT_MATCH',
  DIGIT_DIFFERS: 'DIGIT_DIFFERS',
  DIGIT_OVER: 'DIGIT_OVER',
  DIGIT_UNDER: 'DIGIT_UNDER',
  DIGIT_EVEN: 'DIGIT_EVEN',
  DIGIT_ODD: 'DIGIT_ODD',
  RISE_FALL: 'RISE_FALL',
  HIGH_LOW_TICKS: 'HIGH_LOW_TICKS',
});

export const DIRECTIONS = Object.freeze({
  RISE: 'RISE',
  FALL: 'FALL',
  HIGH: 'HIGH',
  LOW: 'LOW',
});

export const ACCOUNT_MODES = Object.freeze({
  DEMO: 'DEMO',
  REAL: 'REAL',
});

export const FAMILY_OF_TYPE = Object.freeze({
  DIGIT_MATCH: CONTRACT_FAMILIES.DIGITS,
  DIGIT_DIFFERS: CONTRACT_FAMILIES.DIGITS,
  DIGIT_OVER: CONTRACT_FAMILIES.DIGITS,
  DIGIT_UNDER: CONTRACT_FAMILIES.DIGITS,
  DIGIT_EVEN: CONTRACT_FAMILIES.DIGITS,
  DIGIT_ODD: CONTRACT_FAMILIES.DIGITS,
  RISE_FALL: CONTRACT_FAMILIES.UP_DOWN,
  HIGH_LOW_TICKS: CONTRACT_FAMILIES.HIGH_LOW,
});

export const BARRIER_REQUIRED_TYPES = Object.freeze([
  CONTRACT_TYPES.DIGIT_MATCH,
  CONTRACT_TYPES.DIGIT_DIFFERS,
  CONTRACT_TYPES.DIGIT_OVER,
  CONTRACT_TYPES.DIGIT_UNDER,
]);
export const BARRIER_FORBIDDEN_TYPES = Object.freeze([
  CONTRACT_TYPES.DIGIT_EVEN,
  CONTRACT_TYPES.DIGIT_ODD,
  CONTRACT_TYPES.RISE_FALL,
  CONTRACT_TYPES.HIGH_LOW_TICKS,
]);

export const DIRECTION_REQUIRED_TYPES = Object.freeze([
  CONTRACT_TYPES.RISE_FALL,
  CONTRACT_TYPES.HIGH_LOW_TICKS,
]);
export const DIRECTION_ALLOWED_BY_TYPE = Object.freeze({
  RISE_FALL: Object.freeze([DIRECTIONS.RISE, DIRECTIONS.FALL]),
  HIGH_LOW_TICKS: Object.freeze([DIRECTIONS.HIGH, DIRECTIONS.LOW]),
});

export const SELECTED_TICK_TYPES = Object.freeze([CONTRACT_TYPES.HIGH_LOW_TICKS]);

/** Mirrors SAT models.py SYMBOL_RE. */
export const SYMBOL_RE = /^(R_(10|25|50|75|100)|1HZ(10|25|50|75|100)V)$/;

export const DURATION_UNITS = Object.freeze(['t', 's', 'm']);
export const SUPPORTED_CURRENCIES = Object.freeze(['USD']);

export const LIMITS = Object.freeze({
  STAKE_MIN: 0.01,
  STAKE_MAX: 100000,
  DURATION_MIN: 1,
  DURATION_MAX: 1440,
  BARRIER_MIN: 0,
  BARRIER_MAX: 9,
  SELECTED_TICK_MIN: 1,
  SELECTED_TICK_MAX: 5,
});