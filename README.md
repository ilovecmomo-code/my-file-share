# Shelf — Simple Free-Tier File Sharing

A lightweight, self-hosted file-sharing website built to run **100% free with no credit card required** using **Cloudflare Pages** (static frontend + serverless Pages Functions) and **Supabase Storage** (private object storage with signed upload & download URLs).

- **Public page (`/`)** — Anyone with the link can browse all uploaded files (name, size, upload date), search, filter by category, sort, copy a **permanent direct download link**, and download from any phone or desktop without logging in.
- **Admin page (`/admin`)** — Protected by a single `ADMIN_PASSWORD` environment variable using constant-time verification and signed `HttpOnly` cookies. Drag-and-drop multiple files with **real-time byte-level upload progress**, speed, cancellation, storage quota bar, single delete, and batch delete.
- **Zero dependencies & zero build step** — Vanilla HTML/CSS/ES Modules on the frontend, Web Standards `fetch` + `crypto.subtle` on the backend. Fast, tiny, easy to audit, and works seamlessly inside Cloudflare's `10 ms` CPU free-tier budget.

---

## Why This Stack? (No Credit Card Needed)

| Layer | Service Used | Credit Card Required? | Why We Picked It |
|---|---|---|---|
| Frontend + API | **Cloudflare Pages + Pages Functions** | **No** | Free `*.pages.dev` subdomain, automatic HTTPS, unlimited static bandwidth, `100,000` API requests/day. |
| File Storage | **Supabase Storage** (Private Bucket) | **No** | `1 GB` free storage, `50 MB` max upload, direct browser-to-storage signed uploads (`PUT`) with smooth progress bars. |

> **Note about Cloudflare R2:** Cloudflare R2 offers `10 GB` free storage and `$0` egress fees, **but enabling R2 requires adding a credit card or PayPal** to your Cloudflare billing profile (with no hard spending cap). Because this project guarantees *no credit card required*, Supabase Storage is the default. See [Upgrading to Larger Limits](#upgrading-if-you-outgrow-free-tiers) if you ever add a payment method later.

---

## Folder Structure

```text
.
├── public/                     # Static frontend (Cloudflare Pages output directory)
│   ├── index.html              # Public file index & download page (/)
│   ├── admin.html              # Password-protected admin panel (/admin)
│   ├── _headers                # Security & cache HTTP headers for Cloudflare Pages
│   ├── _routes.json            # Routes only /api/* and /d/* to Functions (saves free quota!)
│   ├── favicon.svg             # Minimal SVG favicon
│   ├── css/
│   │   └── styles.css          # Responsive mobile + desktop design system
│   └── js/
│       ├── format.js           # Byte/date formatting, badges, safe DOM helpers, toasts
│       ├── rules.js            # Client-side validation (mirrors server allowlist)
│       ├── public.js           # Public listing, search, filter, sort, copy direct link
│       └── admin.js            # Auth, drag-and-drop XHR upload progress, batch/single delete
├── lib/                        # Shared backend modules (bundled by Cloudflare & used locally)
│   ├── auth.js                 # Constant-time SHA-256 password check, HMAC cookies, rate limiter
│   ├── config.js               # Env parsing, size/quota rules, filename sanitization, allowlist
│   ├── http.js                 # JSON/error responses, Origin CSRF check, param decoding
│   └── supabase.js             # Zero-dependency Supabase Storage REST client
├── functions/                  # Cloudflare Pages Functions (serverless API routes)
│   ├── api/
│   │   ├── config.js           # GET /api/config        (public limits — zero secrets)
│   │   ├── login.js            # POST /api/login        (verifies password, sets HttpOnly cookie)
│   │   ├── logout.js           # POST /api/logout       (clears session cookie)
│   │   ├── session.js          # GET /api/session       (checks admin cookie validity)
│   │   ├── upload-url.js       # POST /api/upload-url   (admin: returns signed PUT upload URL)
│   │   ├── download.js         # GET /api/download?key= (302 redirect to signed download URL)
│   │   └── files/
│   │       ├── index.js        # GET /api/files (public), DELETE /api/files (admin batch delete)
│   │       └── [key].js        # DELETE /api/files/:key (admin single delete)
│   └── d/
│       └── [key].js            # GET|HEAD /d/:key       (clean shareable direct download link)
├── scripts/
│   └── dev-server.mjs          # Zero-dependency Node 20+ local dev & demo server
├── tests/
│   └── app.test.mjs            # Automated security, validation & end-to-end API tests
├── .env.example                # Environment variables template
├── .gitignore                  # Keeps secrets & local demo files out of Git
├── package.json                # npm run dev / npm test / wrangler scripts
├── wrangler.toml               # Optional Cloudflare Wrangler CLI config
├── DEPLOY.md                   # Step-by-step beginner deployment instructions
└── README.md                   # This file
```

---

## How Uploads & Downloads Work

```text
UPLOAD (Admin only):
  Browser ──(1. POST /api/upload-url + cookie)──► Cloudflare Function
          ◄─(2. Signed single-use PUT URL)─────── (validates size, type, quota)
          ──(3. Direct XHR PUT w/ progress)─────► Supabase Private Bucket

DOWNLOAD (Public, no login):
  Anyone  ──(1. GET /d/<file-key>)──────────────► Cloudflare Function
          ◄─(2. 302 to 5-min signed URL)───────── (appends ?download=<filename>)
          ──(3. Direct download)────────────────► Supabase Private Bucket
```

Because file bytes travel **directly between the browser and Supabase Storage**, large uploads and downloads never hit serverless memory, payload, or execution-time limits — and shareable `/d/<key>` links **never expire** as long as the file remains uploaded.

---

## Quick Start (Local Development)

Requires **Node.js 20+** (no `npm install` needed!).

```bash
# Run immediately in local demo mode (stores files in ./.local-storage/)
npm run dev
```

Open:
- **Public page:** `http://localhost:3000/`
- **Admin panel:** `http://localhost:3000/admin` (when `ADMIN_PASSWORD` is unset in local demo mode, the demo password `admin123` is printed in your terminal).

To test locally against a **real Supabase bucket**, copy `.env.example` to `.env`, fill in your values, and run `npm run dev` (or copy to `.dev.vars` and run `npm run cf:dev` to emulate Cloudflare Pages Functions locally).

Run automated tests:
```bash
npm test
```

> **Production deployment:** Follow the beginner walkthrough in **[`DEPLOY.md`](./DEPLOY.md)**.

---

## Security & Upload Rules

- **Zero secrets in frontend code:** `ADMIN_PASSWORD`, `SUPABASE_SECRET_KEY`, and `SESSION_SECRET` live only in Cloudflare Pages environment variables and are never sent to the browser or logged.
- **No default production password:** Cloudflare Pages Functions strictly fail closed (`500`) if `ADMIN_PASSWORD` is not configured.
- **Constant-time password check:** Passwords are compared via SHA-256 digests with a constant-time byte loop so length is never leaked.
- **Signed `HttpOnly` session cookies:** Stateless HMAC-SHA256 tokens (`HttpOnly; SameSite=Lax; Secure` over HTTPS, 24-hour TTL), plus same-origin `Origin` header validation against CSRF on all `POST`/`DELETE` routes.
- **Private storage bucket + forced download:** Downloads append `?download=<original-name>` (`Content-Disposition: attachment`) and `X-Content-Type-Options: nosniff` so uploaded files cannot execute inline in a visitor's browser.
- **Strict path safety:** Rejects `..`, `/`, `\`, dotfiles, null bytes, and control characters on every file operation.
- **Max file size:** Defaults to **25 MB** per file (`MAX_FILE_SIZE_MB`, configurable up to `50 MB`). Enforced both client-side and server-side (plus set on the Supabase bucket itself).
- **Storage quota guard:** Blocks uploads that would exceed `STORAGE_QUOTA_MB` (`1024 MB` default) before generating an upload URL.
- **Allowed file types (allowlist):**
  - **Documents:** `.pdf`, `.txt`, `.md`, `.rtf`, `.doc`, `.docx`, `.odt`, `.ppt`, `.pptx`, `.odp`, `.epub`
  - **Data / Spreadsheets:** `.csv`, `.tsv`, `.xls`, `.xlsx`, `.ods`, `.json`, `.xml`, `.yaml`, `.yml`
  - **Images:** `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.bmp`
  - **Archives:** `.zip`, `.tar`, `.gz`, `.tgz`, `.7z`, `.rar`
  - **Audio / Video:** `.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`, `.mp4`, `.webm`, `.mov`
  - *Intentionally blocked:* active web scripts/markup (`.html`, `.htm`, `.svg`, `.js`) and executables (`.exe`, `.msi`, `.bat`, `.sh`, `.ps1`, `.php`, `.dll`, `.jar`) to prevent XSS and malware hosting.
- **Supports both Supabase key formats:** Automatically handles modern `sb_secret_...` keys (sent via `apikey` header only) and legacy `service_role` JWTs (`eyJ...`, sent via `apikey` + `Authorization: Bearer`).

---

## Free-Tier Limits & What to Watch Out For

*(Limits verified as of late 2026 — always check each provider's current pricing page if hosting critical data.)*

### Cloudflare Pages (Free Plan) — No Credit Card
| Resource | Free Allowance | What Happens If Exceeded |
|---|---|---|
| Static asset requests & bandwidth | **Unlimited** | No egress bill. Our `public/_routes.json` keeps HTML/CSS/JS out of Functions quota! |
| Pages Functions (API + `/d/*` redirects) | **100,000 requests / day** *(resets 00:00 UTC)* | API returns Cloudflare error `1027` until midnight UTC; static page still loads. |
| Function CPU time | **10 ms CPU / request** *(waiting on network I/O does not count)* | Returns error `1102`. Our Functions only sign URLs / verify HMAC (`< 1 ms` CPU). |
| Function memory | **128 MB** | Files never pass through Functions, so memory stays minimal. |
| Builds | **500 builds / month** (1 concurrent) | Wait until next month (only uses 1 build per Git push). |
| Free subdomain | **`*.pages.dev`** + up to 100 custom domains | Automatic free HTTPS included. |

### Supabase Storage (Free Plan) — No Credit Card
| Resource | Free Allowance | What Happens If Exceeded |
|---|---|---|
| Active free projects | **2 per user** *(across all orgs you own/admin)* | Paused projects don't count toward the 2-project limit. |
| File storage | **1 GB** *(shared across your org)* | Uploads blocked or Fair Use restriction (`402`) until you delete files or upgrade. |
| Maximum single file upload | **50 MB** | Rejected by Supabase (`413`). App defaults to `25 MB` for comfortable headroom. |
| Outbound bandwidth (Egress) | **5 GB / month** *(plus 5 GB cached egress)* | ⚠️ **Most common limit to hit!** Fair Use warning + temporary project restriction until billing cycle resets. |
| Inactivity auto-pause | **7 days** of no activity | ⚠️ **Project pauses automatically!** See below. |
| Automatic backups | **None** | Always keep your own local backup copy of important files. |
| Log retention | **1 day** | Only recent logs are visible in the Supabase dashboard. |

### ⚠️ Top 5 Gotchas to Watch Out For

1. **7-Day Inactivity Pause (Supabase Free):**  
   If nobody opens your site or hits Supabase for **7 days**, Supabase automatically pauses the project to save resources. Your files are **not** deleted, and you can restore the project in 1 click inside the Supabase Dashboard (~1 minute). If you need your links to stay awake continuously, open your `/` page once a week (or set up a free uptime monitor like UptimeRobot to `GET /api/files` every few days — note Supabase's policies around automated keep-alives may evolve, so consider checking occasionally).
2. **5 GB Monthly Download Bandwidth (Egress):**  
   Egress adds up quickly if you share large files widely! Example math:
   - A `25 MB` file downloaded **200 times** = **`5 GB`** (your entire monthly allowance).
   - A `1 MB` PDF downloaded **5,000 times** = **`5 GB`**.  
   *Tip:* Keep video/large archives small or switch to a compressed PDF/ZIP before sharing links publicly on high-traffic sites like Reddit or X.
3. **No Credit Card Means No Surprise Bills — But Service Stops at Limits:**  
   Neither Cloudflare Pages Free nor Supabase Free bills you automatically without a payment method. Instead, requests return errors (`1027` or `402`/paused) until the daily/monthly quota resets or you remove files.
4. **Admin Login Rate Limiting on Serverless:**  
   The built-in rate limiter in `lib/auth.js` tracks failed attempts *per Worker isolate* (plus adds a `350 ms` delay on wrong passwords). Because serverless isolates can spin up independently across data centers, use a **strong, unique `ADMIN_PASSWORD`** (16+ characters). For extra protection, you can add a free **Cloudflare WAF rate-limiting rule** on `/api/login` inside your Cloudflare dashboard if you connect a custom domain.
5. **No Automatic Backups & Public Link Privacy:**  
   - **Never treat this as your only copy** of important documents — Supabase Free has no automatic backups.
   - Everything uploaded is listed **publicly** on `/`, and anyone with a `/d/...` link can download without a password. Do **not** upload private personal data, passwords, tax returns, or copyrighted content you don't have rights to distribute.

---

## Customizing Settings

| What to Change | Where |
|---|---|
| Site title (`Shelf`) | Set `SITE_NAME` env var in Cloudflare Pages |
| Max single file size (1–50 MB) | Set `MAX_FILE_SIZE_MB` env var (and match your Supabase bucket limit) |
| Displayed / enforced storage quota | Set `STORAGE_QUOTA_MB` env var (default `1024` = 1 GB) |
| Allowed file extensions / MIME types | Edit `ALLOWED_FILE_TYPES` in `lib/config.js` (frontend loads it automatically from `/api/config`) |
| Colors / typography | Edit CSS custom properties (`:root`) at the top of `public/css/styles.css` |
| Rotating the admin password | Update `ADMIN_PASSWORD` in Cloudflare Pages → **Retry deployment** (all old sessions are immediately invalidated if `SESSION_SECRET` isn't set separately) |

---

## Upgrading If You Outgrow Free Tiers

- **Need more bandwidth (`$0` egress) or `10 GB` free storage?**  
  If you ever decide to add a payment method (like a low-limit virtual card + billing alert), **Cloudflare R2** offers `10 GB` storage, `1M` writes, `10M` reads, and **unlimited `$0` egress** per month. All storage calls in this repo are isolated inside a single file (`lib/supabase.js`), making it straightforward to swap in an R2 adapter later without touching the frontend.
- **Need `100 GB` storage, `250 GB` egress, and no 7-day auto-pause?**  
  Upgrading your existing Supabase project to Pro keeps all your files and code unchanged.
