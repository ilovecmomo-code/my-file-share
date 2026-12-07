/**
 * Zero-dependency Supabase Storage REST client for Cloudflare Pages Functions.
 *
 * Compatible with BOTH:
 *  - Modern Supabase Secret keys (`sb_secret_...`) -> sent via `apikey` header only
 *  - Legacy JWT `service_role` keys (`eyJ...`)     -> sent via `apikey` + `Authorization: Bearer`
 *
 * Uses a PRIVATE bucket so all downloads go through short-lived signed URLs
 * with `Content-Disposition: attachment` forced via the `?download=` parameter.
 */

import {
  SIGNED_DOWNLOAD_TTL_SECONDS,
  displayNameFromKey,
  getCategoryForFilename,
  getDefaultMimeForFilename,
  getExtension,
} from './config.js';

export class StorageError extends Error {
  constructor(message, status = 502, code = 'STORAGE_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Builds auth headers compatible with both new sb_secret_ keys and legacy service_role JWTs.
 * Never logs or exposes the key.
 */
export function buildSupabaseHeaders(secretKey, extra = {}) {
  const headers = {
    apikey: secretKey,
    ...extra,
  };
  if (secretKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  return headers;
}

function storageBaseUrl(cfg) {
  return `${cfg.supabaseUrl}/storage/v1`;
}

function encodeObjectPath(key) {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function parseErrorMessage(response) {
  try {
    const text = await response.text();
    if (!text) return `Storage request failed (${response.status}).`;
    const parsed = JSON.parse(text);
    return parsed.message || parsed.error || parsed.msg || text.slice(0, 200);
  } catch {
    return `Storage request failed (${response.status}).`;
  }
}

function mapSupabaseFailure(response, detail) {
  const lower = String(detail || '').toLowerCase();
  if (
    response.status === 404 ||
    (response.status === 400 && (lower.includes('not found') || lower.includes('not_found')))
  ) {
    return new StorageError(detail || 'File or bucket not found.', 404, 'NOT_FOUND');
  }
  if (response.status === 401 || response.status === 403) {
    return new StorageError(
      'Storage authentication failed. Verify SUPABASE_SECRET_KEY in environment variables.',
      502,
      'STORAGE_AUTH_ERROR'
    );
  }
  if (response.status === 402 || response.status === 540) {
    return new StorageError(
      'Storage project is paused or over its free-tier quota. Check your Supabase dashboard.',
      503,
      'STORAGE_PAUSED'
    );
  }
  return new StorageError(
    detail || `Storage service returned HTTP ${response.status}.`,
    502,
    'STORAGE_ERROR'
  );
}

/**
 * Lists all uploaded files at the root of the configured bucket.
 * Filters out Supabase placeholder files and subdirectories.
 */
export async function listSupabaseFiles(cfg) {
  const endpoint = `${storageBaseUrl(cfg)}/object/list/${encodeURIComponent(cfg.bucket)}`;
  const pageSize = 1000;
  const maxPages = 5;
  const items = [];

  for (let page = 0; page < maxPages; page++) {
    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: buildSupabaseHeaders(cfg.supabaseSecretKey, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          prefix: '',
          limit: pageSize,
          offset: page * pageSize,
          sortBy: { column: 'created_at', order: 'desc' },
        }),
      });
    } catch {
      throw new StorageError(
        'Unable to reach Supabase Storage. If using the free plan, verify the project is not paused.',
        503,
        'STORAGE_UNREACHABLE'
      );
    }

    if (!response.ok) {
      const detail = await parseErrorMessage(response);
      throw mapSupabaseFailure(response, detail);
    }

    const batch = await response.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    for (const obj of batch) {
      // Skip folder stubs (id is null) and Supabase's internal placeholder
      if (!obj || !obj.name || obj.id === null) continue;
      if (obj.name === '.emptyFolderPlaceholder' || obj.name.startsWith('.')) continue;

      const displayName = displayNameFromKey(obj.name);
      const size = Number(obj.metadata?.size ?? obj.size ?? 0);
      const uploadedAt = obj.created_at || obj.updated_at || new Date().toISOString();
      const mimeType =
        obj.metadata?.mimetype || obj.metadata?.contentType || getDefaultMimeForFilename(displayName);

      items.push({
        key: obj.name,
        name: displayName,
        ext: getExtension(displayName),
        category: getCategoryForFilename(displayName),
        size: Number.isFinite(size) ? size : 0,
        mimeType,
        uploadedAt,
        downloadPath: `/d/${encodeURIComponent(obj.name)}`,
      });
    }

    if (batch.length < pageSize) break;
  }

  // Ensure consistent newest-first sort
  items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

  const totalBytes = items.reduce((sum, item) => sum + item.size, 0);
  return { files: items, totalBytes };
}

/**
 * Generates a single-use, time-limited signed upload URL (valid 2 hours).
 * The browser PUTs file bytes directly to Supabase so large files never flow
 * through serverless function memory or payload limits.
 */
export async function createSupabaseSignedUploadUrl(cfg, storageKey) {
  const endpoint = `${storageBaseUrl(cfg)}/object/upload/sign/${encodeURIComponent(
    cfg.bucket
  )}/${encodeObjectPath(storageKey)}`;

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: buildSupabaseHeaders(cfg.supabaseSecretKey, {
        'Content-Type': 'application/json',
        'x-upsert': 'false',
      }),
      body: JSON.stringify({}),
    });
  } catch {
    throw new StorageError('Unable to reach Supabase Storage to prepare upload.', 503);
  }

  if (!response.ok) {
    const detail = await parseErrorMessage(response);
    throw mapSupabaseFailure(response, detail);
  }

  const data = await response.json();
  const rawUrl = data?.url || data?.signedURL || data?.signedUrl;
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new StorageError('Supabase did not return a signed upload URL.', 502);
  }

  const fullUrl = rawUrl.startsWith('http')
    ? rawUrl
    : `${storageBaseUrl(cfg)}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;

  return {
    uploadUrl: fullUrl,
    key: storageKey,
  };
}

/**
 * Creates a short-lived signed download URL with `?download=<filename>` appended
 * so browsers always trigger a safe attachment download with the original name.
 */
export async function createSupabaseSignedDownloadUrl(
  cfg,
  storageKey,
  expiresIn = SIGNED_DOWNLOAD_TTL_SECONDS
) {
  const endpoint = `${storageBaseUrl(cfg)}/object/sign/${encodeURIComponent(
    cfg.bucket
  )}/${encodeObjectPath(storageKey)}`;

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: buildSupabaseHeaders(cfg.supabaseSecretKey, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({ expiresIn }),
    });
  } catch {
    throw new StorageError('Unable to reach Supabase Storage.', 503);
  }

  if (!response.ok) {
    const detail = await parseErrorMessage(response);
    throw mapSupabaseFailure(response, detail);
  }

  const data = await response.json();
  const signedPath = data?.signedURL || data?.signedUrl;
  if (!signedPath || typeof signedPath !== 'string') {
    throw new StorageError('File not found.', 404, 'NOT_FOUND');
  }

  const baseSigned = signedPath.startsWith('http')
    ? signedPath
    : `${storageBaseUrl(cfg)}${signedPath.startsWith('/') ? '' : '/'}${signedPath}`;

  const downloadName = displayNameFromKey(storageKey);
  const sep = baseSigned.includes('?') ? '&' : '?';
  return `${baseSigned}${sep}download=${encodeURIComponent(downloadName)}`;
}

/**
 * Deletes one or more files using Supabase's official batch remove endpoint:
 * DELETE /storage/v1/object/{bucket} with JSON body { prefixes: [...] }.
 */
export async function deleteSupabaseFiles(cfg, keys) {
  if (!Array.isArray(keys) || keys.length === 0) return { deleted: [] };

  const endpoint = `${storageBaseUrl(cfg)}/object/${encodeURIComponent(cfg.bucket)}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'DELETE',
      headers: buildSupabaseHeaders(cfg.supabaseSecretKey, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({ prefixes: keys }),
    });
  } catch {
    throw new StorageError('Unable to reach Supabase Storage to delete files.', 503);
  }

  if (!response.ok) {
    const detail = await parseErrorMessage(response);
    throw mapSupabaseFailure(response, detail);
  }

  const result = await response.json().catch(() => []);
  const deleted = Array.isArray(result) ? result.map((item) => item?.name).filter(Boolean) : keys;
  return { deleted };
}
