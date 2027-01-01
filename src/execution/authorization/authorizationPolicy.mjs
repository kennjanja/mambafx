// Phase 4 / 4.5.1 - Native instruction-scoped authorization policy.
// Ported from SAT `super_ai_trader/authorization.py` (M3 + Phase 17).
//
// This is the ONE authoritative authorization policy in MambaFX. It does not
// reimplement the single-use capability owned by the deduplicator; it gates
// minting it. It never connects to Deriv, never opens a browser, never places
// an order.
//
// Preserved SAT semantics:
//   * Startup is ALWAYS DISARMED. Persisted ARMED is evidence only, never
//     authority; load() ignores it as a grant source.
//   * Every arm/disarm bumps a monotonic generation. A grant records the
//     generation it was minted under, so disarm invalidates every outstanding
//     grant immediately.
//   * A grant is single-use, bound to one instruction_id + parameter
//     fingerprint, DEMO-only, expiry-bounded (never outlives the instruction or
//     MAX_GRANT_TTL), and memory-only (never durable).
//   * REAL account mode is refused (not_demo / account_mode_not_demo).
//   * Refusals are journaled through the existing append-only journal.
//   * permits_submission() is cheap, total and side-effect free (evaluated
//     inside the submission lock).
//   * Dispatched grants are never forgotten (a disarm can stop future work but
//     can never reclassify a possibly-dispatched attempt as not dispatched).

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

export const DISARMED = 'DISARMED';
export const ARMED = 'ARMED';

// A grant can never outlive this, even if the instruction expires later.
export const MAX_GRANT_TTL_MS = 5 * 60 * 1000;

// Journal event names (appended through the existing journal interface).
export const EV_ARMED = 'authorization_armed';
export const EV_DISARMED = 'authorization_disarmed';
export const EV_GRANTED = 'authorization_granted';
export const EV_REFUSED = 'authorization_refused';
export const EV_CONSUMED = 'authorization_consumed';

// Policy events are recorded against this stable anchor (the journal is
// instruction-keyed).
export const AUDIT_ANCHOR = 'SYSTEM_AUTHORIZATION';

export const AUTHORIZATION_EVIDENCE_FORMAT = 'sait-authorization-1';

export class AuthorizationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

const FINGERPRINT_FIELDS = Object.freeze([
  'instruction_id', 'prediction_id', 'symbol', 'contract_type',
  'selected_tick', 'stake', 'currency', 'duration', 'duration_unit',
  'account_mode', 'expires_at',
]);

/** Stable digest of the validated parameters authorization is bound to. */
export function instructionFingerprint(instruction) {
  const payload = FINGERPRINT_FIELDS.map((name) => {
    const value = instruction ? instruction[name] : undefined;
    return [name, value === undefined || value === null ? null : String(value)];
  });
  // Deterministic JSON (fields are in a fixed order already).
  const blob = JSON.stringify(payload);
  return createHash('sha256').update(blob, 'utf8').digest('hex');
}

/** Parse an ISO timestamp / Date / epoch-ms into a Date (UTC). Throws on invalid. */
export function parseTimestamp(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError('invalid date');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('invalid timestamp');
    return new Date(value);
  }
  const text = String(value).replace(/Z$/i, '+00:00');
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) throw new TypeError(`invalid timestamp: ${value}`);
  return d;
}

function toIso(d) { return new Date(d.getTime()).toISOString(); }

function newBootId() {
  return `${process.pid}-${Math.floor(Date.now() / 1000)}`;
}

// ---------------------------------------------------------------------------
// Phase 4.5.1 - grant provenance (authoritative policy instance only).
//
// Every grant the policy mints is recorded in a private WeakSet that is
// closed over by the policy instance. The set is unreachable from outside the
// constructor closure, so no caller can add to it, enumerate it or mark a
// synthetic / copied / reconstructed object as authoritative. Validation is
// always "identity is in this set", never a structural lookalike check.
//
// The set deliberately does NOT hold strong references: a caller that
// obtains a grant object CAN retain it (and the policy's outstanding-grant
// map still tracks it for admission and single-use), but a grant that was
// dropped/consumed/cancelled and then garbage collected can never be
// re-admitted even if its object is somehow replayed - the WeakSet entry is
// gone with it.
// ---------------------------------------------------------------------------
const GRANT_PROVENANCE = new WeakMap();
const GRANT_INTERNALS = new WeakMap();
// Phase 4.5.1 - owner-only control hand-off. ExecutionSafety strips the public
// privileged facade from the policy instance immediately after construction and
// keeps the returned closure locally; no other module can retrieve it.
const INTERNAL_ACCESS = new WeakMap();
// Public privileged control on the policy instance (primitive facade). A
// privileged owner removes this before publishing the instance so that external
// callers observe a fail-closed policy surface; the facade itself is retained
// only by the owner's closure.
const _PRIVILEGED = Symbol('priv');
const _HANDED_OFF = Symbol('handedoff');

// Fail-closed facade used once privileged control has been handed to the owner.
const FAIL_CLOSED_HANDOFF = Object.freeze({
  get state() { return DISARMED; },
  get isArmed() { return false; },
  get generation() { return 0; },
  status() { return { state: DISARMED, generation: 0, armed_at: null, armed_by: null, outstanding_grants: 0, boot_id: null }; },
  load() { return {}; },
  arm() { return false; },
  disarm() { return false; },
  authorize() { return null; },
  authorizeOperatorApproval() { return null; },
  permitsSubmission() { return false; },
  consume() { return false; },
  markDispatched() { return false; },
  hasDispatched() { return false; },
  isDispatchedGrant() { return false; },
  cancel() { return false; },
});

/**
 * Owner-only: take exclusive privileged control of a policy instance and
 * return the closure-bound control facade. The policy instance itself is
 * left behind with a fail-closed public surface (state reads remain safe).
 * Only ExecutionSafety calls this; the returned object is not exported.
 */
function handOffPrivilegedControl(policy) {
  if (!policy || (typeof policy !== 'object' && typeof policy !== 'function')) return null;
  const priv = INTERNAL_ACCESS.get(policy);
  if (!priv) return null;
  INTERNAL_ACCESS.delete(policy);
  Object.defineProperty(policy, _HANDED_OFF, { value: true, enumerable: false });
  // Replace the policy's public privileged methods with the fail-closed facade.
  // The instance's state/generation getters remain honest read-only status.
  for (const name of ['load', 'arm', 'disarm', 'authorize', 'authorizeOperatorApproval', 'permitsSubmission',
    'consume', 'markDispatched', 'hasDispatched', 'isDispatchedGrant', 'cancel', 'status']) {
    Object.defineProperty(policy, name, {
      value: (...args) => FAIL_CLOSED_HANDOFF[name](...args),
      enumerable: false, configurable: true, writable: false,
    });
  }
  Object.defineProperty(policy, 'isArmed', { get: () => false, configurable: true, enumerable: false });
  Object.defineProperty(policy, 'state', { get: () => DISARMED, configurable: true, enumerable: false });
  Object.defineProperty(policy, 'generation', { get: () => 0, configurable: true, enumerable: false });
  return priv;
}

function provenanceFor(policy) {
  let set = GRANT_PROVENANCE.get(policy);
  if (!set) {
    set = new WeakSet();
    GRANT_PROVENANCE.set(policy, set);
  }
  return set;
}
/** True only when `grant` was minted by THIS exact policy instance. */
function isAuthoritativeGrant(policy, grant) {
  if (!policy || (typeof policy !== 'object' && typeof policy !== 'function')) return false;
  if (!grant || typeof grant !== 'object') return false;
  const set = GRANT_PROVENANCE.get(policy);
  if (!set) return false;
  return set.has(grant);
}
/**
 * A single-use permission bound to exactly one instruction (memory-only).
 * The object is frozen and exposes only display fields + a structural
 * `matches` helper. Whether it is *authoritative* is decided solely by
 * GRANT_PROVENANCE on the minting policy - never by its shape.
 */
function makeGrant({ instructionId, generation, expiresAt, fingerprint, accountMode, capability, mode }) {
  const grant = {
    instruction_id: instructionId,
    generation,
    expires_at: expiresAt,
    fingerprint,
    account_mode: accountMode,
    mode,
    matches(instructionId2, fingerprint2) {
      return grant.instruction_id === instructionId2 && grant.fingerprint === fingerprint2;
    },
  };
  return Object.freeze(grant);
}
export class AuthorizationPolicy {
  // ------------------------------------------------------------ construction
  /**
   * @param {object} opts
   * @param {string} opts.statePath  Where the evidence record is written.
   * @param {object} [opts.journal]  Append-only journal (audit events).
   * @param {object} [opts.store]    Store (unused here except future evidence).
   * @param {() => (string|null)} [opts.accountModeChecker]
   * @param {() => Date} [opts.clock]
   * @param {object} opts.submissionLock  AUTHORITATIVE SubmissionLock. Bound at
   *   construction; ownership of this exact lock is required for
   *   permitsSubmission()/markDispatched(). If absent the boundary fails closed
   *   (no handle is ever accepted) - there is no install/override hook.
   */
  constructor(opts = {}) {
    if (!opts.statePath) throw new AuthorizationError('AuthorizationPolicy requires statePath');
    const statePath = String(opts.statePath);
    const journal = opts.journal || null;
    const store = opts.store || null;
    const accountModeChecker = typeof opts.accountModeChecker === 'function'
      ? opts.accountModeChecker
      : () => null;
    const clock = typeof opts.clock === 'function' ? opts.clock : () => new Date();
    const submissionLock = opts.submissionLock || null;
    // Phase 4.5.3: privileged control is delivered IN-ORBIT at construction time
    // to the trusted owner-supplied sink (ExecutionSafety). There is no exported
    // hand-off helper: the only way to obtain the control facade for a policy is
    // to be the caller that constructed that exact policy and passed the sink.
    // If no sink is supplied (unit tests / independent construction), the policy
    // keeps its normal public surface (still DISARMED until armed) - an
    // independently constructed policy is never the live authoritative one.
    const controlSink = typeof opts.controlSink === 'function' ? opts.controlSink : null;
    if (submissionLock !== null
      && (typeof submissionLock !== 'object' || typeof submissionLock.verifyOwnership !== 'function')) {
      throw new AuthorizationError('AuthorizationPolicy: submissionLock must be a SubmissionLock');
    }
    const self = this;
    const provenance = provenanceFor(this);
    const grantInternals = new WeakMap();
    GRANT_INTERNALS.set(this, grantInternals);
    // Phase 4.4.1 (C2): operator approval is DISABLED. There is no verifier
    // registration hook, no trust-token path and no constructor option that
    // changes this; authorizeOperatorApproval() fails closed unconditionally.
    let state = DISARMED;
    let generation = 0;
    let armedAt = null;
    let armedBy = null;
    // Outstanding grants, in memory only (instruction_id -> grant).
    const grants = new Map();
    // Grants whose submission boundary was crossed (possibly dispatched).
    const dispatched = new Map();
    // Instructions that already had a grant minted (process lifetime).
    const minted = new Map();
    const bootId = newBootId();
    // ---- private helpers (closure-scoped, not reachable from `this`) ----
    const ownsSubmissionLock = (lockHandle) => {
      if (!submissionLock) return false; // fail closed: no bound lock
      if (!lockHandle || typeof lockHandle !== 'object') return false;
      try { return submissionLock.verifyOwnership(lockHandle) === true; } catch { return false; }
    };
    const audit = (event, instructionId, detail) => {
      if (!journal || typeof journal.append !== 'function') return;
      try { journal.append(instructionId, event, 'AUTHORIZATION', detail); }
      catch { /* auditing must never break execution */ }
    };
    const readEvidence = () => {
      let raw;
      try { raw = readFileSync(statePath, 'utf8'); }
      catch { return {}; }
      try {
        const payload = JSON.parse(raw);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
        if (payload.format !== AUTHORIZATION_EVIDENCE_FORMAT) return {};
        return payload;
      } catch { return {}; }
    };
    const writeEvidence = () => {
      const payload = {
        format: AUTHORIZATION_EVIDENCE_FORMAT,
        state,
        generation,
        armed_at: armedAt,
        armed_by: armedBy,
        boot_id: bootId,
        written_at: toIso(clock()),
      };
      let temp = null;
      try {
        mkdirSync(dirname(statePath), { recursive: true });
        temp = `${statePath}.${process.pid}.${generation}.tmp`;
        writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
        renameSync(temp, statePath);
        temp = null;
      } catch {
        /* evidence write failure never modifies authorization state */
      } finally {
        if (temp) { try { unlinkSync(temp); } catch { /* ignore */ } }
      }
    };
    const refusalReason = (instruction, now, accountMode) => {
      if (state !== ARMED) return 'disarmed';
      const instructionId = instruction ? instruction.instruction_id : undefined;
      if (!instructionId) return 'missing_instruction_id';
      const declared = instruction ? instruction.account_mode : undefined;
      if (declared !== undefined && declared !== null && String(declared) !== 'DEMO') return 'not_demo';
      let mode;
      if (accountMode !== null && accountMode !== undefined) mode = accountMode;
      else {
        try { mode = accountModeChecker(); }
        catch { return 'account_mode_unverifiable'; }
      }
      if (mode !== 'DEMO') return 'account_mode_not_demo';
      const expiresRaw = instruction ? instruction.expires_at : undefined;
      if (expiresRaw === undefined || expiresRaw === null) return 'missing_expiry';
      let expires;
      try { expires = parseTimestamp(expiresRaw); }
      catch { return 'invalid_expiry'; }
      if (now.getTime() >= expires.getTime()) return 'expired';
      return null;
    };
    const grantExpiry = (instruction, now) => {
      const instructionExpiry = parseTimestamp(instruction.expires_at);
      const ttl = new Date(now.getTime() + MAX_GRANT_TTL_MS);
      return instructionExpiry.getTime() < ttl.getTime() ? instructionExpiry : ttl;
    };
    const internalsOf = (grant) => {
      const internals = grantInternals.get(grant);
      return internals || null;
    };
    // ---- private facade bound to the instance ----
    const privateFacade = Object.freeze({
      load() {
        state = DISARMED;
        grants.clear();
        minted.clear();
        const evidence = readEvidence();
        writeEvidence();
        return evidence;
      },
      get state() { return state; },
      get generation() { return generation; },
      get isArmed() { return state === ARMED; },
      status() {
        return {
          state,
          generation,
          armed_at: armedAt,
          armed_by: armedBy,
          outstanding_grants: grants.size,
          boot_id: bootId,
        };
      },
      arm(actor = 'operator') {
        if (state === ARMED) return true;
        generation += 1;
        state = ARMED;
        armedAt = toIso(clock());
        armedBy = String(actor).slice(0, 100);
        grants.clear();
        const gen = generation;
        writeEvidence();
        audit(EV_ARMED, AUDIT_ANCHOR, { generation: gen, actor });
        return true;
      },
      disarm(reason = 'operator') {
        const wasArmed = state === ARMED;
        generation += 1;
        state = DISARMED;
        armedAt = null;
        armedBy = null;
        const cleared = grants.size;
        grants.clear();
        // NOTE: dispatched is deliberately NOT cleared.
        const inFlight = dispatched.size;
        const gen = generation;
        writeEvidence();
        if (wasArmed) {
          audit(EV_DISARMED, AUDIT_ANCHOR, {
            generation: gen, reason, invalidated_grants: cleared, possibly_dispatched: inFlight,
          });
        }
        return true;
      },
      authorize(instruction, capabilityFactory, now = null, accountMode = null) {
        const nowDate = now ? parseTimestamp(now) : clock();
        const instructionId = instruction ? instruction.instruction_id : undefined;
        const fingerprint = instructionFingerprint(instruction);
        let refusal = refusalReason(instruction, nowDate, accountMode);
        const gen = generation;
        if (!refusal) {
          if (grants.has(instructionId)) refusal = 'grant_already_outstanding';
          else if (minted.has(instructionId)) refusal = 'authorization_already_used';
        }
        let grant = null;
        if (!refusal) {
          const capability = typeof capabilityFactory === 'function'
            ? capabilityFactory(instructionId) : null;
          if (capability === null || capability === undefined) {
            refusal = 'capability_refused';
          } else {
            const expires = grantExpiry(instruction, nowDate);
            grant = makeGrant({
              instructionId,
              generation: gen,
              expiresAt: expires,
              fingerprint,
              accountMode: String(instruction.account_mode ?? ''),
              capability,
              mode: 'autonomous',
            });
            provenance.add(grant);
            grantInternals.set(grant, Object.freeze({
              instruction_id: instructionId,
              generation: gen,
              expires_at: expires,
              fingerprint,
              account_mode: String(instruction.account_mode ?? ''),
              mode: 'autonomous',
              capability,
              consumed: { value: false },
            }));
            grants.set(instructionId, grant);
            minted.set(instructionId, gen);
          }
        }
        if (refusal) {
          audit(EV_REFUSED, instructionId ?? null, {
            reason: refusal, generation: gen,
            account_mode: instruction ? instruction.account_mode ?? null : null,
          });
          return null;
        }
        audit(EV_GRANTED, instructionId, {
          generation: gen, expires_at: toIso(grant.expires_at),
          fingerprint,
        });
        return grant;
      },
      authorizeOperatorApproval(instruction) {
        const instructionId = instruction ? instruction.instruction_id : undefined;
        audit(EV_REFUSED, instructionId ?? null, {
          reason: 'operator_approval_disabled', generation, mode: 'operator',
          account_mode: instruction ? instruction.account_mode ?? null : null,
        });
        return null;
      },
      permitsSubmission(grant, lockHandle = null, now = null) {
        if (!grant) return false;
        // 1. provenance: must be an unmodified grant minted by THIS policy.
        if (!provenance.has(grant)) return false;
        const internals = internalsOf(grant);
        if (!internals) return false;
        // 2. live ownership of the construction-bound SubmissionLock.
        if (!ownsSubmissionLock(lockHandle)) return false;
        // 3. operator-mode grants are never minted (approval disabled); fail closed.
        if (internals.mode === 'operator') return false;
        let nowDate;
        try { nowDate = now ? parseTimestamp(now) : clock(); } catch { return false; }
        if (state !== ARMED) return false;
        if (internals.generation !== generation) return false;
        if (nowDate.getTime() >= internals.expires_at.getTime()) return false;
        if (internals.consumed.value) return false;
        const outstanding = grants.get(internals.instruction_id);
        if (outstanding !== grant) return false;
        return true;
      },
      markDispatched(grant, lockHandle = null) {
        if (!grant) return false;
        if (!provenance.has(grant)) return false;
        const internals = internalsOf(grant);
        if (!internals) return false;
        if (!ownsSubmissionLock(lockHandle)) return false;
        if (internals.mode === 'operator') return false;
        if (internals.generation !== generation) return false;
        if (state !== ARMED) return false;
        if (internals.consumed.value) return false;
        const outstanding = grants.get(internals.instruction_id);
        if (outstanding !== grant) return false;
        dispatched.set(internals.instruction_id, grant);
        return true;
      },
      consume(grant, instructionId, fingerprint) {
        if (!grant) return false;
        if (!provenance.has(grant)) return false;
        const internals = internalsOf(grant);
        if (!internals) return false;
        if (internals.instruction_id !== instructionId) return false;
        if (internals.fingerprint !== fingerprint) return false;
        if (internals.consumed.value) return false;
        const current = grants.get(instructionId);
        if (current !== grant) return false;
        grants.delete(instructionId);
        let consumed;
        const capability = internals.capability;
        if (typeof capability === 'function') consumed = Boolean(capability());
        else consumed = capability !== null && capability !== undefined;
        if (consumed) {
          internals.consumed.value = true;
          audit(EV_CONSUMED, instructionId, { generation: internals.generation });
        }
        return consumed;
      },
      hasDispatched(instructionId) { return dispatched.has(instructionId); },
      isDispatchedGrant(grant) {
        if (!grant) return false;
        if (!provenance.has(grant)) return false;
        const internals = internalsOf(grant);
        if (!internals) return false;
        return dispatched.get(internals.instruction_id) === grant;
      },
      cancel(instructionId) { grants.delete(instructionId); },
    });
    // Also expose the private facade under a non-enumerable, non-obvious key
    // Owner-only control delivery: the privileged control facade is kept ONLY in
    // the module-level WeakMap (not as an own property of the instance), so no
    // caller can read it off the policy object. If the trusted owner supplied a
    // construction-time controlSink (ExecutionSafety), hand the facade over now
    // and replace the public surface with a fail-closed facade. There is no
    // exported hand-off helper (Phase 4.5.3).
    INTERNAL_ACCESS.set(this, privateFacade);
    if (controlSink) {
      const handed = handOffPrivilegedControl(this);
      if (handed) controlSink(handed);
    }
  }
  // ------------------------------------------------------------ public surface
  get state() { return this._activeControl().state; }
  get generation() { return this._activeControl().generation; }
  get isArmed() { return this._activeControl().isArmed; }
  status() { return this._activeControl().status(); }
  load() { return this._activeControl().load(); }
  arm(actor = 'operator') { return this._activeControl().arm(actor); }
  disarm(reason = 'operator') { return this._activeControl().disarm(reason); }
  authorize(instruction, capabilityFactory, now = null, accountMode = null) {
    return this._activeControl().authorize(instruction, capabilityFactory, now, accountMode);
  }
  /**
   * Operator approval is DISABLED (Phase 4.4.1 / C2 / 4.5.1). Always null.
   */
  // eslint-disable-next-line no-unused-vars
  authorizeOperatorApproval(instruction, capabilityFactory, now = null, accountMode = null, operatorProof = null) {
    return this._activeControl().authorizeOperatorApproval(instruction);
  }
  /**
   * Final gate, evaluated INSIDE the submission lock. Requires a grant minted
   * by THIS policy (WeakSet provenance) and a live ownership handle of the
   * construction-bound SubmissionLock. There is no install/override hook.
   */
  permitsSubmission(grant, lockHandle = null, now = null) {
    return this._activeControl().permitsSubmission(grant, lockHandle, now);
  }
  consume(grant, instructionId, fingerprint) {
    return this._activeControl().consume(grant, instructionId, fingerprint);
  }
  markDispatched(grant, lockHandle = null) {
    return this._activeControl().markDispatched(grant, lockHandle);
  }
  hasDispatched(instructionId) { return this._activeControl().hasDispatched(instructionId); }
  isDispatchedGrant(grant) { return this._activeControl().isDispatchedGrant(grant); }
  cancel(instructionId) { return this._activeControl().cancel(instructionId); }
  /** Resolve the live private facade only while this policy is not handed off. */
  _activeControl() {
    if (this[_HANDED_OFF]) return FAIL_CLOSED_HANDOFF;
    return INTERNAL_ACCESS.get(this) || FAIL_CLOSED_HANDOFF;
  }
}
export default AuthorizationPolicy;
