/**
 * Phase 4.8 - Category 1 deterministic configuration fingerprinting.
 *
 * Binds every configuration field that materially affects preparation into a
 * stable SHA-256 hex digest. This is an INTEGRITY/BINDING identifier - it is
 * NOT an authorization token and confers no execution authority.
 *
 * Canonical serialization rules (documented for auditability):
 *   1. Only the material fields listed in MATERIAL_FIELDS participate.
 *   2. Object keys are emitted in sorted order (property order is irrelevant).
 *   3. `undefined` values are omitted entirely; `null` is emitted as null.
 *   4. Numbers are normalised via canonicalNumber(): finite only, -0 -> 0,
 *      no trailing zeros (JSON.stringify of the number), so 5 and 5.0 match.
 *   5. Strings are trimmed and lower-cased where the field is case-insensitive
 *      (symbol, currency, account_mode, contract_family, contract_type,
 *      direction). Strategy identity is kept case-sensitive.
 *   6. Transient values (timestamps, ids, generation) are NOT included.
 */

import { createHash } from 'node:crypto';

/**
 * Material fields, in the canonical form used for hashing. `strategy_id` is
 * included so that two strategies preparing an identical configuration remain
 * distinguishable where the binding model requires it.
 */
export const MATERIAL_FIELDS = Object.freeze([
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
  'target_digit',
]);

const CASE_INSENSITIVE_FIELDS = new Set([
  'symbol',
  'contract_family',
  'contract_type',
  'direction',
  'duration_unit',
  'currency',
  'account_mode',
]);

export class FingerprintError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'FingerprintError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

function canonicalNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FingerprintError('non_finite_number', { value });
  }
  if (Object.is(value, -0)) return 0;
  // Normalise integer-valued floats so 5 and 5.0 are identical.
  if (Number.isInteger(value)) return value;
  // Round to a stable precision to avoid floating-point representation noise
  // in the hash (12 significant decimals is far beyond stake granularity).
  return Number(value.toFixed(12));
}

function canonicalValue(field, value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'number') return canonicalNumber(value);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return CASE_INSENSITIVE_FIELDS.has(field) ? trimmed.toUpperCase() : trimmed;
  }
  throw new FingerprintError('unsupported_field_type', { field, type: typeof value });
}

/**
 * Build the canonical (sorted-key, normalised-value) object from a
 * normalized instruction/configuration.
 */
export function canonicalConfiguration(config) {
  if (!config || typeof config !== 'object') {
    throw new FingerprintError('configuration_required');
  }
  const out = {};
  // Sorted keys guarantee property-order independence.
  // Canonical Digit Match identity: the contract-defining target digit lives
  // only at parameters.target_digit. Top-level barrier is never material for
  // DIGITS; legacy barrier input may be normalized by the adapter beforehand.
  const family = String(config.contract_family || '').trim().toUpperCase();
  const parameters = config.parameters && typeof config.parameters === 'object' && !Array.isArray(config.parameters)
    ? config.parameters
    : null;
  const targetDigit = family === 'DIGITS'
    ? (parameters ? parameters.target_digit : undefined)
    : undefined;
  const topLevelTargetDigit = family === 'DIGITS' && config.target_digit !== undefined ? config.target_digit : undefined;
  const canonicalTargetDigit = targetDigit !== undefined ? targetDigit : topLevelTargetDigit;
  for (const field of [...MATERIAL_FIELDS].sort()) {
    if (field === 'barrier' && family === 'DIGITS') continue;
    const rawValue = field === 'target_digit' ? canonicalTargetDigit : config[field];
    const value = canonicalValue(field, rawValue);
    if (value === undefined) continue; // omitted
    out[field] = value;
  }
  return out;
}

/**
 * Deterministic serialization of the canonical configuration.
 */
export function canonicalSerialize(config) {
  return JSON.stringify(canonicalConfiguration(config));
}

/**
 * Compute the SHA-256 configuration fingerprint (hex, lowercase).
 */
export function computeConfigurationFingerprint(config) {
  const serialized = canonicalSerialize(config);
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Constant-shape comparison of two fingerprints (defensive against trivial
 * timing differences; not a security-critical operation).
 */
export function fingerprintsEqual(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.length === b.length && a === b;
}