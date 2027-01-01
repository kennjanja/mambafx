// STEP 3 / Stage 2F -- MambaFX DIGITS + HIGH_LOW STEP 2 instruction production.
//
// Verifies the orchestrator validates and submits all three supported families
// (UP_DOWN/RISE_FALL, DIGITS/DIGIT_MATCH, HIGH_LOW/HIGH_LOW_TICKS) with strict
// family-specific parameters, deterministic identity, and NO purchase path.
import test, { after } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { validateSignal } = require('../../src/integration/satProxy.js');
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createPreparationOrchestrator,
  validatePrediction,
  configurationFingerprint,
  canonicalConfiguration,
  idempotencyKeyFor,
} from '../../src/integration/preparationOrchestrator.mjs';
import { SatInstructionClient, SUBMIT_RESULT } from '../../src/integration/satInstructionClient.mjs';
import { adaptStrategyPrediction } from '../../src/integration/preparationInstructionAdapter.mjs';
import { DedupStore } from '../../src/integration/satInstructionClient.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { createMockReadinessVerifier } from '../../src/preparation/readiness/readinessVerifier.mjs';

const NOW = Date.parse('2026-03-01T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const dirs = [];
after(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} } });
function tmp(prefix = 'mfx-2f-') { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; }

function pred(over = {}) {
  return {
    source: 'MAMBAFX', finalized: true, prediction_id: 'pred-2f-0001',
    strategy_id: 'MAMBAFX_5TICK_RUN', instruction_id: 'mfxp-22222222222222222222222222222222',
    symbol: '1HZ100V', direction: 'RISE', contract_family: 'UP_DOWN',
    contract_type: 'RISE_FALL', stake: 2, currency: 'USD', duration: 5,
    duration_unit: 't', account_mode: 'DEMO',
    created_at: iso(NOW - 1000), expires_at: iso(NOW + 60000), epoch: 1700000000,
    ...over,
  };
}

function mockFetch(status = 202, body = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, json: JSON.parse(init.body) });
    return { status, async json() { return body; } };
  };
  return { fetchImpl, calls };
}

function makeManager(t) {
  const dir = tmp();
  const db = openPreparationDatabase(join(dir, 'prep.sqlite'));
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({
    repository: repo,
    now: () => NOW,
    readinessVerifier: createMockReadinessVerifier((n) => ({
      symbol: n.symbol, contract_family: n.contract_family, contract_type: n.contract_type,
      direction: n.direction, barrier: n.barrier, selected_tick: n.selected_tick, parameters: n.parameters,
      duration: n.duration, duration_unit: n.duration_unit, stake: n.stake,
      currency: n.currency, account_mode: 'DEMO',
    })),
  });
  t.after(async () => { try { await manager.close(); } catch {} try { db.close(); } catch {} });
  return manager;
}

class RecordingClient extends SatInstructionClient {
  constructor(opts) { super(opts); this.bodies = []; }
  async _submitPayload(body) { this.bodies.push(body); return { status: 202, body: { instruction_id: body.instruction_id, state: 'VALIDATED' } }; }
}

test('validatePrediction accepts DIGITS/DIGIT_MATCH with strict digit + 1 tick + no direction', () => {
  const ok = validatePrediction(pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, duration_unit: 't', barrier: 5 }), { nowMs: NOW });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  for (const bad of [10, -1, 1.5, '5', true, null]) {
    const r = validatePrediction(pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, barrier: bad }), { nowMs: NOW });
    assert.equal(r.ok, false, `barrier ${JSON.stringify(bad)} should reject`);
  }
  assert.equal(validatePrediction(pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, barrier: 5, selected_tick: 2 }), { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction(pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: 'RISE', duration: 1, barrier: 5 }), { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction(pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 2, barrier: 5 }), { nowMs: NOW }).ok, false);
});

test('validatePrediction accepts HIGH_LOW/HIGH_LOW_TICKS with selected_tick 1-5 + 5 ticks', () => {
  const ok = validatePrediction(pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: 2 }), { nowMs: NOW });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  for (const bad of [0, 6, 1.5, '2', true, null]) {
    const r = validatePrediction(pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: bad }), { nowMs: NOW });
    assert.equal(r.ok, false, `tick ${JSON.stringify(bad)} should reject`);
  }
  assert.equal(validatePrediction(pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'RISE', duration: 5, selected_tick: 2 }), { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction(pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 4, selected_tick: 2 }), { nowMs: NOW }).ok, false);
});

test('validatePrediction still rejects unknown families and UP_DOWN legacy unchanged', () => {
  assert.equal(validatePrediction(pred({ contract_family: 'TURBO', contract_type: 'TOUCH' }), { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction(pred({ contract_family: 'DIGITS', contract_type: 'RISE_FALL', direction: null, duration: 1, barrier: 5 }), { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction(pred({ contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE', duration: 5 }), { nowMs: NOW }).ok, true);
  assert.equal(validatePrediction(pred({ contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'HIGH' }), { nowMs: NOW }).ok, false);
});

test('DIGITS and HIGH_LOW produce deterministic fingerprints + idempotency keys', () => {
  const dm = pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, parameters: { target_digit: 5 } });
  const hl = pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: 2 });
  const f1 = configurationFingerprint(canonicalConfiguration(dm));
  const f2 = configurationFingerprint(canonicalConfiguration({ ...dm }));
  assert.equal(f1, f2);
  assert.notEqual(f1, configurationFingerprint(canonicalConfiguration(hl)));
  // Idempotency is keyed on (strategy, prediction, instruction) — a different
  // instruction identity yields a different key for the same prediction.
  assert.notEqual(idempotencyKeyFor(dm), idempotencyKeyFor({ ...dm, instruction_id: 'mfxp-33333333333333333333333333333333' }));
  // U-1: canonical DIGIT_MATCH identity includes parameters.target_digit, so
  // distinct digits yield distinct fingerprints and identical digit material
  // remains deterministic.
  assert.notEqual(
    configurationFingerprint(canonicalConfiguration({ ...dm, parameters: { target_digit: 5 } })),
    configurationFingerprint(canonicalConfiguration({ ...dm, parameters: { target_digit: 6 } })),
  );
  assert.equal(
    configurationFingerprint(canonicalConfiguration({ ...dm, parameters: { target_digit: 5 } })),
    f1,
  );
  // UP_DOWN still normalizes CASE-INSENSITIVELY and HIGH_LOW keeps selected_tick.
  assert.equal(configurationFingerprint(canonicalConfiguration({ ...hl, symbol: '1hz100v' })),
               configurationFingerprint(canonicalConfiguration(hl)));
  assert.notEqual(configurationFingerprint(canonicalConfiguration(hl)),
                  configurationFingerprint(canonicalConfiguration({ ...hl, selected_tick: 4 })));
});

test('prepareAndSubmit DIGITS reaches SAT with parameters.target_digit and no top-level barrier', async (t) => {
  const manager = makeManager(t);
  const { fetchImpl, calls } = mockFetch(202, { instruction_id: 'mfxp-22222222222222222222222222222222', state: 'VALIDATED' });
  const client = new SatInstructionClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(40), enabled: true, timeoutMs: 2000, fetchImpl, dedupStore: new DedupStore(join(tmp(), 'dedup.json')) });
  const orch = createPreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });
  const res = await orch.prepareAndSubmit(pred({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, barrier: 5 }));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(calls.length, 1, "SAT received one submission: " + JSON.stringify(res));
  const body = calls[0].json;
  assert.equal(body.contract_family, 'DIGITS');
  assert.equal(body.contract_type, 'DIGIT_MATCH');
  assert.equal(body.parameters && body.parameters.target_digit, 5);
  assert.equal(body.barrier, undefined, 'SAT rejects a top-level barrier for DIGITS');
});

test('prepareAndSubmit HIGH_LOW reaches SAT with selected_tick + HIGH direction', async (t) => {
  const manager = makeManager(t);
  const { fetchImpl, calls } = mockFetch(202, { instruction_id: 'mfxp-22222222222222222222222222222222', state: 'VALIDATED' });
  const client = new SatInstructionClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(40), enabled: true, timeoutMs: 2000, fetchImpl, dedupStore: new DedupStore(join(tmp(), 'dedup.json')) });
  const orch = createPreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });
  const res = await orch.prepareAndSubmit(pred({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: 2, prediction_id: 'pred-2f-HL-0001', instruction_id: 'mfxp-44444444444444444444444444444444' }));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(calls.length, 1, JSON.stringify(res));
  const body = calls[0].json;
  assert.equal(body.contract_family, 'HIGH_LOW');
  assert.equal(body.selected_tick, 2);
  assert.equal(body.direction, 'HIGH');
});

test('submitPayload rejects a DIGITS direction contradiction before network', async () => {
  const client = new RecordingClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(40), enabled: true, fetchImpl: async () => ({ status: 202, json: async () => ({}) }) });
  const signal = { instruction_id: 'mfxp-22222222222222222222222222222222', prediction_id: 'pred-2f-0001', direction: null, contract_family: 'DIGITS', barrier: 5 };
  const r = await client.submitPayload(signal, { ...signal, contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: 'RISE', instruction_id: 'mfxp-22222222222222222222222222222222', prediction_id: 'pred-2f-0001' });
  assert.equal(r.result, SUBMIT_RESULT.REJECTED);
  assert.equal(r.code, 'invalid_direction');
  assert.equal(client.bodies.length, 0);
});


// ---- satProxy STEP 2 family-aware validation (Stage 2F) ----
function step2Base(over = {}) {
  return {
    instruction_id: 'mfxp-55555555555555555555555555555555', prediction_id: 'pred-2f-satproxy',
    strategy_id: 'S1', contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE',
    symbol: '1HZ100V', stake: 2, currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', created_at: iso(NOW - 1000), expires_at: iso(NOW + 60000),
    preparation_id: 'prep-2f-0001', idempotency_key: 'idem-2f-0001',
    configuration_fingerprint: 'a'.repeat(64),
    ...over,
  };
}

test('satProxy validateSignal accepts canonical DIGITS/DIGIT_MATCH (parameters.target_digit, 1 tick)', () => {
  const dm = step2Base({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, parameters: { target_digit: 5 } });
  const r = validateSignal(dm);
  assert.equal(r.ok, true, JSON.stringify(r));
  // string / out-of-range digit rejected
  assert.equal(validateSignal({ ...dm, parameters: { target_digit: '5' } }).error, 'invalid_target_digit');
  assert.equal(validateSignal({ ...dm, parameters: { target_digit: 10 } }).error, 'invalid_target_digit');
  // non-canonical top-level barrier rejected
  assert.equal(validateSignal({ ...dm, barrier: 5 }).error, 'unsupported_field_value');
  // wrong duration rejected
  assert.equal(validateSignal({ ...dm, duration: 2 }).error, 'invalid_duration');
});

test('satProxy validateSignal accepts HIGH_LOW/HIGH_LOW_TICKS (HIGH/LOW, tick 1-5, 5 ticks)', () => {
  const hl = step2Base({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: 2 });
  const r = validateSignal(hl);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(validateSignal({ ...hl, direction: 'RISE' }).error, 'invalid_direction');
  assert.equal(validateSignal({ ...hl, selected_tick: 6 }).error, 'invalid_selected_tick');
  assert.equal(validateSignal({ ...hl, duration: 3 }).error, 'invalid_duration');
});

test('satProxy validateSignal keeps UP_DOWN and unknown-family behavior', () => {
  assert.equal(validateSignal(step2Base()).ok, true);
  assert.equal(validateSignal(step2Base({ contract_family: 'TURBO', contract_type: 'TOUCH' })).error, 'unsupported_contract_family');
  assert.equal(validateSignal(step2Base({ contract_family: 'DIGITS', contract_type: 'RISE_FALL', direction: null, duration: 1, barrier: 5 })).error, 'unsupported_contract_type');
});


// ---------------------------------------------------------------------------
// STEP 3 U-1 / U-2 — canonical DIGIT_MATCH payload + digit-distinct fingerprints
// ---------------------------------------------------------------------------
test('U-2: MambaFX adapter emits canonical DIGIT_MATCH parameters.target_digit and no barrier/selected_tick', () => {
  const now = Date.now();
  const pred = {
    source: 'MAMBAFX', finalized: true, prediction_id: 'pred-u2-canon-1', strategy_id: 'S1',
    instruction_id: 'mfxp-u2-canon-1', symbol: '1HZ100V', direction: null,
    contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', barrier: 7,
    stake: 1, currency: 'USD', duration: 1, duration_unit: 't', account_mode: 'DEMO',
    created_at: new Date(now - 10000).toISOString(),
    expires_at: new Date(now + 120000).toISOString(),
  };
  const a = adaptStrategyPrediction(pred);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.instruction.contract_family, 'DIGITS');
  assert.equal(a.instruction.contract_type, 'DIGIT_MATCH');
  assert.deepEqual(a.instruction.parameters, { target_digit: 7 });
  assert.equal(Object.prototype.hasOwnProperty.call(a.instruction, 'barrier'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(a.instruction, 'selected_tick'), false);
});

test('U-1: Digit Match digits 0-9 produce distinct MambaFX fingerprints', () => {
  const fps = new Set();
  for (let d = 0; d <= 9; d += 1) {
    const base = step2Base({
      contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null,
      duration: 1, parameters: { target_digit: d },
    });
    fps.add(configurationFingerprint(canonicalConfiguration(base)));
  }
  assert.equal(fps.size, 10);
});
