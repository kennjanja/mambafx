/**
 * Phase 4.9 (Workstream C) - Strategy-to-Preparation instruction adapter.
 *
 * Single normalization boundary between strategy predictions and the
 * PreparationManager. A strategy emits a PREDICTION; this adapter turns it into
 * a Preparation instruction (configuration only) and validates it through the
 * EXISTING schema + contract normalizer. It never predicts, authorizes, mints
 * grants, arms execution, buys, or touches a browser.
 *
 * Accepted input contract (all fields are plain values; legacy aliases are
 * documented below):
 *   instruction_id / instructionId     optional; if absent a DETERMINISTIC id
 *                                      is derived (see deriveInstructionId)
 *   prediction_id / predictionId / runId / signalId
 *                                      optional prediction identity
 *   strategy_id / strategyId           required (defaults to 'strategy' ONLY if
 *                                      caller passes a strategyId; never invented)
 *   symbol                             required (e.g. 1HZ10V, R_100)
 *   contract_family                    optional; must agree with contract_type
 *   contract_type / contractType / contract
 *                                      required; canonical name or legacy alias
 *                                      (DIGITMATCH, DIGITDIFFER, DIGITOVER,
 *                                       DIGITUNDER, CALL, PUT, RISE, FALL,
 *                                       HIGH, LOW, RISE_FALL, HIGH_LOW)
 *   direction / side                   optional; required for RISE_FALL and
 *                                      HIGH_LOW_TICKS (RISE|FALL, HIGH|LOW;
 *                                      numeric 1/-1 maps to RISE/FALL)
 *   barrier / digit                    optional/required per contract type
 *   selected_tick / selectedTick       required for HIGH_LOW_TICKS (1..5)
 *   stake                              required, positive
 *   currency                           required (USD)
 *   duration                           required, integer
 *   duration_unit / durationUnit       required (t|s|m)
 *   account_mode / accountMode         required (DEMO|REAL); never inferred
 *   created_at / createdAt             optional; defaults to now (ISO)
 *   expires_at / expiresAt             REQUIRED for executable preparation
 *
 * Output: { ok:true, instruction } where instruction is the normalized
 * instruction accepted by PreparationManager.requestPreparation(), or
 * { ok:false, code, reason }.
 *
 * Expiry rules (C7): expiry is mandatory; missing/malformed/past expiry is
 * rejected. An indefinitely valid instruction is never produced.
 */
import { createHash } from 'node:crypto';
import { validateInstruction, InstructionValidationError } from '../preparation/models/instructionSchema.mjs';
import { normalizeContract, ContractNormalizationError } from '../preparation/contracts/contractNormalizer.mjs';
import { CONTRACT_FAMILIES, CONTRACT_TYPES, DIRECTIONS } from '../preparation/contracts/contractRegistry.mjs';

export const ADAPTER_SOURCE_ID = 'MAMBAFX';

/**
 * Deterministic instruction identity (C6).
 * Derived from stable prediction identity fields ONLY - never a random value
 * or a wall-clock timestamp. Repeated delivery of the same prediction yields
 * the same id; a different prediction (symbol/contract/direction/barrier/
 * selected_tick/prediction identity) yields a different id.
 *
 * key = MAMBAFX | symbol | contract_family | contract_type | direction |
 *       barrier | selected_tick | prediction_identity | epoch
 */
export function deriveInstructionId(parts) {
  const p = parts || {};
  const key = [
    ADAPTER_SOURCE_ID,
    String(p.symbol || '').toUpperCase(),
    String(p.contract_family || '').toUpperCase(),
    String(p.contract_type || '').toUpperCase(),
    String(p.direction || '').toUpperCase(),
    p.barrier === undefined || p.barrier === null ? '' : String(p.barrier),
    p.selected_tick === undefined || p.selected_tick === null ? '' : String(p.selected_tick),
    String(p.prediction_id || ''),
    String(p.epoch === undefined || p.epoch === null ? '' : p.epoch),
  ].join('|');
  return 'mfxp-' + createHash('sha256').update(key).digest('hex').slice(0, 32);
}

const CONTRACT_ALIAS_TOKENS = new Set([
  'DIGITMATCH', 'DIGITDIFFER', 'DIGITOVER', 'DIGITUNDER',
  'CALL', 'PUT', 'RISE', 'FALL', 'HIGH', 'LOW',
]);

function upper(v) { return v === undefined || v === null ? '' : String(v).trim().toUpperCase(); }

function pick(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

/** Map numeric MambaFX direction (1 = rise, -1 = fall) to canonical tokens. */
function normalizeSide(value, contract_type) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' || /^-?\d+$/.test(String(value))) {
    const n = Number(value);
    if (n === 1) return DIRECTIONS.RISE;
    if (n === -1) return DIRECTIONS.FALL;
    return String(value);
  }
  return upper(value);
}

function fail(code, reason) {
  return { ok: false, code, reason: reason || code };
}

/**
 * Normalize a strategy prediction into a Preparation instruction.
 *
 * @param {object} prediction - strategy prediction (see contract above)
 * @param {object} [opts]
 * @param {number} [opts.now] - injectable clock (ms)
 * @returns {{ok:true, instruction:object} | {ok:false, code:string, reason:string}}
 */
export function adaptStrategyPrediction(prediction, opts = {}) {
  if (!prediction || typeof prediction !== 'object' || Array.isArray(prediction)) {
    return fail('invalid_prediction', 'prediction must be an object');
  }
  const now = typeof opts.now === 'number' ? opts.now : Date.now();

  const symbol = upper(prediction.symbol);
  if (!symbol) return fail('symbol_required');

  const strategy_id = pick(prediction, ['strategy_id', 'strategyId']);
  if (strategy_id === undefined) return fail('strategy_id_required');

  const rawContractType = pick(prediction, ['contract_type', 'contractType', 'contract']);
  if (rawContractType === undefined) return fail('contract_type_required');

  const rawContractFamily = pick(prediction, ['contract_family', 'contractFamily']);
  const rawDirection = pick(prediction, ['direction', 'side']);
  const direction = normalizeSide(rawDirection, upper(rawContractType));

  // Normalize the contract through the EXISTING normalizer (handles aliases,
  // family/type agreement, direction applicability and conflicts).
  let contract;
  try {
    contract = normalizeContract({
      contract_family: rawContractFamily,
      contract_type: upper(rawContractType),
      direction,
    });
  } catch (err) {
    if (err instanceof ContractNormalizationError) return fail(err.reason, err.reason);
    throw err;
  }

  // Direction correctness (C5): a legacy alias like CALL implies RISE, RISE
  // implies RISE, etc. normalizeContract already enforces conflict and
  // applicability. Digit contracts must not carry a direction.
  if (contract.contract_family === CONTRACT_FAMILIES.DIGITS && contract.direction) {
    return fail('direction_not_applicable', 'digit contracts must not carry a direction');
  }

  const barrier = pick(prediction, ['barrier', 'digit']);
  const selected_tick = pick(prediction, ['selected_tick', 'selectedTick']);

  // HIGH_LOW_TICKS: preserve selected_tick and enforce range; never invent one.
  if (contract.contract_type === CONTRACT_TYPES.HIGH_LOW_TICKS && selected_tick === undefined) {
    return fail('selected_tick_required', 'HIGH_LOW_TICKS requires selected_tick (1..5)');
  }

  const stake = pick(prediction, ['stake']);
  if (stake === undefined) return fail('stake_required');
  const currency = pick(prediction, ['currency']);
  if (currency === undefined) return fail('currency_required');
  const duration = pick(prediction, ['duration']);
  if (duration === undefined) return fail('duration_required');
  const duration_unit = pick(prediction, ['duration_unit', 'durationUnit']);
  if (duration_unit === undefined) return fail('duration_unit_required');
  const account_mode = pick(prediction, ['account_mode', 'accountMode']);
  if (account_mode === undefined) return fail('account_mode_required');

  // Expiry (C7): explicit and valid; never defaulted to indefinitely valid.
  const expires_at = pick(prediction, ['expires_at', 'expiresAt']);
  if (expires_at === undefined) return fail('expires_at_required', 'executable preparation requires an explicit expiry');
  const expiresMs = Date.parse(String(expires_at));
  if (!Number.isFinite(expiresMs)) return fail('invalid_expires_at', 'expires_at must be an ISO timestamp');
  if (expiresMs <= now) return fail('instruction_expired', 'expires_at is not in the future');

  const created_at = pick(prediction, ['created_at', 'createdAt']) || new Date(now).toISOString();

  const prediction_id = pick(prediction, ['prediction_id', 'predictionId', 'runId', 'signalId', 'signal_id']);
  const epoch = pick(prediction, ['epoch']);

  const explicitId = pick(prediction, ['instruction_id', 'instructionId']);
  const instruction_id = explicitId !== undefined
    ? String(explicitId)
    : deriveInstructionId({
      symbol,
      contract_family: contract.contract_family,
      contract_type: contract.contract_type,
      direction: contract.direction || '',
      barrier,
      selected_tick,
      prediction_id: prediction_id === undefined ? '' : String(prediction_id),
      epoch,
    });

  const raw = {
    instruction_id,
    strategy_id: String(strategy_id),
    symbol,
    contract_family: contract.contract_family,
    contract_type: contract.contract_type,
    duration,
    duration_unit: String(duration_unit).toLowerCase(),
    stake,
    currency: String(currency).toUpperCase(),
    account_mode: String(account_mode).toUpperCase(),
    created_at: String(created_at),
    expires_at: String(expires_at),
  };
  if (contract.direction) raw.direction = contract.direction;
  if (contract.contract_family === CONTRACT_FAMILIES.DIGITS && contract.contract_type === CONTRACT_TYPES.DIGIT_MATCH) {
    // Canonical DIGIT_MATCH: target digit only under parameters.target_digit,
    // never a top-level barrier or selected_tick.
    if (barrier !== undefined) raw.parameters = { target_digit: barrier };
  } else {
    if (barrier !== undefined) raw.barrier = barrier;
    if (selected_tick !== undefined) raw.selected_tick = selected_tick;
  }

  // Validate through the EXISTING schema (single source of truth).
  let normalized;
  try {
    normalized = validateInstruction(raw, { now });
  } catch (err) {
    if (err instanceof InstructionValidationError) return fail(err.reason, err.reason);
    throw err;
  }

  return { ok: true, instruction: normalized };
}

/**
 * Normalize AND submit to an existing PreparationManager. This is the ONLY
 * side effect the adapter is allowed to perform: it calls the existing
 * `requestPreparation` method. It does not authorize, arm or purchase.
 *
 * @returns {{ok:true, instruction:object, result:object} | {ok:false, code, reason}}
 */
export async function submitStrategyPrediction(manager, prediction, opts = {}) {
  if (!manager || typeof manager.requestPreparation !== 'function') {
    return fail('preparation_manager_required');
  }
  const adapted = adaptStrategyPrediction(prediction, opts);
  if (!adapted.ok) return adapted;
  const result = await manager.requestPreparation(adapted.instruction);
  return { ok: true, instruction: adapted.instruction, result };
}

/** True when a token is one of the documented legacy contract aliases. */
export function isLegacyContractAlias(value) {
  return CONTRACT_ALIAS_TOKENS.has(upper(value));
}

export default { adaptStrategyPrediction, submitStrategyPrediction, deriveInstructionId };