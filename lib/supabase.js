/**
 * Zero-dependency Supabase Storage REST client for Cloudflare Pages Functions.
 *
 * Compatible with BOTH:
 *  - Modern Supabase Secret keys (`sb_secret_...`) -> sent via `apikey` header only
 *  - Legacy JWT `service_role` keys (`eyJ...`)     -> sent via `apikey` + `Authorization: Bearer`
 *
 * Uses a single PRIVATE bucket with two folders:
 *  - Public files:  bucket root (`<key>`)         -> served via /d/<key> (no login)
 *  - Private files: `private/` (`private/<key>`)  -> served via /p/<key> (password required)
 */

import {
  PRIVATE_FOLDER,
  SIGNED_DOWNLOAD_TTL_SECONDS,
  displayNameFromKey,
  getCategoryForFilename,
  getDefaultMimeForFilename,
  getExtension,
  normalizeVisibility,
  toObjectPath,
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

function encodeObjectPath(objectPath) {
  return objectPath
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
  if (lower.includes('invalid path specified in request url')) {
    return new StorageError(
      'SUPABASE_URL includes an extra path (like /rest/v1). Use only https://<project-ref>.supabase.co and redeploy.',
      500,
      'BAD_SUPABASE_URL'
    );
  }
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
 * Lists uploaded files in either the public root ('public') or the private folder ('private').
 * Skips folder stubs (id === null) and Supabase placeholder files.
 */
export async function listSupabaseFiles(cfg, visibility = 'public') {
  const vis = normalizeVisibility(visibility);
  const prefix = vis === 'private' ? PRIVATE_FOLDER : '';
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
          prefix,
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
      // Skip folder stubs (id is null — e.g. the `private` directory stub at bucket root)
      if (!obj || !obj.name || obj.id === null) continue;

      const folderPrefix = `${PRIVATE_FOLDER}/`;
      const relKey =
        vis === 'private' && obj.name.startsWith(folderPrefix)
          ? obj.name.slice(folderPrefix.length)
          : obj.name;

      if (!relKey || relKey === '.emptyFolderPlaceholder' || relKey.startsWith('.')) continue;
      if (relKey.includes('/')) continue;

      const displayName = displayNameFromKey(relKey);
      const size = Number(obj.metadata?.size ?? obj.size ?? 0);
      const uploadedAt = obj.created_at || obj.updated_at || new Date().toISOString();
      const mimeType =
        obj.metadata?.mimetype || obj.metadata?.contentType || getDefaultMimeForFilename(displayName);

      items.push({
        key: relKey,
        visibility: vis,
        name: displayName,
        ext: getExtension(displayName),
        category: getCategoryForFilename(displayName),
        size: Number.isFinite(size) ? size : 0,
        mimeType,
        uploadedAt,
        downloadPath:
          vis === 'private'
            ? `/p/${encodeURIComponent(relKey)}`
            : `/d/${encodeURIComponent(relKey)}`,
      });
    }

    if (batch.length < pageSize) break;
  }

  items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

  const totalBytes = items.reduce((sum, item) => sum + item.size, 0);
  return { files: items, totalBytes };
}

/**
 * Lists both public and private files in parallel (used by Admin & quota checks).
 */
export async function listAllSupabaseFiles(cfg) {
  const [pub, priv] = await Promise.all([
    listSupabaseFiles(cfg, 'public'),
    listSupabaseFiles(cfg, 'private'),
  ]);
  const files = [...pub.files, ...priv.files].sort(
    (a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
  );
  return {
    files,
    totalBytes: pub.totalBytes + priv.totalBytes,
    publicBytes: pub.totalBytes,
    privateBytes: priv.totalBytes,
    publicCount: pub.files.length,
    privateCount: priv.files.length,
  };
}

/**
 * Generates a single-use, time-limited signed upload URL (valid 2 hours).
 */
export async function createSupabaseSignedUploadUrl(cfg, storageKey, visibility = 'public') {
  const objectPath = toObjectPath(storageKey, visibility);
  const endpoint = `${storageBaseUrl(cfg)}/object/upload/sign/${encodeURIComponent(
    cfg.bucket
  )}/${encodeObjectPath(objectPath)}`;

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
    visibility: normalizeVisibility(visibility),
  };
}

/**
 * Creates a short-lived signed download URL with `?download=<filename>` appended
 * so browsers always trigger a safe attachment download with the original name.
 */
export async function createSupabaseSignedDownloadUrl(
  cfg,
  storageKey,
  visibility = 'public',
  expiresIn = SIGNED_DOWNLOAD_TTL_SECONDS
) {
  const objectPath = toObjectPath(storageKey, visibility);
  const endpoint = `${storageBaseUrl(cfg)}/object/sign/${encodeURIComponent(
    cfg.bucket
  )}/${encodeObjectPath(objectPath)}`;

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
 * Deletes one or more objects using Supabase's official batch remove endpoint.
 * Accepts full bucket object paths (e.g. "123__a.pdf" or "private/456__b.pdf").
 */
export async function deleteSupabaseFiles(cfg, objectPaths) {
  if (!Array.isArray(objectPaths) || objectPaths.length === 0) return { deleted: [] };

  const endpoint = `${storageBaseUrl(cfg)}/object/${encodeURIComponent(cfg.bucket)}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'DELETE',
      headers: buildSupabaseHeaders(cfg.supabaseSecretKey, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({ prefixes: objectPaths }),
    });
  } catch {
    throw new StorageError('Unable to reach Supabase Storage to delete files.', 503);
  }

  if (!response.ok) {
    const detail = await parseErrorMessage(response);
    throw mapSupabaseFailure(response, detail);
  }

  const result = await response.json().catch(() => []);
  const deleted = Array.isArray(result)
    ? result.map((item) => item?.name).filter(Boolean)
    : objectPaths;
  return { deleted };
}
