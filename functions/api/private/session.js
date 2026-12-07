import { getPrivateAccessRole } from '../../../lib/auth.js';
import { getRuntimeConfig } from '../../../lib/config.js';
import { jsonResponse } from '../../../lib/http.js';

/**
 * GET /api/private/session
 * Checks whether the caller holds a valid private viewer OR admin session cookie.
 */
export async function onRequestGet({ request, env }) {
  const cfg = getRuntimeConfig(env);
  const role = await getPrivateAccessRole(request, cfg);
  return jsonResponse({
    authenticated: role !== null,
    role,
    configured: cfg.hasPrivatePassword,
  });
}
