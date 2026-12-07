import { isAuthenticatedAdmin } from '../../lib/auth.js';
import {
  buildStorageKey,
  getRuntimeConfig,
  normalizeVisibility,
  validateUploadMetadata,
} from '../../lib/config.js';
import {
  HttpBodyError,
  errorResponse,
  isSameOriginRequest,
  jsonResponse,
  readJsonBody,
} from '../../lib/http.js';
import {
  StorageError,
  createSupabaseSignedUploadUrl,
  listAllSupabaseFiles,
} from '../../lib/supabase.js';

/**
 * POST /api/upload-url (Admin only)
 * Validates file metadata, visibility ('public' | 'private'), and combined storage quota,
 * then returns a signed direct-upload PUT URL for Supabase Storage.
 */
export async function onRequestPost({ request, env }) {
  if (!isSameOriginRequest(request)) {
    return errorResponse('Cross-origin requests are not allowed.', 403);
  }

  const cfg = getRuntimeConfig(env);
  if (!(await isAuthenticatedAdmin(request, cfg))) {
    return errorResponse('Admin authentication required.', 401, 'UNAUTHORIZED');
  }

  if (!cfg.hasSupabase) {
    return errorResponse(
      'Storage is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY.',
      500,
      'MISSING_CONFIG'
    );
  }

  let body;
  try {
    body = await readJsonBody(request, 8192);
  } catch (err) {
    if (err instanceof HttpBodyError) return errorResponse(err.message, err.status);
    return errorResponse('Invalid JSON payload.', 400);
  }

  const visibility = normalizeVisibility(body.visibility);
  const validation = validateUploadMetadata(
    { name: body.name, size: body.size, type: body.type },
    cfg
  );
  if (!validation.ok) {
    return errorResponse(validation.error, 400, 'INVALID_FILE');
  }

  try {
    // Check combined (public + private) free-tier storage quota before allowing upload
    const { totalBytes } = await listAllSupabaseFiles(cfg);
    if (totalBytes + Number(body.size) > cfg.storageQuotaBytes) {
      const remainingMb = Math.max(
        0,
        (cfg.storageQuotaBytes - totalBytes) / (1024 * 1024)
      ).toFixed(1);
      return errorResponse(
        `Not enough storage space remaining (${remainingMb} MB free of ${cfg.storageQuotaMb} MB quota). Delete old files and try again.`,
        413,
        'QUOTA_EXCEEDED'
      );
    }

    const storageKey = buildStorageKey(validation.cleanBaseName);
    const signed = await createSupabaseSignedUploadUrl(cfg, storageKey, visibility);

    return jsonResponse({
      uploadUrl: signed.uploadUrl,
      method: 'PUT',
      key: signed.key,
      visibility,
      name: validation.cleanBaseName,
      contentType: validation.contentType,
      downloadPath:
        visibility === 'private'
          ? `/p/${encodeURIComponent(signed.key)}`
          : `/d/${encodeURIComponent(signed.key)}`,
    });
  } catch (err) {
    if (err instanceof StorageError) {
      return errorResponse(err.message, err.status, err.code);
    }
    return errorResponse('Could not create upload URL.', 502);
  }
}
