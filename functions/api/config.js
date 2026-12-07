import { getPublicConfig } from '../../lib/config.js';
import { jsonResponse } from '../../lib/http.js';

/**
 * GET /api/config
 * Returns non-sensitive runtime rules (max file size, quota, allowed extensions).
 */
export async function onRequestGet({ env }) {
  return jsonResponse(getPublicConfig(env, 'supabase'));
}
