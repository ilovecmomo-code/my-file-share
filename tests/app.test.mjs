import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  buildAttachmentHeader,
  buildStorageKey,
  displayNameFromKey,
  getRuntimeConfig,
  isValidStorageKey,
  sanitizeFilename,
  validateUploadMetadata,
} from '../lib/config.js';
import {
  createSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../lib/auth.js';
import { buildSupabaseHeaders } from '../lib/supabase.js';
import { createDevServer } from '../scripts/dev-server.mjs';

// Smoke-import all Cloudflare Pages Functions to guarantee zero syntax/import errors
import * as fnConfig from '../functions/api/config.js';
import * as fnLogin from '../functions/api/login.js';
import * as fnLogout from '../functions/api/logout.js';
import * as fnSession from '../functions/api/session.js';
import * as fnUploadUrl from '../functions/api/upload-url.js';
import * as fnDownload from '../functions/api/download.js';
import * as fnFilesIndex from '../functions/api/files/index.js';
import * as fnFilesKey from '../functions/api/files/[key].js';
import * as fnDirectDownload from '../functions/d/[key].js';

describe('lib/config — filename safety & validation', () => {
  const cfg = getRuntimeConfig({
    MAX_FILE_SIZE_MB: '10',
    STORAGE_QUOTA_MB: '50',
  });

  it('caps MAX_FILE_SIZE_MB at Supabase Free 50 MB hard limit', () => {
    const over = getRuntimeConfig({ MAX_FILE_SIZE_MB: '999' });
    assert.equal(over.maxFileSizeMb, 50);
  });

  it('sanitizes unicode, spaces, and paths safely', () => {
    assert.equal(sanitizeFilename('Q4 Report (Café) Final!.pdf'), 'Q4-Report-Cafe-Final.pdf');
    assert.equal(sanitizeFilename('../../etc/passwd.txt'), 'passwd.txt');
    assert.equal(sanitizeFilename('🎉🔥.png'), 'file.png');
  });

  it('builds collision-free keys and extracts readable display names', () => {
    const key1 = buildStorageKey('Budget-2026.xlsx');
    const key2 = buildStorageKey('Budget-2026.xlsx');
    assert.notEqual(key1, key2);
    assert.equal(displayNameFromKey(key1), 'Budget-2026.xlsx');
    assert.equal(isValidStorageKey(key1), true);
  });

  it('rejects path traversal and dangerous storage keys', () => {
    const badKeys = [
      '',
      '.env',
      '.hidden',
      '../secret.txt',
      'foo/../bar.pdf',
      'folder/file.pdf',
      'folder\\file.pdf',
      'bad\x00name.pdf',
      'bad?query=1.pdf',
    ];
    for (const k of badKeys) {
      assert.equal(isValidStorageKey(k), false, `Expected "${k}" to be rejected`);
    }
  });

  it('blocks dangerous active/executable extensions', () => {
    const blocked = [
      'evil.html',
      'page.htm',
      'xss.svg',
      'script.js',
      'app.exe',
      'run.sh',
      'shell.php',
      'macro.bat',
      'noextension',
    ];
    for (const name of blocked) {
      const res = validateUploadMetadata({ name, size: 1024, type: '' }, cfg);
      assert.equal(res.ok, false, `Expected "${name}" to be blocked`);
    }
  });

  it('allows safe formats, including generic MIME for .md and .zip', () => {
    assert.equal(
      validateUploadMetadata({ name: 'report.pdf', size: 1024, type: 'application/pdf' }, cfg).ok,
      true
    );
    assert.equal(
      validateUploadMetadata({ name: 'notes.md', size: 512, type: 'application/octet-stream' }, cfg).ok,
      true
    );
    assert.equal(
      validateUploadMetadata({ name: 'bundle.zip', size: 2048, type: '' }, cfg).ok,
      true
    );
  });

  it('rejects MIME mismatch, empty files, and oversized files', () => {
    assert.equal(
      validateUploadMetadata({ name: 'fake.png', size: 100, type: 'text/html' }, cfg).ok,
      false
    );
    assert.equal(
      validateUploadMetadata({ name: 'empty.txt', size: 0, type: 'text/plain' }, cfg).ok,
      false
    );
    assert.equal(
      validateUploadMetadata(
        { name: 'huge.zip', size: 11 * 1024 * 1024, type: 'application/zip' },
        cfg
      ).ok,
      false
    );
  });

  it('builds safe attachment Content-Disposition header', () => {
    const header = buildAttachmentHeader('report "final"\r\n.pdf');
    assert.ok(header.startsWith('attachment; filename="'));
    assert.ok(!header.includes('\r') && !header.includes('\n'));
  });
});

describe('lib/auth — password & HMAC-SHA256 session cookies', () => {
  const cfg = getRuntimeConfig({ ADMIN_PASSWORD: 'super-secret-password-2026' });

  it('verifies passwords in constant time', async () => {
    assert.equal(await verifyPassword('super-secret-password-2026', cfg.adminPassword), true);
    assert.equal(await verifyPassword('super-secret-password-2027', cfg.adminPassword), false);
    assert.equal(await verifyPassword('short', cfg.adminPassword), false);
    assert.equal(await verifyPassword('', cfg.adminPassword), false);
  });

  it('issues, verifies, and rejects tampered or expired tokens', async () => {
    const token = await createSessionToken(cfg, 60);
    const verified = await verifySessionToken(token, cfg);
    assert.equal(verified?.role, 'admin');

    // Tampered signature
    const tampered = `${token.slice(0, -2)}XX`;
    assert.equal(await verifySessionToken(tampered, cfg), null);

    // Password rotation invalidates token when SESSION_SECRET isn't set
    const rotatedCfg = getRuntimeConfig({ ADMIN_PASSWORD: 'new-rotated-password' });
    assert.equal(await verifySessionToken(token, rotatedCfg), null);

    // Expired token
    const expired = await createSessionToken(cfg, -5);
    assert.equal(await verifySessionToken(expired, cfg), null);
  });
});

describe('lib/supabase — API key header compatibility', () => {
  it('sends modern sb_secret_ keys via apikey header ONLY (no Authorization Bearer)', () => {
    const headers = buildSupabaseHeaders('sb_secret_abc123xyz');
    assert.equal(headers.apikey, 'sb_secret_abc123xyz');
    assert.equal(headers.Authorization, undefined);
  });

  it('sends legacy service_role JWT keys via both apikey and Authorization Bearer', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig';
    const headers = buildSupabaseHeaders(jwt);
    assert.equal(headers.apikey, jwt);
    assert.equal(headers.Authorization, `Bearer ${jwt}`);
  });
});

describe('Cloudflare Pages Functions — exports & fail-closed checks', () => {
  it('exports expected request handlers across all function files', () => {
    assert.equal(typeof fnConfig.onRequestGet, 'function');
    assert.equal(typeof fnLogin.onRequestPost, 'function');
    assert.equal(typeof fnLogout.onRequestPost, 'function');
    assert.equal(typeof fnSession.onRequestGet, 'function');
    assert.equal(typeof fnUploadUrl.onRequestPost, 'function');
    assert.equal(typeof fnDownload.onRequestGet, 'function');
    assert.equal(typeof fnFilesIndex.onRequestGet, 'function');
    assert.equal(typeof fnFilesIndex.onRequestDelete, 'function');
    assert.equal(typeof fnFilesKey.onRequestDelete, 'function');
    assert.equal(typeof fnDirectDownload.onRequestGet, 'function');
    assert.equal(typeof fnDirectDownload.onRequestHead, 'function');
  });

  it('never allows a default password when ADMIN_PASSWORD is missing in production', async () => {
    const req = new Request('https://example.pages.dev/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.pages.dev' },
      body: JSON.stringify({ password: 'admin123' }),
    });
    const res = await fnLogin.onRequestPost({ request: req, env: {} });
    assert.equal(res.status, 500);
  });

  it('returns public config without leaking any secret keys', async () => {
    const res = await fnConfig.onRequestGet({
      env: {
        ADMIN_PASSWORD: 'do-not-leak-password',
        SUPABASE_SECRET_KEY: 'sb_secret_do_not_leak',
        SUPABASE_URL: 'https://secret.supabase.co',
        SITE_NAME: 'Team Drop',
      },
    });
    const text = await res.text();
    assert.ok(!text.includes('do-not-leak'));
    assert.ok(!text.includes('secret.supabase.co'));
    const json = JSON.parse(text);
    assert.equal(json.siteName, 'Team Drop');
  });
});

describe('End-to-end HTTP server flow', () => {
  let tempDir;
  let server;
  let baseUrl;
  const TEST_PASSWORD = 'correct-test-password-42!';

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-test-'));
    const created = await createDevServer({
      env: {
        ADMIN_PASSWORD: TEST_PASSWORD,
        MAX_FILE_SIZE_MB: '1',
        STORAGE_QUOTA_MB: '10',
        SITE_NAME: 'Test Shelf',
      },
      storageDir: tempDir,
      seedDemo: false,
      disableAuthDelay: true,
    });
    server = created.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('serves static pages and hides Cloudflare metadata files', async () => {
    const home = await fetch(`${baseUrl}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Shared Files/);

    const admin = await fetch(`${baseUrl}/admin`);
    assert.equal(admin.status, 200);
    assert.equal(admin.headers.get('x-robots-tag'), 'noindex, nofollow');

    assert.equal((await fetch(`${baseUrl}/_headers`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/_routes.json`)).status, 404);
  });

  it('blocks unauthenticated upload/delete and cross-origin login', async () => {
    const up = await fetch(`${baseUrl}/api/upload-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'test.txt', size: 10, type: 'text/plain' }),
    });
    assert.equal(up.status, 401);

    const del = await fetch(`${baseUrl}/api/files/anything.txt`, { method: 'DELETE' });
    assert.equal(del.status, 401);

    const csrfLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ password: TEST_PASSWORD }),
    });
    assert.equal(csrfLogin.status, 403);
  });

  it('runs full login -> upload -> list -> direct download -> delete -> logout lifecycle', async () => {
    // Wrong password
    const badLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    // Right password
    const loginRes = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: TEST_PASSWORD }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Lax'));
    const cookie = setCookie.split(';')[0];

    // Check session
    const sess = await (await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } })).json();
    assert.equal(sess.authenticated, true);

    // Reject disallowed file type server-side
    const badFile = await fetch(`${baseUrl}/api/upload-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'malicious.html', size: 50, type: 'text/html' }),
    });
    assert.equal(badFile.status, 400);

    // Request signed upload URL for a valid file
    const payloadText = 'Hello from Shelf automated integration test!';
    const payloadBytes = Buffer.from(payloadText, 'utf8');
    const signRes = await fetch(`${baseUrl}/api/upload-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'Release Notes v1.txt', size: payloadBytes.length, type: 'text/plain' }),
    });
    assert.equal(signRes.status, 200);
    const signed = await signRes.json();
    assert.equal(signed.name, 'Release-Notes-v1.txt');
    assert.ok(signed.uploadUrl.startsWith('/api/local-upload/'));

    // Upload bytes via PUT
    const putRes = await fetch(`${baseUrl}${signed.uploadUrl}`, {
      method: 'PUT',
      headers: { 'Content-Type': signed.contentType },
      body: payloadBytes,
    });
    assert.equal(putRes.status, 200);

    // Single-use upload token must reject replay
    const replayRes = await fetch(`${baseUrl}${signed.uploadUrl}`, {
      method: 'PUT',
      headers: { 'Content-Type': signed.contentType },
      body: payloadBytes,
    });
    assert.equal(replayRes.status, 403);

    // Public listing works with NO cookie
    const listData = await (await fetch(`${baseUrl}/api/files`)).json();
    assert.equal(listData.count, 1);
    assert.equal(listData.files[0].name, 'Release-Notes-v1.txt');
    assert.equal(listData.files[0].size, payloadBytes.length);

    // Permanent direct link /d/:key works with NO cookie and forces attachment download
    const headRes = await fetch(`${baseUrl}${signed.downloadPath}`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.match(headRes.headers.get('content-disposition') || '', /^attachment; filename="Release-Notes-v1\.txt"/);

    const dlRes = await fetch(`${baseUrl}${signed.downloadPath}`);
    assert.equal(dlRes.status, 200);
    assert.equal(await dlRes.text(), payloadText);

    // Alternate /api/download?key=... also works
    const altDl = await fetch(`${baseUrl}/api/download?key=${encodeURIComponent(signed.key)}`);
    assert.equal(altDl.status, 200);
    assert.equal(await altDl.text(), payloadText);

    // Path traversal download blocked
    assert.equal((await fetch(`${baseUrl}/api/download?key=../package.json`)).status, 400);

    // Streaming upload exceeding declared max size (1 MB) is rejected even if client lied about size
    const lieSign = await (
      await fetch(`${baseUrl}/api/upload-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ name: 'lied.txt', size: 100, type: 'text/plain' }),
      })
    ).json();
    const oversizedBuf = Buffer.alloc(1024 * 1024 + 512, 65);
    let oversizedRejected = false;
    try {
      const overRes = await fetch(`${baseUrl}${lieSign.uploadUrl}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: oversizedBuf,
      });
      oversizedRejected = overRes.status === 413;
    } catch {
      // Socket reset after 413 response on destroyed stream is also expected
      oversizedRejected = true;
    }
    assert.equal(oversizedRejected, true);

    // Delete single file
    const delRes = await fetch(`${baseUrl}/api/files/${encodeURIComponent(signed.key)}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delRes.status, 200);

    // Confirm file is gone from both listing and direct link
    const afterList = await (await fetch(`${baseUrl}/api/files`)).json();
    assert.equal(afterList.count, 0);
    assert.equal((await fetch(`${baseUrl}${signed.downloadPath}`)).status, 404);

    // Upload two files and batch delete
    const batchKeys = [];
    for (const fname of ['alpha.csv', 'beta.json']) {
      const s = await (
        await fetch(`${baseUrl}/api/upload-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ name: fname, size: 12, type: '' }),
        })
      ).json();
      await fetch(`${baseUrl}${s.uploadUrl}`, { method: 'PUT', body: 'hello-world!' });
      batchKeys.push(s.key);
    }
    assert.equal((await (await fetch(`${baseUrl}/api/files`)).json()).count, 2);

    const batchDel = await fetch(`${baseUrl}/api/files`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ keys: batchKeys }),
    });
    assert.equal(batchDel.status, 200);
    assert.equal((await (await fetch(`${baseUrl}/api/files`)).json()).count, 0);

    // Logout clears cookie
    const logoutRes = await fetch(`${baseUrl}/api/logout`, { method: 'POST' });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie') || '', /Max-Age=0/);
  });
});
