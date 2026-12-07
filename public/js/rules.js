/**
 * Client-side file validation (mirrors server-side lib/config.js).
 * The server ALWAYS re-validates every upload before issuing a signed URL.
 */

export const DEFAULT_CONFIG = {
  siteName: 'Shelf',
  maxFileSizeMb: 25,
  maxFileSizeBytes: 25 * 1024 * 1024,
  storageQuotaMb: 1024,
  storageQuotaBytes: 1024 * 1024 * 1024,
  allowedExtensions: [
    'pdf', 'txt', 'md', 'rtf', 'doc', 'docx', 'odt', 'ppt', 'pptx', 'odp', 'epub',
    'csv', 'tsv', 'xls', 'xlsx', 'ods', 'json', 'xml', 'yaml', 'yml',
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp',
    'zip', 'tar', 'gz', 'tgz', '7z', 'rar',
    'mp3', 'wav', 'ogg', 'm4a', 'flac', 'mp4', 'webm', 'mov',
  ],
  storageMode: 'supabase',
};

export function getExtension(filename) {
  const str = String(filename || '').trim();
  const idx = str.lastIndexOf('.');
  if (idx <= 0 || idx === str.length - 1) return '';
  return str.slice(idx + 1).toLowerCase();
}

export function validateClientFile(file, config) {
  if (!file || !file.name) {
    return { ok: false, reason: 'Invalid file.' };
  }
  if (file.name.length > 220) {
    return { ok: false, reason: 'File name exceeds 220 characters.' };
  }
  const ext = getExtension(file.name);
  const allowed = new Set((config.allowedExtensions || []).map((e) => e.toLowerCase()));
  if (!ext || !allowed.has(ext)) {
    return {
      ok: false,
      reason: ext
        ? `".${ext}" files are blocked for security/free-tier rules.`
        : 'File must include an allowed extension.',
    };
  }
  if (file.size <= 0) {
    return { ok: false, reason: 'File is empty (0 bytes).' };
  }
  if (file.size > config.maxFileSizeBytes) {
    return {
      ok: false,
      reason: `Exceeds the ${config.maxFileSizeMb} MB per-file limit.`,
    };
  }
  return { ok: true };
}

export function buildAcceptAttribute(allowedExtensions) {
  return (allowedExtensions || []).map((ext) => `.${ext}`).join(',');
}
