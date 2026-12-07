import {
  buildSessionCookie,
  checkLoginRateLimit,
  clearFailedLogins,
  createSessionToken,
  recordFailedLogin,
  sleep,
  verifyPassword,
} from '../../lib/auth.js';
import { getRuntimeConfig } from '../../lib/config.js';
import {
  HttpBodyError,
  errorResponse,
  getClientIp,
  isSameOriginRequest,
  jsonResponse,
  readJsonBody,
} from '../../lib/http.js';

/**
 * POST /api/login
 * Validates the single admin password from ADMIN_PASSWORD env var and issues
 * a signed HttpOnly session cookie.
 */
export async function onRequestPost({ request, env }) {
  if (!isSameOriginRequest(request)) {
    return errorResponse('Cross-origin login requests are not allowed.', 403);
  }

  const cfg = getRuntimeConfig(env);
  if (!cfg.hasAdminPassword) {
    return errorResponse(
      'Server is missing ADMIN_PASSWORD. Set it in your Cloudflare Pages environment variables.',
      500,
      'MISSING_CONFIG'
    );
  }

  const ip = getClientIp(request);
  const limit = checkLoginRateLimit(ip);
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
  const valid = await verifyPassword(password, cfg.adminPassword);

  if (!valid) {
    recordFailedLogin(ip);
    // Small uniform delay slows down automated password guessing
    await sleep(350);
    return errorResponse('Incorrect password.', 401, 'INVALID_PASSWORD');
  }

  clearFailedLogins(ip);
  const token = await createSessionToken(cfg);
  return jsonResponse(
    { authenticated: true },
    200,
    { 'Set-Cookie': buildSessionCookie(token, request) }
  );
}
