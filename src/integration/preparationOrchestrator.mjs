/**
 * STEP 2 â€” MambaFX preparation orchestrator.
 *
 * One finalized production strategy prediction -> validated -> adapted by the
 * existing Phase 4.9 strategy adapter (preparationInstructionAdapter.mjs) ->
 * normalized (adapter-only fields such as `original` removed) -> submitted to
 * the existing PreparationManager -> preparation_id retained -> the same
 * finalized prediction (same instruction_id + configuration fingerprint +
 * preparation_id) is sent to SAT through the existing instruction client.
 *
 * Fail-closed contract repairs (STEP 2):
 *   - the adapter returns an ENVELOPE `{ ok, instruction }`; the orchestrator
 *     unwraps `adapted.instruction` (never treats the envelope as an instruction);
 *   - adapter provenance (`prediction_id`) is preserved and the derived
 *     `instruction_id` is reconciled with the deterministic MambaFX record id;
 *   - one `idempotency_key` is derived once and reused for PreparationManager
 *     and for the SAT submission (stable across re-delivery);
 *   - the configuration fingerprint is computed with the EXISTING Phase 4.8
 *     fingerprint implementation (single source of truth);
 *   - PreparationManager's `{ ok, disposition, preparation }` envelope is
 *     unwrapped and every disposition is handled explicitly, including the
 *     ACTIVE (in-progress) dispositions.
 *
 * This module NEVER executes and NEVER authorizes a purchase. It does not open
 * Deriv connections, does not touch the WebSocket purchase gate and does not
 * bypass the PreparationManager or the production readiness guard.
 */
import crypto from 'node:crypto';
import { stableInstructionId } from './satInstructionClient.mjs';
import { computeConfigurationFingerprint } from '../preparation/fingerprint/configurationFingerprint.mjs';

export const ORCHESTRATOR_SCHEMA_VERSION = 1;

/** Prediction fields that must be present for a finalized prediction. */
const REQUIRED_STRING_FIELDS = Object.freeze(['prediction_id', 'strategy_id', 'symbol']);

/**
 * Accepted STEP 2 contract families (MambaFX <-> SAT compatibility):
 *   UP_DOWN  -> RISE_FALL        direction RISE/FALL (CALL/PUT normalized)
 *   DIGITS   -> DIGIT_MATCH      strict integer barrier 0-9, 1 tick, no direction
 *   HIGH_LOW -> HIGH_LOW_TICKS   direction HIGH/LOW, selected_tick 1-5, 5 ticks
 * A legacy prediction with no family/type is treated as UP_DOWN.
 */
const SUPPORTED_STEP2_FAMILIES = Object.freeze({
  UP_DOWN: Object.freeze({
    types: Object.freeze(['RISE_FALL', 'CALL', 'PUT']),
    directions: Object.freeze(['RISE', 'FALL', 'CALL', 'PUT']),
    requiresDirection: true, requiresTick: false, requiresDigit: false,
  }),
  DIGITS: Object.freeze({
    types: Object.freeze(['DIGIT_MATCH']),
    directions: Object.freeze(['', 'MATCH']),
    requiresDirection: false, requiresTick: false, requiresDigit: true,
  }),
  HIGH_LOW: Object.freeze({
    types: Object.freeze(['HIGH_LOW_TICKS']),
    directions: Object.freeze(['HIGH', 'LOW']),
    requiresDirection: true, requiresTick: true, requiresDigit: false,
  }),
});

/** Fields the PreparationManager instruction contract does not accept. */
const UNSUPPORTED_ADAPTER_FIELDS = Object.freeze(['original', 'adapted_at', 'source_id', 'schema_version']);
const ALLOWED_PREPARATION_FIELDS = Object.freeze([
  'instruction_id', 'prediction_id', 'strategy_id', 'symbol', 'direction',
  'contract_family', 'contract_type', 'barrier', 'selected_tick',
  'stake', 'currency', 'duration', 'duration_unit',
  'account_mode', 'created_at', 'expires_at', 'configuration_fingerprint',
  'idempotency_key', 'preparation_id', 'sat_instruction_id', 'protocol_version', 'parameters',
]);

/** The exact instruction schema accepted by PreparationManager.validateInstruction. */
const PREPARATION_MANAGER_FIELDS = Object.freeze([
  'instruction_id', 'strategy_id', 'symbol', 'contract_family', 'contract_type',
  'duration', 'duration_unit', 'stake', 'currency', 'account_mode', 'target_digit',
  'created_at', 'expires_at', 'idempotency_key',
]);

/** Strip orchestrator/provenance fields the PreparationManager schema rejects. */
export function toPreparationInstruction(instruction) {
  const out = {};
  for (const field of PREPARATION_MANAGER_FIELDS) {
    if (instruction[field] !== undefined && instruction[field] !== null) out[field] = instruction[field];
  }
  // Conditional fields are emitted only when applicable (the validated schema
  // always carries them, as null when the contract type does not use them).
  if (instruction.direction !== undefined && instruction.direction !== null) out.direction = instruction.direction;
  const family = String(instruction.contract_family || '').trim().toUpperCase();
  const type = String(instruction.contract_type || '').trim().toUpperCase();
  if (family === 'DIGITS' && type === 'DIGIT_MATCH') {
    // Canonical DIGIT_MATCH: only parameters.target_digit; no top-level
    // barrier/selected_tick is carried into PreparationManager validation.
    const params = isPlainObject(instruction.parameters) ? instruction.parameters : null;
    const digit = params && params.target_digit !== undefined ? params.target_digit : instruction.target_digit;
    if (digit !== undefined && digit !== null) out.parameters = { target_digit: digit };
  } else {
    if (instruction.barrier !== undefined && instruction.barrier !== null) out.barrier = instruction.barrier;
    if (instruction.selected_tick !== undefined && instruction.selected_tick !== null) out.selected_tick = instruction.selected_tick;
    if (instruction.parameters !== undefined && instruction.parameters !== null) out.parameters = instruction.parameters;
  }
  return out;
}

/** Only these dispositions may proceed to SAT submission. */
const SUBMITTABLE_DISPOSITIONS = new Set(['ready', 'completed', 'duplicate_identical', 'idempotent_replay', 'replay']);

/** Dispositions that mean the prediction has a terminal, non-submittable lifecycle. */
const TERMINAL_DISPOSITIONS = new Set([
  'not_ready', 'failed', 'cancelled', 'expired', 'not_ready_expired', 'stale',
  'ready_expired', 'ownership_lost', 'not_ready_expired_duplicate',
]);

/** Dispositions that mean another operation currently owns the preparation. */
const ACTIVE_DISPOSITIONS = new Set(['duplicate_in_progress', 'in_progress']);
const ACTIVE_STATUSES = new Set(['RECEIVED', 'VALIDATING', 'QUEUED', 'PREPARING']);

/** Material contract configuration for the fingerprint (Phase 4.8 material fields). */
const FINGERPRINT_FIELDS = Object.freeze([
  'strategy_id', 'symbol', 'contract_family', 'contract_type', 'direction',
  'barrier', 'selected_tick', 'duration', 'duration_unit', 'stake', 'currency', 'account_mode', 'target_digit',
]);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidIso(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

/**
 * Canonical configuration (Phase 4.8 material fields only). Volatile fields
 * (ids, timestamps, provenance) are excluded so the same instruction always
 * produces the same fingerprint.
 */
export function canonicalConfiguration(config) {
  const src = isPlainObject(config) ? config : {};
  const out = {};
  // SAT STEP 2 fingerprint parity: DIGIT_MATCH carries its only contract-defining
  // digit at parameters.target_digit. Top-level barrier is never material for
  // DIGITS; UP_DOWN/HIGH_LOW keep their existing material fields unchanged.
  const familyForFp = String(src.contract_family || 'UP_DOWN').trim().toUpperCase();
  const parameters = isPlainObject(src.parameters) ? src.parameters : null;
  const targetDigit = familyForFp === 'DIGITS'
    ? (parameters ? parameters.target_digit : undefined)
    : undefined;
  const topLevelTargetDigit = familyForFp === 'DIGITS' && src.target_digit !== undefined ? src.target_digit : undefined;
  const canonicalTargetDigit = targetDigit !== undefined ? targetDigit : topLevelTargetDigit;
  for (const field of [...FINGERPRINT_FIELDS].sort()) {
    if (field === 'barrier' && familyForFp === 'DIGITS') continue;
    let value = field === 'target_digit' ? canonicalTargetDigit : src[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'string') {
      value = value.trim();
      if (['symbol', 'contract_family', 'contract_type', 'direction', 'duration_unit', 'currency', 'account_mode'].includes(field)) {
        value = value.toUpperCase();
      }
    } else if (typeof value === 'number' && ![0].includes(value)) {
      // keep as-is (canonicalNumber in the shared fingerprint implementation)
    } else if (typeof value === 'number') {
      value = 0;
    }
    out[field] = value;
  }
  return out;
}

/**
 * Stable configuration fingerprint computed with the EXISTING Phase 4.8
 * fingerprint implementation (single source of truth for SAT preparation).
 */
export function configurationFingerprint(config) {
  return computeConfigurationFingerprint(canonicalConfiguration(config));
}

/**
 * Deterministic, idempotent key for one finalized prediction. Derived from the
 * record identity only (never from a wall-clock timestamp or random value), so
 * re-delivery of the same prediction always yields the same key.
 */
export function idempotencyKeyFor(prediction, options = {}) {
  const p = prediction || {};
  const instructionId = options.instructionId
    ? String(options.instructionId)
    : (p.instruction_id ? String(p.instruction_id).trim() : stableInstructionId(p));
  const strategy = String(p.strategy_id || '');
  const predictionId = String(p.prediction_id || '');
  return `mfx-idem-${sha256Hex(['MAMBAFX', strategy, predictionId, instructionId].join('|')).slice(0, 40)}`;
}

/** Validate the finalized prediction identity, provenance and required fields. */
export function validatePrediction(prediction, options = {}) {
  const errors = [];
  if (!isPlainObject(prediction)) {
    return { ok: false, code: 'invalid_prediction', errors: ['prediction must be an object'] };
  }
  if (prediction.finalized !== true && prediction.is_final !== true) {
    errors.push('prediction is not finalized');
  }
  for (const field of REQUIRED_STRING_FIELDS) {
    if (typeof prediction[field] !== 'string' || prediction[field].trim() === '') {
      errors.push(`${field} is required`);
    }
  }
  if (prediction.source !== 'MAMBAFX' && options.requireSource !== false) {
    errors.push('prediction source must be MAMBAFX');
  }
  // ---- Family-aware STEP 2 contract validation (MambaFX <-> SAT parity). ----
  const family = prediction.contract_family !== undefined && prediction.contract_family !== null
    ? String(prediction.contract_family).trim().toUpperCase() : '';
  const contractType = prediction.contract_type !== undefined && prediction.contract_type !== null
    ? String(prediction.contract_type).trim().toUpperCase() : '';
  const rawDirection = prediction.direction !== undefined && prediction.direction !== null
    ? String(prediction.direction).trim().toUpperCase() : '';
  const effectiveFamily = family || 'UP_DOWN';
  const famRules = SUPPORTED_STEP2_FAMILIES[effectiveFamily];
  if (!famRules) {
    errors.push(`unsupported contract_family: ${effectiveFamily}`);
  } else {
    if (contractType && !famRules.types.includes(contractType)) {
      errors.push(`contract_type ${contractType} is not valid for ${effectiveFamily}`);
    }
    if (famRules.requiresDirection) {
      if (!rawDirection) {
        errors.push(`${effectiveFamily} requires a direction`);
      } else if (!famRules.directions.includes(rawDirection)) {
        errors.push(`direction must be one of ${famRules.directions.join('/')} for ${effectiveFamily}`);
      }
    } else if (rawDirection && !famRules.directions.includes(rawDirection)) {
      errors.push(`direction must be absent/empty for ${effectiveFamily}`);
    }
    if (famRules.requiresDigit) {
      const params = prediction.parameters && typeof prediction.parameters === 'object' ? prediction.parameters : {};
      const targetDigit = prediction.barrier !== undefined && prediction.barrier !== null
        ? prediction.barrier : params.target_digit;
      if (typeof targetDigit !== 'number' || !Number.isInteger(targetDigit) || targetDigit < 0 || targetDigit > 9) {
        errors.push('DIGIT_MATCH requires a strict integer barrier/target_digit from 0 to 9');
      }
      if (prediction.selected_tick !== undefined && prediction.selected_tick !== null) {
        errors.push('selected_tick is not valid for DIGIT_MATCH');
      }
    }
    if (famRules.requiresTick) {
      const tick = prediction.selected_tick;
      if (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 1 || tick > 5) {
        errors.push('HIGH_LOW_TICKS requires a strict integer selected_tick from 1 to 5');
      }
    }
  }
  if (effectiveFamily === 'DIGITS' && prediction.duration !== undefined) {
    if (Number(prediction.duration) !== 1 || String(prediction.duration_unit || 't').toLowerCase() !== 't') {
      errors.push('DIGIT_MATCH requires exactly one tick (duration 1, unit t)');
    }
  }
  if (effectiveFamily === 'HIGH_LOW' && prediction.duration !== undefined) {
    if (Number(prediction.duration) !== 5 || String(prediction.duration_unit || 't').toLowerCase() !== 't') {
      errors.push('HIGH_LOW_TICKS requires exactly five ticks (duration 5, unit t)');
    }
  }
  if (prediction.stake !== undefined && !(Number.isFinite(Number(prediction.stake)) && Number(prediction.stake) > 0)) {
    errors.push('stake must be a positive number');
  }
  if (prediction.duration !== undefined && !(Number.isFinite(Number(prediction.duration)) && Number(prediction.duration) > 0)) {
    errors.push('duration must be a positive number');
  }
  if (prediction.expires_at !== undefined && !isValidIso(prediction.expires_at)) {
    errors.push('expires_at must be an ISO-8601 timestamp');
  }
  if (prediction.created_at !== undefined && !isValidIso(prediction.created_at)) {
    errors.push('created_at must be an ISO-8601 timestamp');
  }
  if (prediction.expires_at && Date.parse(prediction.expires_at) <= (options.nowMs ?? Date.now())) {
    errors.push('prediction has already expired');
  }
  if (errors.length > 0) return { ok: false, code: 'invalid_prediction', errors };
  return { ok: true, errors: [] };
}

/**
 * Normalize an adapted instruction for the existing PreparationManager
 * contract. Adapter-only fields (`original`, `adapted_at`, `source_id`,
 * `schema_version`) are removed; instruction identity and provenance
 * (prediction_id, strategy_id, instruction_id, configuration_fingerprint) are
 * preserved. Unknown fields are rejected rather than silently accepted.
 */
export function normalizeAdaptedInstruction(adapted, options = {}) {
  if (!isPlainObject(adapted)) {
    return { ok: false, code: 'invalid_adapter_output', errors: ['adapted instruction must be an object'] };
  }
  const removed = [];
  const normalized = {};
  const adaptedFamily = String(adapted.contract_family || '').trim().toUpperCase();
  const adaptedType = String(adapted.contract_type || '').trim().toUpperCase();
  const isAdaptedDigitMatch = adaptedFamily === 'DIGITS' && adaptedType === 'DIGIT_MATCH';
  for (const [key, value] of Object.entries(adapted)) {
    if (isAdaptedDigitMatch && key === 'barrier') {
      // Legacy adapted instruction barrier is canonicalized below; do not copy
      // a contradictory/redundant top-level barrier through.
      removed.push(key);
      continue;
    }
    if (UNSUPPORTED_ADAPTER_FIELDS.includes(key)) {
      removed.push(key);
      continue;
    }
    if (!ALLOWED_PREPARATION_FIELDS.includes(key)) {
      return { ok: false, code: 'unsupported_field', errors: [`unsupported adapter field: ${key}`] };
    }
    if (value !== undefined) normalized[key] = value;
  }
  if (!normalized.instruction_id) {
    return { ok: false, code: 'missing_instruction_id', errors: ['instruction_id is required'] };
  }
  if (!normalized.prediction_id || !normalized.strategy_id) {
    return { ok: false, code: 'missing_provenance', errors: ['prediction_id and strategy_id are required'] };
  }
  if (isAdaptedDigitMatch) {
    // Canonical DIGIT_MATCH target digit lives ONLY at parameters.target_digit.
    const params = isPlainObject(normalized.parameters) ? { ...normalized.parameters } : {};
    if (params.target_digit === undefined && adapted.barrier !== undefined && adapted.barrier !== null) {
      params.target_digit = adapted.barrier;
    }
    normalized.parameters = params;
    delete normalized.barrier;
    delete normalized.selected_tick;
  }
  if (!options.skipFingerprint) {
    normalized.configuration_fingerprint = configurationFingerprint(normalized);
  }
  return { ok: true, instruction: normalized, removed };
}

/**
 * Resolve the adapter/PreparationManager schema mismatch safely. The adapter is
 * the existing `adaptStrategyPrediction` (returns `{ ok, instruction }` or
 * `{ ok:false, code, reason }`); this wrapper unwraps the envelope and then
 * normalizes its output without a second implementation.
 *
 * Provenance: the adapter's validated instruction schema does not carry
 * `prediction_id`; the finalized prediction's ids are copied onto the
 * instruction so identity/provenance survives into preparation and SAT.
 */
export function adaptAndNormalize(prediction, adaptStrategyPrediction, options = {}) {
  if (typeof adaptStrategyPrediction !== 'function') {
    return { ok: false, code: 'adapter_unavailable', errors: ['adaptStrategyPrediction is not a function'] };
  }
  let adapted;
  try {
    adapted = adaptStrategyPrediction(prediction, options);
  } catch (err) {
    return { ok: false, code: 'adapter_rejected', errors: [err && err.message ? err.message : String(err)] };
  }
  if (!isPlainObject(adapted)) {
    return { ok: false, code: 'invalid_adapter_output', errors: ['adapter returned no envelope'] };
  }
  if (adapted.ok === false) {
    return {
      ok: false,
      code: adapted.code || 'adapter_rejected',
      errors: adapted.errors || [adapted.reason || 'adapter rejected prediction'],
    };
  }
  // Envelope: { ok: true, instruction: {...} }. Reject anything else (never
  // treat an un-unwrapped envelope as a normalized instruction).
  const inner = adapted.instruction;
  if (!isPlainObject(inner)) {
    return { ok: false, code: 'invalid_adapter_output', errors: ['adapter envelope has no instruction object'] };
  }
  const merged = { ...inner };
  // Provenance + deterministic identity from the finalized prediction.
  if (!merged.prediction_id) merged.prediction_id = prediction.prediction_id;
  if (merged.strategy_id === undefined) merged.strategy_id = prediction.strategy_id;
  if (options.instructionId) merged.instruction_id = options.instructionId;
  if (options.idempotencyKey) merged.idempotency_key = options.idempotencyKey;
  return normalizeAdaptedInstruction(merged, options);
}

/**
 * Unwrap a PreparationManager result. The manager returns
 *   { ok:true, disposition, preparation:{ preparation_id, status, ... }, scheduler }
 *   { ok:false, stage, reason, detail }
 * Legacy/flat shapes `{ preparation_id, status }` are still accepted.
 */
export function unwrapPreparationResult(result) {
  if (!isPlainObject(result)) {
    return { ok: false, preparation_id: null, status: null, disposition: null, reason: 'empty_preparation_result' };
  }
  const record = isPlainObject(result.preparation) ? result.preparation : result;
  const authFlag = result.execution_authorized === true || record.execution_authorized === true;
  if (result.ok === false) {
    return {
      ok: false,
      preparation_id: null,
      status: null,
      disposition: null,
      execution_authorized: authFlag,
      reason: result.reason || result.code || 'preparation_failed',
      detail: result.detail ?? null,
    };
  }
  const preparationId = record.preparation_id || record.preparationId || null;
  const status = record.status || null;
  const rawDisposition = typeof result.disposition === 'string' && result.disposition
    ? result.disposition
    : (typeof record.disposition === 'string' ? record.disposition : null);
  // PreparationManager historically emitted `completed` for a READY
  // preparation; the normalized disposition name is `ready`.
  let disposition = rawDisposition ? rawDisposition.toLowerCase() : null;
  if (disposition === 'completed') disposition = 'ready';
  return {
    ok: Boolean(preparationId),
    preparation_id: preparationId ? String(preparationId) : null,
    status: status ? String(status).toUpperCase() : null,
    disposition,
    execution_authorized: authFlag,
    reason: preparationId ? null : 'missing_preparation_id',
  };
}

/**
 * Coordination between the existing PreparationManager and the SAT
 * instruction client. Dependencies are injected so this stays test-only
 * friendly and never creates a second preparation implementation.
 */
export class PreparationOrchestrator {
  constructor(deps = {}) {
    this.manager = deps.manager || null;
    this.instructionClient = deps.instructionClient || null;
    this.adaptStrategyPrediction = deps.adaptStrategyPrediction || null;
    this.now = deps.now || (() => Date.now());
    this.onEvent = typeof deps.onEvent === 'function' ? deps.onEvent : () => { };
    this.inFlight = new Map();
    this.records = new Map();
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  _event(type, detail) {
    try { this.onEvent({ type, ...detail }); } catch { /* monitoring must not break flow */ }
  }

  _status(record) {
    return {
      schema_version: ORCHESTRATOR_SCHEMA_VERSION,
      prediction_id: record.prediction_id,
      strategy_id: record.strategy_id,
      instruction_id: record.instruction_id,
      idempotency_key: record.idempotency_key,
      preparation_id: record.preparation_id,
      sat_instruction_id: record.sat_instruction_id || null,
      configuration_fingerprint: record.configuration_fingerprint,
      preparation_status: record.preparation_status || null,
      preparation_disposition: record.preparation_disposition || null,
      sat_segment: record.sat_segment,
      sat_result: record.sat_result || null,
      error: record.error || null,
      created_at: record.created_at,
      updated_at: record.updated_at,
      events: record.events.slice(),
    };
  }

  /** Structured status for monitoring/recovery by prediction, instruction or preparation id. */
  getStatus(id) {
    const key = this.records.has(id) ? id : [...this.records.values()].find(
      (r) => r.instruction_id === id || r.preparation_id === id || (r.idempotency_key && r.idempotency_key === id),
    )?.prediction_id;
    return key ? this._status(this.records.get(key)) : null;
  }

  listStatuses() {
    return [...this.records.values()].map((r) => this._status(r));
  }

  _remember(record) {
    this.records.set(record.prediction_id, record);
    return this._status(record);
  }

  _terminal(record, sat_segment, status, disposition, extra = {}) {
    record.sat_segment = sat_segment;
    if (extra.code) record.error = record.error || extra.code;
    if (status !== undefined && status !== null) record.sat_result = status;
    record.preparation_status = record.preparation_status || disposition || null;
    record.preparation_disposition = record.preparation_disposition || disposition || null;
    record.updated_at = this._nowIso();
    record.events.push({ at: record.updated_at, segment: sat_segment, status, ...(extra.code ? { code: extra.code } : {}) });
    if (extra.error) record.error = extra.error;
    this.records.set(record.prediction_id, record);
    this._event('orchestrator', { prediction_id: record.prediction_id, instruction_id: record.instruction_id, sat_segment, status, ...(extra.code ? { code: extra.code } : {}) });
    return {
      ok: status === 'submitted' || status === 'ready' || status === 'not_ready' || status === 'duplicate_ready',
      ...(extra.code ? { code: extra.code } : {}),
      ...this._status(record),
      terminal: true,
    };
  }

  _alreadyKnown(predictionId, instructionId) {
    if (this.records.has(predictionId) || this.inFlight.has(predictionId)) return true;
    for (const record of this.records.values()) {
      if (record.instruction_id === instructionId) return true;
    }
    return false;
  }

  /**
   * Run one finalized prediction through preparation and SAT submission.
   * Resolves to a structured result; never throws for expected rejection,
   * expiry, failure or stale responses.
   */
  async prepareAndSubmit(prediction, adaptOptions = {}) {
    const validation = validatePrediction(prediction, { nowMs: this.now() });
    if (!validation.ok) {
      return {
        ok: false, code: validation.code, errors: validation.errors,
        sat_segment: 'rejected', terminal: true,
      };
    }

    // Deterministic identity: explicit instruction_id or the stable hash of
    // the finalized signal (SOURCE|symbol|direction|epoch). The same value is
    // used for the adapter, the PreparationManager and the SAT submission.
    const instructionId = prediction.instruction_id
      ? String(prediction.instruction_id).trim()
      : stableInstructionId(prediction);
    const idempotencyKey = idempotencyKeyFor(prediction, { instructionId });

    // Duplicate prevention: same prediction or same deterministic instruction.
    if (this._alreadyKnown(prediction.prediction_id, instructionId)) {
      this._event('duplicate', { prediction_id: prediction.prediction_id, instruction_id: instructionId });
      return { ok: false, code: 'duplicate_prediction', duplicate: true, instruction_id: instructionId, idempotency_key: idempotencyKey, terminal: true };
    }

    const record = {
      prediction_id: prediction.prediction_id,
      strategy_id: prediction.strategy_id,
      instruction_id: instructionId,
      idempotency_key: idempotencyKey,
      preparation_id: null,
      sat_instruction_id: null,
      configuration_fingerprint: null,
      preparation_status: null,
      preparation_disposition: null,
      sat_segment: 'validating',
      sat_result: null,
      error: null,
      created_at: this._nowIso(),
      updated_at: this._nowIso(),
      events: [],
    };
    this.inFlight.set(prediction.prediction_id, record);

    try {
      // 1. Adapter integration + schema normalization (unwrap envelope).
      // Inject the orchestrator clock (ms) into the adapter; the adapter derives
      // created_at from it when the prediction carries none.
      const clockMs = this.now();
      const adapted = adaptAndNormalize(prediction, this.adaptStrategyPrediction, {
        ...adaptOptions, now: clockMs, nowMs: clockMs, instructionId, idempotencyKey,
      });
      if (!adapted.ok) {
        this.inFlight.delete(prediction.prediction_id);
        record.sat_segment = 'rejected';
        record.error = adapted.errors.join('; ');
        this._event('adapt_rejected', { prediction_id: record.prediction_id, code: adapted.code });
        return { ok: false, code: adapted.code, errors: adapted.errors, sat_segment: 'rejected', terminal: true };
      }
      const instruction = adapted.instruction;
      // Identity invariant: instruction_id is the deterministic record id.
      if (String(instruction.instruction_id) !== instructionId) {
        this.inFlight.delete(prediction.prediction_id);
        return { ok: false, code: 'instruction_id_mismatch', errors: ['adapter instruction_id does not match the finalized prediction identity'], sat_segment: 'rejected', terminal: true };
      }
      // Provenance invariant: prediction/strategy ids preserved.
      if (String(instruction.prediction_id) !== String(prediction.prediction_id)
        || String(instruction.strategy_id) !== String(prediction.strategy_id)) {
        this.inFlight.delete(prediction.prediction_id);
        return { ok: false, code: 'provenance_mismatch', errors: ['adapter provenance does not match the finalized prediction'], sat_segment: 'rejected', terminal: true };
      }
      record.configuration_fingerprint = instruction.configuration_fingerprint;

      // Expired / stale preparation request must not be submitted.
      if (instruction.expires_at && Date.parse(instruction.expires_at) <= this.now() + 1) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'expired', 'expired', { code: 'expired_prediction' });
      }

      // 2. Preparation through the existing PreparationManager contract.
      if (!this.manager || typeof this.manager.requestPreparation !== 'function') {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'blocked', 'preparation_unavailable', { code: 'preparation_unavailable' });
      }

      let prepRaw;
      try {
        prepRaw = await this.manager.requestPreparation(toPreparationInstruction(instruction));
      } catch (err) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'failed', 'failed', { code: 'preparation_failed', error: err && err.message ? err.message : String(err) });
      }
      const prep = unwrapPreparationResult(prepRaw);

      record.preparation_id = prep.preparation_id;
      record.preparation_status = prep.status;
      record.preparation_disposition = prep.disposition;
      this.records.set(record.prediction_id, record); // retain preparation id immediately

      if (!prep.ok) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'failed', prep.disposition || prep.reason || 'failed', { code: prep.reason || 'preparation_failed' });
      }

      // Fail closed: READY is "configuration verified, not execution authorized".
      if (prep.execution_authorized === true) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'blocked', 'execution_authorization_not_allowed', { code: 'preparation_cannot_authorize_execution' });
      }

      const disposition = (prep.disposition || '').toLowerCase();
      const status = (prep.status || '').toUpperCase();
      const dispositionKnown = SUBMITTABLE_DISPOSITIONS.has(disposition)
        || TERMINAL_DISPOSITIONS.has(disposition)
        || ACTIVE_DISPOSITIONS.has(disposition)
        || status !== '';
      if (disposition && !dispositionKnown) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'not_submitted', disposition, { code: 'preparation_not_ready' });
      }

      // ACTIVE: another operation owns this instruction. Do not submit a
      // second SAT instruction while preparation is still in progress.
      if (ACTIVE_DISPOSITIONS.has(disposition) || (!disposition && ACTIVE_STATUSES.has(status))) {
        this.inFlight.delete(prediction.prediction_id);
        this._event('preparation_in_progress', { prediction_id: record.prediction_id, preparation_id: record.preparation_id, disposition: disposition || status });
        return {
          ok: false, code: 'preparation_in_progress', in_progress: true, duplicate: true,
          ...this._status(record), terminal: false, sat_segment: 'waiting',
        };
      }

      // A non-READY status can never be submitted, whatever the disposition says.
      if (status && status !== 'READY') {
        this.inFlight.delete(prediction.prediction_id);
        const statusWord = status.toLowerCase();
        this._event('preparation_not_ready', { prediction_id: record.prediction_id, preparation_id: record.preparation_id, disposition, status });
        const out = this._terminal(record, 'rejected', statusWord, disposition || statusWord, { code: `preparation_${statusWord}` });
        return { ...out, ok: false, terminal: true, sat_segment: 'rejected' };
      }

      // Terminal (non-ready) dispositions reject without SAT submission.
      if (TERMINAL_DISPOSITIONS.has(disposition)) {
        this.inFlight.delete(prediction.prediction_id);
        const statusWord = ['expired', 'not_ready_expired', 'ready_expired'].includes(disposition)
          ? 'expired'
          : disposition;
        this._event('preparation_terminal', { prediction_id: record.prediction_id, preparation_id: record.preparation_id, disposition });
        const out = this._terminal(record, 'rejected', statusWord, disposition, { code: `preparation_${statusWord}` });
        return { ...out, ok: false, terminal: true, sat_segment: 'rejected' };
      }

      // Only an explicitly ready/duplicate-ready preparation proceeds.
      if (!SUBMITTABLE_DISPOSITIONS.has(disposition)) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'not_submitted', disposition || 'unrecognized_disposition', { code: 'preparation_not_ready' });
      }

      // 3. SAT instruction submission â€” same identity + retained preparation id.
      if (!this.instructionClient || typeof this.instructionClient.submitPayload !== 'function') {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'not_submitted', 'blocked', 'sat_client_unavailable', { code: 'sat_client_unavailable' });
      }
      const outbound = {
        ...instruction,
        instruction_id: instructionId,
        prediction_id: prediction.prediction_id,
        idempotency_key: idempotencyKey,
        preparation_id: record.preparation_id,
      };
      let submitted;
      try {
        submitted = await this.instructionClient.submitPayload(prediction, outbound);
      } catch (err) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'not_submitted', 'failed', 'failed', { code: 'sat_submission_failed', error: err && err.message ? err.message : String(err) });
      }
      record.updated_at = this._nowIso();
      const satResult = submitted && submitted.result ? String(submitted.result).toUpperCase() : null;
      record.sat_instruction_id = submitted && submitted.instruction_id ? submitted.instruction_id : instructionId;
      const body = isPlainObject(submitted) && isPlainObject(submitted.body) ? submitted.body : {};
      const satStatus = body.status || body.state || null;
      const satPrepId = body.preparation_id || (isPlainObject(body.preparation) ? body.preparation.preparation_id : null) || null;
      if (satPrepId && record.preparation_id && String(satPrepId) !== record.preparation_id) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', 'inconsistent', 'preparation_id_mismatch', { code: 'sat_preparation_id_mismatch' });
      }
      if (satStatus && ['REJECTED', 'EXPIRED', 'FAILED'].includes(String(satStatus).toUpperCase())) {
        this.inFlight.delete(prediction.prediction_id);
        return this._terminal(record, 'rejected', String(satStatus).toLowerCase(), String(satStatus).toLowerCase(), { code: 'sat_rejected' });
      }
      if (satResult === 'ACCEPTED' || satResult === 'DUPLICATE') {
        this.inFlight.delete(prediction.prediction_id);
        record.sat_result = satResult;
        record.sat_segment = 'sat_submitted';
        record.events.push({ at: record.updated_at, segment: 'sat_submitted', status: satResult });
        this._event('sat_submitted', { prediction_id: record.prediction_id, instruction_id: instructionId, result: satResult });
        return { ok: true, ...this._status(record), terminal: false };
      }
      this.inFlight.delete(prediction.prediction_id);
      return this._terminal(record, 'not_submitted', satResult ? satResult.toLowerCase() : 'failed', 'not_submitted', { code: 'sat_not_accepted' });
    } finally {
      // Ensure in-flight bookkeeping never leaks on unexpected throws.
      if (this.inFlight.get(prediction.prediction_id) === record) this.inFlight.delete(prediction.prediction_id);
      if (!this.records.has(record.prediction_id) && record.events.length === 0) this.records.set(record.prediction_id, record);
    }
  }
}

export function createPreparationOrchestrator(deps) {
  return new PreparationOrchestrator(deps);
}

