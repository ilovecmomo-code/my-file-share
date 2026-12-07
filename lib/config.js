/**
 * Shared server-side configuration, file rules, and safe filename utilities.
 * Zero runtime dependencies so it works identically in Cloudflare Pages Functions
 * (Web Standards runtime) and Node.js 20+ (local dev server).
 */

export const SUPABASE_FREE_MAX_FILE_MB = 50;
export const DEFAULT_MAX_FILE_SIZE_MB = 25;
export const DEFAULT_STORAGE_QUOTA_MB = 1024; // 1 GB Supabase Free plan
export const DEFAULT_BUCKET = 'shared-files';
export const PRIVATE_FOLDER = 'private';
export const SIGNED_DOWNLOAD_TTL_SECONDS = 300; // 5 minutes per redirect

/**
 * Curated allowlist of safe, everyday file types grouped by category.
 * Active web formats (.html, .htm, .svg, .js) and executables (.exe, .sh, .bat,
 * .php, etc.) are intentionally excluded to reduce XSS and malware risk.
 */
export const ALLOWED_FILE_TYPES = {
  // Documents
  pdf: { category: 'documents', mimes: ['application/pdf'] },
  txt: { category: 'documents', mimes: ['text/plain'] },
  md: { category: 'documents', mimes: ['text/markdown', 'text/plain', 'text/x-markdown'] },
  rtf: { category: 'documents', mimes: ['application/rtf', 'text/rtf'] },
  doc: { category: 'documents', mimes: ['application/msword'] },
  docx: {
    category: 'documents',
    mimes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  odt: { category: 'documents', mimes: ['application/vnd.oasis.opendocument.text'] },
  ppt: { category: 'documents', mimes: ['application/vnd.ms-powerpoint'] },
  pptx: {
    category: 'documents',
    mimes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  },
  odp: { category: 'documents', mimes: ['application/vnd.oasis.opendocument.presentation'] },
  epub: { category: 'documents', mimes: ['application/epub+zip'] },

  // Data & Spreadsheets
  csv: { category: 'data', mimes: ['text/csv', 'text/plain', 'application/vnd.ms-excel'] },
  tsv: { category: 'data', mimes: ['text/tab-separated-values', 'text/plain'] },
  xls: { category: 'data', mimes: ['application/vnd.ms-excel'] },
  xlsx: {
    category: 'data',
    mimes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  },
  ods: { category: 'data', mimes: ['application/vnd.oasis.opendocument.spreadsheet'] },
  json: { category: 'data', mimes: ['application/json', 'text/json', 'text/plain'] },
  xml: { category: 'data', mimes: ['application/xml', 'text/xml'] },
  yaml: { category: 'data', mimes: ['application/yaml', 'text/yaml', 'text/x-yaml', 'text/plain'] },
  yml: { category: 'data', mimes: ['application/yaml', 'text/yaml', 'text/x-yaml', 'text/plain'] },

  // Images (SVG intentionally omitted to prevent embedded script XSS)
  png: { category: 'images', mimes: ['image/png'] },
  jpg: { category: 'images', mimes: ['image/jpeg'] },
  jpeg: { category: 'images', mimes: ['image/jpeg'] },
  webp: { category: 'images', mimes: ['image/webp'] },
  gif: { category: 'images', mimes: ['image/gif'] },
  avif: { category: 'images', mimes: ['image/avif'] },
  bmp: { category: 'images', mimes: ['image/bmp', 'image/x-ms-bmp'] },

  // Archives
  zip: {
    category: 'archives',
    mimes: ['application/zip', 'application/x-zip-compressed', 'multipart/x-zip'],
  },
  tar: { category: 'archives', mimes: ['application/x-tar'] },
  gz: { category: 'archives', mimes: ['application/gzip', 'application/x-gzip'] },
  tgz: { category: 'archives', mimes: ['application/gzip', 'application/x-compressed'] },
  '7z': { category: 'archives', mimes: ['application/x-7z-compressed'] },
  rar: { category: 'archives', mimes: ['application/vnd.rar', 'application/x-rar-compressed'] },

  // Audio & Video
  mp3: { category: 'media', mimes: ['audio/mpeg', 'audio/mp3'] },
  wav: { category: 'media', mimes: ['audio/wav', 'audio/x-wav', 'audio/wave'] },
  ogg: { category: 'media', mimes: ['audio/ogg', 'video/ogg', 'application/ogg'] },
  m4a: { category: 'media', mimes: ['audio/mp4', 'audio/x-m4a'] },
  flac: { category: 'media', mimes: ['audio/flac', 'audio/x-flac'] },
  mp4: { category: 'media', mimes: ['video/mp4'] },
  webm: { category: 'media', mimes: ['video/webm', 'audio/webm'] },
  mov: { category: 'media', mimes: ['video/quicktime'] },
};

export const ALLOWED_EXTENSIONS = Object.keys(ALLOWED_FILE_TYPES);

// Generic MIME types browsers/OSes often send when they don't recognize an extension
const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

// Separator between collision-proof prefix and readable display filename
const KEY_PREFIX_RE = /^(\d{13}-[a-z0-9]{6})__(.+)$/;

function parsePositiveNumber(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.min(num, max);
}

function normalizeSupabaseOrigin(rawValue) {
  const trimmed = String(rawValue || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    // Strip accidental paths like /rest/v1 or /storage/v1 copied from Supabase's Data API page
    return new URL(trimmed).origin;
  } catch {
    return trimmed;
  }
}

/**
 * Reads runtime settings from environment variables.
 * Secret fields are never returned by getPublicConfig().
 */
export function getRuntimeConfig(env = {}) {
  const maxFileSizeMb = parsePositiveNumber(
    env.MAX_FILE_SIZE_MB,
    DEFAULT_MAX_FILE_SIZE_MB,
    1,
    SUPABASE_FREE_MAX_FILE_MB
  );
  const storageQuotaMb = parsePositiveNumber(
    env.STORAGE_QUOTA_MB,
    DEFAULT_STORAGE_QUOTA_MB,
    10,
    102400
  );
  const bucket = String(env.SUPABASE_BUCKET || DEFAULT_BUCKET)
    .trim()
    .replace(/^\/+|\/+$/g, '') || DEFAULT_BUCKET;

  const supabaseUrl = normalizeSupabaseOrigin(env.SUPABASE_URL);
  const supabaseSecretKey = String(
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || ''
  ).trim();
  const adminPassword = String(env.ADMIN_PASSWORD || '');
  const privatePassword = String(env.PRIVATE_PASSWORD || '');
  const sessionSecret = String(env.SESSION_SECRET || '');
  const siteName = String(env.SITE_NAME || 'Shelf').trim().slice(0, 60) || 'Shelf';

  return {
    siteName,
    maxFileSizeMb,
    maxFileSizeBytes: Math.round(maxFileSizeMb * 1024 * 1024),
    storageQuotaMb,
    storageQuotaBytes: Math.round(storageQuotaMb * 1024 * 1024),
    bucket,
    supabaseUrl,
    supabaseSecretKey,
    adminPassword,
    privatePassword,
    sessionSecret,
    hasSupabase: Boolean(supabaseUrl && supabaseSecretKey),
    hasAdminPassword: adminPassword.length > 0,
    hasPrivatePassword: privatePassword.length > 0,
  };
}

/**
 * Safe subset exposed to the browser via GET /api/config.
 * Contains ZERO secrets or private storage details.
 */
export function getPublicConfig(env = {}, storageMode = 'supabase') {
  const cfg = getRuntimeConfig(env);
  return {
    siteName: cfg.siteName,
    maxFileSizeMb: cfg.maxFileSizeMb,
    maxFileSizeBytes: cfg.maxFileSizeBytes,
    storageQuotaMb: cfg.storageQuotaMb,
    storageQuotaBytes: cfg.storageQuotaBytes,
    allowedExtensions: ALLOWED_EXTENSIONS,
    privateEnabled: cfg.hasPrivatePassword,
    storageMode,
  };
}

export function normalizeVisibility(value) {
  return String(value || '').toLowerCase() === 'private' ? 'private' : 'public';
}

/**
 * Maps a validated flat storage key + visibility ('public' | 'private') to its
 * exact path inside the Supabase bucket. Public files stay at root so existing
 * links never break; private files live under `private/<key>`.
 */
export function toObjectPath(key, visibility = 'public') {
  return normalizeVisibility(visibility) === 'private'
    ? `${PRIVATE_FOLDER}/${key}`
    : key;
}

export function getExtension(filename) {
  const name = String(filename || '').trim();
  const lastDot = name.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === name.length - 1) return '';
  return name.slice(lastDot + 1).toLowerCase();
}

export function getCategoryForFilename(filename) {
  const ext = getExtension(filename);
  return ALLOWED_FILE_TYPES[ext]?.category || 'other';
}

export function getDefaultMimeForFilename(filename) {
  const ext = getExtension(filename);
  return ALLOWED_FILE_TYPES[ext]?.mimes?.[0] || 'application/octet-stream';
}

/**
 * Validates file name, size, extension, and MIME type before issuing an upload URL.
 */
export function validateUploadMetadata({ name, size, type }, cfg) {
  const rawName = String(name || '').trim();
  if (!rawName) {
    return { ok: false, error: 'File name is required.' };
  }
  if (rawName.length > 220) {
    return { ok: false, error: 'File name is too long (maximum 220 characters).' };
  }
  if (/[\x00-\x1f\x7f]/.test(rawName)) {
    return { ok: false, error: 'File name contains invalid control characters.' };
  }

  const baseName = rawName.split(/[/\\]/).pop() || '';
  const ext = getExtension(baseName);
  if (!ext || !ALLOWED_FILE_TYPES[ext]) {
    return {
      ok: false,
      error: ext
        ? `File type ".${ext}" is not allowed.`
        : 'Files must have an allowed file extension.',
    };
  }

  const numericSize = Number(size);
  if (!Number.isFinite(numericSize) || numericSize <= 0) {
    return { ok: false, error: 'File appears to be empty (0 bytes).' };
  }
  if (numericSize > cfg.maxFileSizeBytes) {
    return {
      ok: false,
      error: `File exceeds the ${cfg.maxFileSizeMb} MB maximum size limit.`,
    };
  }

  const normalizedMime = String(type || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const allowedMimes = ALLOWED_FILE_TYPES[ext].mimes;

  if (!GENERIC_MIMES.has(normalizedMime) && !allowedMimes.includes(normalizedMime)) {
    return {
      ok: false,
      error: `MIME type "${normalizedMime}" does not match ".${ext}" files.`,
    };
  }

  return {
    ok: true,
    ext,
    contentType: allowedMimes[0],
    cleanBaseName: sanitizeFilename(baseName, ext),
  };
}

/**
 * Sanitizes a filename into an S3/Supabase-safe ASCII filename preserving extension.
 */
export function sanitizeFilename(rawName, knownExt = '') {
  const base = String(rawName || '')
    .split(/[/\\]/)
    .pop()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  const ext = knownExt || getExtension(base);
  const stemRaw = ext ? base.slice(0, -(ext.length + 1)) : base;

  const stemClean = stemRaw
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 140);

  const safeStem = stemClean || 'file';
  return ext ? `${safeStem}.${ext}` : safeStem;
}

/**
 * Generates a unique, collision-free flat storage key that preserves the readable name.
 * Example: 1765091234567-k4m9x2__Q4-Report.pdf
 */
export function buildStorageKey(cleanBaseName) {
  const timestamp = String(Date.now()).padStart(13, '0');
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let rand = '';
  for (let i = 0; i < bytes.length; i++) {
    rand += alphabet[bytes[i] % alphabet.length];
  }
  return `${timestamp}-${rand}__${cleanBaseName}`;
}

/**
 * Extracts the human-readable display name from a storage key.
 */
export function displayNameFromKey(key) {
  const match = KEY_PREFIX_RE.exec(String(key || ''));
  return match ? match[2] : String(key || '');
}

/**
 * Strict validation against path traversal, nested paths, null bytes, and hidden files.
 */
export function isValidStorageKey(key) {
  if (typeof key !== 'string') return false;
  if (key.length < 1 || key.length > 240) return false;
  if (key.startsWith('.') || key.includes('..')) return false;
  if (key.includes('/') || key.includes('\\')) return false;
  if (/[\x00-\x1f\x7f<>:"|?*]/.test(key)) return false;
  return /^[a-zA-Z0-9._ -]+$/.test(key);
}

/**
 * Safe Content-Disposition attachment header value (RFC 5987 + ASCII fallback).
 */
export function buildAttachmentHeader(displayName) {
  const fallback = String(displayName || 'download')
    .replace(/["\\\r\n]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_')
    .slice(0, 180) || 'download';
  const encoded = encodeURIComponent(String(displayName || fallback))
    .replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/\*/g, '%2A');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
