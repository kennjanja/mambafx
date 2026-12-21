/**
 * Phase 4.8 - Category 1 preparation subsystem barrel.
 *
 * PREPARATION-ONLY. This barrel intentionally exports NO privileged execution
 * capability. It must never re-export ExecutionSafety, AuthorizationPolicy,
 * grants, capabilities, locks, Playwright or purchase adapters.
 *
 * PREPARATION READY != EXECUTION AUTHORIZED
 * PREPARATION READY != PURCHASE PERMISSION
 * PHASE 4.8 DOES NOT ENABLE TRADING
 */

export * from './contracts/contractRegistry.mjs';
export { normalizeContract, ContractNormalizationError, canonicalFamilyOf } from './contracts/contractNormalizer.mjs';
export {
  validateInstruction,
  InstructionValidationError,
  INSTRUCTION_FIELDS,
  isBarrierType,
} from './models/instructionSchema.mjs';
export {
  PREPARATION_STATES,
  ALLOWED_TRANSITIONS,
  TERMINAL_STATES,
  PREPARATION_RECORD_FIELDS,
  FORBIDDEN_RECORD_FIELDS,
  isValidTransition,
  assertValidTransition,
  assertRecordInvariants,
  PreparationRecordError,
} from './models/preparationRecord.mjs';
export {
  MATERIAL_FIELDS,
  canonicalConfiguration,
  canonicalSerialize,
  computeConfigurationFingerprint,
  fingerprintsEqual,
  FingerprintError,
} from './fingerprint/configurationFingerprint.mjs';
export {
  MOCK_READINESS_BANNER,
  READINESS_CHECKS,
  evaluateReadiness,
  createMockReadinessVerifier,
} from './readiness/readinessVerifier.mjs';
export {
  openPreparationDatabase,
  PreparationRepository,
  inTransaction,
  utcNow,
  withBusyRetry,
  PreparationConcurrencyError,
  isUniqueConstraintError,
  isBusyOrLockedError,
} from './persistence/preparationRepository.mjs';
// Phase 4.8.5.9 (LOW-1) NOTE: `PreparationRepository` is exported for lifecycle
// and test use. Its `admin*` methods (adminCancelNonTerminal, adminExpireRecord,
// adminUpdateStatus) and the legacy aliases are TRUSTED INTERNAL PRIMITIVES,
// not an authenticated operator interface, and no remote operator surface
// exists. They can NEVER publish READY / NOT_READY / FAILED or manufacture
// readiness evidence: READY is produced only by the owner-fenced
// updateStatusFenced() path after a verifier run.
export {
  PreparationScheduler,
  PreparationSchedulerShutdownError,
  SCHEDULER_JOB_STATES,
} from './scheduler/preparationScheduler.mjs';
export {
  PreparationManager,
  PreparationError,
  ACTIVE_PREPARATION_STATES,
  TERMINAL_PREPARATION_STATES,
} from './manager/preparationManager.mjs';
export {
  createPreparationRouter,
  PREPARATION_ROUTE_PREFIX,
} from './api/preparationRoutes.mjs';
export {
  initializePreparationSubsystem,
  PreparationInitializationError,
} from './lifecycle/preparationLifecycle.mjs';