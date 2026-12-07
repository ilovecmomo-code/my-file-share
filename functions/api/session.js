import { isAuthenticatedAdmin } from '../../lib/auth.js';
import { getRuntimeConfig } from '../../lib/config.js';
import { jsonResponse } from '../../lib/http.js';

/**
 * GET /api/session
 * Returns whether the caller currently holds a valid admin session cookie.
 */
export async function onRequestGet({ request, env }) {
  const cfg = getRuntimeConfig(env);
  const authenticated = await isAuthenticatedAdmin(request, cfg);
  return jsonResponse({
    authenticated,
    configured: cfg.hasAdminPassword && cfg.hasSupabase,
  });
}
