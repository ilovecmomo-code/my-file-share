import { buildPrivateLogoutCookie } from '../../../lib/auth.js';
import { errorResponse, isSameOriginRequest, jsonResponse } from '../../../lib/http.js';

/**
 * POST /api/private/logout
 * Clears the private viewer session cookie.
 */
export async function onRequestPost({ request }) {
  if (!isSameOriginRequest(request)) {
    return errorResponse('Cross-origin requests are not allowed.', 403);
  }
  return jsonResponse(
    { authenticated: false },
    200,
    { 'Set-Cookie': buildPrivateLogoutCookie(request) }
  );
}
