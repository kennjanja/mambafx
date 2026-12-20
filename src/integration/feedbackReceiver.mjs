/**
 * STEP 2 - MambaFX feedback receiver (Super AI Trader lifecycle feedback).
 *
 * Super AI Trader posts signed lifecycle events (VALIDATED, EXECUTING,
 * EXECUTED, CONTRACT_SETTLED, ...) back to the originating MambaFX instance.
 * This receiver:
 *   - authenticates every event with HMAC-SHA256 over `<timestamp>.<raw body>`
 *     using the shared MAMBAFX_FEEDBACK_SECRET (Bearer token optional, never
 *     sufficient on its own when the secret is configured);
 *   - rejects stale / future timestamps outside the allowed skew window;
 *   - rejects replayed event ids and replayed signatures (durable JSON store);
 *   - strictly validates the event schema (closed field set, sizes, types);
 *   - correlates accepted events with the existing FeedbackCorrelator so an
 *     UNCERTAIN state is never downgraded and out-of-order events are ignored.
 *
 * It NEVER executes, NEVER authorizes and NEVER opens a Deriv connection.
 * The receiver is OFF unless MAMBAFX_FEEDBACK_RECEIVE_ENABLED=1 and a secret
 * of at least 32 characters is configured (fail-closed).
 */
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { FeedbackCorrelator, LIFECYCLE_STATES } from './satInstructionClient.mjs';

export const FEEDBACK_RECEIVE_PATH = '/api/sat/feedback';
export const FEEDBACK_RECEIVE_ACK_PATH = '/api/sat/feedback/ack';
export const FEEDBACK_SIGNATURE_HEADER = 'x-mfx-feedback-signature';
export const FEEDBACK_TIMESTAMP_HEADER = 'x-mfx-feedback-timestamp';
export const DEFAULT_MAX_SKEW_MS = 300_000;
export const DEFAULT_MAX_BODY_BYTES = 16 * 1024;
export const ACKNOWLEDGEMENT = Object.freeze({ acknowledged: true });

const ALLOWED_FIELDS = new Set([
  'event_id', 'event_type', 'instruction_id', 'source_id', 'contract_id',
  'outcome', 'profit_loss', 'metadata', 'timestamp', 'preparation_id',
  'prediction_id', 'schema_version',
]);
const OPTIONAL_FIELDS = new Set([
  'contract_id', 'outcome', 'profit_loss', 'metadata', 'preparation_id', 'prediction_id',
]);
const REQUIRED_FIELDS = ['event_id', 'event_type', 'instruction_id', 'source_id', 'timestamp'];
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const EVENTS = new Set(LIFECYCLE_STATES);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Timing-safe string comparison (length is not secret). */
export function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Sign `<timestamp>.<raw body>` with HMAC-SHA256.
 * @param {string} secret  shared secret
 * @param {string} timestamp  the X-MFX-Feedback-Timestamp header value
 * @param {string|Buffer} rawBody  the exact request body bytes
 * @returns {string} hex digest
 */
export function signFeedback(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', String(secret))
    .update(String(timestamp) + '.')
    .update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8'))
    .digest('hex');
}

/** Verify signature + timestamp + replay + schema. Returns a structured verdict. */
export function verifyFeedbackRequest({ secret, rawBody, timestamp, signature, nowMs = Date.now(), skewMs = DEFAULT_MAX_SKEW_MS, replayStore }) {
  if (typeof secret !== 'string' || secret.length < 32) {
    return { ok: false, status: 503, code: 'feedback_receiver_not_configured' };
  }
  if (typeof timestamp !== 'string' || !/^\d{10,16}$/.test(timestamp)) {
    return { ok: false, status: 401, code: 'invalid_timestamp' };
  }
  const tsMs = Number(timestamp) < 1e12 ? Number(timestamp) * 1000 : Number(timestamp);
  if (!Number.isFinite(tsMs)) return { ok: false, status: 401, code: 'invalid_timestamp' };
  const ageMs = nowMs - tsMs;
  if (ageMs > skewMs) return { ok: false, status: 401, code: 'timestamp_expired' };
  if (ageMs < -skewMs) return { ok: false, status: 401, code: 'timestamp_in_future' };
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) {
    return { ok: false, status: 401, code: 'invalid_signature' };
  }
  const expected = signFeedback(secret, timestamp, rawBody);
  if (!timingSafeEqualString(signature.toLowerCase(), expected)) {
    return { ok: false, status: 401, code: 'invalid_signature' };
  }
  let payload;
  try { payload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)); }
  catch { return { ok: false, status: 400, code: 'invalid_json' }; }
  const schema = validateFeedbackSchema(payload);
  if (!schema.ok) return { ok: false, status: 400, code: schema.code };
  if (replayStore && replayStore.hasSeen(schema.event.event_id, signature.toLowerCase())) {
    return { ok: false, status: 409, code: 'replay_detected', event_id: schema.event.event_id };
  }
  return { ok: true, event: schema.event, signature: signature.toLowerCase() };
}

/** Strict schema validation (closed field set, bounded sizes, known states). */
export function validateFeedbackSchema(payload) {
  if (!isPlainObject(payload)) return { ok: false, code: 'invalid_payload' };
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_FIELDS.has(key)) return { ok: false, code: `unexpected_field:${key}` };
  }
  for (const key of REQUIRED_FIELDS) {
    if (payload[key] === undefined || payload[key] === null || payload[key] === '') {
      return { ok: false, code: `missing_field:${key}` };
    }
  }
  if (typeof payload.event_id !== 'string' || !ID_RE.test(payload.event_id)) return { ok: false, code: 'invalid_event_id' };
  if (typeof payload.instruction_id !== 'string' || !ID_RE.test(payload.instruction_id)) return { ok: false, code: 'invalid_instruction_id' };
  if (payload.source_id !== 'MAMBAFX') return { ok: false, code: 'invalid_source_id' };
  const eventType = String(payload.event_type).toUpperCase();
  if (!EVENTS.has(eventType)) return { ok: false, code: 'invalid_event_type' };
  if (typeof payload.timestamp !== 'string' || !Number.isFinite(Date.parse(payload.timestamp))) {
    return { ok: false, code: 'invalid_timestamp_format' };
  }
  for (const key of ['contract_id', 'preparation_id', 'prediction_id']) {
    if (payload[key] !== undefined && payload[key] !== null
      && (typeof payload[key] !== 'string' || !ID_RE.test(payload[key]))) {
      return { ok: false, code: `invalid_${key}` };
    }
  }
  for (const key of OPTIONAL_FIELDS) {
    if (payload[key] !== undefined && payload[key] !== null && typeof payload[key] === 'object' && !isPlainObject(payload[key])) {
      return { ok: false, code: `invalid_${key}` };
    }
  }
  if (payload.profit_loss !== undefined && payload.profit_loss !== null && typeof payload.profit_loss !== 'number') {
    return { ok: false, code: 'invalid_profit_loss' };
  }
  if (payload.metadata !== undefined && payload.metadata !== null) {
    if (!isPlainObject(payload.metadata)) return { ok: false, code: 'invalid_metadata' };
    if (JSON.stringify(payload.metadata).length > 2048) return { ok: false, code: 'metadata_too_large' };
  }
  return {
    ok: true,
    event: {
      event_id: payload.event_id,
      event_type: eventType,
      instruction_id: payload.instruction_id,
      source_id: payload.source_id,
      contract_id: payload.contract_id ?? null,
      outcome: payload.outcome ?? null,
      profit_loss: payload.profit_loss ?? null,
      metadata: payload.metadata ?? {},
      timestamp: payload.timestamp,
      preparation_id: payload.preparation_id ?? null,
      prediction_id: payload.prediction_id ?? null,
    },
  };
}

/** Durable replay guard: remembers acknowledged event ids and signatures. */
export class ReplayStore {
  constructor(filePath) {
    this.filePath = filePath;
    this._seenEvents = new Set();
    this._seenSignatures = new Set();
    this._loaded = false;
    this._flushChain = Promise.resolve();
  }

  async load() {
    if (this._loaded) return;
    this._loaded = true;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      for (const id of data.events || []) this._seenEvents.add(id);
      for (const sig of data.signatures || []) this._seenSignatures.add(sig);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  hasSeen(eventId, signature) {
    return this._seenEvents.has(eventId) || (signature ? this._seenSignatures.has(signature) : false);
  }

  /** Remember an accepted event. Persisted atomically before the ACK is sent. */
  remember(eventId, signature) {
    this._seenEvents.add(eventId);
    if (signature) this._seenSignatures.add(signature);
    const next = this._flushChain.then(() => this._flush());
    this._flushChain = next.catch(() => { });
    return next;
  }

  async _flush() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    const body = JSON.stringify({
      events: [...this._seenEvents],
      signatures: [...this._seenSignatures],
    });
    await fs.writeFile(tmp, body, 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  size() { return this._seenEvents.size; }
}

/**
 * Application feedback receiver: verification + replay + correlation.
 * Dependencies are injectable for tests.
 */
export class FeedbackReceiver {
  constructor(options = {}) {
    this.secret = options.secret || '';
    this.enabled = options.enabled === true;
    this.now = options.now || (() => Date.now());
    this.skewMs = Number(options.skewMs ?? DEFAULT_MAX_SKEW_MS);
    this.replayStore = options.replayStore || null;
    this.correlator = options.correlator || new FeedbackCorrelator();
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => { };
    this.stats = { received: 0, accepted: 0, rejected: 0, duplicates: 0 };
  }

  get configured() { return this.enabled === true && typeof this.secret === 'string' && this.secret.length >= 32; }

  publicConfig() {
    return {
      enabled: this.configured,
      endpoint: FEEDBACK_RECEIVE_PATH,
      signatureHeader: FEEDBACK_SIGNATURE_HEADER,
      timestampHeader: FEEDBACK_TIMESTAMP_HEADER,
      algorithm: 'HMAC-SHA256',
      maxSkewSeconds: Math.floor(this.skewMs / 1000),
    };
  }

  /** Handle a verified raw request. Returns { status, body }. */
  async handleRequest({ rawBody, headers }) {
    this.stats.received += 1;
    if (!this.configured) {
      this.stats.rejected += 1;
      return { status: 503, body: { ok: false, error: 'feedback_receiver_disabled' } };
    }
    const h = headers || {};
    const timestamp = h[FEEDBACK_TIMESTAMP_HEADER];
    const signature = h[FEEDBACK_SIGNATURE_HEADER];
    const verdict = verifyFeedbackRequest({
      secret: this.secret,
      rawBody,
      timestamp,
      signature,
      nowMs: this.now(),
      skewMs: this.skewMs,
      replayStore: this.replayStore,
    });
    if (!verdict.ok) {
      this.stats.rejected += 1;
      return { status: verdict.status, body: { ok: false, error: verdict.code } };
    }
    const event = verdict.event;
    const correlation = this.correlator.apply(event);
    await this.replayStore?.remember(event.event_id, verdict.signature);
    if (correlation.applied) this.stats.accepted += 1;
    else this.stats.duplicates += 1;
    try { this.onEvent({ type: 'feedback', event, correlation }); } catch { /* monitoring */ }
    return {
      status: 200,
      body: {
        acknowledged: true,
        event_id: event.event_id,
        instruction_id: event.instruction_id,
        state: correlation.state ?? null,
        applied: Boolean(correlation.applied),
        reason: correlation.reason || null,
      },
    };
  }

  stateFor(instructionId) { return this.correlator.stateFor(instructionId); }
}

/** Build a receiver from env (fail closed when disabled or short secret). */
export function createFeedbackReceiverFromEnv(env = {}, options = {}) {
  const enabled = String(env.MAMBAFX_FEEDBACK_RECEIVE_ENABLED || '').trim() === '1';
  const secret = String(env.MAMBAFX_FEEDBACK_SECRET || '');
  return new FeedbackReceiver({
    enabled,
    secret: secret.length >= 32 ? secret : '',
    skewMs: Number(env.MAMBAFX_FEEDBACK_MAX_SKEW_SECONDS || 300) * 1000,
    replayStore: options.replayStore,
    now: options.now,
    onEvent: options.onEvent,
    correlator: options.correlator,
  });
}

export default { FeedbackReceiver, ReplayStore, verifyFeedbackRequest, validateFeedbackSchema, signFeedback, createFeedbackReceiverFromEnv };
