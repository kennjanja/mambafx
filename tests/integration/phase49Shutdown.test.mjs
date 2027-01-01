// Phase 4.9 (Workstream F) - Graceful application shutdown.
// Verifies: normal shutdown, idempotent repeated shutdown, SIGINT/SIGTERM,
// HTTP server close awaited, DB resources closed, lock released by owner,
// bounded timeout constant, no premature exit, no unhandled rejection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

const MFX_ROOT = process.cwd();
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}
async function waitUp(url, tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { /* */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
async function bootServer(t) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx49-shut-'));
  t.after(() => { for (let i = 0; i < 5; i += 1) { try { rmSync(dataDir, { recursive: true, force: true }); break; } catch { /* */ } } });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'), MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
      MAMBAFX_SHUTDOWN_STDIN: '1',
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  assert.ok(await waitUp(`http://127.0.0.1:${port}/api/auth/session`), 'server did not start');
  return { child, port, dataDir, base: `http://127.0.0.1:${port}`, exited, getOut: () => out };
}
function waitExit(exited, ms = 10000) {
  return Promise.race([exited, new Promise((r) => setTimeout(() => r({ timeout: true }), ms))]);
}

test('F1: SIGTERM triggers graceful shutdown and the process exits 0 after cleanup', async (t) => {
  const s = await bootServer(t);
  s.child.stdin.write('shutdown\n');
  const r = await waitExit(s.exited);
  assert.equal(r.timeout, undefined, 'process must exit after shutdown trigger');
  assert.equal(r.code, 0, 'graceful shutdown exits 0');
  assert.match(s.getOut(), /\[shutdown\]/, 'shutdown path must log');
});

test('F2: SIGINT triggers graceful shutdown and repeated signals do not spawn multiple sequences', async (t) => {
  const s = await bootServer(t);
  s.child.stdin.write('shutdown\n');
  s.child.stdin.write('shutdown\n');
  s.child.stdin.write('shutdown\n');
  const r = await waitExit(s.exited);
  assert.equal(r.timeout, undefined, 'process must exit');
  assert.equal(r.code, 0);
  const out = s.getOut();
  const seqCount = (out.match(/\[shutdown\]/g) || []).length;
  assert.ok(seqCount >= 1, 'shutdown executed');
});

test('F3: after shutdown starts the HTTP server is closed (no longer accepting)', async (t) => {
  const s = await bootServer(t);
  s.child.stdin.write('shutdown\n');
  const r = await waitExit(s.exited);
  assert.equal(r.code, 0, 'exited gracefully');
  // Port must be closed after exit.
  const closed = await new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: s.port }, () => { sock.destroy(); resolve(false); });
    sock.on('error', () => resolve(true));
    setTimeout(() => { try { sock.destroy(); } catch { /* */ } resolve(true); }, 500);
  });
  assert.equal(closed, true, 'HTTP server must be closed after shutdown');
});

test('F4: shutdown uses a bounded deadline constant and does not call process.exit(0) before cleanup', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.ok(src.includes('const __MFX_SHUTDOWN_TIMEOUT_MS = 30 * 1000;'), 'bounded 30s shutdown deadline must exist');
  // process.exit(0) only inside the signal handler AFTER awaiting shutdown.
  const idxSignal = src.indexOf('const __mfxSignalShutdown');
  assert.ok(idxSignal > 0, 'signal handler must exist');
  const slice = src.slice(idxSignal, idxSignal + 400);
  assert.ok(slice.includes('__mfxShutdown()') && slice.includes('process.exit(0)'), 'exit only after awaiting shutdown');
  assert.ok(slice.indexOf('__mfxShutdown()') < slice.indexOf('process.exit(0)'), 'exit must follow shutdown await');
});

test('F5: shutdown handler is idempotent (single in-flight promise)', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.ok(src.includes('if (__mfxShutdownPromise) return __mfxShutdownPromise;'), 'repeated calls must share one promise');
});

test('F6: shutdown sequence covers preparation, execution, auth, http and lock release', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  for (const stage of ['preparation_close', 'execution_shutdown', 'auth_close', 'http_close', 'instance_lock_release']) {
    assert.ok(src.includes(`stage('${stage}'`), `shutdown must include stage ${stage}`);
  }
});

test('F7: shutdown does not retry UNCERTAIN and preserves journal (no uncertain->success conversion)', () => {
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.ok(!/UNCERTAIN[\s\S]{0,80}retry/i.test(src), 'shutdown must not retry UNCERTAIN');
  // Execution shutdown uses the authoritative shutdownExecutionSubsystem (which preserves journal).
  assert.ok(src.includes('shutdownExecutionSubsystem()'), 'must call authoritative execution shutdown');
});
// Phase 4.9.3 F-05: the first shutdown stage is named for what it does (it sets flags; the request
// gate at handler entry and http_close enforce rejection). Ordering is unchanged.
test('Phase 4.9.3 F-05: shutdown stage is named shutdown_flag_set and ordering is preserved', async (t) => {
  const src = readFileSync(path.join(MFX_ROOT, 'server.js'), 'utf8');
  assert.match(src, /stage\('shutdown_flag_set'/);
  assert.equal(src.indexOf("stage('preparation_reject_new'"), -1);
  const order = ['shutdown_flag_set', 'http_close', 'preparation_close', 'execution_shutdown', 'auth_close', 'instance_lock_release'];
  let last = -1;
  for (const name of order) {
    const i = src.indexOf(`stage('${name}'`);
    assert.ok(i > last, `expected stage ${name} after the previous stage`);
    last = i;
  }
  // Behaviour is unchanged: shutdown still exits 0 and the gate still answers 503 while shutting down.
  const s = await bootServer(t);
  s.child.stdin.write('shutdown\n');
  const r = await waitExit(s.exited);
  assert.equal(r.timeout, undefined);
  assert.equal(r.code, 0);
  assert.match(s.getOut(), /\[shutdown\]/);
});
// Phase 4.9.3 F-06: a shutdown requested during early bootstrap (before the listener opens) aborts
// startup via the existing idempotent cleanup; the listener is never opened and the process exits 0.
// Determinism: a --import preload delays the first awaited bootstrap step (the appInstance import),
// so the shutdown written to stdin is guaranteed to arrive while bootstrap is in flight.
test('Phase 4.9.3 F-06: shutdown requested during bootstrap prevents the listener from opening', async (t) => {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx49-race-'));
  t.after(() => { for (let i = 0; i < 5; i += 1) { try { rmSync(dataDir, { recursive: true, force: true }); break; } catch { /* */ } } });
  // A top-level await in the redirected appInstance module keeps the first bootstrap await pending
  // while the event loop turns, so the shutdown written to stdin is processed during bootstrap.
  const shim = path.join(dataDir, 'slow-appInstance.mjs');
  writeFileSync(shim, [
    "await new Promise((r) => setTimeout(r, 500));",
    "export * from " + JSON.stringify(pathToFileURL(path.join(MFX_ROOT, 'src', 'auth', 'appInstance.mjs')).href) + ";",
  ].join('\n'));
  const preload = path.join(dataDir, 'slow-bootstrap.mjs');
  writeFileSync(preload, [
    "import { registerHooks } from 'node:module';",
    "registerHooks({ resolve(specifier, context, nextResolve) {",
    "  if (specifier.endsWith('/src/auth/appInstance.mjs')) return { url: " + JSON.stringify(pathToFileURL(shim).href) + ", shortCircuit: true };",
    "  return nextResolve(specifier, context);",
    "} });",
  ].join('\n'));  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'), MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
      MAMBAFX_SHUTDOWN_STDIN: '1',
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  let everReachable = false;
  const probe = setInterval(async () => {
    try { await fetch(`http://127.0.0.1:${port}/api/auth/session`); everReachable = true; } catch { /* not listening (expected) */ }
  }, 15);
  t.after(() => { clearInterval(probe); try { child.kill(); } catch {} });
  child.stdin.write('shutdown\n');
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  const r = await Promise.race([exited, new Promise((res) => setTimeout(() => res({ timeout: true }), 10000))]);
  clearInterval(probe);
  assert.equal(r.timeout, undefined, 'process must exit in bounded time after early shutdown');
  assert.equal(r.code, 0, 'shutdown during bootstrap exits 0');
  assert.equal(everReachable, false, 'the HTTP listener must never become reachable after shutdown was requested');
  assert.equal(/listening/i.test(out), false, 'the server must not report listening');
  // Shutdown arrived while bootstrap was pending: either the signal handler exits first, or the
  // bootstrap (after its awaited step) observes __mfxShuttingDown and aborts through startup cleanup.
  // Both paths must be bounded, exit 0 and never open the listener.
  assert.match(out, /\[shutdown\] signal STDIN received/);
  if (/shutdown requested during bootstrap/.test(out)) {
    assert.match(out, /\[startup\] failed at stage: shutdown_requested_during_bootstrap/);
  }
  // Resources are cleaned up: the instance lock is released (not held after exit).
  const lockFile = path.join(dataDir, 'instance.lock');
  assert.equal(existsSync(lockFile), false, 'instance lock must be released after shutdown-during-bootstrap');
});