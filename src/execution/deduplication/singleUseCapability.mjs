// Phase 4 — Single-use execution capabilities.
//
// A capability is an in-memory, single-use token bound to one instruction_id.
// `authorizeAttempt` in the deduplicator produces an opaque capability object;
// the policy's grant wraps a `capabilityFactory` that the caller supplies
// (typically: (id) => dedup.authorizeAttempt(id) and a consume function).
//
// This module provides a small helper set that makes the "issue once, consume
// once" contract explicit and testable, and can be used as a `capabilityFactory`
// by AuthorizationPolicy without touching any purchase pathway.

export class SingleUseCapability {
  constructor(instructionId) {
    this.instructionId = instructionId;
    this._used = false;
  }
  /** Consume once. Returns true the first time, false thereafter. */
  consume() {
    if (this._used) return false;
    this._used = true;
    return true;
  }
  get used() { return this._used; }
}

export class SingleUseCapabilityRegistry {
  constructor() {
    this._byInstruction = new Map(); // instructionId -> SingleUseCapability
  }

  /** Issue a single-use capability for an instruction; null if already issued. */
  issue(instructionId) {
    if (!instructionId) return null;
    if (this._byInstruction.has(instructionId)) return null; // single-use: one per instruction
    const cap = new SingleUseCapability(instructionId);
    this._byInstruction.set(instructionId, cap);
    return cap;
  }

  /** Consume the capability for an instruction. Returns true once. */
  consume(instructionId) {
    const cap = this._byInstruction.get(instructionId);
    if (!cap) return false;
    return cap.consume();
  }

  /** Cancel an unconsumed capability (e.g. disarm/expiry). */
  cancel(instructionId) {
    this._byInstruction.delete(instructionId);
  }

  has(instructionId) {
    const cap = this._byInstruction.get(instructionId);
    return !!cap && !cap.used;
  }
}

export default SingleUseCapability;
