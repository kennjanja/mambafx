/**
 * Phase 4.8.4 - Application-wide single-instance guard.
 *
 * Reuses the existing SingleInstanceGuard (src/execution/lifecycle/
 * singleInstance.mjs) rather than introducing a competing mechanism. Keyed on
 * the application data directory so that only one MambaFX instance may own the
 * preparation (and auth) databases at a time.
 *
 * NOTE: this is an application-level lock, independent of the execution
 * subsystem's own single-instance guard (different key/scope). It does not
 * touch ExecutionSafety or the execution store.
 */

import { resolve, normalize } from 'node:path';
import { SingleInstanceGuard } from '../execution/lifecycle/singleInstance.mjs';

export class ApplicationInstanceError extends Error {
  constructor(reason, cause) {
    super(reason);
    this.name = 'ApplicationInstanceError';
    this.reason = reason;
    if (cause) this.cause = cause;
  }
}

export function applicationInstanceKey(dataDir) {
  return `mambafx-app:${normalize(resolve(dataDir)).toLowerCase()}`;
}

export function createApplicationInstanceGuard({ dataDir, forceFallback = false } = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new ApplicationInstanceError('data_dir_required');
  }
  const key = applicationInstanceKey(dataDir);
  return new SingleInstanceGuard({
    key,
    lockFilePath: resolve(dataDir, 'mambafx-app.lock'),
    forceFallback,
  });
}