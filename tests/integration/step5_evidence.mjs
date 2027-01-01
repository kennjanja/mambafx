// STEP 5 — test-only evidence helpers for the L4 simulated e2e (node side).
// Mirrors the Python `step5_audit` record shape. Never execution authority.
import crypto from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const LAYER_SIMULATED_E2E = 'L4';
export const LAYER_GENUINE_DEMO = 'L5';
export const RESULT_PASS = 'PASS';
export const RESULT_FAIL = 'FAIL';
export const RESULT_BLOCKED = 'BLOCKED';
export const EVIDENCE_SIMULATED = 'simulated';
export const EVIDENCE_GENUINE_DEMO = 'genuine_demo';

const FAMILY_CODES = { UP_DOWN: 'RF', RISE_FALL: 'RF', DIGITS: 'DM', DIGIT_MATCH: 'DM', HIGH_LOW: 'HL', HIGH_LOW_TICKS: 'HL' };

export function makeTestId(layer, family, seq) {
  const l = ['L1', 'L2', 'L3', 'L4', 'L5'].includes(String(layer).toUpperCase()) ? String(layer).toUpperCase() : 'L0';
  const f = FAMILY_CODES[String(family || '').toUpperCase()] || 'GEN';
  const n = String(Math.max(0, Number(seq) || 0)).padStart(2, '0');
  return `S5-${l}-${f}-${n}`;
}

export function makeTestRunId(testId) {
  return `s5test-${testId}-${crypto.randomBytes(6).toString('hex')}`;
}

export function buildSimulatedRecord({ testId, layer = LAYER_SIMULATED_E2E, family, contractType,
  instructionId, proposalId, purchaseId, contractId, lifecycle = [], settlement = null,
  feedbackVerification = null, recoveryOutcome = null, result = RESULT_PASS, failureReason = null,
  accountVerificationOutcome = 'UNAVAILABLE', preparationId = null, idempotencyKey = null, fingerprint = null }) {
  return {
    test_id: testId, test_run_id: makeTestRunId(testId), layer, evidence_kind: EVIDENCE_SIMULATED,
    contract_family: family, contract_type: contractType, account_mode: 'DEMO',
    account_verification_outcome: accountVerificationOutcome,
    preparation_id: preparationId, instruction_id: instructionId, idempotency_key: idempotencyKey,
    fingerprint, proposal_id: proposalId, purchase_id: purchaseId, contract_id: contractId,
    lifecycle_transitions: [...lifecycle], settlement_result: settlement,
    feedback_verification: feedbackVerification, recovery_outcome: recoveryOutcome,
    result, genuine_demo: false, failure_reason: failureReason,
    logs: [], created_at: new Date().toISOString(),
  };
}

export class Step5EvidenceSink {
  constructor(directory) { this.directory = directory; this._records = []; }
  add(r) { this._records.push(r); return r; }
  records() { return [...this._records]; }
  summarize() {
    const counts = {};
    for (const r of this._records) counts[r.result] = (counts[r.result] || 0) + 1;
    return { total: this._records.length, counts,
      genuine_demo_records: this._records.filter((r) => r.genuine_demo === true).length };
  }
  write(filename) {
    mkdirSync(this.directory, { recursive: true });
    const p = path.join(this.directory, filename);
    writeFileSync(p, JSON.stringify({ generated_at: new Date().toISOString(), summary: this.summarize(), records: this._records }, null, 2), 'utf8');
    return p;
  }
}
