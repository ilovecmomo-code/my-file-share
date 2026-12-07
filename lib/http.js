/**
 * Shared HTTP response helpers, CSRF origin checking, and route param decoding.
 */

export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'X-Content-Type-Options': 'nosniff',
};

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

export function errorResponse(message, status = 400, code = undefined, extraHeaders = {}) {
  const body = code ? { error: message, code } : { error: message };
  return jsonResponse(body, status, extraHeaders);
}

export function textResponse(text, status = 200, extraHeaders = {}) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

/**
 * Verifies same-origin on browser state-changing requests (POST/DELETE).
 * Defends against cross-site request forgery in addition to SameSite=Lax cookies.
 */
export function isSameOriginRequest(request) {
  const origin = request.headers.get('origin');
  if (!origin) {
    // Non-browser clients (curl, server-to-server) or same-origin requests without Origin
    return true;
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestUrl = new URL(request.url);
    const forwardedHost = (request.headers.get('x-forwarded-host') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const hostHeader = (request.headers.get('host') || '').trim().toLowerCase();

    return (
      originHost === requestUrl.host.toLowerCase() ||
      (forwardedHost && originHost === forwardedHost) ||
      (hostHeader && originHost === hostHeader)
    );
  } catch {
    return false;
  }
}

export function isHttpsRequest(request) {
  const forwardedProto = (request.headers.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedProto === 'https') return true;
  if (forwardedProto === 'http') return false;
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return true;
  }
}

export async function readJsonBody(request, maxBytes = 64 * 1024) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpBodyError('Request body too large.', 413);
  }
  let text;
  try {
    text = await request.text();
  } catch {
    throw new HttpBodyError('Could not read request body.', 400);
  }
  if (text.length > maxBytes) {
    throw new HttpBodyError('Request body too large.', 413);
  }
  if (!text.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpBodyError('Request body must be a JSON object.', 400);
    }
    return parsed;
  } catch (err) {
    if (err instanceof HttpBodyError) throw err;
    throw new HttpBodyError('Invalid JSON payload.', 400);
  }
}

export class HttpBodyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function safeDecodeParam(value) {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

export function getClientIp(request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'unknown'
  );
}
