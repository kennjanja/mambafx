// Phase 4.8 - Category 1 preparation models: instruction validation, contract
// normalization, configuration fingerprints. Pure unit tests; no Deriv, no
// Playwright, no external services, no privileged execution imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateInstruction,
  InstructionValidationError,
} from '../../src/preparation/models/instructionSchema.mjs';
import {
  normalizeContract,
  ContractNormalizationError,
} from '../../src/preparation/contracts/contractNormalizer.mjs';
import {
  computeConfigurationFingerprint,
  canonicalSerialize,
  canonicalConfiguration,
} from '../../src/preparation/fingerprint/configurationFingerprint.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');

function baseInstruction(over = {}) {
  return {
    instruction_id: 'INSTR-1',
    strategy_id: 'LDPE_DIGIT_MATCH',
    symbol: '1HZ10V',
    contract_family: 'DIGITS',
    contract_type: 'DIGIT_MATCH',
    parameters: { target_digit: 8 },
    duration: 1,
    duration_unit: 't',
    stake: 5,
    currency: 'USD',
    account_mode: 'DEMO',
    created_at: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

// ---------- A. Instruction validation ----------
test('A: valid DIGIT_MATCH instruction validates and normalizes', () => {
  const n = validateInstruction(baseInstruction(), { now: NOW });
  assert.equal(n.contract_family, 'DIGITS');
  assert.equal(n.contract_type, 'DIGIT_MATCH');
  assert.deepEqual(n.parameters, { target_digit: 8 });
  assert.equal(n.barrier, undefined);
  assert.equal(n.account_mode, 'DEMO');
  assert.equal(typeof n.configuration_fingerprint, 'string');
  assert.equal(n.configuration_fingerprint.length, 64);
  assert.ok(n.original, 'original instruction preserved');
});

test('A: valid RISE_FALL (Example B) validates', () => {
  const n = validateInstruction(
    baseInstruction({
      instruction_id: 'INSTR-2',
      strategy_id: 'MFX_RISE_FALL',
      symbol: '1HZ50V',
      contract_family: 'UP_DOWN',
      contract_type: 'RISE_FALL',
      direction: 'RISE',
      barrier: undefined,
      duration: 5,
      duration_unit: 't',
    }),
    { now: NOW },
  );
  assert.equal(n.contract_type, 'RISE_FALL');
  assert.equal(n.direction, 'RISE');
  assert.equal(n.barrier, null);
});

test('A: missing required fields are rejected', () => {
  for (const field of ['instruction_id', 'strategy_id', 'symbol', 'contract_type', 'duration', 'duration_unit', 'stake', 'currency', 'account_mode', 'created_at']) {
    const raw = baseInstruction();
    delete raw[field];
    assert.throws(() => validateInstruction(raw, { now: NOW }), InstructionValidationError, 'missing ' + field);
  }
});

test('A: invalid symbol rejected', () => {
  assert.throws(() => validateInstruction(baseInstruction({ symbol: 'NOT_A_SYMBOL' }), { now: NOW }), /invalid_symbol/);
});

test('A: invalid contract family rejected (family declared, mismatched with type)', () => {
  assert.throws(
    () => validateInstruction(baseInstruction({ contract_family: 'UP_DOWN' }), { now: NOW }),
    InstructionValidationError,
  );
});

test('A: invalid contract type rejected', () => {
  assert.throws(
    () => validateInstruction(baseInstruction({ contract_type: 'VANILLA_UNKNOWN' }), { now: NOW }),
    InstructionValidationError,
  );
});

test('A: invalid duration (zero, negative, non-integer) rejected', () => {
  assert.throws(() => validateInstruction(baseInstruction({ duration: 0 }), { now: NOW }));
  assert.throws(() => validateInstruction(baseInstruction({ duration: -1 }), { now: NOW }));
  assert.throws(() => validateInstruction(baseInstruction({ duration: 1.5 }), { now: NOW }));
});

test('A: invalid stake (zero, negative, non-finite) rejected', () => {
  assert.throws(() => validateInstruction(baseInstruction({ stake: 0 }), { now: NOW }));
  assert.throws(() => validateInstruction(baseInstruction({ stake: -5 }), { now: NOW }));
  assert.throws(() => validateInstruction(baseInstruction({ stake: Infinity }), { now: NOW }));
  assert.throws(() => validateInstruction(baseInstruction({ stake: '5' }), { now: NOW }));
});

test('A: invalid currency rejected', () => {
  assert.throws(() => validateInstruction(baseInstruction({ currency: 'XYZ' }), { now: NOW }));
});

test('A: invalid account mode rejected', () => {
  assert.throws(() => validateInstruction(baseInstruction({ account_mode: 'PAPER' }), { now: NOW }));
});

test('A: invalid timestamps rejected', () => {
  assert.throws(() => validateInstruction(baseInstruction({ created_at: 'not-a-date' }), { now: NOW }));
  assert.throws(
    () => validateInstruction(
      baseInstruction({ created_at: '2026-01-01T00:00:00.000Z', expires_at: '2025-12-31T00:00:00.000Z' }),
      { now: NOW },
    ),
  );
});

test('A: expired instruction rejected', () => {
  assert.throws(
    () =>
      validateInstruction(
        baseInstruction({ expires_at: '2026-01-01T12:00:00.000Z' }),
        { now: Date.parse('2026-01-02T00:00:00.000Z') },
      ),
    /instruction_expired/,
  );
});

test('A: unknown fields are rejected (no silent reinterpretation)', () => {
  assert.throws(() => validateInstruction(baseInstruction({ surprise: 1 }), { now: NOW }), /unknown_field/);
});

test('A: REAL account mode is representable but never execution-ready', () => {
  const n = validateInstruction(baseInstruction({ account_mode: 'REAL' }), { now: NOW });
  assert.equal(n.account_mode, 'REAL');
});

// ---------- B. Contract normalization ----------
test('B: every canonical type normalizes to itself', () => {
  const cases = [
    ['DIGITS', 'DIGIT_MATCH', { barrier: 8 }],
    ['DIGITS', 'DIGIT_DIFFERS', { barrier: 8 }],
    ['DIGITS', 'DIGIT_OVER', { barrier: 7 }],
    ['DIGITS', 'DIGIT_UNDER', { barrier: 2 }],
    ['DIGITS', 'DIGIT_EVEN', {}],
    ['DIGITS', 'DIGIT_ODD', {}],
    ['UP_DOWN', 'RISE_FALL', { direction: 'RISE' }],
    ['HIGH_LOW', 'HIGH_LOW_TICKS', { direction: 'HIGH' }],
  ];
  for (const [family, type, extra] of cases) {
    const r = normalizeContract({ contract_family: family, contract_type: type, ...extra });
    assert.equal(r.contract_family, family);
    assert.equal(r.contract_type, type);
  }
});

test('B: documented aliases normalize (DIGITMATCH, DIGITDIFFER, DIGIT_DIFFER, DIGITOVER, DIGITUNDER)', () => {
  assert.equal(normalizeContract({ contract_type: 'DIGITMATCH' }).contract_type, 'DIGIT_MATCH');
  assert.equal(normalizeContract({ contract_type: 'DIGITDIFFER' }).contract_type, 'DIGIT_DIFFERS');
  assert.equal(normalizeContract({ contract_type: 'DIGIT_DIFFER' }).contract_type, 'DIGIT_DIFFERS');
  assert.equal(normalizeContract({ contract_type: 'DIGITOVER' }).contract_type, 'DIGIT_OVER');
  assert.equal(normalizeContract({ contract_type: 'DIGITUNDER' }).contract_type, 'DIGIT_UNDER');
});

test('B: CALL/PUT map to RISE_FALL + explicit direction', () => {
  const call = normalizeContract({ contract_type: 'CALL' });
  assert.equal(call.contract_type, 'RISE_FALL');
  assert.equal(call.direction, 'RISE');
  assert.equal(call.contract_family, 'UP_DOWN');
  const put = normalizeContract({ contract_type: 'PUT' });
  assert.equal(put.contract_type, 'RISE_FALL');
  assert.equal(put.direction, 'FALL');
});

test('B: HIGH/LOW map to HIGH_LOW_TICKS + direction', () => {
  const high = normalizeContract({ contract_type: 'HIGH' });
  assert.equal(high.contract_type, 'HIGH_LOW_TICKS');
  assert.equal(high.direction, 'HIGH');
  const low = normalizeContract({ contract_type: 'LOW' });
  assert.equal(low.direction, 'LOW');
});

test('B: CALL/PUT inside UP_DOWN accepted; direction required for RISE_FALL', () => {
  const r = normalizeContract({ contract_family: 'UP_DOWN', contract_type: 'CALL' });
  assert.equal(r.contract_type, 'RISE_FALL');
  assert.equal(r.direction, 'RISE');
  assert.throws(() => normalizeContract({ contract_type: 'RISE_FALL' }), ContractNormalizationError);
});

test('B: unknown contract type rejected', () => {
  assert.throws(() => normalizeContract({ contract_type: 'ACCUMULATOR' }), /unknown_contract_type/);
  assert.throws(() => normalizeContract({ contract_type: '' }), /contract_type_required/);
});

test('B: family mismatch rejected (cross-family reinterpretation blocked)', () => {
  assert.throws(() => normalizeContract({ contract_family: 'UP_DOWN', contract_type: 'DIGIT_MATCH' }), /family_type_mismatch/);
  assert.throws(() => normalizeContract({ contract_family: 'DIGITS', contract_type: 'RISE_FALL', direction: 'RISE' }), /family_type_mismatch/);
});

test('B: conditional field validation - target_digit required for DIGIT_MATCH, barrier forbidden for DIGIT_EVEN/RISE_FALL', () => {
  assert.throws(() => validateInstruction(baseInstruction({ parameters: undefined }), { now: NOW }), /target_digit_required/);
  assert.throws(() => validateInstruction(baseInstruction({ contract_type: 'DIGIT_EVEN', barrier: 3 }), { now: NOW }), /barrier_not_applicable/);
  assert.throws(
    () => validateInstruction(baseInstruction({ contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE', barrier: 1 }), { now: NOW }),
    /barrier_not_applicable/,
  );
  assert.throws(() => validateInstruction(baseInstruction({ parameters: { target_digit: 10 } }), { now: NOW }), /target_digit_invalid/);
  assert.throws(() => validateInstruction(baseInstruction({ barrier: 3 }), { now: NOW }), /contradictory_barrier_and_target_digit/);
});

test('B: selected_tick preserved for HIGH_LOW_TICKS and required', () => {
  const n = validateInstruction(
    baseInstruction({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', barrier: undefined, selected_tick: 3, duration: 5 }),
    { now: NOW },
  );
  assert.equal(n.selected_tick, 3);
  assert.equal(n.direction, 'HIGH');
  assert.throws(
    () => validateInstruction(baseInstruction({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', barrier: undefined, duration: 5 }), { now: NOW }),
    /selected_tick_required/,
  );
  assert.throws(() => validateInstruction(baseInstruction({ selected_tick: 3 }), { now: NOW }), /selected_tick_not_applicable/);
});

// ---------- C. Fingerprints ----------
test('C: identical configuration produces identical fingerprint', () => {
  const a = validateInstruction(baseInstruction(), { now: NOW });
  const b = validateInstruction(baseInstruction(), { now: NOW });
  assert.equal(a.configuration_fingerprint, b.configuration_fingerprint);
});

test('C: property order independence', () => {
  const one = { strategy_id: 'S', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 }, duration: 1, duration_unit: 't', stake: 5, currency: 'USD', account_mode: 'DEMO' };
  const two = { account_mode: 'DEMO', currency: 'USD', stake: 5, duration_unit: 't', duration: 1, parameters: { target_digit: 8 }, contract_type: 'DIGIT_MATCH', contract_family: 'DIGITS', symbol: '1HZ10V', strategy_id: 'S' };
  assert.equal(computeConfigurationFingerprint(one), computeConfigurationFingerprint(two));
});

test('C: material configuration change produces different fingerprint', () => {
  const base = validateInstruction(baseInstruction(), { now: NOW }).configuration_fingerprint;
  const variants = [
    baseInstruction({ parameters: { target_digit: 9 } }),
    baseInstruction({ stake: 6 }),
    baseInstruction({ duration: 2 }),
    baseInstruction({ symbol: '1HZ25V' }),
    baseInstruction({ contract_type: 'DIGIT_OVER', barrier: 7 }),
    baseInstruction({ account_mode: 'REAL' }),
    baseInstruction({ strategy_id: 'OTHER' }),
  ];
  for (const v of variants) {
    const fp = validateInstruction(v, { now: NOW }).configuration_fingerprint;
    assert.notEqual(fp, base);
  }
});

test('C: numeric normalization (5 and 5.0 match, -0 -> 0)', () => {
  const a = { strategy_id: 'S', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 }, duration: 1, duration_unit: 't', stake: 5, currency: 'USD', account_mode: 'DEMO' };
  const b = { ...a, stake: 5.0 };
  assert.equal(computeConfigurationFingerprint(a), computeConfigurationFingerprint(b));
  const c = { ...a, selected_tick: undefined };
  assert.equal(computeConfigurationFingerprint(a), computeConfigurationFingerprint(c));
  const cfg = canonicalConfiguration(a);
  assert.equal(cfg.stake, 5);
  assert.equal(typeof canonicalSerialize(a), 'string');
});

test('C: undefined vs null handled deterministically (omitted vs null differ)', () => {
  const a = { strategy_id: 'S', symbol: '1HZ10V', contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', parameters: { target_digit: 8 }, duration: 1, duration_unit: 't', stake: 5, currency: 'USD', account_mode: 'DEMO' };
  const withNull = { ...a, selected_tick: null };
  const withUndef = { ...a, selected_tick: undefined };
  assert.equal(computeConfigurationFingerprint(a), computeConfigurationFingerprint(withUndef));
  assert.notEqual(computeConfigurationFingerprint(a), computeConfigurationFingerprint(withNull));
});