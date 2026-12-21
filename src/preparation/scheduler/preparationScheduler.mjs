/**
 * Phase 4.8 - Category 1 serialized preparation scheduler.
 *
 * ONE preparation operation at a time, deterministic FIFO ordering. This is a
 * PREPARATION QUEUE ONLY: it holds jobs whose handler produces a readiness
 * result via an injected verifier. It has NO purchase method, NO browser
 * adapter, and NO dependency on ExecutionSafety/Playwright. A queued
 * preparation can never result in a purchase.
 *
 * Failure isolation: a failed job never corrupts subsequent queue operations.
 * Queue state is observable via getStatus().
 */

import { MOCK_READINESS_BANNER } from '../readiness/readinessVerifier.mjs';

export const SCHEDULER_JOB_STATES = Object.freeze({
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
});

export class PreparationSchedulerShutdownError extends Error {
  constructor(reason) {
    super(reason || 'scheduler_shutting_down');
    this.name = 'PreparationSchedulerShutdownError';
    this.reason = reason || 'scheduler_shutting_down';
  }
}

// Phase 4.9.3 F-02: explicit public allowlist for the scheduler job outcome exposed through
// GET /api/preparation/scheduler and the POST /api/preparation/preparations response.
// The internal record is projected to approved public fields only; it never exposes
// normalized_instruction (or any instruction copy), original payloads, idempotency_key,
// browser_context_id/browser_page_id at record level, owner ids, fencing tokens, lease
// details, credentials/session data or database details.
function publicOutcome(outcome) {
  if (outcome === null || outcome === undefined) return null;
  if (typeof outcome !== 'object') return outcome;
  const out = {};
  if (typeof outcome.ready === 'boolean') out.ready = outcome.ready;
  if (typeof outcome.outcome === 'string') out.outcome = outcome.outcome;
  if (outcome.expired === true) out.expired = true;
  if (outcome.cancelled === true) out.cancelled = true;
  if (outcome.ownership_lost === true) out.ownership_lost = true;
  if (outcome.duplicate_job === true) out.duplicate_job = true;
  if (typeof outcome.discarded_verifier === 'boolean') out.discarded_verifier = outcome.discarded_verifier;
  if (typeof outcome.failure_reason === 'string') out.failure_reason = outcome.failure_reason;
  if (typeof outcome.disposition === 'string') out.disposition = outcome.disposition;
  if (typeof outcome.reason === 'string') out.reason = outcome.reason;
  if (outcome.record && typeof outcome.record === 'object') {
    const rec = outcome.record;
    out.record = {
      preparation_id: rec.preparation_id,
      instruction_id: rec.instruction_id,
      strategy_id: rec.strategy_id,
      generation: rec.generation,
      status: rec.status,
      created_at: rec.created_at,
      updated_at: rec.updated_at,
      expires_at: rec.expires_at,
      failure_reason: rec.failure_reason,
      readiness_evidence: rec.readiness_evidence ?? null,
      preparation_ready_means: 'configuration_verified_only_not_execution_authorized',
    };
  }
  return out;
}

export class PreparationScheduler {
  /**
   * @param {object} deps
   * @param {(job:object, ctx:object) => Promise<object>} deps.runJob
   *        Handler that executes one preparation job and returns a readiness
   *        result ({ready, checks, failure_reason, evidence,...}).
   * @param {() => number} [deps.now] clock injection.
   */
  constructor({ runJob, expireJob, now } = {}) {
    if (typeof runJob !== 'function') {
      throw new TypeError('PreparationScheduler: runJob function required');
    }
    this._runJob = runJob;
    // Phase 4.8.5.7 (F-A): optional authoritative handler for a job that
    // expires while still QUEUED in the scheduler. The scheduler NEVER invents
    // or persists preparation state itself: it delegates to this callback (the
    // manager), which performs the durable, fenced QUEUED -> EXPIRED
    // transition. When absent (e.g. a bare scheduler in a unit test), the
    // scheduler falls back to resolving the job as expired WITHOUT any
    // database write (documented legacy behaviour).
    this._expireJob = typeof expireJob === 'function' ? expireJob : null;
    this._now = typeof now === 'function' ? now : () => Date.now();
    this._queue = [];
    this._running = null;
    this._drainScheduled = false;
    this._nextSeq = 1;
    this._history = [];
    this._banner = MOCK_READINESS_BANNER;
    this._shuttingDown = false;
    this._shutdownReason = null;
  }

  /**
   * Enqueue a preparation job. Returns a job handle with an id and a promise
   * that resolves to the job outcome.
   *
   * @param {object} job - { preparation_id, generation, normalized_instruction, expires_at? }
   */
  enqueue(job) {
    if (this._shuttingDown) {
      // Scheduler is shutting down: accept no new preparation work.
      throw new PreparationSchedulerShutdownError('scheduler_shutting_down');
    }
    if (!job || typeof job !== 'object' || !job.preparation_id) {
      throw new TypeError('PreparationScheduler.enqueue: job with preparation_id required');
    }
    const id = `job-${this._nextSeq++}`;
    const entry = {
      job_id: id,
      preparation_id: job.preparation_id,
      generation: job.generation,
      normalized_instruction: job.normalized_instruction,
      expires_at: job.expires_at || (job.normalized_instruction && job.normalized_instruction.expires_at) || null,
      // Phase 4.8.5.5 (F-1): opaque ownership token passed through to the job
      // handler so it can fence its durable writes. Not interpreted here.
      fencing_token: job.fencing_token ?? null,
      state: SCHEDULER_JOB_STATES.PENDING,
      enqueued_at: this._now(),
      started_at: null,
      finished_at: null,
      outcome: null,
      error: null,
      seq: this._nextSeq - 1,
    };
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    entry._resolve = resolve;
    entry._reject = reject;

    this._queue.push(entry);
    this._scheduleDrain();
    return { job_id: id, promise, entry: this._publicEntry(entry) };
  }

  _publicEntry(entry) {
    return {
      job_id: entry.job_id,
      preparation_id: entry.preparation_id,
      generation: entry.generation,
      state: entry.state,
      enqueued_at: entry.enqueued_at,
      started_at: entry.started_at,
      finished_at: entry.finished_at,
      // Phase 4.9.3 F-02: never expose the raw internal preparation record (normalized_instruction,
      // original payload, idempotency_key, browser ids, owner/fencing/lease fields). Only an explicit
      // allowlist of public outcome diagnostics is projected from the job outcome.
      outcome: publicOutcome(entry.outcome),
      error: entry.error,
      seq: entry.seq,
    };
  }

  _scheduleDrain() {
    if (this._drainScheduled) return;
    this._drainScheduled = true;
    // Defer drain to microtask so callers can observe queue state before work.
    Promise.resolve().then(() => {
      this._drainScheduled = false;
      this._drain();
    });
  }

  _drain() {
    if (this._running) return; // one operation at a time
    if (this._shuttingDown) return; // no new work starts during shutdown
    while (this._queue.length > 0) {
      const entry = this._queue[0];
      if (entry.state === SCHEDULER_JOB_STATES.CANCELLED) {
        this._queue.shift();
        continue;
      }
      // Expiry check BEFORE processing. Phase 4.8.5.7 (F-A): the expiry must
      // be PERSISTED by the authoritative manager callback, never merely
      // resolved in memory while the DB row stays QUEUED.
      const now = this._now();
      if (entry.expires_at && Date.parse(entry.expires_at) <= now) {
        this._queue.shift();
        if (this._expireJob) {
          this._running = entry;
          entry.state = SCHEDULER_JOB_STATES.RUNNING;
          entry.started_at = now;
          Promise.resolve()
            .then(() => this._expireJob(
              {
                preparation_id: entry.preparation_id,
                generation: entry.generation,
                normalized_instruction: entry.normalized_instruction,
                expires_at: entry.expires_at,
                fencing_token: entry.fencing_token,
              },
              { now: this._now },
            ))
            .then((outcome) => {
              // The callback reports the authoritative outcome. Only a
              // confirmed persisted terminal expiry is reported as expired.
              const reported = outcome && typeof outcome === 'object' ? outcome : {};
              if (reported.expired === true) {
                this._finish(entry, SCHEDULER_JOB_STATES.EXPIRED, { ...reported, ready: false, expired: true, failure_reason: reported.failure_reason || 'preparation_expired' }, 'preparation_expired');
              } else if (reported.cancelled === true) {
                this._finish(entry, SCHEDULER_JOB_STATES.CANCELLED, { ...reported, ready: false, cancelled: true }, 'cancelled');
              } else {
                // Ownership lost / already terminal / callback could not persist
                // expiry: do NOT claim a successful database transition.
                this._finish(entry, SCHEDULER_JOB_STATES.COMPLETED, {
                  ready: false,
                  expired: reported.expired === true,
                  cancelled: reported.cancelled === true,
                  ownership_lost: true,
                  failure_reason: reported.failure_reason || reported.reason || 'expiry_not_persisted',
                  record: reported.record || null,
                }, null);
              }
            })
            .catch((err) => {
              // A callback failure must not silently claim successful expiry.
              this._finish(entry, SCHEDULER_JOB_STATES.FAILED, null, err && err.message ? err.message : String(err));
            })
            .finally(() => {
              this._running = null;
              this._scheduleDrain();
            });
          return; // one operation at a time; continue after the callback settles
        }
        // Legacy fallback (no authoritative callback): resolve as expired
        // in memory only. NOTE: no database write is performed here.
        this._finish(entry, SCHEDULER_JOB_STATES.EXPIRED, null, 'preparation_expired');
        continue;
      }
      // Run this job exclusively.
      this._queue.shift();
      this._running = entry;
      entry.state = SCHEDULER_JOB_STATES.RUNNING;
      entry.started_at = now;
      Promise.resolve()
        .then(() =>
          this._runJob(
            {
              preparation_id: entry.preparation_id,
              generation: entry.generation,
              normalized_instruction: entry.normalized_instruction,
              expires_at: entry.expires_at,
              fencing_token: entry.fencing_token,
            },
            { now: this._now },
          ),
        )
        .then((outcome) => {
          this._finish(entry, SCHEDULER_JOB_STATES.COMPLETED, outcome, null);
        })
        .catch((err) => {
          this._finish(entry, SCHEDULER_JOB_STATES.FAILED, null, err && err.message ? err.message : String(err));
        })
        .finally(() => {
          this._running = null;
          // Safely continue with the next queued job.
          this._scheduleDrain();
        });
      return; // exit loop; next job starts in finally
    }
  }

  _finish(entry, state, outcome, error) {
    entry.state = state;
    entry.finished_at = this._now();
    entry.outcome = outcome;
    entry.error = error;
    this._history.push(this._publicEntry(entry));
    if (this._history.length > 500) this._history.shift();
    if (state === SCHEDULER_JOB_STATES.COMPLETED) {
      entry._resolve(outcome);
    } else if (state === SCHEDULER_JOB_STATES.FAILED) {
      entry._reject(new Error(error || 'preparation_job_failed'));
    } else if (state === SCHEDULER_JOB_STATES.EXPIRED) {
      // Phase 4.8.5.7 (F-A): when the expire callback emitted a structured
      // outcome, propagate it (it carries the persisted record); otherwise use
      // the legacy marker.
      const marker = outcome && typeof outcome === 'object'
        ? outcome
        : { ready: false, expired: true, failure_reason: error };
      entry._resolve(marker);
    } else {
      // CANCELLED resolve with a structured marker (not an exception).
      entry._resolve({ ready: false, cancelled: true, expired: false, failure_reason: error });
    }
  }

  /**
   * Cancel a job if safe. A PENDING job can be cancelled; a RUNNING job cannot
   * be interrupted here (it will complete). Returns true if cancelled.
   */
  cancel(job_id) {
    const idx = this._queue.findIndex((e) => e.job_id === job_id);
    if (idx === -1) return false;
    const entry = this._queue[idx];
    if (entry.state !== SCHEDULER_JOB_STATES.PENDING) return false;
    entry.state = SCHEDULER_JOB_STATES.CANCELLED;
    this._queue.splice(idx, 1);
    this._finish(entry, SCHEDULER_JOB_STATES.CANCELLED, null, 'preparation_cancelled');
    return true;
  }

  /** Cancel all pending jobs whose preparation_id matches. */
  cancelByPreparation(preparation_id) {
    const targets = this._queue.filter((e) => e.preparation_id === preparation_id).map((e) => e.job_id);
    let n = 0;
    for (const id of targets) {
      if (this.cancel(id)) n += 1;
    }
    return n;
  }

  /**
   * Shutdown: stop accepting new work and deterministically cancel all
   * PENDING jobs. A RUNNING job is allowed to finish (it is a preparation
   * job only; it never purchases). Returns a summary.
   */
  shutdown(reason = 'shutdown') {
    this._shuttingDown = true;
    this._shutdownReason = reason;
    const cancelled = [];
    // Deterministically cancel all pending jobs.
    while (this._queue.length > 0) {
      const entry = this._queue.shift();
      if (entry.state === SCHEDULER_JOB_STATES.PENDING) {
        entry.state = SCHEDULER_JOB_STATES.CANCELLED;
        this._finish(entry, SCHEDULER_JOB_STATES.CANCELLED, null, 'scheduler_shutdown');
        cancelled.push(entry.job_id);
      }
    }
    return {
      shutting_down: true,
      reason,
      cancelled_pending: cancelled,
      still_running: this._running ? this._running.job_id : null,
    };
  }

  isShuttingDown() {
    return this._shuttingDown;
  }

  /** Wait until any currently running job completes (used during shutdown). */
  async waitForRunning() {
    for (;;) {
      if (!this._running) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }

  getStatus() {
    return {
      banner: this._banner,
      shutting_down: this._shuttingDown,
      pending: this._queue.length,
      running: this._running
        ? {
            job_id: this._running.job_id,
            preparation_id: this._running.preparation_id,
            started_at: this._running.started_at,
          }
        : null,
      queue: this._queue.map((e) => ({
        job_id: e.job_id,
        preparation_id: e.preparation_id,
        generation: e.generation,
        seq: e.seq,
        enqueued_at: e.enqueued_at,
      })),
      recent: this._history.slice(-20),
    };
  }

  /** Wait until the queue is fully drained (no pending, no running). */
  async drain() {
    for (;;) {
      if (this._queue.length === 0 && !this._running) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
}

export default PreparationScheduler;