// Phase 4.4.1 — C2 self-authorization remediation boundary tests.
//
// Verifies that the public operator-authenticator installation path is gone:
// no backend module can manufacture a purportedly authenticated operator
// identity, enable operator approval, arm execution, or obtain a grant from a
// fabricated identity object.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as safetyModule from '../../src/execution/executionSafety.mjs';
import * as barrel from '../../src/execution/index.mjs';
import { AuthorizationPolicy } from '../../src/execution/authorization/authorizationPolicy.mjs';
import { ExecutionSafety, isOperatorApprovalEnabled } from '../../src/execution/executionSafety.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FORBIDDEN = [
  'installOperatorAuthenticator', 'OperatorAuthenticator', 'registerTrustedOperatorToken',
  'OperatorControl', 'isTrustedOperatorToken', 'setOperatorIdentityVerifier', 'createOperatorControl',
];
function walk(dir, out = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const productionFiles = walk(join(ROOT, 'src')).filter((p) => /\.(mjs|js)$/.test(p));
const executionFiles = walk(join(ROOT, 'src', 'execution')).filter((p) => p.endsWith('.mjs'));

test('no production source file defines or exports an operator-authenticator installation capability', () => {
  for (const file of productionFiles) {
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const name of FORBIDDEN) {
      // Allow only the unconditional fail-closed authorizeOperatorApproval method.
      assert.doesNotMatch(text, new RegExp('\\b' + name + '\\b'), `\${name} referenced in \${file}`);
    }
    assert.doesNotMatch(text, /function\s+\w*[Aa]uthenticator/, `authenticator factory in \${file}`);
  }
});

test('no production source file installs or registers an operator identity verifier', () => {
  for (const file of productionFiles) {
    const text = stripComments(readFileSync(file, 'utf8'));
    assert.doesNotMatch(text, /setOperatorIdentityVerifier|_operatorIdentityVerifier/, file);
    assert.doesNotMatch(text, /isOperatorApprovalEnabled\(\)\s*\{[^}]*return\s+true/s, file);
  }
  const safety = readFileSync(join(ROOT, 'src', 'execution', 'executionSafety.mjs'), 'utf8');
  assert.match(safety, /export function isOperatorApprovalEnabled\(\)\s*\{\s*return false;\s*\}/);
});

test('the execution module exposes no authenticator-install / token-registry export', () => {
  const keys = Object.keys(safetyModule);
  for (const name of FORBIDDEN) assert.equal(keys.includes(name), false, name);
  assert.equal(typeof safetyModule.isOperatorApprovalEnabled, 'function');
  const barrelKeys = Object.keys(barrel);
  for (const name of FORBIDDEN) assert.equal(barrelKeys.includes(name), false, 'barrel: ' + name);
  assert.equal(barrelKeys.includes('AuthorizationPolicy'), false);
});

test('AuthorizationPolicy has no verifier / token registration hook at all', () => {
  const p = new AuthorizationPolicy({ statePath: join(mkdtempSync(join(tmpdir(), 'mfx-p441-')), 'a.json'), accountModeChecker: () => 'DEMO' });
  p.load();
  p.arm('operator'); // unit-level arming is preserved on the internal policy class
  for (const name of ['setOperatorIdentityVerifier', 'setOwnershipVerifier']) {
    // Phase 4.5.1 removed setOwnershipVerifier (lock ownership is bound at
    // construction); Phase 4.4.1 removed the operator-identity hook. Both must
    // be absent (Phase 4.5.3 corrected this stale comment).
    assert.equal(p[name], undefined);
  }
  assert.equal(p.registerTrustedOperatorToken, undefined);
});

test('a caller-supplied verify callback cannot establish operator identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-p441-'));
  const safety = new ExecutionSafety({
    dbPath: join(dir, 'e.sqlite3'), journalDir: join(dir, 'j'), authStatePath: join(dir, 'a.json'),
    accountModeChecker: () => 'DEMO',
  });
  await safety.initializeAndRecover();
  let callbackInvoked = false;
  const forged = { verify: () => { callbackInvoked = true; return { operatorId: 'fake' }; } };
  const inst = {
    instruction_id: 'S-1', prediction_id: 'P-1', symbol: 'R_25', contract_type: 'HIGH',
    selected_tick: 1, stake: '1.00', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO', expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  assert.equal(safety.authorizeOperatorApproval(inst, forged), null);
  assert.equal(safety.arm('operator', forged), false);
  assert.equal(callbackInvoked, false, 'caller-supplied verify callback must never be invoked');
  assert.equal(safety.getStatus().armed, false);
  assert.equal(isOperatorApprovalEnabled(), false);
  safety.shutdown();
});

test('no HTTP route or frontend bridge exposes operator authorization', () => {
  const server = readFileSync(join(ROOT, 'server.js'), 'utf8');
  const index = readFileSync(join(ROOT, 'index.html'), 'utf8');
  for (const [name, text] of [['server.js', server], ['index.html', index]]) {
    for (const token of ['authorizeOperatorApproval', 'isOperatorApprovalEnabled', 'installOperatorAuthenticator', 'OperatorControl', 'executionSafety']) {
      assert.equal(text.includes(token), false, `\${token} in \${name}`);
    }
  }
  // The only execution route is the read-only readiness endpoint.
  const routes = [...server.matchAll(/reqPath\s*===\s*'([^']*execution[^']*)'/g)].map((m) => m[1]);
  assert.deepEqual(routes, ['/api/execution/readiness']);
  assert.match(server, /req\.method === 'GET' && reqPath === '\/api\/execution\/readiness'/);
});

test('protected execution-safety mechanisms are still present in the source', () => {
  const policy = readFileSync(join(ROOT, 'src', 'execution', 'authorization', 'authorizationPolicy.mjs'), 'utf8');
  for (const marker of ['instructionFingerprint', 'MAX_GRANT_TTL_MS', 'permitsSubmission', 'consume(', 'markDispatched', 'EV_REFUSED', 'submissionLock']) {
    assert.ok(policy.includes(marker), 'missing ' + marker);
  }
  // Phase 4.5.1: the ownership-verifier install hook is removed; ownership
  // is bound at construction.
  assert.equal(policy.includes('setOwnershipVerifier'), false, 'setOwnershipVerifier must be removed');
  const safety = readFileSync(join(ROOT, 'src', 'execution', 'executionSafety.mjs'), 'utf8');
  for (const marker of ['recoverOnStartup', 'SubmissionLock', 'ExecutionJournal', 'ExecutionDeduplicator', '#policyControl', 'handOffPrivilegedControl']) {
    assert.ok(safety.includes(marker), 'missing ' + marker);
  }
  // The old public _policy reachability marker must be gone.
  assert.equal(safety.includes('this._policy'), false, 'this._policy must be removed');
});
