/**
 * Phase 4.8.4 - Authentication HTTP router.
 *
 * Pure handler: accepts a normalized request descriptor and returns
 * { status, headers, body }. It establishes APPLICATION identity only and
 * NEVER touches ExecutionSafety, execution grants or trading.
 *
 * Routes:
 *   POST /api/auth/setup    (one-time bootstrap token + X-MFX-Setup header)
 *   POST /api/auth/login
 *   POST /api/auth/logout
 *   GET  /api/auth/session
 *   POST /api/auth/password (authenticated + CSRF)
 */

import {
  COOKIE_NAME,
  CSRF_HEADER,
  SETUP_HEADER,
  isAllowedOrigin,
  isValidHost,
  parseCookies,
  buildSessionCookie,
  clearSessionCookie,
} from './httpSecurity.mjs';
import { AuthServiceError } from './service.mjs';
import { MalformedCookieError } from './httpSecurity.mjs';

function json(status, body, headers = {}) {
  return { status, headers: { 'content-type': 'application/json', ...headers }, body };
}

export function createAuthRouter(service, { port }) {
  if (!service) throw new TypeError('createAuthRouter: service required');

  async function handle(req) {
    const method = String(req.method || '').toUpperCase();
    const path = String(req.path || '');

    if (!path.startsWith('/api/auth/')) {
      return null; // not an auth route
    }

    // Strict Host validation (DNS-rebinding defense).
    if (!isValidHost(req.host, port)) {
      return json(403, { ok: false, error: 'invalid_host' });
    }
    // Origin validation (defense-in-depth). If present, must be allowed.
    if (!isAllowedOrigin(req.origin, port, { allowAbsent: true })) {
      return json(403, { ok: false, error: 'invalid_origin' });
    }

    let cookies = {};
    let sessionToken;

    try {
      // Phase 4.8.5.1 (F-1): cookie parsing is inside the controlled error
      // path so a MalformedCookieError becomes a 400 invalid_cookie response.
      cookies = parseCookies(req.cookie);
      sessionToken = cookies[COOKIE_NAME];
      if (method === 'POST' && path === '/api/auth/setup') {
        // Cross-site setup abuse protection: require custom setup header.
        if (String(req.headers[SETUP_HEADER] || '') !== '1') {
          return json(403, { ok: false, error: 'missing_setup_header' });
        }
        const body = req.body || {};
        const result = await service.setup({ token: body.token, username: body.username, password: body.password });
        return json(200, result);
      }

      if (method === 'POST' && path === '/api/auth/login') {
        const body = req.body || {};
        const result = await service.login({ username: body.username, password: body.password });
        return json(200, { ok: true, csrfToken: result.csrfToken, username: result.username }, {
          'set-cookie': buildSessionCookie(result.token, { maxAgeSeconds: 12 * 60 * 60, secure: false }),
        });
      }

      if (method === 'POST' && path === '/api/auth/logout') {
        // Phase 4.8.4.2 (F4): logout requires the authenticated session-bound CSRF token.
        if (!sessionToken) return json(401, { ok: false, error: 'unauthenticated' });
        const logoutSession = service.getSession(sessionToken);
        if (!logoutSession) return json(401, { ok: false, error: 'unauthenticated' });
        if (!service._sessions.validateCsrf(sessionToken, req.headers[CSRF_HEADER])) {
          return json(403, { ok: false, error: 'invalid_csrf' });
        }
        service.logout(sessionToken);
        return json(200, { ok: true }, { 'set-cookie': clearSessionCookie({ secure: false }) });
      }

      if (method === 'GET' && path === '/api/auth/session') {
        const session = sessionToken ? service.getSession(sessionToken) : null;
        if (!session) return json(401, { ok: false, authenticated: false });
        return json(200, { ok: true, authenticated: true, csrfToken: session.csrfToken });
      }

      if (method === 'POST' && path === '/api/auth/password') {
        if (!sessionToken) return json(401, { ok: false, error: 'unauthenticated' });
        const session = service.getSession(sessionToken);
        if (!session) return json(401, { ok: false, error: 'unauthenticated' });
        // CSRF required for state-changing authenticated request.
        if (!service._sessions.validateCsrf(sessionToken, req.headers[CSRF_HEADER])) {
          return json(403, { ok: false, error: 'invalid_csrf' });
        }
        const body = req.body || {};
        const result = await service.changePassword({
          token: sessionToken,
          currentPassword: body.currentPassword,
          newPassword: body.newPassword,
        });
        // All sessions revoked; clear cookie.
        return json(200, result, { 'set-cookie': clearSessionCookie({ secure: false }) });
      }

      return json(404, { ok: false, error: 'not_found' });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        return json(err.status, { ok: false, error: err.reason });
      }
      // Phase 4.8.5.1 (F-1): a malformed Cookie header is a controlled 400,
      // never an uncontrolled 500 or a crash. Handled inside the router's
      // error path so it is subject to the same response shaping as other
      // auth errors (no stack traces, no internal detail).
      if (err instanceof MalformedCookieError) {
        return json(400, { ok: false, error: 'invalid_cookie' });
      }
      return json(500, { ok: false, error: 'auth_error' });
    }
  }

  return { handle };
}

/**
 * Middleware helper: require an authenticated session (and optionally CSRF)
 * for a protected route. Returns null when allowed, or a response when not.
 */
export function requireAuth(service, req, cookies, { requireCsrf = false } = {}) {
  const sessionToken = (cookies || {})[COOKIE_NAME];
  if (!sessionToken) return { status: 401, body: { ok: false, error: 'unauthenticated' } };
  const session = service.getSession(sessionToken);
  if (!session) return { status: 401, body: { ok: false, error: 'unauthenticated' } };
  if (requireCsrf) {
    if (!service._sessions.validateCsrf(sessionToken, (req.headers || {})[CSRF_HEADER])) {
      return { status: 403, body: { ok: false, error: 'invalid_csrf' } };
    }
  }
  return null;
}