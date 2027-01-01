// Phase 4.2 / 4.5.1 - Server bootstrap for the execution safety subsystem.
//
// Called by server.js (CommonJS) via dynamic import(). It:
//   1. acquires the single-instance guard (Windows named pipe);
//   2. initializes the execution safety subsystem (persistence + journal
//      validation + recoverOnStartup) ONLY when a persistence path is
//      explicitly configured (production stays DISABLED otherwise);
//   3. exposes a read-only readiness accessor for the server.
//
// Phase 4.5.1 hardening: bootstrapExecutionSubsystem() returns an IMMUTABLE,
// SANITIZED readiness snapshot only. It never returns live safety, guard,
// policy, lock, deduplicator, repository, database, journal or mutable state.
// The live execution state is held in module-private closure variables and is
// reachable only through getExecutionReadiness() (read-only) and
// shutdownExecutionSubsystem() (cleanup).
//
// It never arms execution, never contacts Deriv, never runs Playwright, never
// purchases. A recovery failure blocks execution readiness only - the server
// still serves market data / prediction.
import { resolve as pathResolve } from 'node:path';
import { createSingleInstanceGuard } from './singleInstance.mjs';
import { createExecutionSafety } from '../executionSafety.mjs';
export const EXECUTION_READINESS = Object.freeze({
  READY: 'READY',
  NOT_READY: 'NOT_READY',
  DISABLED: 'DISABLED',
});
// Module-private live state. Never exported, never returned from bootstrap.
let liveState = null;
/** Build an immutable sanitized readiness snapshot (no references to live state). */
function makeSnapshot({ ok, readiness, reason = null, error = null, recoverySummary = null }) {
  const snapshot = {
    ok: ok === true,
    readiness,
    reason: reason === undefined ? null : reason,
    error: error === undefined ? null : error,
    recovery: recoverySummary,
  };
  return Object.freeze(snapshot);
}
/**
 * Reduce a recovery result to a small, JSON-safe, non-authority summary.
 * Never includes arbitrary recovery objects, SQLite handles or journal data.
 */
function sanitizeRecoverySummary(ready, reason, recovery) {
  if (!recovery || typeof recovery !== 'object') return null;
  const source = ready === true && recovery.recovery && typeof recovery.recovery === 'object'
    ? recovery.recovery : recovery;
  const summary = {
    ready: ready === true,
    reason: typeof reason === 'string' ? reason : null,
    journal_clean: source.journal_clean === undefined ? null : source.journal_clean === true,
    instruction_count: Number.isInteger(source.instruction_count) ? source.instruction_count : null,
    uncertain_count: Array.isArray(source.uncertain_attempts) ? source.uncertain_attempts.length : null,
    finding_count: Array.isArray(source.findings) ? source.findings.length : null,
    retry_authorized: false,
  };
  return Object.freeze(summary);
}
/**
 * @param {object} opts
 * @param {string} [opts.instanceKey]
 * @param {object} [opts.persistence]   { dbPath, journalDir, authStatePath }
 * @param {string} [opts.lockFilePath]
 * @param {boolean} [opts.forceFallback]
 * @param {() => (string|null)} [opts.accountModeChecker]
 * @param {object} [opts.log]
 * @returns {Promise<object>} frozen sanitized readiness snapshot
 */
export async function bootstrapExecutionSubsystem(opts = {}) {
  if (liveState) return liveState.snapshot;
  const log = opts.log || console;
  const hasPersistence = Boolean(opts.persistence && opts.persistence.dbPath && opts.persistence.journalDir);
  // Phase 4.2: the single-instance guard protects the execution persistence/journal.
  // When persistence is DISABLED (default), there is no shared execution store
  // to guard, so the server runs normally (this also keeps tests independent).
  // Phase 4.4 (C3): normalize persistence paths before deriving the guard key
  // so equivalent Windows paths produce the same lock identity.
  if (hasPersistence) {
    opts = { ...opts, persistence: {
      ...opts.persistence,
      dbPath: pathResolve(opts.persistence.dbPath),
      journalDir: pathResolve(opts.persistence.journalDir),
      authStatePath: opts.persistence.authStatePath ? pathResolve(opts.persistence.authStatePath) : null,
    } };
  }
  let guard = null;
  if (hasPersistence) {
    guard = createSingleInstanceGuard({
      key: opts.instanceKey || ('exec:' + opts.persistence.dbPath),
      lockFilePath: opts.lockFilePath,
      forceFallback: opts.forceFallback,
    });
    try {
      await guard.acquire();
    } catch (err) {
      log.warn(`[execution] single-instance guard not acquired: ${err && err.message}`);
      const snapshot = makeSnapshot({
        ok: false, readiness: EXECUTION_READINESS.NOT_READY,
        reason: 'single_instance_unavailable', error: err && err.message,
      });
      liveState = { snapshot, safety: null, guard: null };
      return snapshot;
    }
  }
  if (!hasPersistence) {
    const snapshot = makeSnapshot({
      ok: true, readiness: EXECUTION_READINESS.DISABLED, reason: 'persistence_not_configured',
    });
    liveState = { snapshot, safety: null, guard };
    return snapshot;
  }
  try {
    const safety = createExecutionSafety({
      dbPath: opts.persistence.dbPath,
      journalDir: opts.persistence.journalDir,
      authStatePath: opts.persistence.authStatePath || null,
      accountModeChecker: opts.accountModeChecker,
      forceFallbackLock: opts.forceFallback,
    });
    const recovery = await safety.initializeAndRecover();
    if (!recovery.ready) {
      const reason = recovery.reason || 'recovery_failed';
      const snapshot = makeSnapshot({
        ok: false, readiness: EXECUTION_READINESS.NOT_READY, reason,
        recoverySummary: sanitizeRecoverySummary(false, reason, recovery),
      });
      liveState = { snapshot, safety, guard };
      return snapshot;
    }
    const snapshot = makeSnapshot({
      ok: true, readiness: EXECUTION_READINESS.READY,
      recoverySummary: sanitizeRecoverySummary(true, 'recovery_complete', recovery),
    });
    liveState = { snapshot, safety, guard };
    return snapshot;
  } catch (err) {
    log.warn(`[execution] startup failed: ${err && err.message}`);
    const snapshot = makeSnapshot({
      ok: false, readiness: EXECUTION_READINESS.NOT_READY,
      reason: 'startup_exception', error: err && err.message,
    });
    liveState = { snapshot, safety: null, guard: null };
    return snapshot;
  }
}
/** Read-only readiness snapshot for the server (no policy object, no secrets). */
// Phase 4.5.3: copy the safety status to a frozen, primitive-only object so a
// caller cannot mutate the returned readiness view (nor reach any live object).
function frozenSafetyStatus(safety) {
  if (!safety) return null;
  let raw;
  try { raw = safety.getStatus(); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const clean = {};
  for (const key of ['ready', 'readinessReason', 'armed', 'authorizationState', 'generation', 'submissionLockHeld']) {
    const v = raw[key];
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') clean[key] = v;
  }
  return Object.freeze(clean);
}
export function getExecutionReadiness() {
  if (!liveState) return Object.freeze({ readiness: EXECUTION_READINESS.NOT_READY, reason: 'not_bootstrapped', safety: null });
  return Object.freeze({
    readiness: liveState.snapshot.readiness,
    reason: liveState.snapshot.reason,
    safety: frozenSafetyStatus(liveState.safety),
  });
}
/** Release the single-instance guard and close the repository (shutdown). */
export function shutdownExecutionSubsystem() {
  if (!liveState) return;
  try { if (liveState.safety) liveState.safety.shutdown(); } catch { /* ignore */ }
  try { if (liveState.guard) liveState.guard.release(); } catch { /* ignore */ }
  liveState = null;
}
export default { bootstrapExecutionSubsystem, getExecutionReadiness, shutdownExecutionSubsystem, EXECUTION_READINESS };
