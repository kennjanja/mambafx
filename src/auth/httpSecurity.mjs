/**
 * Phase 4.8.4 - Localhost HTTP security helpers.
 *
 * Host-header allowlist + strict Origin validation (DNS-rebinding defense).
 * CORS/Origin checks are defense-in-depth, NEVER authentication.
 */

export const COOKIE_NAME = 'mfx_session';
export const CSRF_HEADER = 'x-mfx-csrf';
export const SETUP_HEADER = 'x-mfx-setup';
export const MAX_BODY_BYTES = 16 * 1024; // 16 KB

/** Build the set of acceptable local Host values for a given port. */
export function allowedHostsForPort(port) {
  const p = String(port);
  return new Set([`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`, `127.0.0.1`, `localhost`, `[::1]`]);
}

/** Validate the Host header against the local allowlist. */
export function isValidHost(hostHeader, port) {
  if (typeof hostHeader !== 'string' || hostHeader === '') return false;
  return allowedHostsForPort(port).has(hostHeader.toLowerCase());
}

/** Build the exact permitted local origins for a given port. */
export function allowedOriginsForPort(port) {
  const p = String(port);
  return new Set([`http://127.0.0.1:${p}`, `http://localhost:${p}`, `http://[::1]:${p}`]);
}

/**
 * Validate an Origin header. If Origin is present it MUST be an allowed local
 * origin. Returns true when absent only if `allowAbsent` (for same-origin
 * navigations) — callers must still require authentication/CSRF.
 */
export function isAllowedOrigin(originHeader, port, { allowAbsent = true } = {}) {
  if (originHeader === undefined || originHeader === '') return allowAbsent;
  return allowedOriginsForPort(port).has(String(originHeader).toLowerCase());
}

/**
 * Phase 4.8.5.1 (F-1): typed error for malformed cookie percent-encoding.
 * decodeURIComponent() throws URIError on malformed percent escapes. A
 * malformed Cookie header must NEVER surface as an uncontrolled 500 or crash
 * a request handler; it is a 400 client error.
 */
export class MalformedCookieError extends Error {
  constructor(detail) {
    super('invalid_cookie');
    this.name = 'MalformedCookieError';
    this.code = 'invalid_cookie';
    this.status = 400;
    this.detail = detail || null;
  }
}
/**
 * Parse a Cookie header into a map.
 * A malformed percent-encoded value throws MalformedCookieError (code
 * 'invalid_cookie', status 400). It is never silently accepted or partially
 * decoded: an authentication cookie must resolve completely or not at all.
 */
export function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || cookieHeader === '') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(val);
    } catch {
      throw new MalformedCookieError(key);
    }
    out[key] = decoded;
  }
  return out;
}

/** Build a Set-Cookie value for the session cookie. */
export function buildSessionCookie(token, { maxAgeSeconds, secure = false } = {}) {
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
  ];
  if (typeof maxAgeSeconds === 'number') attrs.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearSessionCookie({ secure = false } = {}) {
  const attrs = [`${COOKIE_NAME}=`, 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=0'];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

/** Read a bounded JSON body from a Node request stream. */
export function readJsonBody(req, { maxBytes = MAX_BODY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      reject(Object.assign(new Error('unsupported_media_type'), { status: 415 }));
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('payload_too_large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = text === '' ? {} : JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('invalid_json'), { status: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('invalid_json'), { status: 400 }));
      }
    });
    req.on('error', () => reject(Object.assign(new Error('request_error'), { status: 400 })));
  });
}