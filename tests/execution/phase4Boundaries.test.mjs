// Phase 4 — Architecture boundary / safety verification tests.
// These guard against accidental purchase authority, new connections, or
// modification of protected ecosystems during Phase 4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MFX = fileURLToPath(new URL('../../', import.meta.url));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const executionFiles = walk(join(MFX, 'src', 'execution')).filter((p) => p.endsWith('.mjs'));
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const readExecution = () => executionFiles.map((p) => ({ path: p, raw: readFileSync(p, 'utf8') }))
  .map(({ path, raw }) => ({ path, raw, text: stripComments(raw) }));

test('no proposal / buy / sell request is issued by the execution foundation', () => {
  for (const { path, text } of readExecution()) {
    // No Deriv API request literals anywhere in the new modules.
    assert.doesNotMatch(text, /\{\s*(proposal|buy|sell)\s*:/, `purchase request literal in ${path}`);
    assert.doesNotMatch(text, /ws\.send\(|\.send\(\s*JSON\.stringify/, `websocket send in ${path}`);
  }
});

test('no new independent Deriv WebSocket is created', () => {
  for (const { path, text } of readExecution()) {
    assert.doesNotMatch(text, /new WebSocket\s*\(/, `new WebSocket in ${path}`);
    assert.doesNotMatch(text, /wss:\/\//, `Deriv ws url in ${path}`);
  }
});

test('no Playwright import / browser automation in the execution foundation', () => {
  for (const { path, text } of readExecution()) {
    assert.doesNotMatch(text, /from\s+['"]playwright|require\(['"]playwright|chromium\.launch/, `playwright in ${path}`);
  }
});

test('no SAT Python service invocation from the execution foundation', () => {
  for (const { path, text } of readExecution()) {
    assert.doesNotMatch(text, /spawn|execFile|child_process/, `child process in ${path}`);
    assert.doesNotMatch(text, /super_ai_trader|import\s+.*\.py|python3?\b/, `python sat reference in ${path}`);
  }
});

test('no Kenderiv reference in the execution foundation', () => {
  for (const { path, raw } of readExecution()) {
    assert.doesNotMatch(raw, /kenderiv/i, `kenderiv reference in ${path}`);
  }
});

test('no Deriv trading/token/secret handling in the execution foundation (code)', () => {
  for (const { path, text } of readExecution()) {
    // `authorize(...)` is the legitimate policy method name; forbid actual
    // credential/token/secret usage in code and comments alike.
    assert.doesNotMatch(text, /api_token|account_token|wsToken|access_token|loginid\s*:/i,
      `credential/token handling in ${path}`);
  }
});

test('startup is DISARMED and REAL is rejected by the authorization policy (runtime)', async () => {
  const { AuthorizationPolicy, DISARMED } = await import('../../src/execution/authorization/authorizationPolicy.mjs');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'mfx-bound-'));
  const p = new AuthorizationPolicy({ statePath: join(dir, 'state.json'), accountModeChecker: () => 'REAL' });
  p.load();
  assert.equal(p.state, DISARMED);
  p.arm();
  const grant = p.authorize({
    instruction_id: 'X-1', prediction_id: 'P', symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 60000).toISOString(),
  }, () => () => true);
  assert.equal(grant, null, 'REAL account mode must be rejected');
});

test('the execution barrel does not import the market-data service or browser code', () => {
  const index = readFileSync(join(MFX, 'src', 'execution', 'index.mjs'), 'utf8');
  assert.doesNotMatch(index, /market_data|derivMarketDataService|MFXDerivMarketData/);
});
