import { getRuntimeConfig, isValidStorageKey } from '../../lib/config.js';
import { safeDecodeParam, textResponse } from '../../lib/http.js';
import { StorageError, createSupabaseSignedDownloadUrl } from '../../lib/supabase.js';

/**
 * GET /d/:key (Public, permanent shareable direct download link)
 * Generates a fresh 5-minute Supabase signed download URL on every visit so
 * links you share in emails, chat, or documents never expire while the file exists.
 */
async function handleDirectDownload({ env, params }) {
  const key = safeDecodeParam(params?.key || '');
  if (!isValidStorageKey(key)) {
    return textResponse('Invalid download link.', 400);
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
      return textResponse('File not found. It may have been removed by the owner.', 404);
    }
    if (err instanceof StorageError) {
      return textResponse(err.message, err.status);
    }
    return textResponse('Unable to generate download link.', 502);
  }
}

export const onRequestGet = handleDirectDownload;
export const onRequestHead = handleDirectDownload;
