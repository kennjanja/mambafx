// Phase 12 — Super AI Trader instruction-only client.
//
// MambaFX generates finalized signals; Super AI Trader is the sole execution
// authority. This module turns a finalized MambaFX signal into a validated
// instruction payload for the existing endpoint
//   POST <SUPER_AI_TRADER_BASE_URL>/v1/sources/MAMBAFX/instructions
// with   Authorization: Bearer <MAMBAFX_API_TOKEN>
//
// It NEVER sends a Deriv proposal/buy and has no fallback that buys directly.
// No credentials are logged. Submission is explicitly opt-in (disabled by
// default) and duplicate submissions are prevented by a stable signal id and
// a persistent dedup store.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const SOURCE_ID = 'MAMBAFX';
export const INSTRUCTION_ONLY = 'EXECUTION DELEGATED TO SUPER AI TRADER';
export const ENDPOINT_PATH = '/v1/sources/MAMBAFX/instructions';

const DURATION_UNITS = new Set(['t', 's', 'm', 'h', 'd']);

// Lifecycle states that Super AI Trader can emit (lifecycle.py / feedback.py).
// Never treat VALIDATED as EXECUTED; never treat UNCERTAIN as NOT_EXECUTED.
export const LIFECYCLE_STATES = Object.freeze([
  'VALIDATED', 'NOT_EXECUTED', 'REJECTED', 'EXECUTING', 'EXECUTED',
  'UNCERTAIN', 'CONTRACT_IDENTIFIED', 'CONTRACT_SETTLED',
]);
const STATE_RANK = Object.freeze({
  VALIDATED: 1, NOT_EXECUTED: 1, REJECTED: 2, EXECUTING: 3,
  EXECUTED: 4, UNCERTAIN: 4, CONTRACT_IDENTIFIED: 5, CONTRACT_SETTLED: 6,
});

/** Build the stable instruction_id for a finalized MambaFX signal.
 *  Deterministic from (symbol, direction, epoch) so repeated rendering /
 *  polling of the SAME finalized signal yields the SAME id. */
export function stableInstructionId(signal) {
  const key = [
    SOURCE_ID,
    String(signal.symbol || '').toUpperCase(),
    String(signal.contractType || signal.direction || '').toUpperCase(),
    String(signal.epoch ?? ''),
  ].join('|');
  return 'mfx-' + createHash('sha256').update(key).digest('hex').slice(0, 32);
}

/** Validate + normalize a finalized MambaFX signal into the common schema.
 *  Returns { ok:true, payload } or { ok:false, code, reason }. */
export function buildInstructionPayload(signal, now = new Date()) {
  if (!signal || typeof signal !== 'object') {
    return { ok: false, code: 'invalid_signal', reason: 'signal must be an object' };
  }
  if (signal.finalized !== true) {
    return { ok: false, code: 'not_finalized', reason: 'only finalized signals are submitted' };
  }
  const symbol = String(signal.symbol || '').toUpperCase();
  if (!/^(R_(10|25|50|75|100)|1HZ(10|25|50|75|100)V)$/.test(symbol)) {
    return { ok: false, code: 'invalid_symbol', reason: 'unsupported symbol' };
  }
  // MambaFX direction: 1 = rise (CALL), -1 = fall (PUT).
  const dir = signal.direction;
  let side;
  if (dir === 1 || dir === '1' || dir === 'rise' || dir === 'RISE' || dir === 'CALL') side = 1;
  else if (dir === -1 || dir === '-1' || dir === 'fall' || dir === 'FALL' || dir === 'PUT') side = -1;
  else return { ok: false, code: 'invalid_direction', reason: 'direction must be rise/fall' };

  const stake = String(signal.stake ?? '1.00');
  if (!/^\d+(\.\d{1,2})?$/.test(stake) || Number(stake) <= 0) {
    return { ok: false, code: 'invalid_stake', reason: 'stake must be positive, max 2dp' };
  }
  const currency = String(signal.currency || 'USD').toUpperCase();
  if (!/^[A-Z]{3,5}$/.test(currency)) {
    return { ok: false, code: 'invalid_currency', reason: 'currency must be a code' };
  }
  const duration = Number(signal.duration ?? 5);
  if (!Number.isInteger(duration) || duration < 1 || duration > 365) {
    return { ok: false, code: 'invalid_duration', reason: 'duration 1..365' };
  }
  const durationUnit = String(signal.durationUnit || signal.duration_unit || 't');
  if (!DURATION_UNITS.has(durationUnit)) {
    return { ok: false, code: 'invalid_duration_unit', reason: 'bad duration unit' };
  }
  const instructionId = signal.instructionId || stableInstructionId({
    symbol, direction: side, epoch: signal.epoch, contractType: 'RISE_FALL',
  });
  const createdAt = (signal.createdAt ? new Date(signal.createdAt) : now).toISOString();
  const expiresAt = (signal.expiresAt ? new Date(signal.expiresAt)
    : new Date((signal.createdAt ? new Date(signal.createdAt) : now).getTime() + 60000)).toISOString();

  // Payload matches the existing Super AI Trader MambaFX adapter
  // (super_ai_trader/sources/mambafx.py).
  return {
    ok: true,
    payload: {
      instruction_id: instructionId,
      prediction_id: String(signal.predictionId || signal.runId || signal.signalId || instructionId),
      contract_family: 'UP_DOWN',
      contract_type: 'RISE_FALL',
      direction: side === 1 ? 'RISE' : 'FALL',
      symbol,
      stake,
      currency,
      duration,
      duration_unit: durationUnit,
      account_mode: 'DEMO',
      created_at: createdAt,
      expires_at: expiresAt,
    },
  };
}

/** Persistent dedup store: remembers every instruction_id ever submitted
 *  (accepted OR in-flight) so a restarted process never resubmits the same
 *  finalized signal as a new instruction. File-backed (atomic write). */
export class DedupStore {
  constructor(filePath) {
    this.filePath = filePath;
    this._ids = new Map(); // id -> { status, ts }
    this._loaded = false;
  }

  async load() {
    if (this._loaded) return;
    this._loaded = true;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      for (const [id, meta] of Object.entries(data || {})) this._ids.set(id, meta);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  has(id) { return this._ids.has(id); }

  async mark(id, status) {
    this._ids.set(id, { status, ts: new Date().toISOString() });
    await this._flush();
  }

  async _flush() {
    const obj = Object.fromEntries(this._ids);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(obj), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  size() { return this._ids.size; }
}

export const SUBMIT_RESULT = Object.freeze({
  ACCEPTED: 'ACCEPTED',
  DUPLICATE: 'DUPLICATE',
  REJECTED: 'REJECTED',
  AUTH_FAILED: 'AUTH_FAILED',
  SERVER_ERROR: 'SERVER_ERROR',
  TIMEOUT: 'TIMEOUT',
  NETWORK_ERROR: 'NETWORK_ERROR',
  MALFORMED: 'MALFORMED',
  CONFIG_ERROR: 'CONFIG_ERROR',
  DISABLED: 'DISABLED',
});

/** Instruction-only client. */
export class SatInstructionClient {
  constructor(config) {
    this.baseUrl = String(config.baseUrl || '').replace(/\/$/, '');
    this.token = config.token || '';
    this.timeoutMs = Number(config.timeoutMs ?? 8000);
    this.enabled = config.enabled === true;
    this.fetchImpl = config.fetchImpl || globalThis.fetch;
    this.dedup = config.dedupStore || new DedupStore(config.dedupFile || '.mambafx-sat-dedup.json');
    this.onEvent = config.onEvent || (() => {});
  }

  /** Submit a finalized signal. Never throws for expected HTTP/network errors;
   *  returns { result, ... }. NEVER performs a Deriv purchase. */
  async submit(signal) {
    if (!this.enabled) return { result: SUBMIT_RESULT.DISABLED };
    const built = buildInstructionPayload(signal);
    if (!built.ok) return { result: SUBMIT_RESULT.REJECTED, code: built.code, reason: built.reason };
    return this._submitPayload(built.payload);
  }

  /**
   * Submit a normalized STEP 2 instruction payload (built by the existing
   * preparationInstructionAdapter + preparationOrchestrator) to the existing
   * SAT ingestion endpoint. Same endpoint, same auth, same dedup/retry/result
   * classes as submit(); never throws; never performs a Deriv purchase.
   *
   * @param {object} signal   the finalized MambaFX prediction (identity source)
   * @param {object} payload  normalized instruction (identity + preparation_id + idempotency_key)
   * @returns {Promise<{result:string, instruction_id?:string, http_status?:number, body?:object}>}
   */
  async submitPayload(signal, payload) {
    if (!this.enabled) return { result: SUBMIT_RESULT.DISABLED };
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { result: SUBMIT_RESULT.REJECTED, code: 'invalid_payload', reason: 'payload must be an object' };
    }
    if (!signal || typeof signal !== 'object') {
      return { result: SUBMIT_RESULT.REJECTED, code: 'invalid_signal', reason: 'signal must be an object' };
    }
    const instructionId = payload.instruction_id ? String(payload.instruction_id) : '';
    if (!instructionId) {
      return { result: SUBMIT_RESULT.REJECTED, code: 'instruction_id_required', reason: 'payload.instruction_id is required' };
    }
    const signalInstructionId = signal.instruction_id ? String(signal.instruction_id) : stableInstructionId(signal);
    if (instructionId !== signalInstructionId) {
      return { result: SUBMIT_RESULT.REJECTED, code: 'instruction_id_mismatch', instruction_id: instructionId };
    }
    const predictionId = payload.prediction_id || signal.prediction_id;
    if (!predictionId) {
      return { result: SUBMIT_RESULT.REJECTED, code: 'prediction_id_required', instruction_id: instructionId };
    }
    // Family-aware direction identity (MambaFX <-> SAT STEP 2 parity):
    //   UP_DOWN   RISE/FALL
    //   HIGH_LOW  HIGH/LOW
    //   DIGITS    no direction (absent/empty)
    const family = String(payload.contract_family || signal.contract_family || '').trim().toUpperCase();
    if (family === 'DIGITS') {
      if (String(payload.direction || '').trim() !== '') {
        return { result: SUBMIT_RESULT.REJECTED, code: 'invalid_direction', instruction_id: instructionId };
      }
    } else if (family === 'HIGH_LOW') {
      const dir = String(payload.direction || '').trim().toUpperCase();
      if (!['HIGH', 'LOW'].includes(dir) || (signal.direction && String(signal.direction).trim().toUpperCase() !== dir)) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'direction_mismatch', instruction_id: instructionId };
      }
    } else {
      // UP_DOWN (default / legacy): same direction identity as the signal.
      const side = sideOfDirection(signal.direction);
      if (!side) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'invalid_direction', instruction_id: instructionId };
      }
      if (String(payload.direction || '').toUpperCase() !== (side === 1 ? 'RISE' : 'FALL')) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'direction_mismatch', instruction_id: instructionId };
      }
    }
    const body = {
      ...payload,
      instruction_id: instructionId,
      prediction_id: String(predictionId),
    };
    // SAT STEP 2 DIGIT_MATCH requires the canonical shape:
    // parameters.target_digit with NO top-level barrier/selected_tick.
    // Non-canonical payloads fail closed; the client never silently repairs.
    if (family === 'DIGITS' || String(payload.contract_type || '').toUpperCase() === 'DIGIT_MATCH') {
      const params = (payload.parameters && typeof payload.parameters === 'object' && !Array.isArray(payload.parameters))
        ? { ...payload.parameters } : null;
      if (!params || !Object.prototype.hasOwnProperty.call(params, 'target_digit')) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'target_digit_required', instruction_id: instructionId };
      }
      const td = params.target_digit;
      if (typeof td !== 'number' || !Number.isInteger(td) || td < 0 || td > 9) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'invalid_target_digit', instruction_id: instructionId };
      }
      if (payload.barrier !== undefined && payload.barrier !== null) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'unexpected_barrier', instruction_id: instructionId };
      }
      if (payload.selected_tick !== undefined && payload.selected_tick !== null) {
        return { result: SUBMIT_RESULT.REJECTED, code: 'unexpected_selected_tick', instruction_id: instructionId };
      }
      body.parameters = { target_digit: td };
    }
    return this._submitPayload(body);
  }

  async _submitPayload(payload) {
    const id = payload.instruction_id;

    await this.dedup.load();
    if (this.dedup.has(id)) return { result: SUBMIT_RESULT.DUPLICATE, duplicate: true, instruction_id: id };
    // Hold the id BEFORE the network call (in-flight lock): a timeout or
    // concurrent render of the same signal must NOT mint a new instruction id.
    await this.dedup.mark(id, 'IN_FLIGHT');

    if (!this.baseUrl || !this.token) {
      await this.dedup.mark(id, 'CONFIG_ERROR');
      return { result: SUBMIT_RESULT.CONFIG_ERROR, instruction_id: id };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let resp;
    try {
      resp = await this.fetchImpl(this.baseUrl + ENDPOINT_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + this.token,
          ...(payload.idempotency_key ? { 'Idempotency-Key': String(payload.idempotency_key) } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      const result = isAbort ? SUBMIT_RESULT.TIMEOUT : SUBMIT_RESULT.NETWORK_ERROR;
      await this.dedup.mark(id, result);
      return { result, instruction_id: id };
    }
    clearTimeout(timer);

    let body = null;
    try { body = await resp.json(); } catch { body = null; }
    let result;
    if (resp.status === 202) result = SUBMIT_RESULT.ACCEPTED;
    else if (resp.status === 409) result = SUBMIT_RESULT.DUPLICATE;
    else if (resp.status === 400) result = SUBMIT_RESULT.REJECTED;
    else if (resp.status === 401 || resp.status === 403) result = SUBMIT_RESULT.AUTH_FAILED;
    else if (resp.status >= 500) result = SUBMIT_RESULT.SERVER_ERROR;
    else result = SUBMIT_RESULT.MALFORMED;

    await this.dedup.mark(id, result);
    this.onEvent({ type: 'submission', instruction_id: id, result, http_status: resp.status });
    return { result, instruction_id: id, http_status: resp.status, body };
  }
}

/** Map a MambaFX direction (1/-1 or RISE/FALL/CALL/PUT) to 1/-1/0. */
function sideOfDirection(dir) {
  if (dir === 1 || dir === '1' || dir === 'rise' || dir === 'RISE' || dir === 'CALL') return 1;
  if (dir === -1 || dir === '-1' || dir === 'fall' || dir === 'FALL' || dir === 'PUT') return -1;
  return 0;
}

/** Feedback correlation: track lifecycle states per instruction_id and map back
 *  to the originating MambaFX signal ID. Handles duplicate and out-of-order
 *  events safely; never initiates a purchase. */
export class FeedbackCorrelator {
  constructor() {
    this.byInstruction = new Map();
  }

  apply(event) {
    if (!event || typeof event !== 'object') return { applied: false, reason: 'invalid' };
    const instructionId = event.instruction_id;
    const state = String(event.event_type || event.state || event.status || '').toUpperCase();
    if (!instructionId || !LIFECYCLE_STATES.includes(state)) {
      return { applied: false, reason: 'unknown_state_or_id' };
    }
    let rec = this.byInstruction.get(instructionId);
    if (!rec) {
      rec = { signalId: event.signal_id || (event.metadata && event.metadata.signal_id) || null, state: null, events: [] };
      this.byInstruction.set(instructionId, rec);
    }
    const prev = rec.state;
    if (prev !== null) {
      const prevRank = STATE_RANK[prev] || 0;
      const newRank = STATE_RANK[state] || 0;
      if (newRank <= prevRank) {
        rec.events.push({ state, applied: false, reason: 'duplicate_or_out_of_order' });
        return { applied: false, state: prev, reason: 'duplicate_or_out_of_order' };
      }
      // UNCERTAIN is its own bucket: never downgrade UNCERTAIN -> NOT_EXECUTED
      // (that would look like "no purchase happened").
      if (prev === 'UNCERTAIN' && state !== 'CONTRACT_SETTLED') {
        rec.events.push({ state, applied: false, reason: 'uncertain_is_not_not_executed' });
        return { applied: false, state: prev, reason: 'uncertain_is_not_not_executed' };
      }
    }
    rec.state = state;
    if (event.signal_id) rec.signalId = event.signal_id;
    rec.events.push({ state, applied: true });
    return { applied: true, state, signalId: rec.signalId };
  }

  stateFor(instructionId) { return this.byInstruction.get(instructionId)?.state ?? null; }
}
