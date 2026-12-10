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
- **Polling-Based**: Checks for new notifications every 10 seconds — no WebSocket infrastructure needed.
- **Click-to-Navigate**: Click any notification toast to jump directly to that order's new stage in the queue.

### 📋 Audit Log & Command Center
- **Just-In-Time Intelligence**: `/admin/audit` is now a Command Center with quick-action buttons to investigate deletions, label purchases, system clears, and priority changes.
- **Production Velocity**: Real-time monitoring of daily order volume for the last 7 days.
- **Complete History**: Every status change, order edit, note update, deletion, and system clear is logged with who did it, when, and what changed.
- **Filterable UI**: Filter by action type and by user.

### 🔐 Security & Management
Protecting the production data and team access:
- **Unified Security Standards**: PBKDF2 with 100k iterations synchronized across production and administrative scripts.
- **Live Access Revocation**: `getCurrentUser()` re-reads the role from D1 on every privileged request — deleted or demoted staff lose access immediately, not when their JWT expires.
- **Rate Limiting (fail-closed)**: login and label-purchase use a D1 limiter that blocks on error and can't be bypassed by concurrent same-second requests.
- **Double-Charge Protection**: shipping label purchases take an atomic `shipment_locks` claim so two simultaneous requests can't buy two USPS labels.
- **Upload Validation (fail-closed)**: 20MB cap, MIME whitelist, magic-byte signatures (incl. PDF, webp offset-8), unknown signed types rejected.
- **Password Management**: Self-service user resets and admin-initiated password resets for all staff.
- **Destructive Safety**: "Clear All Orders" requires an Admin password re-prompt; runs as one ordered D1 batch (child rows first, FK-safe).
- **Individual Cleanup**: Admins can delete specific orders or entire Wix groups directly from the queue.

### 🛠️ Tech Stack
- **Framework**: Next.js 16.2.6 (Turbopack enabled) — *pinned, see Known Constraints below*
- **Runtime**: Cloudflare Pages (Edge Runtime)
- **Database**: Cloudflare D1 (SQLite)
- **Storage**: Cloudflare R2 (S3-compatible)
- **Auth**: Auth.js v5 (`next-auth@5.0.0-beta.31`) — *pinned, see Known Constraints below*
- **UI**: React 19.2.3 + Tailwind CSS 4
- **Language**: TypeScript 5
- **Deploy**: Wrangler 4.x + `@cloudflare/next-on-pages` 1.13.16 (deprecated builder — migration to OpenNext/vinext is the tracked next step)

---

### 📅 Current Development Progress
✅ **Completed**:
- **Database Schema**: Unified tables for `users`, `orders`, `orders_fts` (FTS5 virtual table), `audit_logs`, `shipments`, `shipment_locks`, `batch_priorities`, `notification_subscriptions`, `notifications`, and `rate_limits`. Orders support up to 4 images (`image_url` through `image_url4`) plus per-item priority (`is_priority`, `priority_by`, `priority_at`, `priority_note`); batch-level priority lives in `batch_priorities` (keyed by `order_number`).
- **Auth Engine**: Switched to `next-auth` (Auth.js v5, `5.0.0-beta.31` / `@auth/core@0.41.2`) to support Next.js 16 on the Edge.
- **Production Queue**: Dashboard built with item grouping for multi-item Wix orders.
- **Command Center**: Audit log with intelligence filters and production velocity stats.
- **Production Print Manifest**: A dedicated sidebar tab for generating global, high-resolution print manifests for all orders in the "PRINTING" stage.
- **USPS Shipping**: Shipping label generation and tracking via Shippo API, embedded inline on the Order Details page. Ensures sender contact compliance and hides postage price on labels.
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
- **YAGNI Code Cleanup**: ~560 lines of dead/redundant code removed — unused backup utilities, dead reports page, overkill theme API route, duplicate shipping page, and legacy scripts. See [`CLEANUP.md`](./CLEANUP.md).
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

⏳ **In Progress / Next Phase**:
- **Migrate off `@cloudflare/next-on-pages`** to OpenNext / vinext on Workers — the current builder is deprecated, peer-caps Next at ≤15.5.2, and cannot build patched `next`/`@auth/core` (see Known Constraints). This is the prerequisite for clearing the allowlisted criticals.
- **Automated Tracking Push**: Automatically update Wix order status and tracking numbers after label purchase.
- **Barcode Support**: Direct scanning of manifests to trigger movement through the production stages.
- **Email Notifications**: Extend the notification system to send email alerts for critical stage transitions.
- **Multi-Image Wix/CSV Import**: Add `image_url2-4` support to Wix sync and CSV import (currently only manual orders).
- **Webhook Retry Handling**: Add retry logic for failed webhook deliveries from Wix.
- **Scheduled Sync Fallback**: Add cron-based sync as backup if webhooks fail.
- **Cloudflare WAF Rate-Limiting Rules**: Dashboard-level WAF rules complementing the D1 rate limiter (Workers `[[ratelimits]]` binding is unsupported on Pages).

---

### 🔑 Environment Variables
Add these to your Cloudflare Pages Dashboard:
- `AUTH_SECRET`: Random 32-character string for JWT encryption.
- `AUTH_URL`: Optional fallback base URL (`https://printfrenzy.pages.dev/api/auth`); `trustHost: true` is enabled in `src/auth.ts`.
- `DB`: D1 Database Binding.
- `BUCKET`: R2 Bucket Binding.
- `NPM_CONFIG_LEGACY_PEER_DEPS`: `true` (required — `@cloudflare/next-on-pages` peer-caps Next at ≤15.5.2 while the app runs Next 16.x)
- `SHIPPO_API_KEY`: API Key for USPS shipping label generation.
- `SHIPPO_SENDER_ADDRESS_JSON`: JSON string of the default sender address (requires email & phone).
- `WIX_API_KEY`: Wix API Key (Direct API sync).
- `WIX_SITE_ID`: Wix Site ID (Direct API sync).
- `WIX_WEBHOOK_SECRET`: HMAC secret for Wix webhook signature verification (real-time order ingestion).
- `API_IMPORT_KEY`: Optional secret key (`x-api-key` header) for sessionless automated CSV imports to `/api/orders/import`.
- `R2_PUBLIC_URL`: Public URL for R2 bucket (e.g., `https://pub-xxxx.r2.dev`).
- `AXIOM_DATASET`: Axiom dataset name for high-signal logging.
- `AXIOM_TOKEN`: Axiom API token for event streaming.

---

### ⚠️ Known Constraints (Security Posture)
- The app is deployed on Cloudflare **Pages** via `@cloudflare/next-on-pages`, which is **deprecated** and pins `next` to ≤15.5.2 (peer) / `@vercel/next@4.12.4`. As a result we are **pinned to `next@16.2.6` and `next-auth@5.0.0-beta.31`** — bumping either to a security-patched version **fails the Pages build** (verified).
- **21 framework/Auth.js advisories (17 Next + 4 Auth.js)** are currently documented and allowlisted in [`.github/audit-allowlist.json`](./.github/audit-allowlist.json), where `next/og` (`GHSA-vcvr-r3jv-pc5j`), Image-Optimization SSRF/AVIF (`unoptimized` on all `<Image>` components), metadata-image, and SSG/ISR cache-poisoning advisories are unreachable by construction.
- **CI Gate Currently Failing (8 New Advisories)**: 8 additional `next@16.2.6` advisories have since been published (**29 total** across `next` [25] + `next-auth` [4]; patched floor is now **`next >=16.4.5`**), causing `npm audit --omit=dev --json | node .github/audit-gate.mjs` to currently fail until resolved by migrating off `@cloudflare/next-on-pages` or explicitly triaging the allowlist. Notably, **`GHSA-f3mh-rxg3-f5g2`** (HttpOnly cookie exposure through an internal response header on Next.js Edge runtime routes) is directly relevant because the app uses the Edge runtime.
- Application-level controls partially offset the auth advisories: `getCurrentUser()` live-role checks (revocation), per-route authorization rather than middleware-only, and fail-closed rate limiting.
- **The fix** is migrating the deploy target off next-on-pages to **OpenNext or vinext on Workers**, then bumping to patched `next >=16.4.5` + `@auth/core >=0.41.3` and emptying the allowlist. Until then, treat the Next/Auth.js advisories as tracked risk.

