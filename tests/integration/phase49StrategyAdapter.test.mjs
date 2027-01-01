// Phase 4.9 (Workstream C) - Strategy-to-Preparation instruction adapter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adaptStrategyPrediction, deriveInstructionId, submitStrategyPrediction, isLegacyContractAlias } from '../../src/integration/preparationInstructionAdapter.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const FUT = new Date(NOW + 60000).toISOString();
const PAST = new Date(NOW - 60000).toISOString();

function base(over = {}) {
  return { strategy_id: 'sos-sow', prediction_id: 'pred-1', symbol: '1HZ10V', contract_type: 'DIGIT_MATCH', barrier: 8, duration: 1, duration_unit: 't', stake: 1, currency: 'USD', account_mode: 'DEMO', created_at: new Date(NOW).toISOString(), expires_at: FUT, ...over };
}
function adapt(over = {}, opts = { now: NOW }) { return adaptStrategyPrediction(base(over), opts); }

test('C1: digit families adapt (DIGIT_MATCH, DIGIT_DIFFERS, DIGIT_OVER, DIGIT_UNDER, DIGIT_EVEN, DIGIT_ODD)', () => {
  const cases = [
    ['DIGIT_MATCH', { barrier: 8 }], ['DIGIT_DIFFERS', { barrier: 3 }],
    ['DIGIT_OVER', { barrier: 4 }], ['DIGIT_UNDER', { barrier: 5 }],
    ['DIGIT_EVEN', {}], ['DIGIT_ODD', {}],
  ];
  for (const [type, extra] of cases) {
    const r = adapt({ contract_type: type, barrier: undefined, ...extra });
    assert.equal(r.ok, true, `${type} must adapt: ${r.code || ''}`);
    assert.equal(r.instruction.contract_type, type);
    assert.equal(r.instruction.direction, null, 'digits must not carry a direction');
  }
});

test('C2: RISE_FALL adapts with CALL->RISE, PUT->FALL, RISE->RISE, FALL->FALL', () => {
  for (const [alias, dir] of [['CALL', 'RISE'], ['PUT', 'FALL'], ['RISE', 'RISE'], ['FALL', 'FALL']]) {
    const r = adapt({ contract_type: alias, barrier: undefined, direction: undefined });
    assert.equal(r.ok, true, `${alias} must adapt`);
    assert.equal(r.instruction.contract_family, 'UP_DOWN');
    assert.equal(r.instruction.contract_type, 'RISE_FALL');
    assert.equal(r.instruction.direction, dir, `${alias} -> ${dir}`);
  }
});

test('C3: RISE_FALL canonical with explicit direction', () => {
  const r = adapt({ contract_type: 'RISE_FALL', barrier: undefined, direction: 'RISE' });
  assert.equal(r.ok, true);
  assert.equal(r.instruction.direction, 'RISE');
});

test('C4: HIGH_LOW_TICKS adapts with HIGH/LOW aliases and selected_tick preserved', () => {
  for (const [alias, dir] of [['HIGH', 'HIGH'], ['LOW', 'LOW']]) {
    const r = adapt({ contract_type: alias, barrier: undefined, direction: undefined, selected_tick: 2 });
    assert.equal(r.ok, true, `${alias} must adapt`);
    assert.equal(r.instruction.contract_family, 'HIGH_LOW');
    assert.equal(r.instruction.direction, dir);
    assert.equal(r.instruction.selected_tick, 2);
  }
});

test('C5: HIGH_LOW_TICKS without selected_tick is rejected (never invented)', () => {
  const r = adapt({ contract_type: 'HIGH_LOW_TICKS', barrier: undefined, direction: 'HIGH' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'selected_tick_required');
});

test('C6: legacy aliases are recognized', () => {
  for (const a of ['DIGITMATCH', 'DIGITDIFFER', 'DIGITOVER', 'DIGITUNDER', 'CALL', 'PUT', 'RISE', 'FALL', 'HIGH', 'LOW']) {
    assert.equal(isLegacyContractAlias(a), true, a);
  }
});

test('C7: contradictory contract/direction combination is rejected', () => {
  const r = adapt({ contract_type: 'CALL', barrier: undefined, direction: 'FALL' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'direction_conflict');
});

test('C8: digit contract with a direction is rejected', () => {
  const r = adapt({ contract_type: 'DIGIT_MATCH', barrier: 8, direction: 'RISE' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'direction_not_applicable');
});

test('C9: missing, malformed or past expiry is rejected', () => {
  assert.equal(adapt({ expires_at: undefined }).code, 'expires_at_required');
  assert.equal(adapt({ expires_at: 'not-a-date' }).code, 'invalid_expires_at');
  assert.equal(adapt({ expires_at: PAST }).code, 'instruction_expired');
});

test('C10: deterministic instruction ID (same prediction -> same id; different -> different)', () => {
  const a = adapt({}).instruction.instruction_id;
  const b = adapt({}).instruction.instruction_id;
  assert.equal(a, b, 'repeated delivery must yield the same instruction id');
  assert.ok(a.startsWith('mfxp-'));
  const c = adapt({ barrier: 9 }).instruction.instruction_id;
  assert.notEqual(a, c, 'different prediction (barrier) must yield a different id');
  const d = adapt({ prediction_id: 'pred-2' }).instruction.instruction_id;
  assert.notEqual(a, d, 'different prediction identity must yield a different id');
  const e = adapt({ symbol: 'R_100', barrier: undefined, contract_type: 'DIGIT_EVEN' }).instruction.instruction_id;
  assert.notEqual(a, e, 'different symbol/contract must not collide');
});

test('C11: deriveInstructionId is stable and uses no random/time values', () => {
  const parts = { symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: '', barrier: 8, selected_tick: undefined, prediction_id: 'x', epoch: 1 };
  assert.equal(deriveInstructionId(parts), deriveInstructionId(parts));
});

test('C12: malformed values and unsupported families are rejected', () => {
  assert.equal(adapt({ stake: -1 }).ok, false);
  assert.equal(adapt({ duration: 0 }).ok, false);
  assert.equal(adapt({ currency: 'EUR' }).ok, false);
  assert.equal(adapt({ account_mode: 'LIVE' }).ok, false);
  const unsupported = adapt({ contract_type: 'MULTIPLIER', barrier: undefined });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.code, 'unknown_contract_type');
  const familyMismatch = adapt({ contract_family: 'UP_DOWN', contract_type: 'DIGIT_MATCH', barrier: 8 });
  assert.equal(familyMismatch.ok, false);
  assert.equal(familyMismatch.code, 'family_type_mismatch');
});

test('C13: submitStrategyPrediction delegates to the existing manager.requestPreparation and never authorizes', async () => {
  const calls = [];
  const manager = { requestPreparation: async (ins) => { calls.push(ins); return { ok: true, disposition: 'accepted' }; } };
  const r = await submitStrategyPrediction(manager, base(), { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].instruction_id, r.instruction.instruction_id);
  assert.equal(r.result.disposition, 'accepted');
});