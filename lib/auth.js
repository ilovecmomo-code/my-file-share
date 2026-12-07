/**
 * Password verification and stateless HMAC-SHA256 HttpOnly session cookies.
 * Supports two strictly separated roles:
 *   - 'admin'  (cookie: shelf_session)         — can upload, delete, and view all files
 *   - 'viewer' (cookie: shelf_private_session) — read-only access to /private files
 *
 * Uses exclusively the Web Crypto API (crypto.subtle) for zero dependencies.
 */

import { isHttpsRequest } from './http.js';

export const SESSION_COOKIE_NAME = 'shelf_session';
export const PRIVATE_COOKIE_NAME = 'shelf_private_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Lightweight per-isolate sliding-window rate limiter for failed logins.
// Tracked separately per namespace ('admin' vs 'private').
const LOGIN_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_FAILED_ATTEMPTS = 8;
const failedLoginMap = new Map();

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Constant-time password comparison via SHA-256 digests so password length
 * is never leaked by early exit.
 */
export async function verifyPassword(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  if (!candidate || !expected) return false;

  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(hashA), new Uint8Array(hashB));
}

async function getSigningKey(cfg, role = 'admin') {
  // Use domain-separated key material per role so admin and private viewer
  // tokens can never cross-verify, and rotating PRIVATE_PASSWORD immediately
  // revokes all active private viewer sessions without kicking out the admin.
  let rawMaterial;
  if (role === 'viewer') {
    rawMaterial = cfg.sessionSecret
      ? `explicit-viewer:${cfg.sessionSecret}:${cfg.privatePassword}`
      : `shelf-private-key-v1:${cfg.privatePassword}`;
  } else {
    rawMaterial = cfg.sessionSecret
      ? `explicit:${cfg.sessionSecret}`
      : `shelf-session-key-v1:${cfg.adminPassword}`;
  }

  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(rawMaterial));
  return crypto.subtle.importKey(
    'raw',
    digest,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function createRoleToken(cfg, role, ttlSeconds = SESSION_TTL_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    role,
    iat: now,
    exp: now + ttlSeconds,
  };
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await getSigningKey(cfg, role);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

async function verifyRoleToken(token, cfg, expectedRole) {
  if (!token || typeof token !== 'string') return null;
  if (expectedRole === 'admin' && !cfg.hasAdminPassword) return null;
  if (expectedRole === 'viewer' && !cfg.hasPrivatePassword) return null;

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await getSigningKey(cfg, expectedRole);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64))
    );
    const providedSig = base64UrlToBytes(sigB64);
    if (!timingSafeEqualBytes(expectedSig, providedSig)) {
      return null;
    }

    const payload = JSON.parse(decoder.decode(base64UrlToBytes(payloadB64)));
    const now = Math.floor(Date.now() / 1000);
    if (payload?.role !== expectedRole) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function createSessionToken(cfg, ttlSeconds = SESSION_TTL_SECONDS) {
  return createRoleToken(cfg, 'admin', ttlSeconds);
}

export function verifySessionToken(token, cfg) {
  return verifyRoleToken(token, cfg, 'admin');
}

export function createViewerSessionToken(cfg, ttlSeconds = SESSION_TTL_SECONDS) {
  return createRoleToken(cfg, 'viewer', ttlSeconds);
}

export function verifyViewerSessionToken(token, cfg) {
  return verifyRoleToken(token, cfg, 'viewer');
}

export function parseCookieHeader(headerValue) {
  const cookies = {};
  if (!headerValue) return cookies;
  const pairs = headerValue.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (name) cookies[name] = val;
  }
  return cookies;
}

export async function isAuthenticatedAdmin(request, cfg) {
  const cookies = parseCookieHeader(request.headers.get('cookie') || '');
  const token = cookies[SESSION_COOKIE_NAME];
  const session = await verifySessionToken(token, cfg);
  return session !== null;
}

export async function isAuthenticatedViewer(request, cfg) {
  const cookies = parseCookieHeader(request.headers.get('cookie') || '');
  const token = cookies[PRIVATE_COOKIE_NAME];
  const session = await verifyViewerSessionToken(token, cfg);
  return session !== null;
}

/**
 * Returns the caller's role for reading /private files: 'admin', 'viewer', or null.
 * Admins automatically have read access to private files without signing in twice.
 */
export async function getPrivateAccessRole(request, cfg) {
  if (await isAuthenticatedAdmin(request, cfg)) return 'admin';
  if (await isAuthenticatedViewer(request, cfg)) return 'viewer';
  return null;
}

function formatCookie(name, value, request, maxAge) {
  const parts = [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttpsRequest(request)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildSessionCookie(token, request, ttlSeconds = SESSION_TTL_SECONDS) {
  return formatCookie(SESSION_COOKIE_NAME, token, request, ttlSeconds);
}

export function buildLogoutCookie(request) {
  return formatCookie(SESSION_COOKIE_NAME, '', request, 0);
}

export function buildPrivateSessionCookie(token, request, ttlSeconds = SESSION_TTL_SECONDS) {
  return formatCookie(PRIVATE_COOKIE_NAME, token, request, ttlSeconds);
}

export function buildPrivateLogoutCookie(request) {
  return formatCookie(PRIVATE_COOKIE_NAME, '', request, 0);
}

function rateKey(ip, scope) {
  return `${scope}:${ip}`;
}

export function checkLoginRateLimit(ip, scope = 'admin') {
  const key = rateKey(ip, scope);
  const now = Date.now();
  const entry = failedLoginMap.get(key);
  if (!entry) return { allowed: true, retryAfterSec: 0 };

  const recent = entry.filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (recent.length === 0) {
    failedLoginMap.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  failedLoginMap.set(key, recent);

  if (recent.length >= MAX_FAILED_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordFailedLogin(ip, scope = 'admin') {
  const key = rateKey(ip, scope);
  const now = Date.now();
  const recent = (failedLoginMap.get(key) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  recent.push(now);
  failedLoginMap.set(key, recent);
  if (failedLoginMap.size > 1000) {
    const firstKey = failedLoginMap.keys().next().value;
    failedLoginMap.delete(firstKey);
  }
}

export function clearFailedLogins(ip, scope = 'admin') {
  failedLoginMap.delete(rateKey(ip, scope));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
