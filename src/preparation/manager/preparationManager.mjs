/**
 * Phase 4.8 - Category 1 preparation manager.
 *
 * Orchestrates the preparation lifecycle WITHOUT any purchase capability:
 *   validate instruction -> normalize contract -> fingerprint -> atomically
 *   create-or-join the durable ACTIVE record -> assign generation -> enqueue in
 *   serialized scheduler -> (mock) readiness verification -> fenced status.
 *
 * HARD BOUNDARIES (enforced by construction + static tests):
 *   - never imports/calls ExecutionSafety or authorizationPolicy;
 *   - never mints or retrieves grants/capabilities;
 *   - never calls any Playwright method;
 *   - never opens an EXECUTE endpoint or purchaser;
 *   - never authorizes a strategy.
 *
 * PREPARATION READY != EXECUTION AUTHORIZED
 * PREPARATION READY != PURCHASE PERMISSION
 *
 * Phase 4.8.5.3 hardening:
 *   - R-PREP-1: atomic generation allocation (repository).
 *   - R-PREP-2: status-aware idempotency (ACTIVE or fresh READY reused;
 *     terminal / expired READY never block a new generation).
 *   - R-PREP-3: ALLOWED_TRANSITIONS centrally enforced by the repository.
 *
 * Phase 4.8.5.5 hardening (durable coordination and race hardening):
 *   - F-1: the DURABLE database is the authority for "one active preparation
 *     per (instruction_id, configuration_fingerprint)". Every request runs one
 *     atomic create-or-join transaction (repository.submitOrJoinActive). Only
 *     the winner (created === true) schedules a preparation job; a loser joins
 *     the winning record and never schedules its own job. Ownership is proven
 *     by a durable lease (owner id + timestamps) and a monotonically increasing
 *     fencing token; every status write by an owner is CONDITIONED on that
 *     token. A previous owner can never publish READY after its lease expired
 *     or was taken over.
 *   - F-2: cancellation during active verification is durable and final. The
 *     record becomes CANCELLED (token becomes stale), the verifier's late
 *     result is DISCARDED, the verifier is cooperatively aborted when it
 *     understands AbortSignal, and the caller receives a controlled
 *     disposition 'cancelled'. No terminal state is ever rewritten to FAILED.
 *   - F-3: expiration during active verification is an explicit transition
 *     (PREPARING -> EXPIRED). The late verifier result is discarded, the
 *     failure handler respects the terminal state, and the caller receives a
 *     controlled disposition 'expired'.
 *   - F-4: recoverOrphanedPreparation(s) claim orphaned ACTIVE records with a
 *     new fencing token and re-queue them for FRESH verification (or expire
 *     them when already expired). A valid lease is never stolen.
 *   - F-5: all database work uses the repository's short-busy, deadline-bounded
 *     async retry; the event loop is never blocked on a long SQLite wait.
 *   - F-6: nested transactions are rejected with a typed error (repository).
 */

import { randomUUID } from 'node:crypto';
import {
  validateInstruction,
  InstructionValidationError,
} from '../models/instructionSchema.mjs';
import {
  PREPARATION_STATES,
  isValidTransition,
  PreparationRecordError,
} from '../models/preparationRecord.mjs';
import { PreparationScheduler } from '../scheduler/preparationScheduler.mjs';
import { createMockReadinessVerifier } from '../readiness/readinessVerifier.mjs';
import { hasMockEvidence, resolveProductionReadinessVerifier, READINESS_VERIFIER_OUTCOME } from '../readiness/productionReadinessGuard.mjs';
import {
  PreparationConcurrencyError,
  PreparationTransactionError,
  PreparationRepository,
  DEFAULT_LEASE_TTL_MS,
  makeOwnerId,
  isLeaseOrphanedAt,
} from '../persistence/preparationRepository.mjs';

export class PreparationError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'PreparationError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

/** Active (in-progress) preparation states. A duplicate in one of these joins the work. */
export const ACTIVE_PREPARATION_STATES = Object.freeze([
  PREPARATION_STATES.RECEIVED,
  PREPARATION_STATES.VALIDATING,
  PREPARATION_STATES.QUEUED,
  PREPARATION_STATES.PREPARING,
]);

/** Terminal preparation states. NEVER reused for idempotency; re-preparation creates a new generation. */
export const TERMINAL_PREPARATION_STATES = Object.freeze([
  PREPARATION_STATES.NOT_READY,
  PREPARATION_STATES.EXPIRED,
  PREPARATION_STATES.CANCELLED,
  PREPARATION_STATES.FAILED,
]);

function isPersistenceError(err) {
  return (
    err instanceof PreparationConcurrencyError ||
    err instanceof PreparationRecordError ||
    err instanceof PreparationTransactionError
  );
}

/**
 * PKG-C: strict identity-evidence preparation-binding evaluation.
 *
 * The provider must return { evidence, binding } where:
 *   evidence: the SAT-signed identity evidence record (already verified by the
 *             identity verifier upstream); binding: { target_account_id,
 *             target_account_type, target_currency, owner_id,
 *             session_generation }.
 *
 * A missing provider, missing evidence, or any mismatch fails closed.
 * Returns { ok:true } only when ALL supplied binding fields match the evidence
 * exactly under strict primitive typing. Whether a field is required is decided
 * by which fields the provider supplies; in production the provider MUST supply
 * target_account_id, target_account_type, target_currency, owner_id and
 * session_generation.
 */
function _evaluateIdentityBinding(provider, normalized, managerOwnerId) {
  if (typeof provider !== 'function') return { ok: false, reason: 'identity_binding_unavailable' };
  let ctx;
  try { ctx = provider(normalized); } catch { return { ok: false, reason: 'identity_binding_unavailable' }; }
  if (!ctx || typeof ctx !== 'object') return { ok: false, reason: 'identity_binding_unavailable' };
  const evidence = ctx.evidence;
  const binding = ctx.binding;
  if (!evidence || typeof evidence !== 'object') return { ok: false, reason: 'identity_binding_missing_evidence' };
  if (!binding || typeof binding !== 'object') return { ok: false, reason: 'identity_binding_missing_binding' };

  const requiredStrings = ['target_account_id', 'target_account_type', 'target_currency', 'owner_id'];
  for (const k of requiredStrings) {
    if (typeof binding[k] !== 'string' || !binding[k].trim()) {
      return { ok: false, reason: 'identity_binding_missing:' + k };
    }
  }
  if (!Number.isInteger(binding.session_generation)) {
    return { ok: false, reason: 'identity_binding_missing:session_generation' };
  }

  const norm = (v) => String(v).trim().toUpperCase();
  if (norm(binding.target_account_id) !== norm(evidence.login_id)) {
    return { ok: false, reason: 'preparation_target_account_mismatch' };
  }
  if (norm(binding.target_account_type) !== norm(evidence.account_mode)) {
    return { ok: false, reason: 'preparation_target_account_type_mismatch' };
  }
  if (norm(binding.target_currency) !== norm(evidence.currency)) {
    return { ok: false, reason: 'preparation_target_currency_mismatch' };
  }
  if (norm(binding.owner_id) !== norm(evidence.owner_id)) {
    return { ok: false, reason: 'preparation_owner_id_mismatch' };
  }
  if (Number(binding.session_generation) !== Number(evidence.session_generation)) {
    return { ok: false, reason: 'preparation_session_generation_mismatch' };
  }
  // Evidence must be for a DEMO account (REAL prohibited) and not revoked.
  if (norm(evidence.account_mode) !== 'DEMO' || evidence.is_virtual !== true) {
    return { ok: false, reason: 'preparation_account_mode_not_demo' };
  }
  if (evidence.revocation && evidence.revocation.revoked === true) {
    return { ok: false, reason: 'preparation_evidence_revoked' };
  }
  // normalized instruction account fields must agree with the evidence.
  if (normalized && typeof normalized.account_mode === 'string' && norm(normalized.account_mode) !== norm(evidence.account_mode)) {
    return { ok: false, reason: 'preparation_instruction_account_mode_mismatch' };
  }
  if (normalized && typeof normalized.currency === 'string' && norm(normalized.currency) !== norm(evidence.currency)) {
    return { ok: false, reason: 'preparation_instruction_currency_mismatch' };
  }
  return { ok: true };
}

export class PreparationManager {
  /**
   * @param {object} deps
   * @param {object} deps.repository  - PreparationRepository (persistence)
   * @param {object} [deps.readinessVerifier] - readiness verifier (defaults to mock)
   * @param {() => number} [deps.now]
   * @param {string} [deps.ownerId] - durable ownership identity for this manager
   * @param {number} [deps.leaseTtlMs] - durable lease TTL (default 30s)
   * @param {number} [deps.leaseRenewMs] - lease renewal interval while a verifier runs
   */
  constructor({ repository, readinessVerifier, now, ownerId, leaseTtlMs, leaseRenewMs, dbDeadlineMs, productionMode,
    identityBindingProvider } = {}) {
    if (!repository) throw new TypeError('PreparationManager: repository required');
    this._repository = repository;
    this._closed = false;
    this._now = typeof now === 'function' ? now : () => Date.now();
    this._db_deadline_ms = Number.isFinite(Number(dbDeadlineMs)) && Number(dbDeadlineMs) > 0 ? Number(dbDeadlineMs) : undefined;
    this._owner_id = typeof ownerId === 'string' && ownerId ? ownerId : makeOwnerId('prep-mgr');
    this._lease_ttl_ms = Number.isFinite(Number(leaseTtlMs)) && Number(leaseTtlMs) > 0
      ? Number(leaseTtlMs)
      : DEFAULT_LEASE_TTL_MS;
    this._lease_renew_ms = Number.isFinite(Number(leaseRenewMs)) && Number(leaseRenewMs) > 0
      ? Number(leaseRenewMs)
      : Math.max(10, Math.floor(this._lease_ttl_ms / 3));
    // Phase 4.9 (Workstream D): production MUST NOT silently select the mock
    // verifier. productionMode is an explicit opt-in used by the application
    // (server.js / lifecycle production classification); the default (false)
    // preserves the isolated unit-test contract where an omitted verifier uses
    // the built-in mock. Even so, mock EVIDENCE is rejected at result time
    // below, and in production a missing or mock verifier is UNAVAILABLE.
    this._production_mode = productionMode === true;
    // PKG-C: production preparation-binding enforcement. In production mode a
    // valid identity-evidence binding is REQUIRED before READY may be published.
    // The provider returns { evidence, binding } for the current account context;
    // absent provider in production => binding unavailable => fail closed.
    this._identity_binding_provider = typeof identityBindingProvider === 'function' ? identityBindingProvider : null;
    this._readiness_verifier_unavailable = false;
    if (this._production_mode) {
      // Phase 4.9.4: direct construction in production mode must NOT bypass the guard.
      // Production accepts only the guard's private capability or its private
      // fail-closed unavailable placeholder. A caller-shaped object is untrusted.
      const resolution = resolveProductionReadinessVerifier({ mode: 'production', readinessVerifier });
      this._verifier = resolution.verifier;
      this._readiness_verifier_unavailable = resolution.outcome !== READINESS_VERIFIER_OUTCOME.VERIFIER;
    } else {
      this._verifier = readinessVerifier || createMockReadinessVerifier((normalized) => ({
        symbol: normalized.symbol, contract_family: normalized.contract_family, contract_type: normalized.contract_type,
        direction: normalized.direction, barrier: normalized.barrier, selected_tick: normalized.selected_tick, parameters: normalized.parameters,
        duration: normalized.duration, duration_unit: normalized.duration_unit, stake: normalized.stake,
        currency: normalized.currency, account_mode: normalized.account_mode,
      }));
      this._readiness_verifier_unavailable = Boolean(this._verifier && this._verifier.unavailable === true);
    }
    this._scheduler = new PreparationScheduler({
      now: this._now,
      runJob: async (job) => this._executePreparationJob(job),
      // Phase 4.8.5.7 (F-A): the scheduler delegates a job that expires while
      // QUEUED to this authoritative handler, which persists QUEUED -> EXPIRED
      // with the job's fencing token (never a scheduler-side state invention).
      expireJob: async (job) => this._expireQueuedJob(job),
    });
    // Phase 4.8.5.3 (R-PREP-2): in-process registry of in-flight preparation
    // work (this manager only). It is an optimization for same-manager joins;
    // the DURABLE authority is the repository (submitOrJoinActive + the
    // uq_prep_active_instruction unique index). A losing manager that does not
    // own the record never schedules a job.
    this._inflight = new Map();
    // Phase 4.8.5.5 (F-2): cooperative cancellation registry:
    // preparation_id -> { aborted, listeners, signal }.
    this._cancelTokens = new Map();
  }

  get ownerId() {
    return this._owner_id;
  }

  get scheduler() {
    return this._scheduler;
  }

  getSchedulerStatus() {
    return this._scheduler.getStatus();
  }

  /**
   * True if a READY record is still usable for idempotency: it must not be
   * expired at `now`. Readiness evidence and freshness are NOT weakened: any
   * READY record whose expires_at is at/before now is treated as stale.
   */
  _isReadyUsable(record, now) {
    if (!record || record.status !== PREPARATION_STATES.READY) return false;
    if (record.expires_at && Date.parse(record.expires_at) <= now) return false;
    return true;
  }

  /**
   * Status-aware idempotency decision for an existing record.
   */
  _idempotencyDecision(existing, now) {
    if (!existing) return { reuse: false, disposition: null };
    if (ACTIVE_PREPARATION_STATES.includes(existing.status)) {
      return { reuse: true, disposition: 'duplicate_in_progress' };
    }
    if (existing.status === PREPARATION_STATES.READY) {
      if (this._isReadyUsable(existing, now)) {
        return { reuse: true, disposition: 'duplicate_identical' };
      }
      return { reuse: false, disposition: 'ready_expired' };
    }
    if (existing.status === PREPARATION_STATES.STALE) {
      return { reuse: false, disposition: 'stale' };
    }
    return { reuse: false, disposition: existing.status.toLowerCase() };
  }

  /**
   * Submit a preparation request (the preparation-only equivalent of PREPARE).
   * Returns a structured preparation status. NEVER authorizes execution.
   *
   * Phase 4.8.5.5: the duplicate decision is made by ONE atomic database
   * transaction. Only the manager that CREATED the active record may schedule
   * and run verification for it.
   */
  async requestPreparation(rawInstruction) {
    if (this._closed) {
      return this._structuredFailure('lifecycle', 'preparation_manager_closed', null);
    }
    const now = this._now();

    // 1. Validate + normalize (pure; no I/O).
    let normalized;
    try {
      normalized = validateInstruction(rawInstruction, { now });
    } catch (err) {
      if (err instanceof InstructionValidationError) {
        return this._structuredFailure('validation', err.reason, err.detail);
      }
      throw err;
    }

    const instruction_id = normalized.instruction_id;
    const fingerprint = normalized.configuration_fingerprint;
    const inflightKey = `${instruction_id}\u0000${fingerprint}`;

    // 2. Same-manager in-flight join (documented optimization; not durable).
    const inflight = this._inflight.get(inflightKey);
    if (inflight) return await inflight.promise;

    // 3. Claim the in-process slot synchronously, before any await, so
    // concurrent same-manager callers join this operation.
    let resolveInflight;
    const inflightPromise = new Promise((res) => { resolveInflight = res; });
    this._inflight.set(inflightKey, { promise: inflightPromise });
    try {
      const result = await this._submitDurable(normalized, now);
      resolveInflight(result);
      return result;
    } catch (err) {
      // The promise always resolves so joiners never hang.
      resolveInflight(this._structuredFailure('preparation', 'preparation_unexpected_error', {
        message: err && err.message ? err.message : String(err),
      }));
      throw err;
    } finally {
      const current = this._inflight.get(inflightKey);
      if (current && current.promise === inflightPromise) this._inflight.delete(inflightKey);
    }
  }

  /**
   * Phase 4.8.5.5 (F-1): durable submit.
   *
   * Order of operations:
   *   a. idempotency key replay (READY-and-fresh or still-valid ACTIVE only);
   *   b. ONE atomic create-or-join transaction (repository.submitOrJoinActive):
   *      re-checks for a still-usable READY record and for an ACTIVE record,
   *      otherwise allocates the next generation and inserts the ACTIVE record
   *      with a fresh lease + fencing token.
   *   c. ONLY the creator (created === true) queues and executes verification.
   *      A loser returns the winning record with a controlled disposition and
   *      schedules NO job.
   */
  async _submitDurable(normalized, now) {
    const instruction_id = normalized.instruction_id;
    const fingerprint = normalized.configuration_fingerprint;

    // a. Idempotency-key replay (READY-and-fresh or valid ACTIVE record only).
    let idempotentReplay = false;
    if (normalized.idempotency_key) {
      const existingByKey = this._repository.getByIdempotencyKey(normalized.idempotency_key);
      if (existingByKey && existingByKey.instruction_id === instruction_id
        && existingByKey.configuration_fingerprint === fingerprint) {
        const decision = this._idempotencyDecision(existingByKey, now);
        if (decision.reuse) {
          if (existingByKey.status === PREPARATION_STATES.READY) {
            return this._structuredStatus(existingByKey, 'idempotent_replay');
          }
          // ACTIVE record: join it below (it is the durable winner).
          idempotentReplay = true;
        }
      }
    }

    const record = {
      preparation_id: randomUUID(),
      instruction_id,
      strategy_id: normalized.strategy_id,
      generation: 1, // allocated atomically inside the transaction
      normalized_instruction: normalized,
      configuration_fingerprint: fingerprint,
      status: PREPARATION_STATES.RECEIVED,
      created_at: new Date(now).toISOString(),
      updated_at: new Date(now).toISOString(),
      expires_at: normalized.expires_at,
      readiness_evidence: null,
      failure_reason: null,
      browser_context_id: null,
      browser_page_id: null,
      idempotency_key: normalized.idempotency_key,
    };

    let outcome;
    try {
      // A repository that overrides the legacy allocator (e.g. a test double
      // simulating a persistence failure) takes the legacy path so its
      // injected failure is honoured.
      const legacyAllocatorOverridden = this._repository.allocateNextGenerationWithRetry
        && this._repository.allocateNextGenerationWithRetry !== PreparationRepository.prototype.allocateNextGenerationWithRetry;
      if (typeof this._repository.submitOrJoinActive === 'function' && !legacyAllocatorOverridden) {
        outcome = await this._repository.submitOrJoinActive({
          instruction_id,
          configuration_fingerprint: fingerprint,
          record,
          owner: { owner_id: this._owner_id },
          now_ms: now,
          lease_ttl_ms: this._lease_ttl_ms,
          ...(this._db_deadline_ms ? { deadlineMs: this._db_deadline_ms } : {}),
        });
      } else {
        // Compatibility path for repositories that only expose the legacy
        // atomic allocator (e.g. test doubles). The allocator itself remains
        // atomic + UNIQUE guarded (uq_prep_active_instruction still applies).
        const created = this._repository.allocateNextGenerationWithRetry({
          instruction_id,
          record,
        });
        outcome = { created: true, record: created, fencing_token: created.fencing_token };
      }
    } catch (err) {
      if (isPersistenceError(err)) {
        return this._structuredFailure('persistence', err.reason || 'preparation_persist_failed', {
          message: err.message,
          ...(err.detail || {}),
        });
      }
      throw err;
    }

    const winner = outcome.record;
    if (!outcome.created) {
      // Another manager/process (or an earlier request) already holds the
      // ACTIVE record. Join it: return its current state, schedule nothing.
      const existing = this._repository.getById(winner.preparation_id) || winner;
      let disposition = 'duplicate_in_progress';
      if (existing.status === PREPARATION_STATES.READY) {
        disposition = this._isReadyUsable(existing, this._now())
          ? (idempotentReplay ? 'idempotent_replay' : 'duplicate_identical')
          : 'ready_expired';
      } else if (existing.status === PREPARATION_STATES.STALE) {
        disposition = 'stale';
      } else if (TERMINAL_PREPARATION_STATES.includes(existing.status)) {
        disposition = existing.status.toLowerCase();
      }
      return this._structuredStatus(existing, disposition);
    }

    // We are the durable owner of the newly inserted ACTIVE record.
    return this._queueOwnedRecord(winner, now, outcome.fencing_token);
  }

  /**
   * Drive a newly created ACTIVE record (owned by this manager at
   * `fencing_token`) through RECEIVED -> VALIDATING -> QUEUED and the
   * serialized scheduler.
   */
  async _queueOwnedRecord(record, now, fencing_token) {
    const token = fencing_token;
    // RECEIVED -> VALIDATING -> QUEUED (validation already done above). A
    // recovered record may already be QUEUED (recovery reset), in which case it
    // simply moves to enqueue.
    let rec = record;
    if (rec.status === PREPARATION_STATES.RECEIVED) {
      const res = await this._repository.updateStatusFenced(rec.preparation_id, PREPARATION_STATES.VALIDATING, {
        now: new Date(this._now()).toISOString(),
        fencing_token: token,
        from: PREPARATION_STATES.RECEIVED,
      });
      if (!res.ok) return this._controlledFromRecord(res.current || rec, res.reason);
      rec = res.record;
    }
    if (rec.status === PREPARATION_STATES.VALIDATING) {
      const res = await this._repository.updateStatusFenced(rec.preparation_id, PREPARATION_STATES.QUEUED, {
        now: new Date(this._now()).toISOString(),
        fencing_token: token,
        from: PREPARATION_STATES.VALIDATING,
      });
      if (!res.ok) return this._controlledFromRecord(res.current || rec, res.reason);
      rec = res.record;
    }
    if (rec.status !== PREPARATION_STATES.QUEUED) {
      return this._controlledFromRecord(rec, 'invalid_transition');
    }

    let handle;
    try {
      handle = this._scheduler.enqueue({
        preparation_id: rec.preparation_id,
        generation: rec.generation,
        normalized_instruction: rec.normalized_instruction,
        expires_at: rec.expires_at,
        fencing_token: token,
      });
    } catch (err) {
      // Scheduler refused (e.g. shutting down). Cancel only if we still own it.
      const cancelled = await this._repository.updateStatusFenced(rec.preparation_id, PREPARATION_STATES.CANCELLED, {
        now: new Date(this._now()).toISOString(),
        fencing_token: token,
        failure_reason: 'scheduler_unavailable',
      }).catch(() => ({ ok: false, current: null }));
      if (cancelled.ok) {
        return this._structuredStatus(cancelled.record, 'cancelled');
      }
      return this._controlledFromRecord(
        cancelled.current || this._repository.getById(rec.preparation_id) || rec,
        'preparation_scheduler_unavailable',
        { stage: 'scheduler', message: err && err.message ? err.message : String(err) },
      );
    }

    // Wait for this preparation to complete (serialized). The job handler
    // always resolves with a structured outcome; it never rejects.
    let outcome;
    try {
      outcome = await handle.promise;
    } catch (err) {
      return await this._handleJobRejection(rec, token, err);
    }

    const fresh = this._repository.getById(rec.preparation_id);
    if (!fresh) {
      return this._structuredFailure('persistence', 'preparation_record_missing', {
        preparation_id: rec.preparation_id,
      });
    }
    let disposition = 'completed';
    if (outcome && outcome.cancelled) disposition = 'cancelled';
    else if (outcome && outcome.expired) disposition = 'expired';
    else if (outcome && outcome.ownership_lost) disposition = 'ownership_lost';
    if (fresh.status === PREPARATION_STATES.NOT_READY) disposition = 'not_ready';
    else if (fresh.status === PREPARATION_STATES.FAILED) disposition = 'failed';
    else if (fresh.status === PREPARATION_STATES.CANCELLED) disposition = 'cancelled';
    else if (fresh.status === PREPARATION_STATES.EXPIRED) disposition = 'expired';
    return this._structuredStatus(fresh, disposition);
  }

  /** Map a fenced-update refusal into a controlled, state-respecting result. */
  _controlledFromRecord(current, reason, extra) {
    if (current && current.status === PREPARATION_STATES.CANCELLED) {
      return this._structuredStatus(current, 'cancelled');
    }
    if (current && current.status === PREPARATION_STATES.EXPIRED) {
      return this._structuredStatus(current, 'expired');
    }
    if (reason === 'ownership_lost') {
      return this._structuredStatus(current, 'ownership_lost');
    }
    if (reason === 'preparation_not_found') {
      return this._structuredFailure('persistence', 'preparation_record_missing', null);
    }
    return this._structuredFailure('transition', extra && extra.stage ? reason : (reason || 'invalid_transition'), {
      preparation_id: current ? current.preparation_id : null,
      status: current ? current.status : null,
      ...(extra || {}),
    });
  }

  /**
   * A scheduler job unexpectedly rejected. Only a still-owned record is moved
   * to FAILED; a terminal CANCELLED/EXPIRED record is NEVER rewritten.
   */
  async _handleJobRejection(rec, token, err) {
    const message = err && err.message ? err.message : String(err);
    const res = await this._repository.updateStatusFenced(rec.preparation_id, PREPARATION_STATES.FAILED, {
      now: new Date(this._now()).toISOString(),
      fencing_token: token,
      failure_reason: message,
    }).catch(() => ({ ok: false, current: null }));
    if (res.ok) return this._structuredStatus(res.record, 'failed');
    const current = res.current || this._repository.getById(rec.preparation_id);
    if (current && current.status === PREPARATION_STATES.CANCELLED) {
      return this._structuredStatus(current, 'cancelled');
    }
    if (current && current.status === PREPARATION_STATES.EXPIRED) {
      return this._structuredStatus(current, 'expired');
    }
    return this._structuredStatus(current || rec, 'failed');
  }

  /** Register a cooperative cancellation token for a preparation. */
  _registerCancelToken(preparation_id) {
    const listeners = new Set();
    const token = {
      aborted: false,
      listeners,
      signal: undefined,
      abort() {
        if (this.aborted) return;
        this.aborted = true;
        if (this._ac) { try { this._ac.abort(); } catch { /* ignore */ } }
        for (const fn of [...listeners]) {
          try { fn(); } catch { /* listener errors are ignored */ }
        }
      },
    };
    if (typeof AbortSignal === 'function' && typeof AbortController === 'function') {
      const ac = new AbortController();
      token.signal = ac.signal;
      token._ac = ac;
    }
    this._cancelTokens.set(preparation_id, token);
    return token;
  }

  _signalCancel(preparation_id) {
    const token = this._cancelTokens.get(preparation_id);
    if (!token) return;
    token.abort();
  }

  /** Resolve the current terminal/ownership state for a running job. */
  _inspectOwnership(rec, token) {
    const current = this._repository.getById(rec.preparation_id);
    if (!current) return { state: 'missing', current: null };
    if (current.status === PREPARATION_STATES.CANCELLED) return { state: 'cancelled', current };
    if (current.status === PREPARATION_STATES.EXPIRED) return { state: 'expired', current };
    if (current.fencing_token !== token) return { state: 'ownership_lost', current };
    return { state: 'owned', current };
  }

  /**
   * Phase 4.8.5.7 (F-C): owner-fenced expiry with a narrowly-scoped legacy
   * compatibility path. When the job carries a fencing token (the normal
   * path) the OWNER-FENCED expireIfOwned() is used. A legacy unit-level call
   * with NO token (and a record that itself carries no owner token) falls back
   * to the ADMINISTRATIVE expiry; that path can never touch an owned record.
   */
  async _expireOwnedOrLegacy(rec, token, nowMs) {
    const hasToken = Number.isInteger(token);
    if (hasToken) {
      return this._repository.expireIfOwned(rec.preparation_id, {
        fencing_token: token,
        now: new Date(nowMs).toISOString(),
        failure_reason: 'preparation_expired',
      });
    }
    // Legacy compatibility: only for a record with no owner token at all.
    if (rec.fencing_token !== null && rec.fencing_token !== undefined) {
      return { ok: false, reason: 'ownership_lost', current: rec };
    }
    const legacy = await this._repository.adminExpireRecord(rec.preparation_id, {
      now: new Date(nowMs).toISOString(),
      failure_reason: 'preparation_expired',
    });
    return {
      ok: Boolean(legacy && legacy.ok),
      expired: Boolean(legacy && legacy.ok),
      status: legacy ? legacy.status : null,
      reason: legacy ? legacy.reason : 'expire_failed',
      record: this._repository.getById(rec.preparation_id) || rec,
    };
  }

  /**
   * Phase 4.8.5.7 (F-A): authoritative handler for a job that expired while
   * still QUEUED in the scheduler. Persists QUEUED -> EXPIRED through the
   * OWNER-FENCED transition using the job's fencing token. Never mutates a
   * newer owner's record: on token mismatch it returns a controlled
   * ownership_lost / already-terminal outcome without writing.
   */
  async _expireQueuedJob(job) {
    const token = job.fencing_token;
    const now = this._now();
    const rec = this._repository.getById(job.preparation_id);
    if (!rec) return { ready: false, expired: false, failure_reason: 'preparation_not_found', ownership_lost: true };
    if (rec.status === PREPARATION_STATES.CANCELLED) {
      return { ready: false, cancelled: true, expired: false, failure_reason: 'cancelled', record: rec };
    }
    if (rec.status === PREPARATION_STATES.EXPIRED) {
      return { ready: false, expired: true, failure_reason: 'preparation_expired', record: rec, idempotent: true };
    }
    if (!ACTIVE_PREPARATION_STATES.includes(rec.status)) {
      // Terminal/READY: nothing to expire. Do not rewrite a terminal state.
      return { ready: false, expired: false, failure_reason: `already_${rec.status.toLowerCase()}`, ownership_lost: true, record: rec };
    }
    const res = await this._expireOwnedOrLegacy(rec, token, now);
    if (res.ok && res.expired) {
      return { ready: false, expired: true, failure_reason: 'preparation_expired', record: res.record || this._repository.getById(rec.preparation_id) };
    }
    if (res.cancelled) {
      return { ready: false, cancelled: true, expired: false, failure_reason: 'cancelled', record: res.current };
    }
    const current = res.current || this._repository.getById(rec.preparation_id) || rec;
    if (current.status === PREPARATION_STATES.EXPIRED) {
      return { ready: false, expired: true, failure_reason: 'preparation_expired', record: current };
    }
    if (current.status === PREPARATION_STATES.CANCELLED) {
      return { ready: false, cancelled: true, expired: false, failure_reason: 'cancelled', record: current };
    }
    // Ownership lost / could not persist: report it honestly (never claim a
    // successful expiry transition).
    return { ready: false, expired: false, ownership_lost: true, failure_reason: res.reason || 'ownership_lost', record: current };
  }

  /**
   * Scheduler job handler: transition QUEUED -> PREPARING -> READY/NOT_READY
   * with durable, fenced writes. Cancellation and expiry occurring BEFORE or
   * DURING verification are handled explicitly (F-2 / F-3).
   */
  async _executePreparationJob(job) {
    const token = job.fencing_token;
    const now = this._now();
    const rec = this._repository.getById(job.preparation_id);
    if (!rec) return { ready: false, failed: true, failure_reason: 'preparation_not_found' };

    if (rec.status === PREPARATION_STATES.CANCELLED) {
      return { ready: false, cancelled: true, failure_reason: 'cancelled', record: rec };
    }
    if (rec.status === PREPARATION_STATES.EXPIRED) {
      return { ready: false, expired: true, failure_reason: 'preparation_expired', record: rec };
    }
    if (rec.status === PREPARATION_STATES.READY) {
      return { ready: false, duplicate_job: true, record: rec };
    }

    // Expiry check BEFORE verification (owner-fenced: a stale job cannot expire
    // a newer owner's record).
    if (rec.expires_at && Date.parse(rec.expires_at) <= now) {
      const expired = await this._expireOwnedOrLegacy(rec, token, now);
      const current = expired.record || expired.current || this._repository.getById(rec.preparation_id) || rec;
      if (expired.ok && expired.expired) {
        return { ready: false, expired: true, failure_reason: 'preparation_expired', record: current };
      }
      if (current && current.status === PREPARATION_STATES.CANCELLED) {
        return { ready: false, cancelled: true, failure_reason: 'cancelled', record: current };
      }
      if (current && current.status === PREPARATION_STATES.EXPIRED) {
        return { ready: false, expired: true, failure_reason: 'preparation_expired', record: current };
      }
      // Ownership lost: do not touch the newer owner's record.
      return { ready: false, ownership_lost: true, failure_reason: expired.reason || 'ownership_lost', record: current };
    }

    // QUEUED -> PREPARING, fenced. A refusal means we do not own the work
    // (cancelled/expired/taken over) -> discard, never verify, never READY.
    if (rec.status !== PREPARATION_STATES.QUEUED) {
      throw new Error(`unexpected_preparation_state:${rec.status}`);
    }
    const prep = await this._repository.updateStatusFenced(rec.preparation_id, PREPARATION_STATES.PREPARING, {
      now: new Date(now).toISOString(),
      fencing_token: token,
      from: PREPARATION_STATES.QUEUED,
    });
    if (!prep.ok) {
      const current = prep.current || this._repository.getById(rec.preparation_id);
      if (current && current.status === PREPARATION_STATES.CANCELLED) {
        return { ready: false, cancelled: true, failure_reason: 'cancelled', record: current };
      }
      if (current && current.status === PREPARATION_STATES.EXPIRED) {
        return { ready: false, expired: true, failure_reason: 'preparation_expired', record: current };
      }
      return { ready: false, ownership_lost: true, failure_reason: prep.reason, record: current || rec };
    }
    const preparing = prep.record;

    // Register cooperative cancellation for the duration of the verifier run.
    const cancelToken = this._registerCancelToken(preparing.preparation_id);
    const ctx = {
      now,
      expectedGeneration: job.generation,
      currentGeneration: preparing.generation,
      currentFingerprint: preparing.configuration_fingerprint,
      abortSignal: cancelToken.signal,
      ownerId: this._owner_id,
      fencingToken: token,
    };

    // Renew the durable lease while the verifier runs so an owned preparation
    // is not treated as orphaned while it is genuinely being prepared.
    const renewal = setInterval(() => {
      this._repository.renewLease(preparing.preparation_id, {
        fencing_token: token,
        now_ms: this._now(),
        lease_ttl_ms: this._lease_ttl_ms,
      }).catch(() => { /* lease loss surfaces on the fenced terminal write */ });
    }, this._lease_renew_ms);
    if (typeof renewal.unref === 'function') renewal.unref();

    let result;
    let verifierError = null;
    try {
      result = await this._invokeVerifier(preparing.normalized_instruction, ctx, cancelToken);
    } catch (err) {
      verifierError = err;
    } finally {
      clearInterval(renewal);
    }
    // Keep the cancel token registered briefly is unnecessary: drop it now.
    this._cancelTokens.delete(preparing.preparation_id);

    // Completion: decide against the CURRENT persisted state + ownership, not
    // against local assumptions. Discard the verifier result unless we still
    // exclusively own the PREPARING record.
    const inspect = this._inspectOwnership(preparing, token);
    if (inspect.state === 'cancelled') {
      return { ready: false, cancelled: true, discarded_verifier: true, failure_reason: 'cancelled', record: inspect.current };
    }
    if (inspect.state === 'expired') {
      return { ready: false, expired: true, discarded_verifier: true, failure_reason: 'preparation_expired', record: inspect.current };
    }
    if (inspect.state !== 'owned') {
      return { ready: false, ownership_lost: true, discarded_verifier: true, failure_reason: inspect.state, record: inspect.current };
    }

    // Phase 4.8.5.7 (F-B): EXPIRY TAKES PRECEDENCE OVER VERIFIER OUTCOME.
    // Evaluate the authoritative persisted record FIRST, before processing
    // verifier success or failure: an expired preparation is EXPIRED even when
    // the verifier rejects (or resolves) before the cooperative expiry timer
    // has fired.
    const owned = inspect.current;
    const afterNow = this._now();
    if (owned.expires_at && Date.parse(owned.expires_at) <= afterNow) {
      const expired = await this._expireOwnedOrLegacy(owned, token, afterNow);
      const current = expired.record || expired.current || this._repository.getById(owned.preparation_id) || owned;
      if (current && current.status === PREPARATION_STATES.CANCELLED) {
        return { ready: false, cancelled: true, failure_reason: 'cancelled', record: current };
      }
      if (expired.ok || (current && current.status === PREPARATION_STATES.EXPIRED)) {
        return { ready: false, expired: true, discarded_verifier: true, failure_reason: 'preparation_expired', record: current };
      }
      // Ownership lost: never mutate the newer owner's record.
      return { ready: false, ownership_lost: true, discarded_verifier: true, failure_reason: expired.reason || 'ownership_lost', record: current };
    }

    // Still valid and owned: a verifier that threw becomes an explicit FAILURE.
    if (verifierError) {
      return await this._finalizeFailure(preparing, token, 'verifier_error', verifierError);
    }

    // Phase 4.9 (Workstream D): mock readiness evidence can NEVER publish READY.
    // A result whose evidence is flagged mock (or that carries the mock banner)
    // is discarded as an unavailable verification, regardless of how it was
    // injected. Defense-in-depth on top of resolveProductionReadinessVerifier.
    if (this._production_mode === true && result && hasMockEvidence(result)) {
      return await this._finalizeFailure(preparing, token, 'mock_readiness_evidence_rejected', new Error('mock_readiness_evidence_rejected'));
    }

    // PKG-C: preparation-binding enforcement at the production decision boundary.
    // A successful readiness verification is NOT sufficient to publish READY
    // unless the account-identity binding is present, strictly typed and matches
    // the target account/mode/currency/owner/session-generation. Binding success
    // is NEVER execution authorization (all execution flags remain governed by
    // SAT; READY is not EXECUTE). Fail closed -> NOT_READY with a reason.
    let identityBindingFailure = null;
    if ((this._production_mode === true || this._identity_binding_provider !== null) && result && result.ready) {
      const evaluated = _evaluateIdentityBinding(this._identity_binding_provider, preparing.normalized_instruction, this._owner_id);
      if (!evaluated.ok) identityBindingFailure = evaluated.reason;
    }
    const target = (result && result.ready && !identityBindingFailure)
      ? PREPARATION_STATES.READY : PREPARATION_STATES.NOT_READY;
    const evidence = result
      ? {
        banner: result.banner,
        verified_at: result.verified_at,
        checks: result.checks,
        evidence: result.evidence,
      }
      : null;
    const decision = await this._repository.updateStatusFenced(owned.preparation_id, target, {
      now: new Date(afterNow).toISOString(),
      fencing_token: token,
      readiness_evidence: evidence,
      failure_reason: identityBindingFailure
        ? identityBindingFailure
        : (result && result.ready ? null : ((result && result.failure_reason) || 'not_ready')),
    });
    if (!decision.ok) {
      // Ownership lost / cancelled / expired between the check and the write:
      // fail closed, never claim READY.
      const current = decision.current || this._repository.getById(owned.preparation_id);
      if (current && current.status === PREPARATION_STATES.CANCELLED) {
        return { ready: false, cancelled: true, discarded_verifier: true, failure_reason: 'cancelled', record: current };
      }
      if (current && current.status === PREPARATION_STATES.EXPIRED) {
        return { ready: false, expired: true, discarded_verifier: true, failure_reason: 'preparation_expired', record: current };
      }
      return { ready: false, ownership_lost: true, discarded_verifier: true, failure_reason: decision.reason, record: current };
    }
    if (target === PREPARATION_STATES.READY) {
      return { ready: true, outcome: 'ready', record: decision.record };
    }
    return {
      ready: false,
      outcome: 'not_ready',
      failure_reason: decision.record.failure_reason,
      record: decision.record,
    };
  }

  /**
   * Invoke the verifier with a cooperative cancellation/expiry race.
   *
   * - If our cancel token aborts while the verifier is pending, the caller
   *   stops waiting and discards the result. The verifier promise (if it
   *   never settles) is raced against the abort so the job does not hang.
   * - If the verifier ignores the signal it merely finishes; its result is
   *   discarded because ownership/cancellation is re-checked afterwards.
   */
  _invokeVerifier(normalized, ctx, cancelToken) {
    let tokenForExpiry = null;
    const verifyPromise = Promise.resolve().then(() => this._verifier.verify(normalized, ctx));
    // Expiry is also a cooperative stop: if the instruction expires while the
    // verifier is running, stop waiting and let the owner record EXPIRED.
    const expiryTimer = setInterval(() => {
      if (normalized && normalized.expires_at && Date.parse(normalized.expires_at) <= this._now()) {
        cancelToken.expiryReached = true;
        cancelToken.abort();
      }
    }, Math.max(5, Math.min(50, this._lease_renew_ms)));
    if (typeof expiryTimer.unref === 'function') expiryTimer.unref();
    tokenForExpiry = expiryTimer;

    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearInterval(tokenForExpiry);
        // Cooperative stop: discard the verifier result and resolve with a
        // neutral marker; the caller re-inspects persisted state.
        resolve({ __aborted: true });
      };
      cancelToken.listeners.add(onAbort);
      if (cancelToken.aborted) { onAbort(); return; }
      verifyPromise.then(
        (value) => {
          if (settled) return;
          settled = true;
          clearInterval(tokenForExpiry);
          cancelToken.listeners.delete(onAbort);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearInterval(tokenForExpiry);
          cancelToken.listeners.delete(onAbort);
          reject(err);
        },
      );
    });
  }

  async _finalizeFailure(rec, token, reason, err) {
    const res = await this._repository.updateStatusFenced(rec.preparation_id, PREPARATION_STATES.FAILED, {
      now: new Date(this._now()).toISOString(),
      fencing_token: token,
      failure_reason: reason,
    }).catch(() => ({ ok: false, current: null }));
    if (res.ok) {
      return { ready: false, outcome: 'failed', failure_reason: reason, record: res.record };
    }
    const current = res.current || this._repository.getById(rec.preparation_id);
    if (current && current.status === PREPARATION_STATES.CANCELLED) {
      return { ready: false, cancelled: true, failure_reason: 'cancelled', record: current };
    }
    if (current && current.status === PREPARATION_STATES.EXPIRED) {
      return { ready: false, expired: true, failure_reason: 'preparation_expired', record: current };
    }
    return { ready: false, ownership_lost: true, failure_reason: res.reason, record: current };
  }

  /** Retrieve a preparation record by id (read-only). */
  getPreparation(preparation_id) {
    const rec = this._repository.getById(preparation_id);
    if (!rec) return null;
    return this._publicRecord(rec);
  }

  /** Retrieve recent preparation history (read-only). */
  getHistory({ limit = 50 } = {}) {
    return this._repository.listRecent({ limit }).map((r) => this._publicRecord(r));
  }

  /**
   * Cancel a preparation (safe: pending scheduler job + durable state).
   *
   * Phase 4.8.5.5 (F-2): the cancellation is persisted via a durable terminal
   * write (CANCELLED is final; the owner's fencing token can no longer write).
   * Any running verifier is cooperatively aborted and its late result is
   * discarded. The caller's pending requestPreparation() resolves with the
   * controlled disposition 'cancelled' (never a rejection, never READY).
   */
  cancelPreparation(preparation_id) {
    // Stop pending scheduler jobs and cooperatively abort a running verifier.
    this._scheduler.cancelByPreparation(preparation_id);
    this._signalCancel(preparation_id);
    try {
      // Phase 4.8.5.7 (F-C): cancellation is an explicit ADMINISTRATIVE
      // (operator) operation, not an owner write: it does not require a
      // fencing token and may act on a record with a valid lease. Terminal
      // rules are preserved (CANCELLED final; terminal states refuse cancel).
      const res = this._repository.adminCancelNonTerminal(preparation_id, {
        now: new Date(this._now()).toISOString(),
        failure_reason: 'cancelled',
      });
      return res;
    } catch (err) {
      if (isPersistenceError(err)) {
        const current = this._repository.getById(preparation_id);
        return { ok: false, reason: err.reason || 'cancel_failed', status: current ? current.status : null };
      }
      throw err;
    }
  }

  /**
   * Mark a READY record stale (administrative invalidation, e.g. configuration
   * change). Phase 4.8.5.7 (F-C): an ADMINISTRATIVE (non-owner) operation on a
   * READY record; uses the explicit admin path (READY carries no active owner
   * token â€” the lease is released on READY).",
   */
  markStale(preparation_id) {
    const rec = this._repository.getById(preparation_id);
    if (!rec) return null;
    if (rec.status !== PREPARATION_STATES.READY) return this._publicRecord(rec);
    if (!isValidTransition(rec.status, PREPARATION_STATES.STALE)) return this._publicRecord(rec);
    const updated = this._repository.adminUpdateStatus(preparation_id, PREPARATION_STATES.STALE, {
      now: new Date(this._now()).toISOString(),
      failure_reason: 'stale',
    });
    return this._publicRecord(updated);
  }

  /** Apply restart invalidation: persisted READY -> STALE. */
  invalidateReadyOnRestart() {
    return this._repository.invalidateReadyOnRestart({ now: new Date(this._now()).toISOString() });
  }

  /* ----------------------------------------------------------------------- *
   * Phase 4.8.5.5 (F-4): orphaned ACTIVE record recovery
   * ----------------------------------------------------------------------- */

  /**
   * Discover genuinely orphaned ACTIVE records (lease missing or expired at
   * `now`). Records with a valid lease (another live owner) are NOT returned.
   */
  discoverOrphaned({ now = this._now() } = {}) {
    const active = this._repository.listActive();
    const nowMs = typeof now === 'number' ? now : this._now();
    return active.filter((r) => isLeaseOrphanedAt(r, nowMs));
  }

  /**
   * Recover ONE orphaned ACTIVE record: atomically claim ownership with a new
   * fencing token, then
   *   - expire it when the instruction is already expired (never requeued),
   *   - otherwise transition back to QUEUED and run FRESH verification.
   * A record in a terminal state (CANCELLED / EXPIRED / FAILED / NOT_READY)
   * or one with a valid lease is left untouched. Returns a structured result;
   * idempotent: a second concurrent recovery of the same record loses the
   * claim and reports { recovered: false, reason }.
   */
  async recoverOrphanedPreparation(preparation_id, opts = {}) {
    const nowMs = typeof opts.now === 'number' ? opts.now : this._now();
    const rec = this._repository.getById(preparation_id);
    if (!rec) return { recovered: false, reason: 'not_found' };
    if (!ACTIVE_PREPARATION_STATES.includes(rec.status)) {
      return { recovered: false, reason: 'not_active', status: rec.status };
    }
    if (!isLeaseOrphanedAt(rec, nowMs)) {
      return { recovered: false, reason: 'lease_valid', owner: rec.lease_owner_id };
    }
    const claim = await this._repository.claimOrphanedActive(preparation_id, {
      expected_fencing_token: rec.fencing_token ?? null,
      expected_status: rec.status,
      owner: { owner_id: this._owner_id },
      now_ms: nowMs,
      lease_ttl_ms: this._lease_ttl_ms,
    });
    if (!claim.claimed) {
      return { recovered: false, reason: claim.reason || 'claim_lost', preparation_id };
    }
    const token = claim.fencing_token;
    const claimed = claim.record;

    // Expired instruction -> expire, never requeue. Recovery owns the record
    // with the new fencing token; use the owner-fenced expiry.
    if (claimed.expires_at && Date.parse(claimed.expires_at) <= nowMs) {
      const expired = await this._repository.expireIfOwned(claimed.preparation_id, {
        fencing_token: token,
        now: new Date(nowMs).toISOString(),
        failure_reason: 'preparation_expired',
      });
      if (!expired.ok) {
        return { recovered: false, reason: expired.reason || 'expire_failed', preparation_id };
      }
      return {
        recovered: true,
        action: 'expired',
        preparation_id: claimed.preparation_id,
        status: expired.status || null,
      };
    }

    // If the orphan was PREPARING, bring it back to QUEUED explicitly so a
    // FRESH verification run is required (PREPARING has no QUEUED edge; use
    // the explicit recovery reset below via a guarded status change).
    let queued = claimed;
    if (claimed.status === PREPARATION_STATES.PREPARING) {
      const reset = await this._repository.resetPreparingToQueued(claimed.preparation_id, {
        now: new Date(nowMs).toISOString(),
        fencing_token: token,
      });
      if (!reset.ok) {
        return { recovered: false, reason: reset.reason || 'reset_failed', preparation_id };
      }
      queued = reset.record;
    }

    // Run fresh verification through the serialized scheduler as the owner.
    const result = await this._queueOwnedRecord(queued, nowMs, token);
    return {
      recovered: true,
      action: 'requeued',
      preparation_id,
      result,
    };
  }

  /**
   * Recover all currently-orphaned ACTIVE records (e.g. at startup). Returns
   * a summary { discovered, recovered, skipped, results }. Each record is
   * processed independently; one failure never blocks the others.
   */
  async recoverOrphanedPreparations({ now } = {}) {
    const nowMs = typeof now === 'number' ? now : this._now();
    const orphans = this.discoverOrphaned({ now: nowMs });
    const results = [];
    let recovered = 0;
    for (const rec of orphans) {
      try {
        const r = await this.recoverOrphanedPreparation(rec.preparation_id, { now: nowMs });
        if (r.recovered) recovered += 1;
        results.push(r);
      } catch (err) {
        results.push({ recovered: false, preparation_id: rec.preparation_id, reason: 'recovery_error', message: err && err.message ? err.message : String(err) });
      }
    }
    return {
      discovered: orphans.length,
      recovered,
      skipped: orphans.length - recovered,
      results,
    };
  }

  /**
   * Shutdown the manager: stop accepting new preparation requests and
   * deterministically cancel pending scheduler jobs. A running preparation
   * job is allowed to finish. Does not close the database (caller owns that).
   */
  async close(reason = 'shutdown') {
    if (this._closed) return { already_closed: true };
    this._closed = true;
    for (const id of [...this._cancelTokens.keys()]) this._signalCancel(id);
    const sched = this._scheduler.shutdown(reason);
    await this._scheduler.waitForRunning();
    return sched;
  }

  isClosed() {
    return this._closed;
  }

  /**
   * Public-facing record: strips internal-only detail and guarantees no
   * execution/authorization concepts are exposed. (Coordination fields are
   * not exposed: they carry no authority.)
   */
  _publicRecord(rec) {
    return {
      preparation_id: rec.preparation_id,
      instruction_id: rec.instruction_id,
      strategy_id: rec.strategy_id,
      generation: rec.generation,
      configuration_fingerprint: rec.configuration_fingerprint,
      contract_family: rec.normalized_instruction.contract_family,
      contract_type: rec.normalized_instruction.contract_type,
      symbol: rec.normalized_instruction.symbol,
      account_mode: rec.normalized_instruction.account_mode,
      status: rec.status,
      created_at: rec.created_at,
      updated_at: rec.updated_at,
      expires_at: rec.expires_at,
      readiness_evidence: rec.readiness_evidence,
      failure_reason: rec.failure_reason,
      // Phase 4.9.3 F-02: browser_context_id / browser_page_id are NOT part of the public record.
      // Explicit, always-present reminder of semantics.
      preparation_ready_means: 'configuration_verified_only_not_execution_authorized',
    };
  }

  _structuredStatus(rec, disposition) {
    return {
      ok: true,
      disposition,
      preparation: this._publicRecord(rec),
      scheduler: this._scheduler.getStatus(),
    };
  }

  _structuredFailure(stage, reason, detail) {
    return {
      ok: false,
      stage,
      reason,
      detail: detail || null,
    };
  }
}

export default PreparationManager;


