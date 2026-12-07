/**
 * Password verification and stateless HMAC-SHA256 HttpOnly session cookies.
 * Uses exclusively the Web Crypto API (crypto.subtle) for zero dependencies.
 */

import { isHttpsRequest } from './http.js';

export const SESSION_COOKIE_NAME = 'shelf_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Lightweight per-isolate sliding-window rate limiter for failed logins.
// Note: In serverless environments each isolate keeps its own memory map;
// see README for adding a free Cloudflare WAF rate-limiting rule as well.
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

async function getSigningKey(cfg) {
  // Prefer explicit SESSION_SECRET; otherwise derive a domain-separated key
  // from ADMIN_PASSWORD so beginners only need 3 required env vars.
  const rawMaterial = cfg.sessionSecret
    ? `explicit:${cfg.sessionSecret}`
    : `shelf-session-key-v1:${cfg.adminPassword}`;

  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(rawMaterial));
  return crypto.subtle.importKey(
    'raw',
    digest,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/**
 * Creates a signed session token: base64url(payload).base64url(hmac)
 */
export async function createSessionToken(cfg, ttlSeconds = SESSION_TTL_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    role: 'admin',
    iat: now,
    exp: now + ttlSeconds,
  };
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await getSigningKey(cfg);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a signed session token and returns the payload, or null if invalid/expired.
 */
export async function verifySessionToken(token, cfg) {
  if (!token || typeof token !== 'string') return null;
  if (!cfg.hasAdminPassword) return null;

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await getSigningKey(cfg);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64))
    );
    const providedSig = base64UrlToBytes(sigB64);
    if (!timingSafeEqualBytes(expectedSig, providedSig)) {
      return null;
    }

    const payload = JSON.parse(decoder.decode(base64UrlToBytes(payloadB64)));
    const now = Math.floor(Date.now() / 1000);
    if (payload?.role !== 'admin') return null;
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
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

export function buildSessionCookie(token, request, ttlSeconds = SESSION_TTL_SECONDS) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${ttlSeconds}`,
  ];
  if (isHttpsRequest(request)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildLogoutCookie(request) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttpsRequest(request)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = failedLoginMap.get(ip);
  if (!entry) return { allowed: true, retryAfterSec: 0 };

  const recent = entry.filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (recent.length === 0) {
    failedLoginMap.delete(ip);
    return { allowed: true, retryAfterSec: 0 };
  }
  failedLoginMap.set(ip, recent);

  if (recent.length >= MAX_FAILED_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordFailedLogin(ip) {
  const now = Date.now();
  const recent = (failedLoginMap.get(ip) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  recent.push(now);
  failedLoginMap.set(ip, recent);
  // Keep memory bounded under distributed traffic
  if (failedLoginMap.size > 1000) {
    const firstKey = failedLoginMap.keys().next().value;
    failedLoginMap.delete(firstKey);
  }
}

export function clearFailedLogins(ip) {
  failedLoginMap.delete(ip);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
