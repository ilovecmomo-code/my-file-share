import {
  buildPrivateSessionCookie,
  checkLoginRateLimit,
  clearFailedLogins,
  createViewerSessionToken,
  recordFailedLogin,
  sleep,
  verifyPassword,
} from '../../../lib/auth.js';
import { getRuntimeConfig } from '../../../lib/config.js';
import {
  HttpBodyError,
  errorResponse,
  getClientIp,
  isSameOriginRequest,
  jsonResponse,
  readJsonBody,
} from '../../../lib/http.js';

/**
 * POST /api/private/login
 * Verifies PRIVATE_PASSWORD and issues a read-only viewer HttpOnly cookie.
 * This cookie ONLY grants access to view & download /private files — it CANNOT upload or delete.
 */
export async function onRequestPost({ request, env }) {
  if (!isSameOriginRequest(request)) {
    return errorResponse('Cross-origin login requests are not allowed.', 403);
  }

  const cfg = getRuntimeConfig(env);
  if (!cfg.hasPrivatePassword) {
    return errorResponse(
      'The private section is not enabled yet. The site owner needs to set PRIVATE_PASSWORD in Cloudflare Pages environment variables.',
      503,
      'PRIVATE_DISABLED'
    );
  }

  const ip = getClientIp(request);
  const limit = checkLoginRateLimit(ip, 'private');
  if (!limit.allowed) {
    return errorResponse(
      `Too many failed attempts. Please wait ${Math.ceil(limit.retryAfterSec / 60)} minute(s) and try again.`,
      429,
      'RATE_LIMITED',
      { 'Retry-After': String(limit.retryAfterSec) }
    );
  }

  let body;
  try {
    body = await readJsonBody(request, 4096);
  } catch (err) {
    if (err instanceof HttpBodyError) return errorResponse(err.message, err.status);
    return errorResponse('Invalid request body.', 400);
  }

  const password = typeof body.password === 'string' ? body.password : '';
  const valid = await verifyPassword(password, cfg.privatePassword);

  if (!valid) {
    recordFailedLogin(ip, 'private');
    await sleep(350);
    return errorResponse('Incorrect password.', 401, 'INVALID_PASSWORD');
  }

  clearFailedLogins(ip, 'private');
  const token = await createViewerSessionToken(cfg);
  return jsonResponse(
    { authenticated: true, role: 'viewer' },
    200,
    { 'Set-Cookie': buildPrivateSessionCookie(token, request) }
  );
}
