import { isAuthenticatedAdmin } from '../../../lib/auth.js';
import {
  getRuntimeConfig,
  isValidStorageKey,
  normalizeVisibility,
  toObjectPath,
} from '../../../lib/config.js';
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
  listAllSupabaseFiles,
  listSupabaseFiles,
} from '../../../lib/supabase.js';

/**
 * GET /api/files
 * - Default (public): lists ONLY public files (no login needed).
 * - ?scope=all (admin only): lists BOTH public and private files + combined totals.
 */
export async function onRequestGet({ request, env }) {
  const cfg = getRuntimeConfig(env);
  if (!cfg.hasSupabase) {
    return errorResponse(
      'Storage is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in environment variables.',
      500,
      'MISSING_CONFIG'
    );
  }

  const url = new URL(request.url);
  const scope = url.searchParams.get('scope') || 'public';

  if (scope === 'all') {
    if (!(await isAuthenticatedAdmin(request, cfg))) {
      return errorResponse('Admin authentication required.', 401, 'UNAUTHORIZED');
    }
    try {
      const data = await listAllSupabaseFiles(cfg);
      return jsonResponse({
        files: data.files,
        totalBytes: data.totalBytes,
        publicBytes: data.publicBytes,
        privateBytes: data.privateBytes,
        publicCount: data.publicCount,
        privateCount: data.privateCount,
        count: data.files.length,
        quotaBytes: cfg.storageQuotaBytes,
      });
    } catch (err) {
      if (err instanceof StorageError) {
        return errorResponse(err.message, err.status, err.code);
      }
      return errorResponse('Failed to load files from storage.', 502);
    }
  }

  try {
    const { files, totalBytes } = await listSupabaseFiles(cfg, 'public');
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
 * Supports either:
 *   - { items: [{ key: "...", visibility: "public" | "private" }, ...] }
 *   - { keys: ["..."] } (defaults to public for backwards compatibility)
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

  let targets = [];
  if (Array.isArray(body.items) && body.items.length > 0) {
    targets = body.items.map((item) => ({
      key: item?.key,
      visibility: normalizeVisibility(item?.visibility),
    }));
  } else if (Array.isArray(body.keys) && body.keys.length > 0) {
    targets = body.keys.map((key) => ({ key, visibility: 'public' }));
  } else {
    return errorResponse('Provide at least one file to delete.', 400);
  }

  if (targets.length > 100) {
    return errorResponse('You can delete at most 100 files per request.', 400);
  }

  const objectPathsSet = new Set();
  for (const t of targets) {
    if (!isValidStorageKey(t.key)) {
      return errorResponse('One or more file identifiers are invalid.', 400);
    }
    objectPathsSet.add(toObjectPath(t.key, t.visibility));
  }

  try {
    const { deleted } = await deleteSupabaseFiles(cfg, [...objectPathsSet]);
    return jsonResponse({ deleted, count: deleted.length });
  } catch (err) {
    if (err instanceof StorageError) {
      return errorResponse(err.message, err.status, err.code);
    }
    return errorResponse('Failed to delete selected files.', 502);
  }
}
