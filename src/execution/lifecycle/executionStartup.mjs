// Phase 4.2 / 4.5.3 - LEGACY lifecycle helper (RETIRED).
//
// Phase 4.5.1 moved the sole production lifecycle authority to serverStartup.mjs
// (bootstrapExecutionSubsystem / getExecutionReadiness / shutdownExecutionSubsystem).
// The Phase 4.5.2 audit found that the legacy startExecutionSubsystem() returned
// live { safety, guard } references - an alternative lifecycle path that could
// expose execution internals. No production or test module imported it.
//
// Phase 4.5.3 retires the unsafe API: this module remains only as a SAFE
// compatibility wrapper that never constructs a subsystem, never creates a
// second authoritative instance, and returns a frozen readiness-only snapshot.
// It exposes no safety, guard, policy, lock, repository, deduplicator or journal.
import { EXECUTION_READINESS } from './serverStartup.mjs';

const RETIRED_SNAPSHOT = Object.freeze({
  ok: false,
  readiness: EXECUTION_READINESS.NOT_READY,
  reason: 'legacy_lifecycle_retired',
  error: null,
  recovery: null,
});

/**
 * @deprecated Retired in Phase 4.5.3. Use bootstrapExecutionSubsystem() in
 * serverStartup.mjs (the sole authoritative lifecycle). This returns a frozen,
 * sanitized readiness-only snapshot and NEVER creates or exposes a subsystem.
 */
export async function startExecutionSubsystem() {
  return RETIRED_SNAPSHOT;
}

export default { startExecutionSubsystem, EXECUTION_READINESS };
