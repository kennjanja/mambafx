// Phase 4.4.1 / 4.5.1 - Native execution foundation barrel.
//
// One import surface for future phases. The authoritative AuthorizationPolicy
// is NOT exported (it is owned privately by ExecutionSafety), and there is NO
// operator-authenticator installation, registration or replacement API. Operator
// approval is DISABLED pending genuine human authentication (Phase 4.4.1 / C2):
// isOperatorApprovalEnabled() always returns false. This barrel does not connect
// to Playwright, Deriv, or any purchase pathway and grants no authorization.
//
// Phase 4.5.1: this barrel exports NO authority-bearing surface - it cannot be
// used to obtain the authoritative policy, the live ExecutionSafety lock /
// deduplicator / repository / journal, the privileged control facade, or the
// grant-provenance registry (grant provenance helpers are intentionally NOT
// exported). Startup is DISARMED, REAL execution is rejected, and no
// authorization is granted automatically.
export { State, ALLOWED_TRANSITIONS, TERMINAL_STATES, transition, isValidState, IllegalStateTransitionError } from './states.mjs';
// Safe, non-privileged authorization constants only - NOT the policy class.
export {
  instructionFingerprint, parseTimestamp,
  DISARMED, ARMED, MAX_GRANT_TTL_MS,
  EV_ARMED, EV_DISARMED, EV_GRANTED, EV_REFUSED, EV_CONSUMED, AUDIT_ANCHOR,
  AuthorizationError, AUTHORIZATION_EVIDENCE_FORMAT,
} from './authorization/authorizationPolicy.mjs';
export { ExecutionJournal, JournalEntry, JournalCorruptionError, validateEntry } from './journal/executionJournal.mjs';
export { openExecutionDatabase, SCHEMA_TABLES, inTransaction } from './persistence/executionDatabase.mjs';
export { ExecutionRepository } from './persistence/executionRepository.mjs';
export { ExecutionDeduplicator, DuplicateExecutionError } from './deduplication/executionDeduplicator.mjs';
export { SingleUseCapability, SingleUseCapabilityRegistry } from './deduplication/singleUseCapability.mjs';
export { SubmissionLock, createSubmissionLock } from './deduplication/submissionLock.mjs';
export {
  recoverInstructionState, isRecoverable, reconstructStatesFromJournal,
  detectInconsistencies, reconcileUncertainAttempt,
} from './recovery/journalRecovery.mjs';
export {
  verifiedDemoEvidence, verifiedDemoExecutionAttempts,
  verifiedDemoContractIds, verifiedDemoAttemptFor,
} from './recovery/journalProof.mjs';
export { recoverOnStartup } from './recovery/executionRecovery.mjs';
// Narrow trusted-owner interface (no policy class; no authenticator-install API).
export {
  ExecutionSafety, createExecutionSafety, READINESS,
  isOperatorApprovalEnabled,
} from './executionSafety.mjs';
