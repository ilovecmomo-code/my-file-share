import { isAuthenticatedAdmin } from '../../../lib/auth.js';
import { getRuntimeConfig, isValidStorageKey } from '../../../lib/config.js';
import {
  errorResponse,
  isSameOriginRequest,
  jsonResponse,
  safeDecodeParam,
} from '../../../lib/http.js';
import { StorageError, deleteSupabaseFiles } from '../../../lib/supabase.js';

/**
 * DELETE /api/files/:key (Admin only — single file delete)
 */
export async function onRequestDelete({ request, env, params }) {
  if (!isSameOriginRequest(request)) {
    return errorResponse('Cross-origin requests are not allowed.', 403);
  }

  const cfg = getRuntimeConfig(env);
  if (!(await isAuthenticatedAdmin(request, cfg))) {
    return errorResponse('Admin authentication required.', 401, 'UNAUTHORIZED');
  }

  if (!cfg.hasSupabase) {
    return errorResponse('Storage is not configured.', 500, 'MISSING_CONFIG');
  }

  const key = safeDecodeParam(params?.key || '');
  if (!isValidStorageKey(key)) {
    return errorResponse('Invalid file identifier.', 400);
  }

  try {
    await deleteSupabaseFiles(cfg, [key]);
    return jsonResponse({ deleted: key });
  } catch (err) {
    if (err instanceof StorageError) {
      return errorResponse(err.message, err.status, err.code);
    }
    return errorResponse('Failed to delete file.', 502);
  }
}
