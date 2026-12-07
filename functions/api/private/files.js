import { getPrivateAccessRole } from '../../../lib/auth.js';
import { getRuntimeConfig } from '../../../lib/config.js';
import { errorResponse, jsonResponse } from '../../../lib/http.js';
import { StorageError, listSupabaseFiles } from '../../../lib/supabase.js';

/**
 * GET /api/private/files (Private viewer or Admin only)
 * Lists files inside the `private/` folder of the storage bucket.
 */
export async function onRequestGet({ request, env }) {
  const cfg = getRuntimeConfig(env);
  const role = await getPrivateAccessRole(request, cfg);
  if (!role) {
    return errorResponse('Password required to access private files.', 401, 'UNAUTHORIZED');
  }

  if (!cfg.hasSupabase) {
    return errorResponse(
      'Storage is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY.',
      500,
      'MISSING_CONFIG'
    );
  }

  try {
    const { files, totalBytes } = await listSupabaseFiles(cfg, 'private');
    return jsonResponse({
      files,
      totalBytes,
      count: files.length,
    });
  } catch (err) {
    if (err instanceof StorageError) {
      return errorResponse(err.message, err.status, err.code);
    }
    return errorResponse('Failed to load private files.', 502);
  }
}
