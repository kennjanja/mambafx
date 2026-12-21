/**
 * Phase 4.8 - Category 1 preparation record model.
 *
 * A preparation record describes the STATE OF A PREPARATION REQUEST. It
 * contains NO execution states and NO grant/capability fields. It cannot
 * authorize execution; READY means only that a verifier confirmed the
 * requested preparation conditions.
 *
 * Allowed preparation states (explicit, closed set):
 *   RECEIVED   - record created, not yet validated
 *   VALIDATING - instruction validation/normalization in progress
 *   QUEUED     - validated, waiting in the serialized preparation queue
 *   PREPARING  - currently being prepared (one at a time)
 *   READY      - a verifier confirmed the preparation conditions (see note)
 *   NOT_READY  - a verifier could not confirm the conditions
 *   EXPIRED    - the preparation expired
 *   CANCELLED  - cancelled by the requester/manager
 *   STALE      - readiness invalidated (e.g. restart or configuration change)
 *   FAILED     - preparation failed with a recorded reason
 *
 * Phase 4.8.5.5: a PREPARING record may also become EXPIRED (when the
 * instruction expires during readiness verification).
 *
 * NOTE: `READY` is a PREPARATION verdict only.
 *   PREPARATION READY != EXECUTION AUTHORIZED
 *   PREPARATION READY != PURCHASE PERMISSION
 */

export const PREPARATION_STATES = Object.freeze({
  RECEIVED: 'RECEIVED',
  VALIDATING: 'VALIDATING',
  QUEUED: 'QUEUED',
  PREPARING: 'PREPARING',
  READY: 'READY',
  NOT_READY: 'NOT_READY',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
  STALE: 'STALE',
  FAILED: 'FAILED',
});

/**
 * Terminal states: no further transitions are allowed from these.
 * READY is NOT terminal (it may become STALE/EXPIRED/CANCELLED).
 */
export const TERMINAL_STATES = Object.freeze([
  'EXPIRED',
  'CANCELLED',
  'FAILED',
  'NOT_READY',
]);

/**
 * Allowed transitions. Deliberately excludes any execution/purchase state.
 */
export const ALLOWED_TRANSITIONS = Object.freeze({
  RECEIVED: ['VALIDATING', 'CANCELLED', 'FAILED'],
  VALIDATING: ['QUEUED', 'FAILED', 'CANCELLED'],
  QUEUED: ['PREPARING', 'EXPIRED', 'CANCELLED', 'FAILED'],
  // Phase 4.8.5.5 (F-3): PREPARING -> EXPIRED is explicit. An instruction that
  // expires while its readiness verification is running must be recorded as
  // EXPIRED (never FAILED, never READY), with its late verifier result discarded.
  PREPARING: ['READY', 'NOT_READY', 'FAILED', 'CANCELLED', 'EXPIRED'],
  READY: ['STALE', 'EXPIRED', 'CANCELLED', 'NOT_READY'],
  NOT_READY: [], // terminal (re-preparation creates a new generation)
  EXPIRED: [],
  CANCELLED: [],
  STALE: ['QUEUED', 'CANCELLED', 'EXPIRED'],
  FAILED: [],
});

export class PreparationRecordError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'PreparationRecordError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

/** Recognised record fields (documentation + validation aid). */
export const PREPARATION_RECORD_FIELDS = Object.freeze([
  'preparation_id',
  'instruction_id',
  'strategy_id',
  'generation',
  'normalized_instruction',
  'configuration_fingerprint',
  'created_at',
  'updated_at',
  'expires_at',
  'status',
  'readiness_evidence',
  'failure_reason',
  'browser_context_id', // optional future metadata only
  'browser_page_id', // optional future metadata only
  // Phase 4.8.5.5 (F-1/F-4): durable coordination/lease metadata. These are
  // coordination fields only; they confer no execution authority.
  'lease_owner_id',
  'lease_acquired_at',
  'lease_expires_at',
  'fencing_token',
]);

/**
 * Fields that MUST NEVER appear on a preparation record. Presence indicates a
 * boundary violation. Used by tests and defensive assertions.
 */
export const FORBIDDEN_RECORD_FIELDS = Object.freeze([
  'grant',
  'grants',
  'capability',
  'capabilities',
  'authorization',
  'authorized',
  'armed',
  'submission_lock',
  'execution_safety',
  'purchase',
]);

export function isValidTransition(from, to) {
  const allowed = ALLOWED_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

export function assertValidTransition(from, to) {
  if (!isValidTransition(from, to)) {
    throw new PreparationRecordError('invalid_transition', { from, to });
  }
}

/**
 * Validate the shape of a persisted/constructed preparation record.
 * Throws PreparationRecordError on malformed or forbidden content.
 */
export function assertRecordInvariants(record) {
  if (!record || typeof record !== 'object') {
    throw new PreparationRecordError('record_required');
  }
  for (const forbidden of FORBIDDEN_RECORD_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(record, forbidden)) {
      throw new PreparationRecordError('forbidden_field_present', { field: forbidden });
    }
  }
  if (typeof record.preparation_id !== 'string' || record.preparation_id === '') {
    throw new PreparationRecordError('preparation_id_required');
  }
  if (typeof record.strategy_id !== 'string' || record.strategy_id === '') {
    throw new PreparationRecordError('strategy_id_required');
  }
  if (!Number.isInteger(record.generation) || record.generation < 1) {
    throw new PreparationRecordError('generation_invalid');
  }
  if (!PREPARATION_STATES[record.status]) {
    throw new PreparationRecordError('status_invalid', { status: record.status });
  }
  // A preparation record may never be in an execution state.
  if (['EXECUTING', 'PURCHASED', 'EXECUTION_UNCERTAIN', 'EXECUTED'].includes(record.status)) {
    throw new PreparationRecordError('execution_state_not_allowed', { status: record.status });
  }
  return true;
}