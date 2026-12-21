/**
 * Phase 4.8.1 - Preparation subsystem lifecycle.
 *
 * Owns the single preparation database instance, initializes the schema, runs
 * RESTART INVALIDATION (persisted READY -> STALE) BEFORE any preparation
 * request can be accepted, and provides a safe shutdown that stops accepting
 * work, drains/cancels the queue and closes the database.
 *
 * Category 1 (preparation-only): NO dependency on ExecutionSafety,
 * authorizationPolicy, Playwright or any purchase pathway; does not touch the
 * execution database or journal.
 *
 * FAIL-CLOSED: if the preparation database cannot be opened/initialized, no
 * manager is returned and an explicit initialization failure is reported.
 * There is no silent fallback to in-memory records.
 *
 * Phase 4.8.5.5 (F-4): OPTIONAL startup recovery of orphaned ACTIVE records.
 * initializePreparationSubsystem remains SYNCHRONOUS: when `recoverOrphans:
 * true` is passed, the returned object carries a `recovery` promise which the
 * caller may await. Orphan recovery NEVER steals a record with a valid lease,
 * never requeues an expired record, never resurrects a terminal record, and
 * never marks anything READY without a fresh verification run.
 */
import { openPreparationDatabase, PreparationRepository } from '../persistence/preparationRepository.mjs';
import { PreparationManager } from '../manager/preparationManager.mjs';
import { resolveProductionReadinessVerifier } from '../readiness/productionReadinessGuard.mjs';

export class PreparationInitializationError extends Error {
  constructor(reason, cause) {
    super(reason);
    this.name = 'PreparationInitializationError';
    this.reason = reason;
    if (cause) this.cause = cause;
  }
}

/**
 * Initialize the preparation subsystem.
 *
 * @param {object} opts
 * @param {string} opts.dbPath
 * @param {object} [opts.readinessVerifier]
 * @param {() => number} [opts.now]
 * @param {string} [opts.ownerId]
 * @param {number} [opts.leaseTtlMs]
 * @param {number} [opts.leaseRenewMs]
 * @param {boolean} [opts.recoverOrphans] - run orphan recovery on startup
 */
export function initializePreparationSubsystem(opts = {}) {
  const { dbPath, readinessVerifier, now, ownerId, leaseTtlMs, leaseRenewMs, recoverOrphans, mode, mockInjection } = opts;
  if (!dbPath || typeof dbPath !== 'string') {
    throw new PreparationInitializationError('preparation_db_path_required');
  }
  // Phase 4.9 (Workstream D): production mock-readiness protection.
  // The caller must EXPLICITLY declare a production runtime (opts.mode ===
  // 'production', as server.js does). Only then is the verifier resolved
  // through the guard: a missing verifier is UNAVAILABLE and a mock verifier
  // is REFUSED, and the manager rejects mock evidence. When mode is omitted
  // (isolated unit tests), the legacy contract is preserved: the manager's
  // built-in mock verifier remains available.
  const productionRuntime = mode === 'production';
  const verifierResolution = productionRuntime
    ? resolveProductionReadinessVerifier({ readinessVerifier, mockInjection, mode: 'production' })
    : { outcome: 'verifier', verifier: readinessVerifier, reason: null, mock_allowed: true };
  const effectiveVerifier = verifierResolution.verifier;
  const productionMode = productionRuntime === true;
  let db;
  try {
    db = openPreparationDatabase(dbPath);
  } catch (err) {
    throw new PreparationInitializationError('preparation_db_open_failed', err);
  }
  try {
    const repository = new PreparationRepository(db);
    // RESTART INVALIDATION MUST COMPLETE BEFORE THE MANAGER ACCEPTS REQUESTS.
    const nowMs = typeof now === 'function' ? now() : Date.now();
    const restartInvalidated = repository.invalidateReadyOnRestart({
      now: new Date(nowMs).toISOString(),
    });
    const manager = new PreparationManager({
      repository, readinessVerifier: effectiveVerifier, now, ownerId, leaseTtlMs, leaseRenewMs, productionMode,
    });

    // Phase 4.8.5.5 (F-4): optional startup recovery. The claim is atomic
    // (claimOrphanedActive) so two processes starting at once cannot both
    // recover the same record; the loser simply reports claim_lost.
    const recovery = recoverOrphans
      ? manager.recoverOrphanedPreparations({ now: nowMs }).catch((err) => ({
          discovered: 0,
          recovered: 0,
          skipped: 0,
          results: [{ recovered: false, reason: 'recovery_error', message: err && err.message ? err.message : String(err) }],
        }))
      : Promise.resolve({ discovered: 0, recovered: 0, skipped: 0, results: [], not_requested: true });

    let closed = false;
    async function close(reason = 'shutdown') {
      if (closed) return { already_closed: true };
      closed = true;
      let shutdownResult;
      try {
        shutdownResult = await manager.close(reason);
      } catch (err) {
        shutdownResult = { error: err && err.message ? err.message : String(err) };
      }
      try {
        await recovery;
      } catch { /* recovery already maps its own errors */ }
      try {
        db.close();
      } catch (err) {
        shutdownResult = { ...(shutdownResult || {}), close_error: err && err.message ? err.message : String(err) };
      }
      return shutdownResult;
    }

    return {
      manager,
      repository,
      db,
      restartInvalidated,
      recovery,
      initialized: true,
      readiness_verifier_outcome: productionRuntime ? verifierResolution.outcome : (readinessVerifier ? 'verifier' : 'mock_default'),
      readiness_verifier_reason: productionRuntime ? verifierResolution.reason : (readinessVerifier ? null : 'builtin_mock_unit_test_default'),
      readiness_verifier_unavailable: productionRuntime ? verifierResolution.outcome !== 'verifier' : false,
      close,
    };
  } catch (err) {
    try {
      if (db) db.close();
    } catch {
      /* ignore */
    }
    if (err instanceof PreparationInitializationError) throw err;
    throw new PreparationInitializationError('preparation_initialization_failed', err);
  }
}

export default initializePreparationSubsystem;
