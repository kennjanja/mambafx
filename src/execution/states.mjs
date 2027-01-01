// Phase 4 — Native execution state machine (ported from SAT `super_ai_trader/states.py`).
//
// Preserves the SAT State enum and the exact ALLOWED transition table so that
// any later execution controller applies the same lifecycle rules. This module
// is pure (no I/O) and imposes no purchase behaviour.

export const State = Object.freeze({
  RECEIVED: 'RECEIVED',
  VALIDATING: 'VALIDATING',
  VALIDATED: 'VALIDATED',
  CONNECTING_TO_DERIV: 'CONNECTING_TO_DERIV',
  VERIFYING_ACCOUNT: 'VERIFYING_ACCOUNT',
  CONFIGURING_CONTRACT: 'CONFIGURING_CONTRACT',
  VERIFYING_CONTRACT: 'VERIFYING_CONTRACT',
  SUBMITTING_ORDER: 'SUBMITTING_ORDER',
  VERIFYING_EXECUTION: 'VERIFYING_EXECUTION',
  EXECUTED: 'EXECUTED',
  RECONCILING: 'RECONCILING',
  REJECTED: 'REJECTED',
  FAILED: 'FAILED',
  EXECUTION_UNCERTAIN: 'EXECUTION_UNCERTAIN',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
});

// Exact SAT ALLOWED table (states.py). Any change here is a safety change.
export const ALLOWED_TRANSITIONS = Object.freeze({
  RECEIVED: Object.freeze(['VALIDATING', 'REJECTED', 'EXPIRED']),
  VALIDATING: Object.freeze(['VALIDATED', 'REJECTED', 'EXPIRED']),
  VALIDATED: Object.freeze(['CONNECTING_TO_DERIV', 'SUBMITTING_ORDER', 'CANCELLED', 'EXPIRED']),
  CONNECTING_TO_DERIV: Object.freeze(['VERIFYING_ACCOUNT', 'REJECTED', 'FAILED', 'CANCELLED']),
  VERIFYING_ACCOUNT: Object.freeze(['CONFIGURING_CONTRACT', 'REJECTED', 'FAILED']),
  CONFIGURING_CONTRACT: Object.freeze(['VERIFYING_CONTRACT', 'FAILED']),
  VERIFYING_CONTRACT: Object.freeze(['SUBMITTING_ORDER', 'REJECTED', 'FAILED']),
  SUBMITTING_ORDER: Object.freeze(['VERIFYING_EXECUTION', 'EXECUTION_UNCERTAIN', 'CANCELLED', 'FAILED']),
  VERIFYING_EXECUTION: Object.freeze(['EXECUTED', 'FAILED', 'EXECUTION_UNCERTAIN']),
  EXECUTION_UNCERTAIN: Object.freeze(['RECONCILING', 'CANCELLED']),
  RECONCILING: Object.freeze(['EXECUTED', 'FAILED', 'EXECUTION_UNCERTAIN']),
});

export const TERMINAL_STATES = Object.freeze(new Set([
  State.EXECUTED, State.REJECTED, State.FAILED,
  State.EXECUTION_UNCERTAIN, State.CANCELLED, State.EXPIRED,
]));

const KNOWN_STATES = new Set(Object.values(State));

export class IllegalStateTransitionError extends Error {
  constructor(from, to) {
    super(`Illegal state transition: ${from} -> ${to}`);
    this.name = 'IllegalStateTransitionError';
    this.from = from;
    this.to = to;
  }
}

/** Return `target` if the transition is allowed, otherwise throw like SAT. */
export function transition(current, target) {
  const allowed = ALLOWED_TRANSITIONS[current] || [];
  if (TERMINAL_STATES.has(current) || !allowed.includes(target)) {
    throw new IllegalStateTransitionError(current, target);
  }
  return target;
}

export function isValidState(value) {
  return KNOWN_STATES.has(value);
}
