/**
 * Phase 4.8 - Category 1 contract normalizer.
 *
 * Maps legacy producer spellings and provider-style contract names onto the
 * canonical vocabulary. Unknown or ambiguous values are REJECTED (never
 * silently reinterpreted). No dependency on privileged execution layers.
 */

import {
  CONTRACT_FAMILIES,
  CONTRACT_TYPES,
  DIRECTIONS,
  FAMILY_OF_TYPE,
  DIRECTION_ALLOWED_BY_TYPE,
} from './contractRegistry.mjs';

export class ContractNormalizationError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'ContractNormalizationError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

/**
 * Explicit alias table. Each entry maps an input token (upper-cased, no
 * separators normalised here) to { type, direction?, selectedTickRequired? }.
 * `DIGIT_DIFFER` is a documented legacy alias preserved for compatibility.
 */
const ALIASES = Object.freeze({
  DIGITMATCH: { type: CONTRACT_TYPES.DIGIT_MATCH },
  DIGIT_MATCH: { type: CONTRACT_TYPES.DIGIT_MATCH },
  DIGITDIFFER: { type: CONTRACT_TYPES.DIGIT_DIFFERS },
  DIGIT_DIFFER: { type: CONTRACT_TYPES.DIGIT_DIFFERS },
  DIGIT_DIFFERS: { type: CONTRACT_TYPES.DIGIT_DIFFERS },
  DIGITOVER: { type: CONTRACT_TYPES.DIGIT_OVER },
  DIGIT_OVER: { type: CONTRACT_TYPES.DIGIT_OVER },
  DIGITUNDER: { type: CONTRACT_TYPES.DIGIT_UNDER },
  DIGIT_UNDER: { type: CONTRACT_TYPES.DIGIT_UNDER },
  DIGITEVEN: { type: CONTRACT_TYPES.DIGIT_EVEN },
  DIGIT_EVEN: { type: CONTRACT_TYPES.DIGIT_EVEN },
  DIGITODD: { type: CONTRACT_TYPES.DIGIT_ODD },
  DIGIT_ODD: { type: CONTRACT_TYPES.DIGIT_ODD },
  RISE_FALL: { type: CONTRACT_TYPES.RISE_FALL },
  RISEFALL: { type: CONTRACT_TYPES.RISE_FALL },
  CALL: { type: CONTRACT_TYPES.RISE_FALL, direction: DIRECTIONS.RISE },
  PUT: { type: CONTRACT_TYPES.RISE_FALL, direction: DIRECTIONS.FALL },
  RISE: { type: CONTRACT_TYPES.RISE_FALL, direction: DIRECTIONS.RISE },
  FALL: { type: CONTRACT_TYPES.RISE_FALL, direction: DIRECTIONS.FALL },
  HIGH_LOW_TICKS: { type: CONTRACT_TYPES.HIGH_LOW_TICKS },
  HIGH_LOW: { type: CONTRACT_TYPES.HIGH_LOW_TICKS },
  HIGH: { type: CONTRACT_TYPES.HIGH_LOW_TICKS, direction: DIRECTIONS.HIGH },
  LOW: { type: CONTRACT_TYPES.HIGH_LOW_TICKS, direction: DIRECTIONS.LOW },
});

function token(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function normalizeDirection(value) {
  const t = token(value);
  return t === '' ? null : t;
}

/**
 * Normalize a raw contract specification.
 *
 * @param {object} input
 * @param {string} input.contract_family - optional; if supplied it must agree with the type.
 * @param {string} input.contract_type   - required (canonical name or documented alias).
 * @param {string} [input.direction]     - required for RISE_FALL / HIGH_LOW_TICKS.
 * @returns {{ contract_family: string, contract_type: string, direction: string|null }}
 */
export function normalizeContract(input) {
  if (!input || typeof input !== 'object') {
    throw new ContractNormalizationError('contract_spec_required');
  }

  const rawType = token(input.contract_type);
  if (rawType === '') {
    throw new ContractNormalizationError('contract_type_required');
  }

  const alias = ALIASES[rawType];
  if (!alias) {
    throw new ContractNormalizationError('unknown_contract_type', { contract_type: input.contract_type });
  }

  const canonicalType = alias.type;
  const family = FAMILY_OF_TYPE[canonicalType];

  // If a family was supplied it MUST match the family implied by the type.
  // This prevents e.g. contract_family: 'UP_DOWN' + contract_type: 'DIGIT_MATCH'.
  if (input.contract_family != null && token(input.contract_family) !== '') {
    const suppliedFamily = token(input.contract_family);
    if (suppliedFamily !== family) {
      throw new ContractNormalizationError('family_type_mismatch', {
        contract_family: input.contract_family,
        contract_type: input.contract_type,
        expected_family: family,
      });
    }
  }

  // Direction resolution.
  const suppliedDirection = normalizeDirection(input.direction);
  let direction = alias.direction || null;

  if (suppliedDirection) {
    if (direction && suppliedDirection !== direction) {
      throw new ContractNormalizationError('direction_conflict', {
        contract_type: input.contract_type,
        direction: input.direction,
        alias_direction: direction,
      });
    }
    direction = suppliedDirection;
  }

  const directionRequired = Object.prototype.hasOwnProperty.call(
    DIRECTION_ALLOWED_BY_TYPE,
    canonicalType,
  );
  if (directionRequired) {
    if (!direction) {
      throw new ContractNormalizationError('direction_required', { contract_type: canonicalType });
    }
    const allowed = DIRECTION_ALLOWED_BY_TYPE[canonicalType];
    if (!allowed.includes(direction)) {
      throw new ContractNormalizationError('direction_not_allowed', {
        contract_type: canonicalType,
        direction,
        allowed,
      });
    }
  } else if (direction) {
    throw new ContractNormalizationError('direction_not_applicable', {
      contract_type: canonicalType,
      direction,
    });
  }

  return Object.freeze({
    contract_family: family,
    contract_type: canonicalType,
    direction,
  });
}

export function canonicalFamilyOf(type) {
  return FAMILY_OF_TYPE[type] || null;
}

export { CONTRACT_FAMILIES, CONTRACT_TYPES, DIRECTIONS };