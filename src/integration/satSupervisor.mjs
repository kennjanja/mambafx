/**
 * STEP 4 — Unified application: SAT execution-service supervisor.
 *
 * MambaFX is the single user-facing application. Super AI Trader (SAT) stays
 * the sole execution authority and runs as ONE internally supervised child
 * process owned by exactly one MambaFX application instance.
 *
 * Design rules
 * ------------
 *  - Opt-in. Started only when explicitly enabled; disabled by default so
 *    tests/integrations that run SAT externally are unchanged.
 *  - Single instance. One supervisor per MambaFX process; duplicate start
 *    returns the existing handle and never spawns a second SAT authority.
 *  - No arm on start. Starting SAT never enables execution, DEMO or REAL
 *    purchases. Safety is owned by SAT (DISARMED, execution flags false).
 *  - Fail closed. Spawn failure / early exit / failed health check marks the
 *    service NOT available and never exposes a fake READY.
 *  - Bounded shutdown. Graceful child stop with a deadline, then kill.
 *  - Loopback only. SAT is launched on a loopback host.
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

export const SAT_SUPERVISOR_STATE = Object.freeze({
  DISABLED: 'DISABLED',
  STARTING: 'STARTING',
  AVAILABLE: 'AVAILABLE',
  UNAVAILABLE: 'UNAVAILABLE',
  STOPPED: 'STOPPED',
  STOPPING: 'STOPPING',
});

function _parseHostPort(baseUrl, fallbackHost, fallbackPort) {
  try {
    const u = new URL(baseUrl);
    return { host: u.hostname || fallbackHost, port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80) };
  } catch (_) {
    return { host: fallbackHost, port: fallbackPort };
  }
}

function _httpHealth(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const req = http.get({ host, port, path: '/health', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 4096) body += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch (_) { json = null; }
        finish({ ok: res.statusCode === 200 && json !== null, statusCode: res.statusCode || 0, body: json });
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (_) {} finish({ ok: false, statusCode: 0, error: 'timeout' }); });
    req.on('error', (err) => finish({ ok: false, statusCode: 0, error: (err && err.code) || 'health_error' }));
  });
}

export function createSatSupervisor(opts = {}) {
  const enabled = opts.enabled === true;
  const satRepoDir = opts.satRepoDir || null;
  const python = opts.python || 'python';
  const baseUrl = opts.baseUrl || 'http://127.0.0.1:5099';
  const { host, port } = _parseHostPort(baseUrl, '127.0.0.1', 5099);
  const healthTimeoutMs = Number(opts.healthTimeoutMs || 1500);
  const startTimeoutMs = Number(opts.startTimeoutMs || 15000);
  const stopTimeoutMs = Number(opts.stopTimeoutMs || 8000);
  const spawnFn = opts.spawnFn || spawn;
  const healthFn = opts.healthFn || ((h, p, t) => _httpHealth(h, p, t));
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};

  let state = SAT_SUPERVISOR_STATE.DISABLED;
  let child = null;
  let lastError = null;
  let startedAt = null;
  let startPromise = null;
  let stopPromise = null;
  let healthTimer = null;
  let lastHealth = null;

  function status() {
    return {
      service: 'super_ai_trader',
      enabled,
      state: enabled ? state : SAT_SUPERVISOR_STATE.DISABLED,
      loopback: host === '127.0.0.1' || host === 'localhost' || host === '::1',
      pid: child && child.pid ? child.pid : null,
      base_url: baseUrl,
      health: lastHealth,
      last_error: lastError,
      started_at: startedAt,
      execution_authorized: false,
      purchase_capability: false,
    };
  }

  function _emit(type, extra = {}) {
    try { onEvent({ type, ...status(), ...extra }); } catch (_) {}
  }

  async function _waitHealthy() {
    const deadline = Date.now() + startTimeoutMs;
    await new Promise((r) => setTimeout(r, 150));
    while (Date.now() < deadline) {
      if (!child || child.killed) return false;
      const r = await healthFn(host, port, healthTimeoutMs);
      if (r && r.ok) { lastHealth = { ok: true, status_code: r.statusCode }; return true; }
      await new Promise((res) => setTimeout(res, 300));
    }
    lastHealth = { ok: false, error: 'health_timeout' };
    return false;
  }

  function _startHealthLoop() {
    if (healthTimer) return;
    healthTimer = setInterval(async () => {
      if (!child || state !== SAT_SUPERVISOR_STATE.AVAILABLE) return;
      const r = await healthFn(host, port, healthTimeoutMs);
      lastHealth = r && r.ok ? { ok: true, status_code: r.statusCode } : { ok: false, error: (r && r.error) || 'health_failed' };
      if (!r || !r.ok) {
        state = SAT_SUPERVISOR_STATE.UNAVAILABLE;
        lastError = 'health_lost';
        _emit('service_unavailable');
      }
    }, 5000);
    if (healthTimer && typeof healthTimer.unref === 'function') healthTimer.unref();
  }

  async function start() {
    if (!enabled) { state = SAT_SUPERVISOR_STATE.DISABLED; return status(); }
    if (state === SAT_SUPERVISOR_STATE.AVAILABLE && child && !child.killed) return status();
    if (startPromise) return startPromise;
    if (stopPromise) { await stopPromise.catch(() => {}); }

    startPromise = (async () => {
      state = SAT_SUPERVISOR_STATE.STARTING;
      lastError = null;
      lastHealth = null;
      startedAt = new Date().toISOString();
      try {
        if (!satRepoDir || !existsSync(satRepoDir)) {
          state = SAT_SUPERVISOR_STATE.UNAVAILABLE;
          lastError = 'sat_repo_missing';
          _emit('service_unavailable');
          return status();
        }
        const env = { ...process.env, ...(opts.env || {}), PYTHONPATH: satRepoDir, PYTHONUNBUFFERED: '1' };
        if (opts.taskToken) env.MAMBAFX_API_TOKEN = opts.taskToken;
        const args = ['-m', 'super_ai_trader.server'];
        child = spawnFn(python, args, { cwd: resolvePath(satRepoDir), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        if (child && child.stdout && typeof child.stdout.on === 'function') {
          child.stdout.on('data', () => { /* SAT logs; never echo secrets */ });
        }
        if (child && child.stderr && typeof child.stderr.on === 'function') {
          child.stderr.on('data', (d) => {
            const s = String(d || '');
            if (/error|failed|traceback/i.test(s)) console.error('[sat-supervisor] child stderr:', s.slice(0, 200).replace(/\s+/g, ' '));
          });
        }
        child.once('exit', (code, signal) => {
          child = null;
          if (state === SAT_SUPERVISOR_STATE.STOPPING) {
            state = SAT_SUPERVISOR_STATE.STOPPED;
            _emit('service_stopped');
            return;
          }
          state = SAT_SUPERVISOR_STATE.UNAVAILABLE;
          lastError = 'child_exit:' + String(code == null ? (signal || 'unknown') : code);
          _emit('service_unavailable');
        });
        child.once('error', (err) => {
          child = null;
          state = SAT_SUPERVISOR_STATE.UNAVAILABLE;
          lastError = 'spawn_error:' + ((err && err.code) || 'unknown');
          _emit('service_unavailable');
        });
        const healthy = await _waitHealthy();
        if (healthy) {
          state = SAT_SUPERVISOR_STATE.AVAILABLE;
          _startHealthLoop();
          _emit('service_ready');
        } else if (state === SAT_SUPERVISOR_STATE.STARTING) {
          state = SAT_SUPERVISOR_STATE.UNAVAILABLE;
          lastError = lastError || 'health_timeout';
          _emit('service_unavailable');
        }
        return status();
      } catch (err) {
        state = SAT_SUPERVISOR_STATE.UNAVAILABLE;
        lastError = 'supervisor_error:' + ((err && err.code) || 'unknown');
        child = null;
        _emit('service_unavailable');
        return status();
      } finally {
        startPromise = null;
      }
    })();
    return startPromise;
  }

  async function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (healthTimer) { try { clearInterval(healthTimer); } catch (_) {} healthTimer = null; }
      const c = child;
      if (!c || c.killed) {
        child = null;
        if (enabled) state = SAT_SUPERVISOR_STATE.STOPPED;
        return status();
      }
      state = SAT_SUPERVISOR_STATE.STOPPING;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        const timer = setTimeout(() => {
          try { if (typeof c.kill === 'function') c.kill('SIGKILL'); } catch (_) {}
          finish();
        }, stopTimeoutMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
        try { if (typeof c.kill === 'function') c.kill('SIGTERM'); } catch (_) { finish(); return; }
        if (typeof c.once === 'function') c.once('exit', () => { clearTimeout(timer); finish(); });
      });
      child = null;
      state = SAT_SUPERVISOR_STATE.STOPPED;
      return status();
    })();
    try { return await stopPromise; } finally { stopPromise = null; }
  }

  return { start, stop, status, enabled };
}

export default createSatSupervisor;