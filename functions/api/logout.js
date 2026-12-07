import { buildLogoutCookie } from '../../lib/auth.js';
import { errorResponse, isSameOriginRequest, jsonResponse } from '../../lib/http.js';

/**
 * POST /api/logout
 * Clears the admin session cookie.
 */
export async function onRequestPost({ request }) {
  if (!isSameOriginRequest(request)) {
    return errorResponse('Cross-origin requests are not allowed.', 403);
  }
  return jsonResponse(
    { authenticated: false },
    200,
    { 'Set-Cookie': buildLogoutCookie(request) }
  );
}
