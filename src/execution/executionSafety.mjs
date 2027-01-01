// Phase 4.2 / 4.5.1 - Execution safety subsystem (single owner of the execution foundation).
//
// This is the trusted backend layer that owns:
//   * ONE AuthorizationPolicy (always DISARMED at startup);
//   * ONE ExecutionDeduplicator (authoritative);
//   * ONE ExecutionRepository + ExecutionJournal (isolated persistence);
//   * ONE SubmissionLock;
//   * the recovery barrier / readiness state.
//
// Phase 4.5.1 hardening:
//   * Execution-critical dependencies (policy control facade, submission lock,
//     repository, journal, deduplicator, recovery state, readiness) live in
//     genuine JavaScript PRIVATE FIELDS (#...). There is no _policy property
//     and no public getter for any execution internals.
//   * Ownership of the authoritative SubmissionLock is bound to the policy AT
//     CONSTRUCTION TIME. setOwnershipVerifier() no longer exists.
//   * Grants carry provenance recorded in a private WeakSet owned by the policy
//     instance; foreign / forged / copied / stale / reused grants are refused.
//   * Operator approval is DISABLED (Phase 4.4.1 / C2): no verified human
//     authentication or operator session exists. isOperatorApprovalEnabled()
//     always returns false and arm() / authorizeOperatorApproval() fail closed.
//
// It never contacts Deriv, never runs Playwright, never purchases.
import { AuthorizationPolicy } from './authorization/authorizationPolicy.mjs';
import { ExecutionDeduplicator } from './deduplication/executionDeduplicator.mjs';
import { SubmissionLock } from './deduplication/submissionLock.mjs';
import { ExecutionRepository } from './persistence/executionRepository.mjs';
import { ExecutionJournal } from './journal/executionJournal.mjs';
import { recoverOnStartup } from './recovery/executionRecovery.mjs';
export const READINESS = Object.freeze({
  READY: 'READY',
  NOT_READY: 'NOT_READY',
});
// Phase 4.4.1 (C2): the public authenticator-installation path was REMOVED.
// There is no exported or internal function that installs, registers or
// replaces an operator authenticator, and no module-private authenticator
// state exists. Operator approval is DISABLED until a separately authorized
// authentication architecture exists.
/**
 * Operator approval is DISABLED in MambaFX: no verified human authentication
 * or operator session mechanism exists. Always false. This is a read-only
 * capability check; there is no corresponding enable/install function.
 */
export function isOperatorApprovalEnabled() {
  return false;
}
/**
 * The single authoritative execution safety owner. All mutable execution state
 * is held in true private fields; nothing in this class exposes the policy,
 * lock, repository, journal, deduplicator or recovery internals.
 */
export class ExecutionSafety {
  #dbPath;
  #journalDir;
  #authStatePath;
  #accountModeChecker;
  #forceFallbackLock;
  // Private execution internals.
  #journal = null;
  #repository = null;
  #deduplicator = null;
  #submissionLock;
  // Closure-bound privileged control facade for the AuthorizationPolicy
  // (returned by handOffPrivilegedControl). The policy object itself is never
  // stored on a public property.
  #policyControl = null;
  #policyLoaded = false;
  #policyGeneration = 0;
  #ready = false;
  #readinessReason = 'not_initialized';
  #recovery = null;
  #initialized = false;
  constructor({ dbPath, journalDir, authStatePath, accountModeChecker, forceFallbackLock = false }) {
    this.#dbPath = dbPath;
    this.#journalDir = journalDir;
    this.#authStatePath = authStatePath;
    this.#accountModeChecker = typeof accountModeChecker === 'function' ? accountModeChecker : () => null;
    this.#forceFallbackLock = forceFallbackLock;
    this.#submissionLock = new SubmissionLock('execution-submission');
    // Phase 4.5.1: freeze the instance so no caller can replace own properties /
    // methods (e.g. safety.arm = () => true) or inject shadowing state. All real
    // state lives in private fields, which freeze() does not expose.
    Object.freeze(this);
  }
  /**
   * Build persistence, validate the journal and run recovery. Establishes
   * readiness ONLY if every critical safety check passes. Never arms.
   */
  async initializeAndRecover() {
    if (this.#initialized) return this.#recovery;
    this.#initialized = true;
    try {
      this.#journal = new ExecutionJournal(this.#journalDir, { forceFallbackLock: this.#forceFallbackLock });
      this.#repository = new ExecutionRepository(this.#dbPath);
      this.#deduplicator = new ExecutionDeduplicator(this.#repository, this.#journal);
      // Phase 4.5.1: construction-time lock binding. The authoritative
      // SubmissionLock instance is passed directly to the policy constructor;
      // there is no install/override hook afterwards.
      const policy = new AuthorizationPolicy({
        statePath: this.#authStatePath || `${this.#journalDir}.authorization_state.json`,
        journal: this.#journal,
        accountModeChecker: this.#accountModeChecker,
        submissionLock: this.#submissionLock,
        // Phase 4.5.3: receive privileged control of THIS policy at construction
        // time. No exported hand-off helper exists.
        controlSink: (control) => { this.#policyControl = control; },
      });
      // Phase 4.5.3: privileged control is delivered at construction time via
      // the controlSink option (there is no exported hand-off helper). The
      // policy object is left behind with a fail-closed public surface; only
      // this private field can drive the authoritative policy.
      if (!this.#policyControl) throw new Error('policy_control_handoff_failed');
      // Startup is ALWAYS DISARMED.
      this.#policyControl.load();
      this.#policyLoaded = true;
      this.#policyGeneration = this.#policyControl.generation;
    } catch (err) {
      this.#ready = false;
      this.#readinessReason = `persistence_init_failed:${err && err.message}`;
      this.#recovery = { ready: false, reason: 'persistence_init_failed', error: err && err.message };
      return this.#recovery;
    }
    // Journal integrity + recovery run under the cross-process journal lock
    // so recovery cannot race an append from another process.
    let integrity;
    let recovery;
    try {
      await this.#journal.withProcessLock(() => {
        integrity = this.#journal.integrityStatus();
        if (integrity.clean) {
          recovery = recoverOnStartup({ journal: this.#journal, store: this.#repository });
        }
      });
    } catch (err) {
      this.#ready = false;
      this.#readinessReason = `journal_lock_or_integrity_error:${err && err.message}`;
      this.#recovery = { ready: false, reason: 'journal_lock_or_integrity_error', error: err && err.message };
      return this.#recovery;
    }
    if (!integrity || !integrity.clean) {
      this.#ready = false;
      this.#readinessReason = 'journal_corrupt';
      this.#recovery = { ready: false, reason: 'journal_corrupt', integrity };
      return this.#recovery;
    }
    if (!recovery) {
      this.#ready = false;
      this.#readinessReason = 'recovery_not_run';
      this.#recovery = { ready: false, reason: 'recovery_not_run', integrity };
      return this.#recovery;
    }
    // Evaluate recovery findings.
    if (recovery.journal_clean === false) {
      this.#ready = false;
      this.#readinessReason = 'journal_corrupt';
      this.#recovery = { ready: false, reason: 'journal_corrupt', recovery };
      return this.#recovery;
    }
    if (Array.isArray(recovery.findings) && recovery.findings.some((f) => f && f.type === 'journal_corruption')) {
      this.#ready = false;
      this.#readinessReason = 'journal_corrupt';
      this.#recovery = { ready: false, reason: 'journal_corrupt', recovery };
      return this.#recovery;
    }
    if (Array.isArray(recovery.findings) && recovery.findings.some((f) => f && f.type === 'journal_store_state_mismatch')) {
      // Journal/database consistency cannot be established => fail closed.
      this.#ready = false;
      this.#readinessReason = 'journal_store_inconsistent';
      this.#recovery = { ready: false, reason: 'journal_store_inconsistent', recovery };
      return this.#recovery;
    }
    if (Array.isArray(recovery.uncertain_attempts) && recovery.uncertain_attempts.length > 0) {
      // Unresolved UNCERTAIN blocks readiness until separately authorized reconciliation.
      this.#ready = false;
      this.#readinessReason = 'unresolved_uncertain';
      this.#recovery = { ready: false, reason: 'unresolved_uncertain', recovery };
      return this.#recovery;
    }
    // All critical checks passed. Authorization is still DISARMED.
    this.#ready = true;
    this.#readinessReason = 'recovery_complete';
    this.#recovery = { ready: true, reason: 'recovery_complete', recovery };
    return this.#recovery;
  }
  isReady() { return this.#ready; }
  getReadinessReason() { return this.#readinessReason; }
  /** Read-only status (no policy object, no internals, no secrets). */
  getStatus() {
    const control = this.#policyControl;
    return {
      ready: this.#ready,
      readinessReason: this.#readinessReason,
      armed: control ? control.isArmed : false,
      authorizationState: control ? control.state : 'DISARMED',
      generation: control ? control.generation : 0,
      submissionLockHeld: this.#submissionLock.isLocked,
    };
  }
  /**
   * Operator approval is DISABLED (Phase 4.4.1 / C2). MambaFX has no verified
   * human authentication or operator session, so this ALWAYS returns null.
   * No caller-supplied proof, identity object, role or callback can establish
   * operator identity.
   */
  // eslint-disable-next-line no-unused-vars
  authorizeOperatorApproval(instruction, operatorProof = null, now = null, accountMode = null) {
    return null;
  }
  /**
   * Autonomous authorization (requires ARMED policy). Exposed for the future
   * controller but startup is DISARMED so this returns null until armed.
   */
  authorizeAutonomous(instruction, now = null, accountMode = null) {
    if (!this.#ready || !this.#policyControl) return null;
    const dedup = this.#deduplicator;
    const factory = (instructionId) => dedup.authorizeAttempt(instructionId);
    return this.#policyControl.authorize(instruction, factory, now, accountMode);
  }
  /** Final gate - must be called with live ownership of the authoritative lock. */
  permitsSubmission(grant, lockHandle = null, now = null) {
    if (!this.#ready || !this.#policyControl) return false;
    // The policy performs provenance + construction-bound lock ownership checks.
    return this.#policyControl.permitsSubmission(grant, lockHandle, now);
  }
  markDispatched(grant, lockHandle = null) {
    if (!this.#ready || !this.#policyControl) return false;
    return this.#policyControl.markDispatched(grant, lockHandle) === true;
  }
  consume(grant, instructionId, fingerprint) {
    if (!this.#policyControl) return false;
    return this.#policyControl.consume(grant, instructionId, fingerprint);
  }
  isConsumed(instructionId) {
    return this.#deduplicator ? this.#deduplicator.isConsumed(instructionId) : true;
  }
  /**
   * ARM is DISABLED (Phase 4.4.1 / C2). Without verified human authentication
   * no operator can arm execution authorization; this always returns false and
   * the policy remains DISARMED.
   */
  // eslint-disable-next-line no-unused-vars
  arm(actor, operatorProof = null) {
    return false;
  }
  disarm(reason = 'operator') {
    if (!this.#policyControl) return false;
    return this.#policyControl.disarm(reason);
  }
  shutdown() {
    this.#ready = false;
    try { if (this.#repository) this.#repository.close(); } catch { /* ignore */ }
  }
}
export function createExecutionSafety(opts) {
  return new ExecutionSafety(opts);
}
export default ExecutionSafety;
