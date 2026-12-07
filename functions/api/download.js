import { getRuntimeConfig, isValidStorageKey } from '../../lib/config.js';
import { errorResponse, textResponse } from '../../lib/http.js';
import { StorageError, createSupabaseSignedDownloadUrl } from '../../lib/supabase.js';

/**
 * GET /api/download?key=<storageKey>
 * Redirects to a short-lived Supabase signed download URL with attachment headers.
 */
export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || '';
  if (!isValidStorageKey(key)) {
    return errorResponse('Invalid file identifier.', 400);
  }

  const cfg = getRuntimeConfig(env);
  if (!cfg.hasSupabase) {
    return textResponse('Storage is not configured on this server.', 500);
  }

  try {
    const signedUrl = await createSupabaseSignedDownloadUrl(cfg, key);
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
      return textResponse('File not found. It may have been deleted.', 404);
    }
    if (err instanceof StorageError) {
      return textResponse(err.message, err.status);
    }
    return textResponse('Unable to generate download link.', 502);
  }
}
