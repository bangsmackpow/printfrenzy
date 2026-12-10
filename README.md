# 👕 PrintFrenzy

**High-Efficiency DTF Print Queue & Production Manager**

PrintFrenzy is a specialized internal tool built for Built Networks, LLC (Creston, IA). It is designed to bridge the gap between e-commerce orders (Wix) and physical DTF (Direct to Film) production by providing a high-resolution, "printer-ready" visual queue.

---

### 🎯 Pro-Production Workflow
The goal of this application is to minimize the "clicks-to-print" ratio:
- **Wix Direct Sync**: Real-time order fetching via the "Sync Wix" button, eliminating the need for CSV imports.
- **CSV Import Review & Select**: Two side-by-side import modes — a quick blind upload, and a **Review & Select** flow that previews every line item with checkboxes, flags what's already in the queue, and imports only your selection as a single batch card.
- **Auto-Image Uplifting**: Automatically transforms low-res Wix thumbnails into 1500px+ production-quality images via `wixUtils.ts`.
- **Manual Orders**: Drag-and-drop design uploads directly to Cloudflare R2 for off-platform or custom jobs.
- **Priority Tagging**: Flag a single line item or an entire batch as priority. Priority batches float to the top of each stage and priority items rise within their batch, so rush work is always in view.
- **Accountability**: Real-time logging of exactly which staff member moved which design through the production pipeline.

### 🔔 Live Notifications
- **Stage Subscriptions**: Subscribe to any production stage (RECEIVED → COMPLETED) and get instant popup notifications when someone moves an order into your watched stage.
- **Polling-Based**: Checks for new notifications every 30 seconds (`after_id` cursor) — no WebSocket infrastructure needed.
- **Click-to-Navigate**: Click any notification toast to jump directly to that order's new stage in the queue.

### 📋 Audit Log & Command Center
- **Just-In-Time Intelligence**: `/admin/audit` is now a Command Center with quick-action buttons to investigate deletions, label purchases, system clears, and priority changes.
- **Production Velocity**: Real-time monitoring of daily order volume for the last 7 days.
- **Complete History**: Every status change, order edit, note update, deletion, and system clear is logged with who did it, when, and what changed.
- **Filterable UI**: Filter by action type and by user.

### 🔐 Security & Management
Protecting the production data and team access:
- **Unified Security Standards**: PBKDF2 with 100k iterations synchronized across production and administrative scripts.
- **Session & CSRF Protection**: 7-day JWT sessions with `users.token_version` instant revocation on password change or admin reset, same-origin CSRF enforcement (`src/utils/csrf.ts`), `Content-Security-Policy` headers, and IP (`/64`) + per-email login throttling.
- **Live Access Revocation**: `getCurrentUser()` re-reads `role` and `token_version` from D1 on every privileged request — deleted, demoted, or password-reset staff lose access immediately.
- **Rate Limiting (fail-closed)**: Login, label-purchase, and `admin_clear` use a D1 limiter that blocks on error, avoids inflating lockouts on blocked retries, and keys authenticated endpoints per user ID.
- **Double-Charge & Sync Protection**: Shipping label purchases take an atomic `shipment_locks` claim so simultaneous requests cannot buy duplicate USPS labels; Wix Sync takes an atomic `app_locks` concurrency guard (`409` on overlap).
- **Wix Webhook Protection**: Verifies `x-wix-signature` HMAC against a streaming 1MB-capped body before touching D1, with `webhook_events` replay deduplication.
- **Upload Validation (fail-closed)**: 20MB cap (512KB cap + multi-pass sanitization for SVGs), `contentDisposition: 'attachment'` on both SVGs and PDFs, ISOBMFF brand verification (`heic`/`heix`/`mif1`/`avif`/`avis`), and UUID storage keys.
- **Password Management**: Self-service user resets and admin-initiated password resets for all staff (revoking old sessions).
- **Destructive Safety**: "Clear All Orders" requires an Admin password re-prompt, enforces a fail-closed rate limit (3/15min), runs as one ordered D1 batch (child rows first, FK-safe), and cleans up unreferenced R2 `uploads/`.
- **Individual Cleanup**: Admins can delete specific orders or entire Wix groups directly from the queue with automatic unreferenced R2 `uploads/` cleanup.

### 🛠️ Tech Stack
- **Framework**: Next.js 16.5.1 (Turbopack enabled)
- **Runtime**: Cloudflare Workers Paid plan via `custom-worker.mjs` wrapping `@opennextjs/cloudflare` (Smart Placement + daily `0 4 * * *` UTC Cron maintenance)
- **Database**: Cloudflare D1 (SQLite)
- **Storage**: Cloudflare R2 (`pub-*.r2.dev`)
- **Auth**: Auth.js v5 (`next-auth@5.0.0-beta.32`)
- **UI**: React 19.2.3 + Tailwind CSS 4
- **Language**: TypeScript 5
- **Deploy**: Wrangler 4.x + `@opennextjs/cloudflare` 1.20.x (`npm run deploy`)

---

### 📅 Current Development Progress
✅ **Completed**:
- **Database Schema**: Unified tables for `users` (with `token_version`), `orders`, `orders_fts` (FTS5 virtual table), `audit_logs`, `shipments`, `shipment_locks`, `app_locks`, `batch_priorities`, `notification_subscriptions`, `notifications`, `webhook_events`, and `rate_limits`. Orders support up to 4 images (`image_url` through `image_url4`) plus per-item priority (`is_priority`, `priority_by`, `priority_at`, `priority_note`); batch-level priority lives in `batch_priorities` (keyed by `order_number`).
- **Auth Engine**: `next-auth` (Auth.js v5, `5.0.0-beta.32` / `@auth/core@0.41.3`) on Cloudflare Workers with 7-day JWT sessions, `token_version` instant revocation, and same-origin CSRF protection.
- **Production Queue**: Dashboard built with item grouping for multi-item Wix orders.
- **Command Center**: Audit log with intelligence filters and production velocity stats.
- **Production Print Manifest**: A dedicated sidebar tab for generating global, high-resolution print manifests for all orders in the "PRINTING" stage.
- **USPS Shipping**: Shipping label generation and tracking via Shippo API — both embedded inline on the Order Details page and available standalone via **Shipping Tool** (`/shipping`, shipment history + ad-hoc label creation). Ensures sender contact compliance and hides postage price on labels.
- **Wix Direct API Sync**: Real-time synchronization of paid orders directly into the production queue without manual processing. Cursor-based pagination (50/page, max 5 pages).
- **Wix Webhook Integration**: Real-time order ingestion via `/api/webhooks/wix` with HMAC-SHA256 signature verification. No manual sync needed.
- **R2 Integration**: Secure browser-to-bucket uploads for manual designs. Custom R2-hosted placeholder SVG for orders without artwork.
- **Staff Control**: Admin panel for managing staff and resetting passwords.
- **Order sheets (v3)**: Per-batch selection interface — pick which batches to print. Each item prints on its own page as a compact packing slip with product image(s), variant, personalization, and QC sign-off checkboxes.
- **Multi-Image Support**: Manual orders support up to 4 artwork images. Displayed as 2x2 quadrants in the queue and on packing slips. Click-to-enlarge lightbox with keyboard navigation.
- **Universal Search**: Sidebar search bar (⌘K shortcut) searches across all order fields — order number, customer, product, variant, notes, print name, and status.
- **Light & Dark Theme Support**: Clean Light and Dark mode switching persisted via `localStorage` with full Tailwind CSS dark-mode styling across all views and modals.
- **Staging Workflow**: Added a mandatory "STAGING" step between production and shipping to ensure physical inventory matches digital batches.
- **Personalization Upgrade**: "Personalization / Prints Name" upgraded to a multi-line textarea in all views.
- **Automated Security**: Gitleaks, Semgrep, and Trivy run on every push to detect secrets, logic flaws, and dependency vulnerabilities.
- **Security Hardening**: Error sanitization, R2 upload validation (size/MIME/magic bytes), input validation, PBKDF2 100k iterations, constant-time API key comparison, and CSV import limits.
- **Copy Label URL**: One-click clipboard copy for shipping label URLs on the Order Details page.
- **Shipping Audit Trail**: Every label purchase logged in audit log with tracking number, destination, and user email.
- **RGC Vinyl Pricing Engine**: Pro-grade square-inch based calculator with mode-based presets (Simple, Layered, Printed), setup fees, shop minimums, and a professional **Print-to-PDF Quote** generator.
- **Apple HEIC Support**: Support for `.heic` and `.heif` image uploads from mobile devices.
- **Trace ID & Diagnostic UI**: Unique support codes for all errors with one-click diagnostic data export for staff.
- **Shipping Resiliency**: Duplicate charge prevention and post-purchase database auto-recovery.
- **USPS Address Validation**: Client-side format checks + Shippo Address Validation API. Auto-corrects addresses, rejects invalid ones before charges, shows USPS classification (residential/commercial).
- **R2 Upload Security**: Increased to 20MB limit with MIME whitelist (PNG, JPEG, WEBP, GIF, PDF, HEIC, HEIF, AVIF, SVG, BMP, TIFF) and magic-byte validation.
- **Comprehensive Axiom Logging**: Operations across API routes are logged via `src/utils/logger.ts` (buffered, fire-and-forget batching replacing `console.error`) — covering login attempts, Wix webhooks, admin CRUD, order lifecycle, shipping, search, notifications, and user changes.
- **YAGNI Code Cleanup**: ~560 lines of dead/redundant code removed — unused backup utilities, dead reports page, overkill theme API route, duplicate shipping page *(later restored & hardened at `/shipping`)*, and legacy scripts. See [`CLEANUP.md`](./CLEANUP.md).
- **Notification Query Optimization**: Added a composite index `(user_email, read, timestamp DESC)` on `notifications` and fixed the client poll cursor so it advances on every successful poll (previously it only advanced when new notifications arrived, causing every 10s poll to re-scan all unread rows). Cuts D1 rows-read per poll dramatically.
- **Cloudflare Best-Practice Alignment**: D1 indexes on all hot query paths (verified with `EXPLAIN QUERY PLAN`), N+1 loops converted to atomic `db.batch()` writes, `SELECT *` trimmed on hot paths, optimized D1 rate limiter cleanup, buffered fire-and-forget Axiom logging, **FTS5 full-text search** replacing the 7-column `%LIKE%` scan, R2 `Cache-Control: immutable` headers, centralized R2 URL config, and a `migrations/` workflow. See `STATUS.md` #29.
- **CSV Import Review & Select**: Two side-by-side import modes on `/import` — Quick Import (original blind upload) and **Review & Select**, which previews every line item with checkboxes, flags rows already in the queue, and imports only your selection as a single batch card. Original Wix order numbers preserved in `source_order_number` for future dedup.
- **Client-Side Telemetry**: Browser errors (dashboard polls, imports, note saves, search, uploads, label purchase) are buffered and streamed to Axiom via `/api/telemetry`, tagged with the user's email. Login logs now include source IP and user-agent.
- **Auto-Growing Order Form Textareas**: Size/Variant, Personalization, and Production Notes fields on the Edit and New Order pages wrap and auto-resize so long values are fully viewable without sideways scrolling.
- **P1 Security & Correctness Pass (Cloudflare-MCP audit)**: hardened the D1 rate limiter, chunked bulk/notification `IN()` queries under D1's bind-param cap, made System Clear an ordered FK-safe batch, added `getCurrentUser()` live-role revocation, added an atomic `shipment_locks` double-charge guard (migration `0003`), and made upload magic-byte validation fail-closed. See `STATUS.md` #33.
- **Zoomable Item Detail View**: a circular explode button on every queue card (all stages) opens a read-only detail modal — zoomable/pannable artwork with a 4-image thumbnail strip on the left, full order record (customer, product, size, quantity, personalization, notes, stage, date) on the right. Artwork handling is null-safe (D1 returns `null` for empty image columns), so items without images open a clean "No artwork attached" panel. See `STATUS.md` #34.
- **Priority Tagging (Item + Batch)**: mark a line item or an entire batch as priority. An amber flag badge marks it (hover shows who flagged it and when), priority batches float to the top of each stage while priority items rise within a batch/customer group, and each carries a dedicated priority note (never overwrites production notes). Toggled from the dashboard, the item detail modal, order details, and the edit/new order forms; every change is written to the audit log. Requires migration `0004_priority.sql`. See `STATUS.md` #35.
- **Accidental Delete Protection & Hardening**: Type-to-confirm whole-batch deletion (`ADMIN` only, showing cross-stage item counts and preserving paid `shipments`) separated cleanly from single-item removal (`ADMIN`/`MANAGER`), plus migration `0005` (`rate_limits` UUID PK, `shipment_locks` ownership tokens, and new hot-path indexes). See `STATUS.md` #36–37.
- **Garment Color Swatches & Phase 2 UX Polish**: High-visibility shirt color swatch badges parsed from variant strings across the queue, detail modal, order details, packing slips, and CSV import review; isolated auto-refresh countdown (`AutoRefreshControl`); mobile responsive sidebar drawer; keyboard search navigation; and inline USPS address correction/warning feedback. See `STATUS.md` #38.
- **Axiom Observability, Scalability & Cloudflare Workers Migration**: Edge-reliable `waitUntil`-backed Axiom logging (`log.batch()`, secret redaction, shared `sanitizeError()`, CSPRNG `PF-XXXX-XXXX` trace IDs, global client error boundary), right-sized thumbnails & batched shipping status lookup, and migration off `@cloudflare/next-on-pages` to `@opennextjs/cloudflare` Workers with patched `next@16.5.1` + `next-auth@5.0.0-beta.32` (emptying `.github/audit-allowlist.json`). See `STATUS.md` #39–41.
- **P0–P3 Production Hardening, Scaling, Scheduled Maintenance & Legacy Pages Retirement**: Migrations `0006` & `0007`, Smart Placement, `CF_VERSION_METADATA`, daily `0 4 * * *` UTC Cron maintenance (`custom-worker.mjs` + `src/utils/maintenance.ts`), `scope=active` + 25-batch dashboard pagination, cross-tab refresh coordination (`15s` minimum), Wix Sync `app_locks`, CSRF/CSP/`token_version` hardening, printing `decode()` + forced light print CSS, R2 orphan cleanup (`src/utils/r2Cleanup.ts`), fixed CI workflows, and retired legacy `printfrenzy.pages.dev` Pages project. See `STATUS.md` #42.
- **Standalone Shipping Tool Restored & Hardened (`/shipping`)**: Restored `/shipping` and its Sidebar link (`src/app/shipping/page.tsx`) with shipment history filtering, ad-hoc USPS label creation (`Auto-Gen Ref #`), stale-rate invalidation on field edits, 2-step purchase confirmation, UTC timestamps, dark mode, and middleware auth protection. See `STATUS.md` #43.

⏳ **In Progress / Next Phase**:
- **Automated Tracking Push**: Automatically update Wix order status and tracking numbers after label purchase.
- **Barcode Support**: Direct scanning of manifests to trigger movement through the production stages.
- **Email Notifications**: Extend the notification system to send email alerts for critical stage transitions.
- **Multi-Image Wix/CSV Import**: Add `image_url2-4` support to Wix sync and CSV import (currently only manual orders).
- **Webhook Retry Handling**: Add retry logic for failed webhook deliveries from Wix.
- **Scheduled Sync Fallback**: Add cron-based sync as backup if webhooks fail.
- **Cloudflare WAF / Workers `[[ratelimits]]`**: Optional dashboard WAF rules or Workers `[[ratelimits]]` binding to complement the D1 rate limiter.
- **Optional Custom Domain Cutover**: Production currently serves cleanly on `https://printfrenzy.curtislamasters.workers.dev`; adding a custom domain later requires moving DNS to Cloudflare or using Cloudflare for SaaS Custom Hostnames (external CNAMEs cannot target `*.workers.dev`).

---

### 🔑 Environment Variables & Secrets
Production runs on `https://printfrenzy.curtislamasters.workers.dev` (`workers_dev = true`, `preview_urls = false`) with Cloudflare Workers Paid plan and `r2.dev` storage URLs. Configure secrets via `wrangler secret put <NAME>` (or Cloudflare Dashboard → Workers → Settings → Variables and Secrets):
- `AUTH_SECRET`: Random 32-character string for JWT encryption.
- `AUTH_URL`: Optional base URL (`https://printfrenzy.curtislamasters.workers.dev/api/auth`); `trustHost: true` is enabled in `src/auth.ts`.
- `ENVIRONMENT`: Runtime environment name (e.g., `production`).
- `DB`: D1 Database Binding (configured in `wrangler.toml`).
- `BUCKET`: R2 Bucket Binding (configured in `wrangler.toml`).
- `CF_VERSION_METADATA`: Worker Version Metadata binding (`wrangler.toml`) for deployment commit tagging in Axiom.
- `SHIPPO_API_KEY`: API Key for USPS shipping label generation.
- `SHIPPO_SENDER_ADDRESS_JSON`: JSON string of the sender address (required on `/api/shipping/rates`; includes email & phone).
- `WIX_API_KEY`: Wix API Key (Direct API sync).
- `WIX_SITE_ID`: Wix Site ID (Direct API sync).
- `WIX_WEBHOOK_SECRET`: HMAC secret for Wix webhook signature verification (real-time order ingestion).
- `API_IMPORT_KEY`: Optional secret key (`x-api-key` header) restricted strictly to `POST /api/orders/import`.
- `R2_PUBLIC_URL` / `NEXT_PUBLIC_R2_PUBLIC_URL`: Public URL for R2 bucket (`https://pub-0a9a68a0e7bd45fd90bf38ff3ec0e00b.r2.dev`).
- `AXIOM_DATASET`: Axiom dataset name for high-signal logging.
- `AXIOM_TOKEN`: Axiom API token for event streaming.

---

### 🔒 Security & Dependency Posture
- Migrated from deprecated `@cloudflare/next-on-pages` (legacy Pages project retired and deleted) to `@opennextjs/cloudflare` Workers, upgrading `next` → `16.5.1` and `next-auth` → `5.0.0-beta.32` (`@auth/core@0.41.3+`).
- [`.github/audit-allowlist.json`](./.github/audit-allowlist.json) is empty (`allow: []`) and `npm audit --omit=dev --audit-level=critical --json | node .github/audit-gate.mjs` passes cleanly.
- Application-level defense-in-depth remains active: `getCurrentUser()` live role + `token_version` checks, same-origin CSRF validation, `Content-Security-Policy` headers, per-route authorization, sanitized 400/500 responses with CSPRNG trace IDs, and fail-closed rate limiting.

