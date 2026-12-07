import { getPrivateAccessRole } from '../../lib/auth.js';
import { getRuntimeConfig, isValidStorageKey } from '../../lib/config.js';
import { safeDecodeParam, textResponse } from '../../lib/http.js';
import { StorageError, createSupabaseSignedDownloadUrl } from '../../lib/supabase.js';

/**
 * GET|HEAD /p/:key (Password-protected direct download link)
 * - If authenticated (private viewer OR admin): 302 redirect to fresh signed download URL.
 * - If unauthenticated browser navigation: 302 redirect to /private?download=<key>
 *   so the visitor enters the password and gets their file right away.
 * - If unauthenticated non-HTML client (curl/fetch): 401 Unauthorized.
 */
async function handlePrivateDownload({ request, env, params }) {
  const key = safeDecodeParam(params?.key || '');
  if (!isValidStorageKey(key)) {
    return textResponse('Invalid download link.', 400);
  }

  const cfg = getRuntimeConfig(env);
  const role = await getPrivateAccessRole(request, cfg);
  if (!role) {
    const accept = request.headers.get('accept') || '';
    if (accept.includes('text/html') && request.method === 'GET') {
      const target = `/private?download=${encodeURIComponent(key)}`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: target,
          'Cache-Control': 'no-store',
        },
      });
    }
    return textResponse('Authentication required to download this private file.', 401);
  }

  if (!cfg.hasSupabase) {
    return textResponse('Storage is not configured on this server.', 500);
  }

  try {
    const signedUrl = await createSupabaseSignedDownloadUrl(cfg, key, 'private');
    return new Response(null, {
      status: 302,
      headers: {
        Location: signedUrl,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof StorageError && err.status === 404) {
      return textResponse('Private file not found. It may have been removed.', 404);
    }
    if (err instanceof StorageError) {
      return textResponse(err.message, err.status);
    }
    return textResponse('Unable to generate download link.', 502);
  }
}

export const onRequestGet = handlePrivateDownload;
export const onRequestHead = handlePrivateDownload;
