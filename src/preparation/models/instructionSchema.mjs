/**
 * Phase 4.8 - Category 1 instruction schema + normalized instruction model.
 *
 * This is a PREPARATION model, NOT execution authorization. It validates and
 * normalizes a strategy's requested contract configuration. It has no
 * knowledge of grants, capabilities, locks, ExecutionSafety or Playwright.
 *
 * Validation rules (mirroring SAT models.py where applicable, documented):
 *   - required fields cannot be missing;
 *   - stake > 0 and finite, within LIMITS;
 *   - duration > 0 and integer, within LIMITS;
 *   - currency must be in SUPPORTED_CURRENCIES;
 *   - account_mode must be explicitly DEMO or REAL (REAL is representable
 *     here only so the preparation layer can record and refuse it; it never
 *     grants anything);
 *   - contract type must normalize to a canonical type (see contractNormalizer);
 *   - timestamps must be valid ISO-8601 strings; expires_at must be after
 *     created_at where both are supplied;
 *   - unknown fields are rejected (do not silently change interpretation);
 *   - the original instruction is preserved under `.original` for audit.
 */

import {
  CONTRACT_FAMILIES,
  ACCOUNT_MODES,
  BARRIER_REQUIRED_TYPES,
  BARRIER_FORBIDDEN_TYPES,
  DIRECTION_REQUIRED_TYPES,
  SELECTED_TICK_TYPES,
  DURATION_UNITS,
  SUPPORTED_CURRENCIES,
  LIMITS,
  SYMBOL_RE,
  CONTRACT_TYPES,
} from '../contracts/contractRegistry.mjs';
import { normalizeContract, ContractNormalizationError } from '../contracts/contractNormalizer.mjs';
import { computeConfigurationFingerprint } from '../fingerprint/configurationFingerprint.mjs';

export class InstructionValidationError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'InstructionValidationError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

/** The allowed top-level input fields (unknown fields are rejected). */
export const INSTRUCTION_FIELDS = Object.freeze([
  'instruction_id',
  'strategy_id',
  'symbol',
  'contract_family',
  'contract_type',
  'direction',
  'barrier',
  'selected_tick',
  'duration',
  'duration_unit',
  'stake',
  'currency',
  'account_mode',
  'created_at',
  'expires_at',
  'idempotency_key',
  'parameters',
]);

const ALLOWED_FIELD_SET = new Set(INSTRUCTION_FIELDS);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function requireString(obj, field, { allowEmpty = false } = {}) {
  const v = obj[field];
  if (typeof v !== 'string') {
    throw new InstructionValidationError(`${field}_required`, { field, got: typeof v });
  }
  const trimmed = v.trim();
  if (!allowEmpty && trimmed === '') {
    throw new InstructionValidationError(`${field}_empty`, { field });
  }
  return trimmed;
}

function validateIsoTimestamp(field, value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InstructionValidationError(`${field}_invalid`, { field, value });
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new InstructionValidationError(`${field}_invalid`, { field, value });
  }
  return new Date(ms).toISOString();
}

function requireFiniteNumber(obj, field) {
  const v = obj[field];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new InstructionValidationError(`${field}_invalid`, { field, value: v });
  }
  return v;
}

function requireInteger(obj, field) {
  const v = requireFiniteNumber(obj, field);
  if (!Number.isInteger(v)) {
    throw new InstructionValidationError(`${field}_not_integer`, { field, value: v });
  }
  return v;
}

/**
 * Validate + normalize a raw instruction object.
 *
 * @param {object} raw
 * @param {object} [options]
 * @param {number} [options.now] - epoch ms used to evaluate expiry (default Date.now()).
 * @returns {object} frozen normalized instruction
 */
export function validateInstruction(raw, options = {}) {
  if (!isPlainObject(raw)) {
    throw new InstructionValidationError('instruction_must_be_object');
  }

  // Reject unknown fields rather than silently ignoring them.
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_FIELD_SET.has(key)) {
      throw new InstructionValidationError('unknown_field', { field: key });
    }
  }

  const instruction_id = requireString(raw, 'instruction_id');
  const strategy_id = requireString(raw, 'strategy_id');
  const symbol = requireString(raw, 'symbol').toUpperCase();
  if (!SYMBOL_RE.test(symbol)) {
    throw new InstructionValidationError('invalid_symbol', { symbol });
  }

  // Contract normalization (type/family/direction, with alias handling).
  let normalizedContract;
  try {
    normalizedContract = normalizeContract({
      contract_family: raw.contract_family,
      contract_type: raw.contract_type,
      direction: raw.direction,
    });
  } catch (err) {
    if (err instanceof ContractNormalizationError) {
      throw new InstructionValidationError(err.reason, err.detail);
    }
    throw err;
  }

  const { contract_family, contract_type, direction } = normalizedContract;

  // Conditional field: barrier + canonical Digit Match parameters.target_digit.
  // Canonical DIGIT_MATCH instructions carry target_digit ONLY under
  // parameters.target_digit and never a top-level barrier/selected_tick. A
  // legacy top-level barrier from older prediction inputs is accepted here for
  // compatibility and canonicalized into parameters.target_digit (never both).
  const isDigitMatch = contract_family === CONTRACT_FAMILIES.DIGITS && contract_type === CONTRACT_TYPES.DIGIT_MATCH;
  if (raw.parameters !== undefined && raw.parameters !== null && !isPlainObject(raw.parameters)) {
    throw new InstructionValidationError('parameters_must_be_object');
  }
  const rawParameters = isPlainObject(raw.parameters) ? { ...raw.parameters } : {};
  // Only target_digit is accepted in the canonical DIGIT_MATCH parameters.
  for (const key of Object.keys(rawParameters)) {
    if (key !== 'target_digit') {
      throw new InstructionValidationError('unsupported_parameters', { parameter: key });
    }
  }
  let targetDigit = null;
  if (isDigitMatch) {
    const hasCanonicalTarget = Object.prototype.hasOwnProperty.call(rawParameters, 'target_digit');
    const hasTopBarrier = raw.barrier !== undefined && raw.barrier !== null;
    if (hasCanonicalTarget && hasTopBarrier) {
      throw new InstructionValidationError('contradictory_barrier_and_target_digit', { contract_type });
    }
    const digitRaw = hasCanonicalTarget ? rawParameters.target_digit : (hasTopBarrier ? raw.barrier : undefined);
    if (digitRaw === undefined || digitRaw === null) {
      throw new InstructionValidationError('target_digit_required', { contract_type });
    }
    if (typeof digitRaw !== 'number' || !Number.isInteger(digitRaw) || digitRaw < 0 || digitRaw > 9) {
      throw new InstructionValidationError('target_digit_invalid', { value: digitRaw });
    }
    targetDigit = digitRaw;
    if (raw.selected_tick !== undefined && raw.selected_tick !== null) {
      throw new InstructionValidationError('selected_tick_not_applicable', { contract_type });
    }
  }
  const barrierRequired = BARRIER_REQUIRED_TYPES.includes(contract_type) && !isDigitMatch;
  const barrierForbidden = BARRIER_FORBIDDEN_TYPES.includes(contract_type) || isDigitMatch;
  let barrier = null;
  if (raw.barrier !== undefined && raw.barrier !== null) {
    barrier = requireInteger(raw, 'barrier');
    if (barrier < LIMITS.BARRIER_MIN || barrier > LIMITS.BARRIER_MAX) {
      throw new InstructionValidationError('barrier_out_of_range', { barrier });
    }
    if (barrierForbidden && !isDigitMatch) {
      throw new InstructionValidationError('barrier_not_applicable', { contract_type });
    }
  } else if (barrierRequired) {
    throw new InstructionValidationError('barrier_required', { contract_type });
  }

  // Conditional field: selected_tick.
  const selectedTickApplicable = SELECTED_TICK_TYPES.includes(contract_type);
  let selected_tick = null;
  if (raw.selected_tick !== undefined && raw.selected_tick !== null) {
    selected_tick = requireInteger(raw, 'selected_tick');
    if (selected_tick < LIMITS.SELECTED_TICK_MIN || selected_tick > LIMITS.SELECTED_TICK_MAX) {
      throw new InstructionValidationError('selected_tick_out_of_range', { selected_tick });
    }
    if (!selectedTickApplicable) {
      throw new InstructionValidationError('selected_tick_not_applicable', { contract_type });
    }
  } else if (selectedTickApplicable) {
    // HIGH_LOW_TICKS requires a selected tick (1-5). Preserved from producer.
    throw new InstructionValidationError('selected_tick_required', { contract_type });
  }

  // Direction applicability is already enforced by normalizeContract; for
  // types that do not require a direction it is null.

  // Duration.
  const duration = requireInteger(raw, 'duration');
  if (duration < LIMITS.DURATION_MIN || duration > LIMITS.DURATION_MAX) {
    throw new InstructionValidationError('duration_out_of_range', { duration });
  }
  const duration_unit = requireString(raw, 'duration_unit').toLowerCase();
  if (!DURATION_UNITS.includes(duration_unit)) {
    throw new InstructionValidationError('invalid_duration_unit', { duration_unit });
  }

  // Stake.
  const stake = requireFiniteNumber(raw, 'stake');
  if (stake <= 0) {
    throw new InstructionValidationError('stake_must_be_positive', { stake });
  }
  if (stake < LIMITS.STAKE_MIN || stake > LIMITS.STAKE_MAX) {
    throw new InstructionValidationError('stake_out_of_range', { stake });
  }

  // Currency.
  const currency = requireString(raw, 'currency').toUpperCase();
  if (!SUPPORTED_CURRENCIES.includes(currency)) {
    throw new InstructionValidationError('unsupported_currency', { currency });
  }

  // Account mode.
  const account_mode = requireString(raw, 'account_mode').toUpperCase();
  if (account_mode !== ACCOUNT_MODES.DEMO && account_mode !== ACCOUNT_MODES.REAL) {
    throw new InstructionValidationError('invalid_account_mode', { account_mode });
  }

  // Timestamps.
  const created_at = validateIsoTimestamp('created_at', raw.created_at);
  let expires_at = null;
  if (raw.expires_at !== undefined && raw.expires_at !== null) {
    expires_at = validateIsoTimestamp('expires_at', raw.expires_at);
    if (Date.parse(expires_at) <= Date.parse(created_at)) {
      throw new InstructionValidationError('expires_at_not_after_created_at', {
        created_at,
        expires_at,
      });
    }
  }

  // Expiry check: an expired instruction must not become READY.
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const expired = expires_at !== null && Date.parse(expires_at) <= now;
  if (expired) {
    throw new InstructionValidationError('instruction_expired', { expires_at, now });
  }

  // Optional idempotency key.
  let idempotency_key = null;
  if (raw.idempotency_key !== undefined && raw.idempotency_key !== null) {
    idempotency_key = requireString(raw, 'idempotency_key');
  }

  const normalized = {
    instruction_id,
    strategy_id,
    symbol,
    contract_family,
    contract_type,
    direction,
    barrier,
    selected_tick,
    duration,
    duration_unit,
    stake,
    currency,
    account_mode,
    created_at,
    expires_at,
    idempotency_key,
  };
  if (targetDigit !== null) {
    // Canonical DIGIT_MATCH output: omit barrier/selected_tick KEYS entirely
    // (SAT Step 2 rejects even null/empty keys for DIGIT_MATCH); the
    // contract-defining digit lives only at parameters.target_digit.
    delete normalized.barrier;
    delete normalized.selected_tick;
    normalized.parameters = { target_digit: targetDigit };
  }

  const configuration_fingerprint = computeConfigurationFingerprint(normalized);

  return Object.freeze({
    ...normalized,
    configuration_fingerprint,
    // Preserve the original instruction for auditability (shallow copy).
    original: Object.freeze({ ...raw }),
  });
}

/** True if the contract type requires a barrier (exported for tests). */
export function isBarrierType(contract_type) {
  return BARRIER_REQUIRED_TYPES.includes(contract_type);
}

export {
  CONTRACT_FAMILIES,
  CONTRACT_TYPES,
  ACCOUNT_MODES,
  DURATION_UNITS,
  SUPPORTED_CURRENCIES,
  LIMITS,
  DIRECTION_REQUIRED_TYPES,
};