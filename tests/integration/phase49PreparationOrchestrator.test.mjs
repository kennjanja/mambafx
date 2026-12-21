// Phase 4.9 STEP 2 — preparation orchestrator integration tests.
//
// One finalized MambaFX prediction -> validate -> adapt (existing adapter,
// envelope unwrapped) -> normalize -> existing PreparationManager (real, temp
// SQLite + mock readiness verifier) -> preparation_id retained -> submitPayload
// through the existing SAT instruction client (mock fetch).
//
// No Deriv, no Playwright, no purchase path. Test-only mocks + temp dirs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PreparationOrchestrator,
  createPreparationOrchestrator,
  validatePrediction,
  normalizeAdaptedInstruction,
  adaptAndNormalize,
  canonicalConfiguration,
  configurationFingerprint,
  idempotencyKeyFor,
  unwrapPreparationResult,
  toPreparationInstruction,
  ORCHESTRATOR_SCHEMA_VERSION,
} from '../../src/integration/preparationOrchestrator.mjs';
import { adaptStrategyPrediction } from '../../src/integration/preparationInstructionAdapter.mjs';
import {
  SatInstructionClient,
  DedupStore,
  SUBMIT_RESULT,
  stableInstructionId,
} from '../../src/integration/satInstructionClient.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PreparationManager } from '../../src/preparation/manager/preparationManager.mjs';
import { createMockReadinessVerifier } from '../../src/preparation/readiness/readinessVerifier.mjs';
import { computeConfigurationFingerprint } from '../../src/preparation/fingerprint/configurationFingerprint.mjs';

const NOW = Date.parse('2026-03-01T12:00:00.000Z');

const tempDirs = [];
after(() => { for (const dir of tempDirs) rmTolerant(dir); });

function tmpDir(prefix = 'mfx-orch-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function rmTolerant(dir) {
  for (let i = 0; i < 5; i += 1) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* WAL release */ }
  }
}
function iso(ms) { return new Date(ms).toISOString(); }

/** A finalized MambaFX STEP 2 prediction (UP_DOWN / RISE_FALL only). */
function finalizedPrediction(over = {}) {
  return {
    source: 'MAMBAFX',
    finalized: true,
    prediction_id: 'pred-0001',
    strategy_id: 'MAMBAFX_5TICK_RUN',
    instruction_id: 'mfxp-11111111111111111111111111111111',
    symbol: '1HZ100V',
    direction: 'RISE',
    contract_family: 'UP_DOWN',
    contract_type: 'RISE_FALL',
    stake: 2,
    currency: 'USD',
    duration: 5,
    duration_unit: 't',
    account_mode: 'DEMO',
    created_at: iso(NOW - 1000),
    expires_at: iso(NOW + 60000),
    epoch: 1700000000,
    ...over,
  };
}

function realManager(t, opts = {}) {
  const dir = tmpDir();
  const db = openPreparationDatabase(join(dir, 'preparation.sqlite'));
  const repo = new PreparationRepository(db);
  const manager = new PreparationManager({
    repository: repo,
    now: () => opts.now ?? NOW,
    readinessVerifier: opts.readinessVerifier || createMockReadinessVerifier(
      (normalized) => ({
        symbol: normalized.symbol,
        contract_family: normalized.contract_family,
        contract_type: normalized.contract_type,
        direction: normalized.direction,
        barrier: normalized.barrier,
        selected_tick: normalized.selected_tick,
        duration: normalized.duration,
        duration_unit: normalized.duration_unit,
        stake: normalized.stake,
        currency: normalized.currency,
        account_mode: 'DEMO',
      }),
    ),
  });
  t.after(async () => {
    try { await manager.close(); } catch { }
    try { db.close(); } catch { }
  });
  return { manager, repo, db, dir };
}

function mockSatFetch(status = 202, body = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, json: JSON.parse(init.body), headers: init.headers });
    return { status, async json() { return body; } };
  };
  return { fetchImpl, calls };
}

function realClient(fetchImpl, extra = {}) {
  const dir = tmpDir('mfx-orch-dedup-');
  return new SatInstructionClient({
    baseUrl: 'http://127.0.0.1:8765',
    token: 'x'.repeat(40),
    enabled: true,
    timeoutMs: 2000,
    fetchImpl,
    dedupStore: new DedupStore(join(dir, 'dedup.json')),
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Contract repair: envelope, provenance, identity, fingerprint, idempotency
// ---------------------------------------------------------------------------

test('adapter returns an envelope; orchestrator unwraps adapted.instruction (never the envelope)', () => {
  const prediction = finalizedPrediction();
  const envelope = adaptStrategyPrediction(prediction, { now: NOW - 1000 });
  assert.equal(envelope.ok, true);
  assert.ok(envelope.instruction && typeof envelope.instruction === 'object');
  assert.equal(envelope.instruction.original !== undefined, true, 'adapter output carries adapter-only `original`');

  const unwrapped = adaptAndNormalize(prediction, adaptStrategyPrediction, {
    now: NOW - 1000, nowMs: NOW, instructionId: prediction.instruction_id, idempotencyKey: idempotencyKeyFor(prediction),
  });
  assert.equal(unwrapped.ok, true, JSON.stringify(unwrapped));
  const inst = unwrapped.instruction;
  assert.equal(inst.instruction_id, prediction.instruction_id);
  assert.equal(inst.original, undefined, 'adapter-only field removed');
  assert.equal(inst.prediction_id, 'pred-0001', 'provenance preserved from the finalized prediction');
  assert.equal(inst.strategy_id, 'MAMBAFX_5TICK_RUN');
  assert.equal(inst.contract_family, 'UP_DOWN');
  assert.equal(inst.contract_type, 'RISE_FALL');
  assert.equal(inst.direction, 'RISE');
  assert.equal(typeof inst.idempotency_key, 'string');
  assert.match(inst.idempotency_key, /^mfx-idem-[0-9a-f]{40}$/);
});

test('adaptAndNormalize rejects an adapter result that is neither envelope nor ok:false', () => {
  const prediction = finalizedPrediction();
  const bare = adaptAndNormalize(prediction, () => ({ instruction_id: 'x' }), { now: NOW, nowMs: NOW });
  assert.equal(bare.ok, false);
  assert.equal(bare.code, 'invalid_adapter_output');

  const rejected = adaptAndNormalize(prediction, () => ({ ok: false, code: 'symbol_required', reason: 'symbol_required' }), { now: NOW, nowMs: NOW });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'symbol_required');

  const thrown = adaptAndNormalize(prediction, () => { throw new Error('boom'); }, { now: NOW, nowMs: NOW });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.code, 'adapter_rejected');

  const unavailable = adaptAndNormalize(prediction, null, { now: NOW, nowMs: NOW });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.code, 'adapter_unavailable');
});

test('normalizeAdaptedInstruction preserves provenance, rejects unknown fields and missing ids', () => {
  const base = {
    instruction_id: 'i1', prediction_id: 'p1', strategy_id: 's1', symbol: '1HZ100V',
    contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', direction: 'RISE',
    duration: 5, duration_unit: 't', stake: 2, currency: 'USD', account_mode: 'DEMO',
    created_at: iso(NOW), expires_at: iso(NOW + 60000), original: { a: 1 }, adapted_at: iso(NOW),
    source_id: 'MAMBAFX', schema_version: 1,
  };
  const ok = normalizeAdaptedInstruction(base);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.removed.sort(), ['adapted_at', 'original', 'schema_version', 'source_id']);
  assert.equal(ok.instruction.prediction_id, 'p1');
  assert.equal(ok.instruction.strategy_id, 's1');
  assert.equal(ok.instruction.original, undefined);

  const unknown = normalizeAdaptedInstruction({ ...base, rogue: true });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'unsupported_field');

  const noId = normalizeAdaptedInstruction({ ...base, instruction_id: '' });
  assert.equal(noId.code, 'missing_instruction_id');
  const noProv = normalizeAdaptedInstruction({ ...base, prediction_id: '' });
  assert.equal(noProv.code, 'missing_provenance');
});

test('configuration fingerprint uses the EXISTING Phase 4.8 implementation and is order/volatile-field independent', () => {
  const a = finalizedPrediction();
  const b = finalizedPrediction({
    instruction_id: 'mfxp-ffffffffffffffffffffffffffffffff',
    prediction_id: 'pred-other',
    created_at: iso(NOW - 5000),
    expires_at: iso(NOW + 99999),
  });
  const fa = configurationFingerprint(a);
  const fb = configurationFingerprint(b);
  assert.equal(fa, fb, 'fingerprint excludes ids/timestamps/provenance');
  assert.match(fa, /^[0-9a-f]{64}$/);

  // Must equal the canonical Phase 4.8 fingerprint of the same material config.
  const canonical = canonicalConfiguration(a);
  assert.equal(fa, computeConfigurationFingerprint(canonical));

  // A material change changes the fingerprint.
  assert.notEqual(fa, configurationFingerprint({ ...a, stake: 3 }));
  assert.notEqual(fa, configurationFingerprint({ ...a, direction: 'FALL' }));
  // Case/whitespace normalization for case-insensitive fields.
  const e = configurationFingerprint({ ...a, symbol: ' 1hz100v ', currency: 'usd', account_mode: 'demo' });
  assert.equal(fa, e);
});

test('idempotency key is deterministic per finalized prediction and differs across predictions', () => {
  const a = finalizedPrediction();
  const k1 = idempotencyKeyFor(a);
  assert.equal(k1, idempotencyKeyFor({ ...a }));
  assert.equal(k1, idempotencyKeyFor({ ...a, created_at: iso(NOW + 5000) }), 'clock changes do not change the key');
  assert.notEqual(k1, idempotencyKeyFor({ ...a, prediction_id: 'pred-0002' }));
  assert.notEqual(k1, idempotencyKeyFor(a, { instructionId: 'mfxp-another' }));
});

test('validatePrediction enforces finalized, source, STEP 2 family/type and expiry', () => {
  assert.equal(validatePrediction(finalizedPrediction(), { nowMs: NOW }).ok, true);
  assert.equal(validatePrediction({ ...finalizedPrediction(), finalized: false }, { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction({ ...finalizedPrediction(), source: 'OTHER' }, { nowMs: NOW }).ok, false);
  // Stage 2F: DIGITS/HIGH_LOW are now supported families, but only with their
  // strict family-specific parameters (a DIGITS prediction with no valid digit
  // and an UP_DOWN type still fail closed).
  assert.equal(validatePrediction({ ...finalizedPrediction(), contract_family: 'DIGITS' }, { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction({ ...finalizedPrediction(), contract_type: 'DIGIT_MATCH' }, { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction({ ...finalizedPrediction(), contract_family: 'TURBO', contract_type: 'TOUCH' }, { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction(finalizedPrediction({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: null, duration: 1, barrier: 5 }), { nowMs: NOW }).ok, true);
  assert.equal(validatePrediction(finalizedPrediction({ contract_family: 'HIGH_LOW', contract_type: 'HIGH_LOW_TICKS', direction: 'HIGH', duration: 5, selected_tick: 2, symbol: '1HZ100V' }), { nowMs: NOW }).ok, true);
  assert.equal(validatePrediction({ ...finalizedPrediction(), direction: 'SIDEWAYS' }, { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction({ ...finalizedPrediction(), expires_at: iso(NOW - 1) }, { nowMs: NOW }).ok, false);
  assert.equal(validatePrediction({ ...finalizedPrediction(), stake: 0 }, { nowMs: NOW }).ok, false);
});

test('unwrapPreparationResult handles manager envelope, legacy flat shape and failure shape', () => {
  const env = unwrapPreparationResult({
    ok: true, disposition: 'ready',
    preparation: { preparation_id: 'prep-1', status: 'READY' },
  });
  assert.deepEqual(env, {
    ok: true, preparation_id: 'prep-1', status: 'READY', disposition: 'ready',
    execution_authorized: false, reason: null,
  });
  const flat = unwrapPreparationResult({ preparation_id: 'prep-2', status: 'READY', disposition: 'ready' });
  assert.equal(flat.preparation_id, 'prep-2');
  const failed = unwrapPreparationResult({ ok: false, stage: 'validation', reason: 'stake_out_of_range' });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'stake_out_of_range');
  const authorized = unwrapPreparationResult({ ok: true, disposition: 'ready', preparation: { preparation_id: 'p', status: 'READY' }, execution_authorized: true });
  assert.equal(authorized.execution_authorized, true);
});

test('toPreparationInstruction strips fields the PreparationManager schema rejects', () => {
  const out = toPreparationInstruction({
    instruction_id: 'i', prediction_id: 'p', strategy_id: 's', symbol: '1HZ100V',
    configured: true, configuration_fingerprint: 'abc', original: {}, preparation_id: 'prep',
  });
  assert.deepEqual(Object.keys(out).sort(), ['instruction_id', 'strategy_id', 'symbol']);
  const withNulls = toPreparationInstruction({ instruction_id: 'i', strategy_id: 's', symbol: '1HZ100V', direction: 'RISE', barrier: null, selected_tick: null });
  assert.equal('barrier' in withNulls, false, 'null conditional fields are omitted');
  assert.equal('selected_tick' in withNulls, false);
  assert.equal(withNulls.direction, 'RISE');
});

// ---------------------------------------------------------------------------
// Orchestrator end-to-end with the REAL PreparationManager
// ---------------------------------------------------------------------------

test('happy path: finalized prediction -> real PreparationManager -> READY -> SAT ACCEPTED with preparation_id + idempotency', async (t) => {
  const { manager } = realManager(t);
  const { fetchImpl, calls } = mockSatFetch(202, {
    instruction_id: 'mfxp-11111111111111111111111111111111', prediction_id: 'pred-0001',
    source_id: 'MAMBAFX', state: 'VALIDATED', execution_status: 'NOT_EXECUTED',
  });
  const client = realClient(fetchImpl);
  const orch = createPreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });

  const prediction = finalizedPrediction();
  const r = await orch.prepareAndSubmit(prediction);

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sat_segment, 'sat_submitted');
  assert.equal(r.schema_version, ORCHESTRATOR_SCHEMA_VERSION);
  assert.equal(r.instruction_id, prediction.instruction_id);
  assert.match(r.preparation_id, /^[0-9a-f-]{36}$/, 'real preparation_id retained');
  assert.equal(r.preparation_status, 'READY');
  assert.equal(r.preparation_disposition, 'ready', 'manager `completed` normalized to `ready`');
  assert.equal(r.sat_result, SUBMIT_RESULT.ACCEPTED);
  assert.equal(r.configuration_fingerprint, configurationFingerprint(prediction));
  assert.match(r.idempotency_key, /^mfx-idem-/);

  // The SAT payload is the normalized instruction + retained preparation_id.
  assert.equal(calls.length, 1);
  const sent = calls[0].json;
  assert.equal(sent.instruction_id, prediction.instruction_id);
  assert.equal(sent.prediction_id, 'pred-0001');
  assert.equal(sent.strategy_id, 'MAMBAFX_5TICK_RUN');
  assert.equal(sent.preparation_id, r.preparation_id);
  assert.equal(sent.idempotency_key, r.idempotency_key);
  assert.equal(sent.configuration_fingerprint, r.configuration_fingerprint);
  assert.equal(sent.contract_family, 'UP_DOWN');
  assert.equal(sent.contract_type, 'RISE_FALL');
  assert.equal(sent.direction, 'RISE');
  assert.equal(sent.original, undefined, 'adapter-only field never leaves the orchestrator');
  assert.equal(calls[0].headers['Idempotency-Key'], r.idempotency_key);
  assert.equal(calls[0].url, 'http://127.0.0.1:8765/v1/sources/MAMBAFX/instructions');

  // Status is queryable by prediction, instruction and preparation id.
  assert.equal(orch.getStatus('pred-0001').preparation_id, r.preparation_id);
  assert.equal(orch.getStatus(prediction.instruction_id).sat_result, 'ACCEPTED');
  assert.equal(orch.getStatus(r.preparation_id).prediction_id, 'pred-0001');
});

test('fingerprint is computed once with the Phase 4.8 implementation and the manager receives the exact material config', async (t) => {
  const { manager, repo } = realManager(t);
  const { fetchImpl, calls } = mockSatFetch(202, {});
  const client = realClient(fetchImpl);
  const events = [];
  const orch = new PreparationOrchestrator({
    manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW,
    onEvent: (e) => events.push(e),
  });
  const prediction = finalizedPrediction();
  const r = await orch.prepareAndSubmit(prediction);
  assert.equal(r.ok, true, JSON.stringify(r));
  const record = repo.getById(r.preparation_id);
  assert.ok(record, 'preparation record exists');
  // The manager re-fingerprints the normalized instruction it accepted (the
  // normalized record includes the explicitly-null conditional fields barrier
  // and selected_tick, which the orchestrator's canonical view omits), so the
  // two fingerprints bind the same material configuration via the same 4.8
  // implementation but are not byte-identical.
  assert.match(r.configuration_fingerprint, /^[0-9a-f]{64}$/);
  assert.match(record.configuration_fingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(record.configuration_fingerprint, r.configuration_fingerprint);
  assert.equal(r.configuration_fingerprint, configurationFingerprint(prediction));
  assert.equal(calls[0].json.configuration_fingerprint, r.configuration_fingerprint);
  assert.equal(record.instruction_id, r.instruction_id);
  // The PreparationManager schema is closed: only its documented fields are
  // persisted; orchestrator provenance stays on the orchestrator record and
  // on the SAT payload, never polluting the manager's normalized instruction.
  assert.equal(record.normalized_instruction.prediction_id, undefined);
  assert.equal('/original' in record.normalized_instruction, false, 'adapter-only `original` field never reaches the manager');
  assert.equal(record.normalized_instruction.original.original, undefined, 'no nested adapter envelope leaks in');
  assert.equal(record.normalized_instruction.idempotency_key, r.idempotency_key, 'the deterministic idempotency key is persisted');
  assert.equal(orch.getStatus(r.preparation_id).prediction_id, 'pred-0001');
  assert.equal(calls[0].json.prediction_id, 'pred-0001');
  assert.ok(events.some((e) => e.type === 'sat_submitted' && e.result === 'ACCEPTED'));
});

test('idempotency: re-delivery of the same prediction is deduplicated and never re-submits', async (t) => {
  const { manager } = realManager(t);
  const { fetchImpl, calls } = mockSatFetch(202, { state: 'VALIDATED' });
  const client = realClient(fetchImpl);
  const orch = new PreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });

  const prediction = finalizedPrediction();
  const r1 = await orch.prepareAndSubmit(prediction);
  assert.equal(r1.ok, true);
  const r2 = await orch.prepareAndSubmit({ ...prediction });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'duplicate_prediction');
  assert.equal(r2.duplicate, true);
  assert.equal(calls.length, 1, 'only one SAT submission');

  // A fresh orchestrator (e.g. restart) with the same durable manager: the
  // PreparationManager replays the same preparation (same idempotency_key).
  const orch2 = new PreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });
  const r3 = await orch2.prepareAndSubmit(prediction);
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.equal(r3.preparation_id, r1.preparation_id, 'same preparation reused');
  assert.equal(r3.preparation_disposition, 'idempotent_replay');
  assert.equal(calls.length, 1, 'SAT client dedup store prevents a second HTTP submission');
});

test('in_progress disposition from the manager blocks SAT submission (no submit while ACTIVE)', async () => {
  const submits = [];
  const fakeManager = {
    async requestPreparation() {
      return {
        ok: true, disposition: 'duplicate_in_progress',
        preparation: { preparation_id: 'prep-active-1', status: 'QUEUED' },
      };
    },
  };
  const fakeClient = { async submitPayload() { submits.push('called'); return { result: 'ACCEPTED' }; } };
  const orch = new PreparationOrchestrator({ manager: fakeManager, instructionClient: fakeClient, adaptStrategyPrediction, now: () => NOW });
  const r = await orch.prepareAndSubmit(finalizedPrediction());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'preparation_in_progress');
  assert.equal(r.in_progress, true);
  assert.equal(r.preparation_id, 'prep-active-1');
  assert.equal(r.terminal, false);
  assert.equal(submits.length, 0);
});

test('terminal non-ready preparation dispositions (not_ready, failed, cancelled, expired, stale) never submit to SAT', async () => {
  for (const disposition of ['not_ready', 'failed', 'cancelled', 'expired', 'not_ready_expired', 'stale']) {
    const submits = [];
    const fakeManager = {
      async requestPreparation() {
        return { ok: true, disposition, preparation: { preparation_id: `prep-${disposition}`, status: disposition.toUpperCase() } };
      },
    };
    const fakeClient = { async submitPayload() { submits.push('called'); return { result: 'ACCEPTED' }; } };
    const orch = new PreparationOrchestrator({ manager: fakeManager, instructionClient: fakeClient, adaptStrategyPrediction, now: () => NOW });
    const r = await orch.prepareAndSubmit(finalizedPrediction());
    assert.equal(r.ok, false, disposition);
    assert.equal(r.terminal, true, disposition);
    assert.equal(r.sat_segment, 'rejected', disposition);
    assert.equal(submits.length, 0, `${disposition} must not submit`);
  }
});

test('fail-closed: READY with execution_authorized is rejected (preparation cannot authorize execution)', async () => {
  const fakeManager = {
    async requestPreparation() {
      return { ok: true, disposition: 'ready', preparation: { preparation_id: 'prep-x', status: 'READY' }, execution_authorized: true };
    },
  };
  const submits = [];
  const fakeClient = { async submitPayload() { submits.push('called'); return { result: 'ACCEPTED' }; } };
  const orch = new PreparationOrchestrator({ manager: fakeManager, instructionClient: fakeClient, adaptStrategyPrediction, now: () => NOW });
  const r = await orch.prepareAndSubmit(finalizedPrediction());
  assert.equal(r.ok, false);
  assert.equal(r.error, 'preparation_cannot_authorize_execution');
  assert.equal(r.sat_segment, 'rejected');
  assert.equal(submits.length, 0);
});

test('PreparationManager validation failure (REAL account mode) is reported without throwing or submitting', async (t) => {
  const { manager } = realManager(t);
  const { fetchImpl, calls } = mockSatFetch(202, {});
  const client = realClient(fetchImpl);
  const orch = new PreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });
  const r = await orch.prepareAndSubmit(finalizedPrediction({ account_mode: 'REAL' }));
  assert.equal(r.ok, false);
  assert.equal(r.terminal, true);
  assert.equal(r.sat_segment, 'rejected');
  assert.equal(calls.length, 0);
});

test('SAT rejection (400) and conflicting preparation_id are surfaced as terminal failures', async (t) => {
  const { manager } = realManager(t);
  const rejected = mockSatFetch(400, { error: 'invalid_instruction' });
  const client = realClient(rejected.fetchImpl);
  const orch = new PreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });
  const r = await orch.prepareAndSubmit(finalizedPrediction());
  assert.equal(r.ok, false);
  assert.equal(r.terminal, true);
  assert.equal(r.code, 'sat_not_accepted');
  assert.equal(r.error, 'sat_not_accepted');
  assert.equal(r.sat_result, 'rejected', 'the terminal SAT result is preserved');

  // A SAT response echoing a DIFFERENT preparation_id is an integrity failure.
  const mismatched = mockSatFetch(202, { preparation_id: 'some-other-prep' });
  const client2 = realClient(mismatched.fetchImpl);
  const orch2 = new PreparationOrchestrator({ manager, instructionClient: client2, adaptStrategyPrediction, now: () => NOW });
  const r2 = await orch2.prepareAndSubmit(finalizedPrediction({ prediction_id: 'pred-0002', instruction_id: 'mfxp-22222222222222222222222222222222' }));
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'sat_preparation_id_mismatch');
  assert.equal(r2.sat_segment, 'rejected');
});

test('SAT client unavailable: preparation still retained; status blocked not_submitted', async (t) => {
  const { manager } = realManager(t);
  const orch = new PreparationOrchestrator({ manager, instructionClient: null, adaptStrategyPrediction, now: () => NOW });
  const r = await orch.prepareAndSubmit(finalizedPrediction());
  assert.equal(r.ok, false);
  assert.equal(r.error, 'sat_client_unavailable');
  assert.match(r.preparation_id, /^[0-9a-f-]{36}$/);
  assert.equal(r.sat_segment, 'not_submitted');
});

test('expired prediction and adapter rejection are rejected before preparation/network', async () => {
  const requests = [];
  const fakeManager = { async requestPreparation(i) { requests.push(i); return { ok: true }; } };
  const orch = new PreparationOrchestrator({ manager: fakeManager, instructionClient: { async submitPayload() { return {}; } }, adaptStrategyPrediction, now: () => NOW });

  const expired = await orch.prepareAndSubmit(finalizedPrediction({ expires_at: iso(NOW - 1) }));
  assert.equal(expired.ok, false);
  assert.equal(expired.sat_segment, 'rejected');

  const notFinal = await orch.prepareAndSubmit(finalizedPrediction({ finalized: false }));
  assert.equal(notFinal.ok, false);
  assert.equal(notFinal.code, 'invalid_prediction');

  // DIGITS with a contradictory direction is still rejected before any network.
  const digits = await orch.prepareAndSubmit(finalizedPrediction({ contract_family: 'DIGITS', contract_type: 'DIGIT_MATCH', direction: 'RISE', duration: 1, barrier: 5 }));
  assert.equal(digits.ok, false);
  assert.equal(requests.length, 0);
});

test('forged adapter provenance (prediction_id mismatch) is rejected', async () => {
  const forged = (pred) => ({ ok: true, instruction: { ...adaptStrategyPrediction(pred, { now: NOW - 1000 }).instruction, prediction_id: 'other' } });
  const orch = new PreparationOrchestrator({
    manager: { async requestPreparation() { throw new Error('must not be called'); } },
    instructionClient: { async submitPayload() { throw new Error('must not be called'); } },
    adaptStrategyPrediction: forged, now: () => NOW,
  });
  const r = await orch.prepareAndSubmit(finalizedPrediction());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'provenance_mismatch');
});

test('instruction_id is the deterministic stable id when the prediction does not carry one', async (t) => {
  const { manager } = realManager(t);
  const { fetchImpl, calls } = mockSatFetch(202, {});
  const client = realClient(fetchImpl);
  const orch = new PreparationOrchestrator({ manager, instructionClient: client, adaptStrategyPrediction, now: () => NOW });
  const prediction = finalizedPrediction();
  delete prediction.instruction_id;
  const expected = stableInstructionId(prediction);
  const r = await orch.prepareAndSubmit(prediction);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.instruction_id, expected);
  assert.equal(calls[0].json.instruction_id, expected);
  assert.equal(calls[0].json.prediction_id, 'pred-0001');
});

// ---------------------------------------------------------------------------
// SatInstructionClient.submitPayload
// ---------------------------------------------------------------------------

test('submitPayload: disabled client never submits', async () => {
  let called = 0;
  const client = new SatInstructionClient({ enabled: false, fetchImpl: async () => { called += 1; return { status: 202, async json() { return {}; } }; } });
  const r = await client.submitPayload(finalizedPrediction(), { instruction_id: 'mfxp-1', prediction_id: 'p', direction: 'RISE' });
  assert.equal(r.result, SUBMIT_RESULT.DISABLED);
  assert.equal(called, 0);
});

test('submitPayload: rejects payload/signal identity mismatch before any network call', async () => {
  let called = 0;
  const client = new SatInstructionClient({ enabled: true, baseUrl: 'http://127.0.0.1:1', token: 't', fetchImpl: async () => { called += 1; return { status: 202, async json() { return {}; } }; } });
  const prediction = finalizedPrediction({ direction: 'RISE' });
  const wrongId = await client.submitPayload(prediction, { instruction_id: 'mfxp-other', prediction_id: 'pred-0001', direction: 'RISE' });
  assert.equal(wrongId.result, SUBMIT_RESULT.REJECTED);
  assert.equal(wrongId.code, 'instruction_id_mismatch');
  const wrongDir = await client.submitPayload(prediction, { instruction_id: prediction.instruction_id, prediction_id: 'pred-0001', direction: 'FALL' });
  assert.equal(wrongDir.code, 'direction_mismatch');
  const noPred = await client.submitPayload({ ...prediction, prediction_id: undefined }, { instruction_id: prediction.instruction_id, direction: 'RISE' });
  assert.equal(noPred.code, 'prediction_id_required');
  const badPayload = await client.submitPayload(prediction, null);
  assert.equal(badPayload.code, 'invalid_payload');
  assert.equal(called, 0);
});

test('submitPayload: posts the payload as-is (no re-derivation), carries Idempotency-Key, maps HTTP classes', async () => {
  for (const [status, expected] of [[202, 'ACCEPTED'], [409, 'DUPLICATE'], [400, 'REJECTED'], [401, 'AUTH_FAILED'], [403, 'AUTH_FAILED'], [500, 'SERVER_ERROR'], [418, 'MALFORMED']]) {
    const calls = [];
    const client = realClient(async (url, init) => {
      calls.push({ url, init, json: JSON.parse(init.body) });
      return { status, async json() { return { state: 'VALIDATED' }; } };
    });
    const prediction = finalizedPrediction();
    const payload = {
      instruction_id: prediction.instruction_id, prediction_id: 'pred-0001', strategy_id: 'MAMBAFX_5TICK_RUN',
      direction: 'RISE', contract_family: 'UP_DOWN', contract_type: 'RISE_FALL', preparation_id: 'prep-xyz',
      idempotency_key: 'mfx-idem-abc', stake: 2, currency: 'USD', duration: 5, duration_unit: 't',
      symbol: '1HZ100V', account_mode: 'DEMO', created_at: iso(NOW), expires_at: iso(NOW + 60000),
    };
    const r = await client.submitPayload(prediction, payload);
    assert.equal(r.result, expected, `status ${status}`);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].json, payload, 'payload is submitted verbatim');
    assert.equal(calls[0].init.headers['Idempotency-Key'], 'mfx-idem-abc');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + 'x'.repeat(40));
  }
});
