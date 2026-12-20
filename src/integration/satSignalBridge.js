// Phase 12.1 — MambaFX finalized-signal -> Super AI Trader instruction bridge.
//
// Wires finalized MambaFX signals (the 5-tick-run detection in index.html,
// which calls onSignalFired -> engHandleSignal for ONE event) to the existing
// instruction-only client flow: validate -> stable instruction id -> POST
// /v1/sources/MAMBAFX/instructions (Bearer MAMBAFX_API_TOKEN) -> persistent
// dedup -> lifecycle feedback correlation.
//
// Browser-side companion to src/integration/satInstructionClient.mjs (same
// schema, same deterministic id, same HTTP error classes). It NEVER opens a
// Deriv WebSocket, never sends a proposal/buy, and has NO direct-Deriv
// fallback. Submission is OFF by default (config.enabled must be true).
//
// Config (window.__MFX_SAT_CONFIG or passed to initSatSignalBridge):
//   { baseUrl, token, enabled, timeoutMs, dedupKey, feedbackUrl, onEvent }
// Never hardcode/log the token.

export const SOURCE_ID = 'MAMBAFX';
export const ENDPOINT_PATH = '/v1/sources/MAMBAFX/instructions';
export const DELEGATED_MESSAGE = 'EXECUTION DELEGATED TO SUPER AI TRADER';

const SYMBOL_RE = /^(R_(10|25|50|75|100)|1HZ(10|25|50|75|100)V)$/;
const DURATION_UNITS = new Set(['t', 's', 'm', 'h', 'd']);
export const LIFE_STATES = ['VALIDATED', 'NOT_EXECUTED', 'REJECTED', 'EXECUTING',
  'EXECUTED', 'UNCERTAIN', 'CONTRACT_IDENTIFIED', 'CONTRACT_SETTLED'];
const STATE_RANK = { VALIDATED: 1, NOT_EXECUTED: 1, REJECTED: 2, EXECUTING: 3,
  EXECUTED: 4, UNCERTAIN: 4, CONTRACT_IDENTIFIED: 5, CONTRACT_SETTLED: 6 };

async function sha256Hex(text) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('crypto.subtle unavailable');
  const buf = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Deterministic stable id per finalized signal (same formula as the Node
 *  client: SOURCE|symbol|direction|epoch hashed). */
export async function stableInstructionId(signal) {
  const key = [SOURCE_ID, String(signal.symbol || '').toUpperCase(),
    String(signal.direction), String(signal.epoch ?? '')].join('|');
  return 'mfx-' + (await sha256Hex(key)).slice(0, 32);
}

function sideOf(dir) {
  if (dir === 1 || dir === '1' || dir === 'rise' || dir === 'RISE' || dir === 'CALL') return 1;
  if (dir === -1 || dir === '-1' || dir === 'fall' || dir === 'FALL' || dir === 'PUT') return -1;
  return 0;
}

/**
 * Build a prediction for the STEP 2 orchestrator from a finalized 5-tick-run
 * signal. The orchestrator/adapter own the instruction payload; this function
 * only maps the MambaFX-native signal fields onto the finalized prediction.
 */
export async function buildOrchestratorPrediction(sig, now = new Date()) {
  const symbol = String(sig.symbol || '').toUpperCase();
  if (!SYMBOL_RE.test(symbol)) return { ok: false, code: 'invalid_symbol' };
  const side = sideOf(sig.direction);
  if (!side) return { ok: false, code: 'invalid_direction' };
  if (sig.epoch === undefined || sig.epoch === null || Number.isNaN(Number(sig.epoch)))
    return { ok: false, code: 'missing_epoch' };
  const stake = Number(sig.stake ?? 1);
  if (!(Number.isFinite(stake) && stake > 0)) return { ok: false, code: 'invalid_stake' };
  const currency = String(sig.currency || 'USD').toUpperCase();
  if (!/^[A-Z]{3,5}$/.test(currency)) return { ok: false, code: 'invalid_currency' };
  const duration = Number(sig.duration ?? 5);
  if (!Number.isInteger(duration) || duration < 1 || duration > 365) return { ok: false, code: 'invalid_duration' };
  const durationUnit = String(sig.durationUnit || sig.duration_unit || 't');
  if (!DURATION_UNITS.has(durationUnit)) return { ok: false, code: 'invalid_duration_unit' };
  const instructionId = await stableInstructionId({ symbol, direction: side, epoch: sig.epoch });
  return {
    ok: true,
    prediction: {
      source: 'MAMBAFX',
      finalized: true,
      instruction_id: sig.instruction_id ? String(sig.instruction_id) : instructionId,
      prediction_id: String(sig.prediction_id || sig.predictionId || `mfx-pred-${sig.epoch}`),
      strategy_id: String(sig.strategy_id || 'MAMBAFX_5TICK_RUN'),
      symbol,
      direction: side === 1 ? 'RISE' : 'FALL',
      contract_family: 'UP_DOWN',
      contract_type: 'RISE_FALL',
      epoch: sig.epoch,
      stake, currency, duration, duration_unit: durationUnit,
      account_mode: 'DEMO',
      created_at: sig.created_at || now.toISOString(),
      expires_at: sig.expires_at || new Date(now.getTime() + 60000).toISOString(),
    },
  };
}

/** Legacy payload builder (Phase 12.1). The legacy path is disabled by default. */
export async function buildSignalPayload(sig, now = new Date()) {
  const symbol = String(sig.symbol || '').toUpperCase();
  if (!SYMBOL_RE.test(symbol)) return { ok: false, code: 'invalid_symbol' };
  const side = sideOf(sig.direction);
  if (!side) return { ok: false, code: 'invalid_direction' };
  if (sig.epoch === undefined || sig.epoch === null || Number.isNaN(Number(sig.epoch)))
    return { ok: false, code: 'missing_epoch' };
  const stake = String(sig.stake ?? '1.00');
  if (!/^\d+(\.\d{1,2})?$/.test(stake) || Number(stake) <= 0) return { ok: false, code: 'invalid_stake' };
  const currency = String(sig.currency || 'USD').toUpperCase();
  if (!/^[A-Z]{3,5}$/.test(currency)) return { ok: false, code: 'invalid_currency' };
  const duration = Number(sig.duration ?? 5);
  if (!Number.isInteger(duration) || duration < 1 || duration > 365) return { ok: false, code: 'invalid_duration' };
  const durationUnit = String(sig.durationUnit || sig.duration_unit || 't');
  if (!DURATION_UNITS.has(durationUnit)) return { ok: false, code: 'invalid_duration_unit' };
  const instructionId = await stableInstructionId({ symbol, direction: side, epoch: sig.epoch });
  const created = now.toISOString();
  const expires = new Date(now.getTime() + 60000).toISOString();
  return {
    ok: true,
    payload: {
      // MambaFX-native field names (the Super AI Trader MAMBAFX adapter maps
      // signal_id -> instruction_id, run_id -> prediction_id).
      signal_id: instructionId,
      run_id: String(sig.predictionId || `mfx-sig-${sig.epoch}`),
      // MambaFX's own vocabulary (CALL/PUT); Super AI Trader's MAMBAFX
      // adapter maps it onto the canonical UP_DOWN / RISE_FALL contract.
      contract_family: 'UP_DOWN',
      contract_type: side === 1 ? 'CALL' : 'PUT',
      direction: side === 1 ? 'RISE' : 'FALL',
      symbol, stake, currency, duration, duration_unit: durationUnit,
      account_mode: 'DEMO', created_at: created, expires_at: expires,
    },
  };
}

/** Browser persistent dedup (localStorage-backed; survives reload/restart). */
export class BrowserDedupStore {
  constructor(key = 'mfx_sat_dedup_v1') { this.key = key; }
  _read() { try { return JSON.parse(localStorage.getItem(this.key) || '{}') || {}; } catch (_) { return {}; } }
  has(id) { return Object.prototype.hasOwnProperty.call(this._read(), id); }
  mark(id, status) {
    const d = this._read(); d[id] = { status, ts: new Date().toISOString() };
    try { localStorage.setItem(this.key, JSON.stringify(d)); } catch (_) {}
  }
  size() { return Object.keys(this._read()).length; }
}

/** Feedback correlator (same rules as the Node client). */
export class BridgeFeedbackCorrelator {
  constructor() { this.byInstruction = new Map(); }
  apply(event) {
    if (!event || typeof event !== 'object') return { applied: false, reason: 'invalid' };
    const id = event.instruction_id;
    const state = String(event.event_type || event.state || event.status || '').toUpperCase();
    if (!id || !LIFE_STATES.includes(state)) return { applied: false, reason: 'unknown_state_or_id' };
    let rec = this.byInstruction.get(id);
    if (!rec) { rec = { signalId: event.signal_id || null, state: null, events: [] }; this.byInstruction.set(id, rec); }
    const prev = rec.state;
    if (prev !== null) {
      const pr = STATE_RANK[prev] || 0, nr = STATE_RANK[state] || 0;
      if (nr <= pr) { rec.events.push({ state, applied: false }); return { applied: false, state: prev, reason: 'duplicate_or_out_of_order' }; }
      if (prev === 'UNCERTAIN' && state !== 'CONTRACT_SETTLED') {
        rec.events.push({ state, applied: false });
        return { applied: false, state: prev, reason: 'uncertain_is_not_not_executed' };
      }
    }
    rec.state = state; if (event.signal_id) rec.signalId = event.signal_id;
    rec.events.push({ state, applied: true });
    return { applied: true, state, signalId: rec.signalId };
  }
  stateFor(id) { return this.byInstruction.get(id)?.state ?? null; }
}

const RESULT = { ACCEPTED: 'ACCEPTED', DUPLICATE: 'DUPLICATE', REJECTED: 'REJECTED',
  AUTH_FAILED: 'AUTH_FAILED', SERVER_ERROR: 'SERVER_ERROR', TIMEOUT: 'TIMEOUT',
  NETWORK_ERROR: 'NETWORK_ERROR', MALFORMED: 'MALFORMED', DISABLED: 'DISABLED',
  CONFIG_ERROR: 'CONFIG_ERROR' };
export { RESULT as BRIDGE_RESULT };

/** The bridge singleton installed on window. */
export class SatSignalBridge {
  constructor(config = {}, deps = {}) {
    // Phase 13.1: the browser NEVER holds the SAT token. It talks only to the
    // same-origin local MambaFX proxy (server.js -> src/integration/satProxy.js)
    // which adds the Bearer token server-side. `baseUrl` is the proxy origin
    // ('' = same origin); it is not the Super AI Trader origin.
    //
    // STEP 2: the production strategy path is the preparation orchestrator
    // (POST /api/sat/orchestrate -> validation -> adapter -> PreparationManager
    // -> preparation_id retained -> SAT). The legacy Phase 12.1 path
    // (POST /api/sat/instructions with signal_id/run_id) is DISABLED by
    // default; it requires the explicit `legacyEnabled: true` opt-in.
    this.config = Object.assign({ baseUrl: '', enabled: false, timeoutMs: 8000,
      dedupKey: 'mfx_sat_dedup_v1', onEvent: null, legacyEnabled: false }, config);
    delete this.config.token; // never accept a token in browser config
    this.fetchImpl = deps.fetchImpl || globalThis.fetch;
    this.dedup = deps.dedup || new BrowserDedupStore(this.config.dedupKey);
    this.correlator = deps.correlator || new BridgeFeedbackCorrelator();
    this._inflight = new Set();
    this._proxyCfg = deps.proxyConfig || null;
    this.stats = { submitted: 0, accepted: 0, duplicate: 0, rejected: 0, errors: 0 };
  }
  async _getProxyConfig() {
    if (this._proxyCfg) return this._proxyCfg;
    const base = (this.config.baseUrl || '').replace(/\/$/, '');
    const resp = await this.fetchImpl(base + '/api/sat/config', { method: 'GET', headers: { Accept: 'application/json' } });
    if (!resp || resp.status !== 200) throw new Error('proxy_config_unavailable');
    const body = await resp.json();
    const cfg = body && body.config ? body.config : null;
    if (!cfg || typeof cfg.csrfToken !== 'string') throw new Error('proxy_config_invalid');
    this._proxyCfg = cfg;
    return cfg;
  }

  _emit(ev) { try { if (typeof this.config.onEvent === 'function') this.config.onEvent(ev); } catch (_) {} }

  /**
   * STEP 2 production entry point: send the finalized prediction to the local
   * MambaFX orchestrator (POST /api/sat/orchestrate). The SERVER performs
   * validation, adapter normalization, PreparationManager preparation and the
   * SAT submission with the retained preparation_id; the browser holds no
   * token and builds no instruction payload.
   *
   * Returns a structured result; never throws; never performs a Deriv action.
   */
  async submitPrediction(prediction) {
    if (!this.config.enabled) return { result: RESULT.DISABLED };
    if (!prediction || typeof prediction !== 'object') {
      this.stats.rejected += 1;
      return { result: RESULT.REJECTED, code: 'invalid_prediction' };
    }
    // Validate identity before holding any dedup/in-flight slot: a rejected
    // prediction must never poison the dedup store for a later valid one.
    const identity = await buildOrchestratorPrediction({
      symbol: prediction.symbol, direction: prediction.direction,
      // A canonical prediction carries no epoch; the identity accepts a
      // prediction_id + instruction_id without one.
      epoch: prediction.epoch ?? prediction.epoch_ms ?? 0,
      stake: prediction.stake, currency: prediction.currency, duration: prediction.duration,
      durationUnit: prediction.duration_unit || prediction.durationUnit,
      prediction_id: prediction.prediction_id, strategy_id: prediction.strategy_id,
    });
    if (!identity.ok) {
      this.stats.rejected += 1;
      return { result: RESULT.REJECTED, code: identity.code };
    }
    const id = prediction.instruction_id
      ? String(prediction.instruction_id)
      : await stableInstructionId(prediction);
    if (this.dedup.has(id)) { this.stats.duplicate += 1; return { result: RESULT.DUPLICATE, duplicate: true, instruction_id: id }; }
    if (this._inflight.has(id)) return { result: RESULT.DUPLICATE, duplicate: true, instruction_id: id };
    this._inflight.add(id);
    this.dedup.mark(id, 'IN_FLIGHT');
    this.stats.submitted += 1;
    let proxyCfg;
    try { proxyCfg = await this._getProxyConfig(); }
    catch (_) { this._inflight.delete(id); this.stats.errors += 1; return { result: RESULT.CONFIG_ERROR, instruction_id: id }; }
    if (!proxyCfg.enabled) { this._inflight.delete(id); return { result: RESULT.DISABLED, instruction_id: id }; }
    const proxyBase = (this.config.baseUrl || '').replace(/\/$/, '');
    const endpoint = proxyCfg.orchestrateEndpoint || '/api/sat/orchestrate';
    const body = { ...prediction, instruction_id: id };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    let resp;
    try {
      resp = await this.fetchImpl(proxyBase + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [proxyCfg.csrfHeader || 'X-MFX-SAT-CSRF']: proxyCfg.csrfToken },
        body: JSON.stringify(body), signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      const result = isAbort ? RESULT.TIMEOUT : RESULT.NETWORK_ERROR;
      this.dedup.mark(id, result); this._inflight.delete(id); this.stats.errors += 1;
      return { result, instruction_id: id };
    }
    clearTimeout(timer);
    let json = null; try { json = await resp.json(); } catch (_) { json = null; }
    let result;
    if (resp.status === 202) result = RESULT.ACCEPTED;
    else if (resp.status === 409) result = RESULT.DUPLICATE;
    else if (resp.status === 400) result = RESULT.REJECTED;
    else if (resp.status === 401 || resp.status === 403) result = RESULT.AUTH_FAILED;
    else if (resp.status === 503) result = RESULT.CONFIG_ERROR;
    else if (resp.status >= 500) result = RESULT.SERVER_ERROR;
    else result = RESULT.REJECTED;
    this.dedup.mark(id, result); this._inflight.delete(id);
    if (result === RESULT.ACCEPTED) this.stats.accepted += 1;
    else if (result === RESULT.DUPLICATE) this.stats.duplicate += 1;
    else this.stats.errors += 1;
    const out = {
      result, instruction_id: id, http_status: resp.status, body: json,
      preparation_id: json && json.preparation_id ? json.preparation_id : null,
      idempotency_key: json && json.idempotency_key ? json.idempotency_key : null,
      sat_result: json && json.sat_result ? json.sat_result : null,
      code: json && json.code ? json.code : null,
    };
    this._emit({ type: 'orchestrate', ...out });
    return out;
  }

  /** Legacy Phase 12.1 path. DISABLED unless config.legacyEnabled === true. */
  async submitLegacySignal(sig) {
    if (!this.config.enabled) return { result: RESULT.DISABLED };
    if (this.config.legacyEnabled !== true) {
      return { result: RESULT.DISABLED, code: 'legacy_bridge_disabled', use: 'submitPrediction' };
    }
    const built = await buildSignalPayload(sig);
    if (!built.ok) { this.stats.rejected += 1; return { result: RESULT.REJECTED, code: built.code }; }
    const payload = built.payload;
    const id = payload.signal_id || payload.instruction_id;
    if (this.dedup.has(id)) { this.stats.duplicate += 1; return { result: RESULT.DUPLICATE, duplicate: true, instruction_id: id }; }
    if (this._inflight.has(id)) return { result: RESULT.DUPLICATE, duplicate: true, instruction_id: id };
    // Hold the id BEFORE the network call (so a timeout/re-render can't mint a new id).
    this._inflight.add(id);
    this.dedup.mark(id, 'IN_FLIGHT');
    this.stats.submitted += 1;
    let proxyCfg;
    try { proxyCfg = await this._getProxyConfig(); }
    catch (_) { this._inflight.delete(id); this.stats.errors += 1; return { result: RESULT.CONFIG_ERROR, instruction_id: id }; }
    if (!proxyCfg.enabled) { this._inflight.delete(id); return { result: RESULT.DISABLED, instruction_id: id }; }
    const proxyBase = (this.config.baseUrl || '').replace(/\/$/, '');
    const proxyEndpoint = proxyCfg.proxyEndpoint || '/api/sat/instructions';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    let resp;
    try {
      // Same-origin local proxy only. NO Authorization header / NO token here.
      resp = await this.fetchImpl(proxyBase + proxyEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [proxyCfg.csrfHeader || 'X-MFX-CSRF']: proxyCfg.csrfToken },
        body: JSON.stringify(payload), signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      const result = isAbort ? RESULT.TIMEOUT : RESULT.NETWORK_ERROR;
      this.dedup.mark(id, result); this._inflight.delete(id); this.stats.errors += 1;
      return { result, instruction_id: id };
    }
    clearTimeout(timer);
    let body = null; try { body = await resp.json(); } catch (_) { body = null; }
    let result;
    if (resp.status === 202) result = RESULT.ACCEPTED;
    else if (resp.status === 409) result = RESULT.DUPLICATE;
    else if (resp.status === 400) result = RESULT.REJECTED;
    else if (resp.status === 401 || resp.status === 403) result = RESULT.AUTH_FAILED;
    else if (resp.status === 503) result = RESULT.CONFIG_ERROR; // proxy disabled/not configured
    else if (resp.status >= 500) result = RESULT.SERVER_ERROR;
    else result = RESULT.MALFORMED;
    this.dedup.mark(id, result); this._inflight.delete(id);
    if (result === RESULT.ACCEPTED) this.stats.accepted += 1;
    else if (result === RESULT.DUPLICATE) this.stats.duplicate += 1;
    else this.stats.errors += 1;
    this._emit({ type: 'submission', instruction_id: id, result, http_status: resp.status, body });
    return { result, instruction_id: id, http_status: resp.status, body };
  }

  /**
   * Back-compat entry point used by the finalized-signal hook. In STEP 2 it
   * routes to the orchestrator (submitPrediction). The legacy payload path is
   * only used when explicitly opted in (`legacyEnabled: true`).
   */
  async submitFinalizedSignal(sig) {
    if (this.config.legacyEnabled === true) return this.submitLegacySignal(sig);
    if (!this.config.enabled) return { result: RESULT.DISABLED };
    if (!sig || typeof sig !== 'object') return { result: RESULT.REJECTED, code: 'invalid_prediction' };
    // Converts the finalized 5-tick-run signal (direction 1/-1, epoch) to the
    // STEP 2 finalized prediction. No payload is built here.
    const built = await buildOrchestratorPrediction(sig);
    if (!built.ok) {
      this.stats.rejected += 1;
      return { result: RESULT.REJECTED, code: built.code };
    }
    if (sig.instruction_id) built.prediction.instruction_id = sig.instruction_id;
    return this.submitPrediction(built.prediction);
  }

  applyFeedback(event) { return this.correlator.apply(event); }
  feedbackState(instructionId) { return this.correlator.stateFor(instructionId); }
}

let _singleton = null;
export function initSatSignalBridge(config, deps) {
  _singleton = new SatSignalBridge(config, deps);
  if (typeof window !== 'undefined') window.__mfxSatBridge = _singleton;
  return _singleton;
}
export function getSatSignalBridge() { return _singleton; }
