#!/usr/bin/env node
/**
 * Zero-dependency local development & demo server (Node.js 20+).
 *
 * - Serves static files from ./public (/ and /admin)
 * - Runs the exact same auth, validation, and Supabase helpers from ./lib/
 * - If SUPABASE_URL + SUPABASE_SECRET_KEY are set: talks directly to Supabase Storage.
 * - Otherwise: runs in local demo mode storing files in ./.local-storage/ with signed
 *   PUT upload URLs so XHR byte-level progress works identically to production.
 *
 * NOTE: Production on Cloudflare Pages runs ./functions/ directly and strictly requires
 * ADMIN_PASSWORD, SUPABASE_URL, and SUPABASE_SECRET_KEY (no demo fallback).
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  buildLogoutCookie,
  buildSessionCookie,
  checkLoginRateLimit,
  clearFailedLogins,
  createSessionToken,
  isAuthenticatedAdmin,
  recordFailedLogin,
  sleep,
  verifyPassword,
} from '../lib/auth.js';
import {
  buildAttachmentHeader,
  buildStorageKey,
  displayNameFromKey,
  getCategoryForFilename,
  getDefaultMimeForFilename,
  getExtension,
  getPublicConfig,
  getRuntimeConfig,
  isValidStorageKey,
  validateUploadMetadata,
} from '../lib/config.js';
import {
  HttpBodyError,
  errorResponse,
  getClientIp,
  isSameOriginRequest,
  jsonResponse,
  readJsonBody,
  safeDecodeParam,
  textResponse,
} from '../lib/http.js';
import {
  StorageError,
  createSupabaseSignedDownloadUrl,
  createSupabaseSignedUploadUrl,
  deleteSupabaseFiles,
  listSupabaseFiles,
} from '../lib/supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DEFAULT_LOCAL_STORAGE_DIR = path.join(ROOT_DIR, '.local-storage');

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Loads KEY=VALUE pairs from .env or .dev.vars without overwriting existing process.env.
 */
export function loadLocalEnvFiles(rootDir = ROOT_DIR) {
  const candidates = ['.env', '.dev.vars'];
  const loaded = {};
  for (const filename of candidates) {
    const filePath = path.join(rootDir, filename);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in loaded)) {
        loaded[key] = val;
      }
    }
  }
  return { ...loaded, ...process.env };
}

/**
 * Minimal valid PDF generator for the sample onboarding document.
 */
function buildSamplePdfBuffer() {
  const lines = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
  ];
  const stream =
    'BT /F1 20 Tf 56 720 Td (Shelf — Q4 Project Overview) Tj /F1 12 Tf 0 -32 Td (Sample PDF hosted on your self-deployed file sharing site.) Tj 0 -20 Td (Sign in to /admin to upload your own files or delete this sample.) Tj ET';
  lines.push(`4 0 obj << /Length ${Buffer.byteLength(stream, 'ascii')} >> stream\n${stream}\nendstream endobj`);
  lines.push('5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj');

  let body = '';
  const offsets = [0];
  for (const line of lines) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += `${line}\n`;
  }
  const xrefPos = Buffer.byteLength(body, 'ascii');
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, 'ascii');
}

/**
 * Valid 1x1 PNG sample padded safely? Better: tiny valid teal PNG (base64).
 */
function buildSamplePngBuffer() {
  // Valid 8x8 solid pine-teal (#0F766E) PNG image
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAADklEQVR42mNgGGSAAQAAAwABf5f7VQAAAABJRU5ErkJggg==',
    'base64'
  );
}

/**
 * Builds a minimal valid uncompressed ZIP archive containing README.txt.
 */
function buildSampleZipBuffer() {
  const filename = Buffer.from('README.txt', 'utf8');
  const content = Buffer.from(
    'Shelf Brand Assets Bundle\n\nThis is a sample ZIP archive so you can test instant downloads and direct links.\n',
    'utf8'
  );

  // CRC-32 calculation
  let crc = 0xffffffff;
  for (let i = 0; i < content.length; i++) {
    crc ^= content[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  crc = (crc ^ 0xffffffff) >>> 0;

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(0, 8); // store (no compression)
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(content.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(filename.length, 26);
  localHeader.writeUInt16LE(0, 28);

  const centralOffset = localHeader.length + filename.length + content.length;
  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0, 8);
  centralHeader.writeUInt16LE(0, 10);
  centralHeader.writeUInt16LE(0, 12);
  centralHeader.writeUInt16LE(0, 14);
  centralHeader.writeUInt32LE(crc, 16);
  centralHeader.writeUInt32LE(content.length, 20);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt16LE(filename.length, 28);
  centralHeader.writeUInt16LE(0, 30);
  centralHeader.writeUInt16LE(0, 32);
  centralHeader.writeUInt16LE(0, 34);
  centralHeader.writeUInt16LE(0, 36);
  centralHeader.writeUInt32LE(0, 38);
  centralHeader.writeUInt32LE(0, 42);

  const centralSize = centralHeader.length + filename.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, filename, content, centralHeader, filename, eocd]);
}

async function seedDemoFilesIfFirstRun(storageDir) {
  if (fs.existsSync(storageDir)) return;
  await fsp.mkdir(storageDir, { recursive: true });

  const now = Date.now();
  const samples = [
    {
      offsetMs: 1000 * 60 * 35,
      key: `${now - 1000 * 60 * 35}-a7k2m1__Q4-Project-Overview.pdf`,
      data: buildSamplePdfBuffer(),
    },
    {
      offsetMs: 1000 * 60 * 60 * 4,
      key: `${now - 1000 * 60 * 60 * 4}-b3p9r4__Team-Onboarding-Guide.md`,
      data: Buffer.from(
        [
          '# Team Onboarding Guide',
          '',
          'Welcome! This file is a sample Markdown document served from local demo storage.',
          '',
          '## Quick checklist',
          '- Copy a direct download link using the **Copy link** button.',
          '- Visit `/admin` to upload files with drag-and-drop and delete older items.',
          '- Follow `DEPLOY.md` to deploy free on Cloudflare Pages + Supabase Storage (no credit card required).',
          '',
        ].join('\n'),
        'utf8'
      ),
    },
    {
      offsetMs: 1000 * 60 * 60 * 28,
      key: `${now - 1000 * 60 * 60 * 28}-c8w4n2__Monthly-Metrics-2026.csv`,
      data: Buffer.from(
        [
          'month,downloads,unique_visitors,bandwidth_mb',
          '2026-07,142,89,310.4',
          '2026-08,198,121,425.8',
          '2026-09,234,146,512.0',
          '2026-10,279,174,608.5',
          '2026-11,318,205,714.2',
          '',
        ].join('\n'),
        'utf8'
      ),
    },
    {
      offsetMs: 1000 * 60 * 60 * 72,
      key: `${now - 1000 * 60 * 60 * 72}-d5j6t8__Brand-Assets-Kit.zip`,
      data: buildSampleZipBuffer(),
    },
    {
      offsetMs: 1000 * 60 * 60 * 120,
      key: `${now - 1000 * 60 * 60 * 120}-e2v7q9__Accent-Swatch-Teal.png`,
      data: buildSamplePngBuffer(),
    },
  ];

  for (const s of samples) {
    const filePath = path.join(storageDir, s.key);
    await fsp.writeFile(filePath, s.data);
    const mtime = new Date(now - s.offsetMs);
    await fsp.utimes(filePath, mtime, mtime);
  }
}

async function listLocalFiles(storageDir) {
  await fsp.mkdir(storageDir, { recursive: true });
  const entries = await fsp.readdir(storageDir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const fullPath = path.join(storageDir, entry.name);
    const stat = await fsp.stat(fullPath);
    const displayName = displayNameFromKey(entry.name);
    files.push({
      key: entry.name,
      name: displayName,
      ext: getExtension(displayName),
      category: getCategoryForFilename(displayName),
      size: stat.size,
      mimeType: getDefaultMimeForFilename(displayName),
      uploadedAt: stat.mtime.toISOString(),
      downloadPath: `/d/${encodeURIComponent(entry.name)}`,
    });
  }

  files.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  return { files, totalBytes };
}

function buildWebRequest(req, bodyBuffer = null) {
  const host = req.headers.host || 'localhost:3000';
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const url = `${proto}://${host}${req.url || '/'}`;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) headers.set(k, v.join(', '));
    else headers.set(k, String(v));
  }

  const init = { method: req.method || 'GET', headers };
  if (bodyBuffer !== null && !['GET', 'HEAD'].includes(init.method)) {
    init.body = bodyBuffer;
  }
  return new Request(url, init);
}

function readNodeRequestBody(req, maxBytes = 128 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new HttpBodyError('Request body too large.', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function sendWebResponse(res, webRes, method = 'GET') {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  // Safe base headers (deliberately no X-Frame-Options so embedded live previews work)
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (method === 'HEAD') {
    res.end();
    return;
  }
  const ab = await webRes.arrayBuffer();
  res.end(Buffer.from(ab));
}

async function serveStaticFile(req, res, pathname) {
  let relPath = pathname;
  if (relPath === '/') relPath = '/index.html';
  else if (relPath === '/admin' || relPath === '/admin/') relPath = '/admin.html';

  const decoded = safeDecodeParam(relPath);
  if (!decoded || decoded.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  const normalized = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  const candidate = path.resolve(PUBLIC_DIR, `.${normalized.startsWith('/') ? '' : '/'}${normalized}`);
  if (!candidate.startsWith(PUBLIC_DIR + path.sep) && candidate !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // Never serve Cloudflare meta files directly
  const base = path.basename(candidate);
  if (base === '_headers' || base === '_routes.json') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(candidate);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(candidate).toLowerCase();
  const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Content-Length': String(stat.size),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  };
  if (base === 'admin.html') {
    headers['X-Robots-Tag'] = 'noindex, nofollow';
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(candidate).pipe(res);
}

/**
 * Creates the HTTP server instance (exported so automated tests can bind port 0).
 */
export async function createDevServer(options = {}) {
  const rawEnv = options.env || loadLocalEnvFiles();
  const storageDir = options.storageDir || DEFAULT_LOCAL_STORAGE_DIR;
  const seedDemo = options.seedDemo !== undefined ? options.seedDemo : true;

  const baseCfg = getRuntimeConfig(rawEnv);
  const storageMode = baseCfg.hasSupabase ? 'supabase' : 'local';

  // In local demo mode only, fall back to a demo password when ADMIN_PASSWORD is unset.
  // Production Cloudflare Pages Functions (/functions/api/login.js) NEVER do this.
  const effectiveEnv = { ...rawEnv };
  let usedDemoPassword = false;
  if (storageMode === 'local' && !baseCfg.hasAdminPassword) {
    effectiveEnv.ADMIN_PASSWORD = options.defaultDemoPassword || 'admin123';
    usedDemoPassword = true;
  }

  if (storageMode === 'local') {
    if (seedDemo) {
      await seedDemoFilesIfFirstRun(storageDir);
    } else {
      await fsp.mkdir(storageDir, { recursive: true });
    }
  }

  // Pending single-use upload tokens for local demo PUT uploads
  const pendingUploads = new Map();

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const cfg = getRuntimeConfig(effectiveEnv);

    try {
      // ----- Streaming PUT for local demo signed upload URLs -----
      if (storageMode === 'local' && method === 'PUT' && pathname.startsWith('/api/local-upload/')) {
        const key = safeDecodeParam(pathname.slice('/api/local-upload/'.length));
        const token = parsedUrl.searchParams.get('token') || '';
        const pending = pendingUploads.get(token);

        if (!pending || pending.key !== key || pending.expiresAt < Date.now()) {
          await sendWebResponse(res, errorResponse('Invalid or expired upload token.', 403));
          return;
        }
        if (!isValidStorageKey(key)) {
          await sendWebResponse(res, errorResponse('Invalid storage key.', 400));
          return;
        }

        // Single-use token
        pendingUploads.delete(token);

        const destPath = path.resolve(storageDir, key);
        const tempPath = path.resolve(storageDir, `.uploading-${crypto.randomBytes(6).toString('hex')}`);
        if (!destPath.startsWith(path.resolve(storageDir) + path.sep)) {
          await sendWebResponse(res, errorResponse('Forbidden path.', 403));
          return;
        }

        let written = 0;
        let aborted = false;
        const maxAllowed = Math.min(cfg.maxFileSizeBytes, pending.maxBytes);
        const ws = fs.createWriteStream(tempPath);

        await new Promise((resolve) => {
          const cleanup = async () => {
            try {
              ws.destroy();
            } catch {}
            await fsp.unlink(tempPath).catch(() => {});
          };

          req.on('data', (chunk) => {
            if (aborted) return;
            written += chunk.length;
            if (written > maxAllowed) {
              aborted = true;
              cleanup().finally(async () => {
                await sendWebResponse(
                  res,
                  errorResponse(`File exceeds the ${cfg.maxFileSizeMb} MB limit.`, 413)
                );
                req.destroy();
                resolve();
              });
              return;
            }
            if (!ws.write(chunk)) {
              req.pause();
              ws.once('drain', () => req.resume());
            }
          });

          req.on('aborted', () => {
            aborted = true;
            cleanup().finally(resolve);
          });

          req.on('error', () => {
            aborted = true;
            cleanup().finally(async () => {
              if (!res.writableEnded) {
                await sendWebResponse(res, errorResponse('Upload interrupted.', 400));
              }
              resolve();
            });
          });

          req.on('end', () => {
            if (aborted) return;
            ws.end(async () => {
              if (written <= 0) {
                await fsp.unlink(tempPath).catch(() => {});
                await sendWebResponse(res, errorResponse('Empty file rejected.', 400));
                resolve();
                return;
              }
              await fsp.rename(tempPath, destPath);
              await sendWebResponse(res, jsonResponse({ key, size: written }, 200));
              resolve();
            });
          });
        });
        return;
      }

      // ----- Public Config -----
      if (pathname === '/api/config' && method === 'GET') {
        await sendWebResponse(res, jsonResponse(getPublicConfig(effectiveEnv, storageMode)));
        return;
      }

      // ----- Session Check -----
      if (pathname === '/api/session' && method === 'GET') {
        const webReq = buildWebRequest(req);
        const authenticated = await isAuthenticatedAdmin(webReq, cfg);
        await sendWebResponse(
          res,
          jsonResponse({
            authenticated,
            configured: cfg.hasAdminPassword && (storageMode === 'local' || cfg.hasSupabase),
            storageMode,
          })
        );
        return;
      }

      // ----- Admin Login -----
      if (pathname === '/api/login' && method === 'POST') {
        const buf = await readNodeRequestBody(req, 4096);
        const webReq = buildWebRequest(req, buf);

        if (!isSameOriginRequest(webReq)) {
          await sendWebResponse(res, errorResponse('Cross-origin login requests are not allowed.', 403));
          return;
        }
        if (!cfg.hasAdminPassword) {
          await sendWebResponse(res, errorResponse('Server is missing ADMIN_PASSWORD.', 500, 'MISSING_CONFIG'));
          return;
        }

        const ip = getClientIp(webReq);
        const limit = checkLoginRateLimit(ip);
        if (!limit.allowed) {
          await sendWebResponse(
            res,
            errorResponse(
              `Too many failed attempts. Please wait ${Math.ceil(limit.retryAfterSec / 60)} minute(s).`,
              429,
              'RATE_LIMITED',
              { 'Retry-After': String(limit.retryAfterSec) }
            )
          );
          return;
        }

        const body = await readJsonBody(webReq, 4096);
        const password = typeof body.password === 'string' ? body.password : '';
        const valid = await verifyPassword(password, cfg.adminPassword);

        if (!valid) {
          recordFailedLogin(ip);
          await sleep(options.disableAuthDelay ? 0 : 250);
          await sendWebResponse(res, errorResponse('Incorrect password.', 401, 'INVALID_PASSWORD'));
          return;
        }

        clearFailedLogins(ip);
        const token = await createSessionToken(cfg);
        await sendWebResponse(
          res,
          jsonResponse({ authenticated: true }, 200, {
            'Set-Cookie': buildSessionCookie(token, webReq),
          })
        );
        return;
      }

      // ----- Admin Logout -----
      if (pathname === '/api/logout' && method === 'POST') {
        const webReq = buildWebRequest(req);
        if (!isSameOriginRequest(webReq)) {
          await sendWebResponse(res, errorResponse('Cross-origin requests are not allowed.', 403));
          return;
        }
        await sendWebResponse(
          res,
          jsonResponse({ authenticated: false }, 200, {
            'Set-Cookie': buildLogoutCookie(webReq),
          })
        );
        return;
      }

      // ----- List Files (Public) -----
      if (pathname === '/api/files' && method === 'GET') {
        const data =
          storageMode === 'supabase'
            ? await listSupabaseFiles(cfg)
            : await listLocalFiles(storageDir);
        await sendWebResponse(
          res,
          jsonResponse({
            files: data.files,
            totalBytes: data.totalBytes,
            count: data.files.length,
            quotaBytes: cfg.storageQuotaBytes,
          })
        );
        return;
      }

      // ----- Batch Delete Files (Admin) -----
      if (pathname === '/api/files' && method === 'DELETE') {
        const buf = await readNodeRequestBody(req, 64 * 1024);
        const webReq = buildWebRequest(req, buf);
        if (!isSameOriginRequest(webReq)) {
          await sendWebResponse(res, errorResponse('Cross-origin requests are not allowed.', 403));
          return;
        }
        if (!(await isAuthenticatedAdmin(webReq, cfg))) {
          await sendWebResponse(res, errorResponse('Admin authentication required.', 401, 'UNAUTHORIZED'));
          return;
        }

        const body = await readJsonBody(webReq, 64 * 1024);
        if (!Array.isArray(body.keys) || body.keys.length === 0) {
          await sendWebResponse(res, errorResponse('Provide at least one file key to delete.', 400));
          return;
        }
        if (body.keys.length > 100) {
          await sendWebResponse(res, errorResponse('You can delete at most 100 files per request.', 400));
          return;
        }

        const uniqueKeys = [...new Set(body.keys)];
        for (const key of uniqueKeys) {
          if (!isValidStorageKey(key)) {
            await sendWebResponse(res, errorResponse('One or more file identifiers are invalid.', 400));
            return;
          }
        }

        if (storageMode === 'supabase') {
          const { deleted } = await deleteSupabaseFiles(cfg, uniqueKeys);
          await sendWebResponse(res, jsonResponse({ deleted, count: deleted.length }));
        } else {
          const deleted = [];
          for (const key of uniqueKeys) {
            const target = path.resolve(storageDir, key);
            if (!target.startsWith(path.resolve(storageDir) + path.sep)) continue;
            try {
              await fsp.unlink(target);
              deleted.push(key);
            } catch (err) {
              if (err?.code !== 'ENOENT') throw err;
            }
          }
          await sendWebResponse(res, jsonResponse({ deleted, count: deleted.length }));
        }
        return;
      }

      // ----- Single Delete File (Admin) -----
      if (pathname.startsWith('/api/files/') && method === 'DELETE') {
        const webReq = buildWebRequest(req);
        if (!isSameOriginRequest(webReq)) {
          await sendWebResponse(res, errorResponse('Cross-origin requests are not allowed.', 403));
          return;
        }
        if (!(await isAuthenticatedAdmin(webReq, cfg))) {
          await sendWebResponse(res, errorResponse('Admin authentication required.', 401, 'UNAUTHORIZED'));
          return;
        }

        const key = safeDecodeParam(pathname.slice('/api/files/'.length));
        if (!isValidStorageKey(key)) {
          await sendWebResponse(res, errorResponse('Invalid file identifier.', 400));
          return;
        }

        if (storageMode === 'supabase') {
          await deleteSupabaseFiles(cfg, [key]);
        } else {
          const target = path.resolve(storageDir, key);
          if (!target.startsWith(path.resolve(storageDir) + path.sep)) {
            await sendWebResponse(res, errorResponse('Forbidden path.', 403));
            return;
          }
          await fsp.unlink(target).catch((err) => {
            if (err?.code !== 'ENOENT') throw err;
          });
        }
        await sendWebResponse(res, jsonResponse({ deleted: key }));
        return;
      }

      // ----- Signed Upload URL (Admin) -----
      if (pathname === '/api/upload-url' && method === 'POST') {
        const buf = await readNodeRequestBody(req, 8192);
        const webReq = buildWebRequest(req, buf);
        if (!isSameOriginRequest(webReq)) {
          await sendWebResponse(res, errorResponse('Cross-origin requests are not allowed.', 403));
          return;
        }
        if (!(await isAuthenticatedAdmin(webReq, cfg))) {
          await sendWebResponse(res, errorResponse('Admin authentication required.', 401, 'UNAUTHORIZED'));
          return;
        }

        const body = await readJsonBody(webReq, 8192);
        const validation = validateUploadMetadata(
          { name: body.name, size: body.size, type: body.type },
          cfg
        );
        if (!validation.ok) {
          await sendWebResponse(res, errorResponse(validation.error, 400, 'INVALID_FILE'));
          return;
        }

        const listing =
          storageMode === 'supabase'
            ? await listSupabaseFiles(cfg)
            : await listLocalFiles(storageDir);

        if (listing.totalBytes + Number(body.size) > cfg.storageQuotaBytes) {
          const remainingMb = Math.max(
            0,
            (cfg.storageQuotaBytes - listing.totalBytes) / (1024 * 1024)
          ).toFixed(1);
          await sendWebResponse(
            res,
            errorResponse(
              `Not enough storage space remaining (${remainingMb} MB free of ${cfg.storageQuotaMb} MB quota).`,
              413,
              'QUOTA_EXCEEDED'
            )
          );
          return;
        }

        const storageKey = buildStorageKey(validation.cleanBaseName);

        if (storageMode === 'supabase') {
          const signed = await createSupabaseSignedUploadUrl(cfg, storageKey);
          await sendWebResponse(
            res,
            jsonResponse({
              uploadUrl: signed.uploadUrl,
              method: 'PUT',
              key: signed.key,
              name: validation.cleanBaseName,
              contentType: validation.contentType,
              downloadPath: `/d/${encodeURIComponent(signed.key)}`,
            })
          );
        } else {
          // Prune expired local tokens
          const now = Date.now();
          for (const [tok, info] of pendingUploads.entries()) {
            if (info.expiresAt < now) pendingUploads.delete(tok);
          }
          const uploadToken = crypto.randomBytes(24).toString('base64url');
          pendingUploads.set(uploadToken, {
            key: storageKey,
            maxBytes: cfg.maxFileSizeBytes,
            expiresAt: now + 1000 * 60 * 30,
          });
          // Relative URL works transparently behind reverse proxies / HTTPS previews!
          const uploadUrl = `/api/local-upload/${encodeURIComponent(storageKey)}?token=${uploadToken}`;
          await sendWebResponse(
            res,
            jsonResponse({
              uploadUrl,
              method: 'PUT',
              key: storageKey,
              name: validation.cleanBaseName,
              contentType: validation.contentType,
              downloadPath: `/d/${encodeURIComponent(storageKey)}`,
            })
          );
        }
        return;
      }

      // ----- Public Direct Download (/d/:key and /api/download?key=...) -----
      if (
        (method === 'GET' || method === 'HEAD') &&
        (pathname.startsWith('/d/') || pathname === '/api/download')
      ) {
        const key =
          pathname === '/api/download'
            ? parsedUrl.searchParams.get('key') || ''
            : safeDecodeParam(pathname.slice('/d/'.length));

        if (!isValidStorageKey(key)) {
          await sendWebResponse(res, textResponse('Invalid download link.', 400), method);
          return;
        }

        if (storageMode === 'supabase') {
          const signedUrl = await createSupabaseSignedDownloadUrl(cfg, key);
          res.writeHead(302, {
            Location: signedUrl,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end();
          return;
        }

        const filePath = path.resolve(storageDir, key);
        if (!filePath.startsWith(path.resolve(storageDir) + path.sep)) {
          await sendWebResponse(res, textResponse('Forbidden.', 403), method);
          return;
        }

        let stat;
        try {
          stat = await fsp.stat(filePath);
        } catch {
          await sendWebResponse(
            res,
            textResponse('File not found. It may have been removed by the owner.', 404),
            method
          );
          return;
        }
        if (!stat.isFile()) {
          await sendWebResponse(res, textResponse('File not found.', 404), method);
          return;
        }

        const displayName = displayNameFromKey(key);
        res.writeHead(200, {
          'Content-Type': getDefaultMimeForFilename(displayName),
          'Content-Length': String(stat.size),
          'Content-Disposition': buildAttachmentHeader(displayName),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      // ----- Unknown API route -----
      if (pathname.startsWith('/api/')) {
        await sendWebResponse(res, errorResponse('API endpoint not found.', 404));
        return;
      }

      // ----- Static frontend assets -----
      if (method === 'GET' || method === 'HEAD') {
        await serveStaticFile(req, res, pathname);
        return;
      }

      await sendWebResponse(res, errorResponse('Method not allowed.', 405));
    } catch (err) {
      if (err instanceof HttpBodyError) {
        await sendWebResponse(res, errorResponse(err.message, err.status));
        return;
      }
      if (err instanceof StorageError) {
        await sendWebResponse(res, errorResponse(err.message, err.status, err.code));
        return;
      }
      console.error('[server error]', err?.message || err);
      if (!res.headersSent) {
        await sendWebResponse(res, errorResponse('Internal server error.', 500));
      }
    }
  });

  return {
    server,
    storageMode,
    usedDemoPassword,
    demoPassword: usedDemoPassword ? effectiveEnv.ADMIN_PASSWORD : null,
  };
}

// Run directly when executed as a script
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3000);

  const { server, storageMode, usedDemoPassword, demoPassword } = await createDevServer();
  server.listen(port, host, () => {
    console.log(`\n  Shelf dev server running at http://${host}:${port}`);
    console.log(`  Public page:  http://localhost:${port}/`);
    console.log(`  Admin panel:  http://localhost:${port}/admin`);
    console.log(
      `  Storage mode: ${
        storageMode === 'supabase'
          ? 'Supabase Storage (connected)'
          : 'Local demo mode (.local-storage/)'
      }`
    );
    if (usedDemoPassword) {
      console.log(`  Demo admin password: ${demoPassword} (set ADMIN_PASSWORD in .env to override)`);
    }
    console.log('');
  });
}
