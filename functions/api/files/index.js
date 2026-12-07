import { isAuthenticatedAdmin } from '../../../lib/auth.js';
import { getRuntimeConfig, isValidStorageKey } from '../../../lib/config.js';
import {
  HttpBodyError,
  errorResponse,
  isSameOriginRequest,
  jsonResponse,
  readJsonBody,
} from '../../../lib/http.js';
import {
  StorageError,
  deleteSupabaseFiles,
  listSupabaseFiles,
} from '../../../lib/supabase.js';

/**
 * GET /api/files (Public)
 * Lists all uploaded files with metadata and permanent shareable download paths.
 */
export async function onRequestGet({ env }) {
  const cfg = getRuntimeConfig(env);
  if (!cfg.hasSupabase) {
    return errorResponse(
      'Storage is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in environment variables.',
      500,
      'MISSING_CONFIG'
    );
  }

  try {
    const { files, totalBytes } = await listSupabaseFiles(cfg);
    return jsonResponse({
      files,
      totalBytes,
      count: files.length,
      quotaBytes: cfg.storageQuotaBytes,
    });
  } catch (err) {
    if (err instanceof StorageError) {
      return errorResponse(err.message, err.status, err.code);
    }
    return errorResponse('Failed to load files from storage.', 502);
  }
}

/**
 * DELETE /api/files (Admin only — batch delete)
 * Body: { keys: ["key1", "key2", ...] }
 */
export async function onRequestDelete({ request, env }) {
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

  let body;
  try {
    body = await readJsonBody(request, 64 * 1024);
  } catch (err) {
    if (err instanceof HttpBodyError) return errorResponse(err.message, err.status);
    return errorResponse('Invalid JSON payload.', 400);
  }

  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    return errorResponse('Provide at least one file key to delete.', 400);
  }
  if (body.keys.length > 100) {
    return errorResponse('You can delete at most 100 files per request.', 400);
  }

  const uniqueKeys = [...new Set(body.keys)];
  for (const key of uniqueKeys) {
    if (!isValidStorageKey(key)) {
      return errorResponse('One or more file identifiers are invalid.', 400);
    }
  }

  try {
    const { deleted } = await deleteSupabaseFiles(cfg, uniqueKeys);
    return jsonResponse({ deleted, count: deleted.length });
  } catch (err) {
    if (err instanceof StorageError) {
      return errorResponse(err.message, err.status, err.code);
    }
    return errorResponse('Failed to delete selected files.', 502);
  }
}
