# Project Status - PrintFrenzy

### 43. 📦 Standalone Shipping Tool Restored & Hardened (`/shipping`) (Live on Workers)
- Restored `/shipping` (`src/app/shipping/page.tsx`) and the **Shipping Tool** link in `src/components/Sidebar.tsx`, protected via `/shipping` in `src/middleware.ts`.
- Upgraded the standalone Shipping Tool with full Light & Dark mode styling, client-side shipment filtering, UTC timestamp formatting (`formatLocalDateTime`), stale-rate invalidation on field edits, explicit order/reference validation + one-click `MANUAL-YYYYMMDD-XXXX` generator, USPS validation warnings & standardized address display, 2-step purchase confirmation, and unmount-safe clipboard timers.
- **Verification**: `npx tsc --noEmit`, `npm run lint`, `npm run build:worker`, `audit-gate`, live Worker deploy, `GET /shipping` (`307` → `/login`), and GitHub Actions (`Cloudflare Workers CI` & `Security Scan`) all passed cleanly.

---

### 42. 🛡️ P0–P3 Production Hardening, Scaling, Scheduled Maintenance & Legacy Pages Retirement (Live on Workers)
- **Cloudflare Workers Config & Scheduled Maintenance (`wrangler.toml`, `custom-worker.mjs`, `src/utils/maintenance.ts`)**: Running on Cloudflare Workers Paid plan (`https://printfrenzy.curtislamasters.workers.dev`, `workers_dev = true`, `preview_urls = false`) with `r2.dev` storage, Smart Placement (`[placement] mode = "smart"`), `[version_metadata]` (`CF_VERSION_METADATA`) for deployment commit tagging in Axiom, `head_sampling_rate = 0.1` for Workers Logs, and a daily `0 4 * * *` UTC Cron trigger that prunes expired D1 transient tables (`rate_limits`, `shipment_locks`, `app_locks`, `webhook_events`, old `notifications`) and sweeps >48h unreferenced R2 `uploads/` orphans fail-safely. `src/middleware.ts` is intentionally kept (OpenNext marks Node.js `proxy.ts` experimental).
- **Schema Migrations `0006` & `0007` (`migrations/0006_hardening_and_indexes.sql`, `migrations/0007_maintenance_and_sync_lock.sql`)**: Added `users.token_version`, `UNIQUE` `idx_users_email_lower`, `webhook_events`, `app_locks`, and 8 new query indexes (including composite `idx_orders_status_order_number` for active-queue loading).
- **Security & Auth Hardening**: Enforced same-origin CSRF checks (`src/utils/csrf.ts`), immediate session revocation via `token_version` + 7-day JWT lifetime, constant-work unknown-user login check + IP (`/64`) and per-email login throttling, fail-closed `admin_clear` throttling + Shippo sender address enforcement, pre-DB Wix webhook HMAC + 1MB streaming cap + replay dedup, hardened SVG sanitization + attachment PDFs + ISOBMFF validation, strict `API_IMPORT_KEY` scoping (`POST /api/orders/import`), and `Content-Security-Policy` headers.
- **Reliability, Printing & Scaling**: Fixed Shippo double-charge / stale-rate races + `AbortSignal.timeout`, added `app_locks` concurrency guard on Wix Sync, switched `/dashboard` initial/active-stage loading to `GET /api/orders?scope=active` + 25-batch pagination + cross-tab `AutoRefreshControl` coordination (`15s` minimum), switched toast notifications to `after_id` / `30s`, added R2 orphan cleanup (`src/utils/r2Cleanup.ts`), fixed Order Sheet printing (`decode()`, forced light print CSS), added `global-error.tsx` + `pagehide` telemetry flush, normalized UTC dates (`src/utils/dateUtils.ts`), and fixed CI workflow actions (`Semgrep`, `checkout@v7`, `setup-node@v7`, `upload-sarif@v4`).
- **Post-Cutover Cleanup & Verification**: Deleted the merged `feat/workers-migration` branch (local + remote), pruned 75 legacy Pages deployments and permanently deleted the `printfrenzy` Cloudflare Pages project, removed the stale branch trigger from `.github/workflows/worker-ci.yml`, and verified `npx tsc --noEmit`, `npm run lint`, `npm run build:worker`, `audit-gate`, remote D1 migrations `0006`–`0007`, and live Worker deploy + GitHub Actions (`Cloudflare Workers CI` & `Security Scan`) all pass cleanly.

---

### 41. 🚀 Phase 3 — Cloudflare Workers Migration (`@opennextjs/cloudflare`) & Zero-Allowlist Security Audit (Live on Workers)
- **Cloudflare Workers Runtime (`@opennextjs/cloudflare@1.20.20`)**: Removed deprecated `@cloudflare/next-on-pages`, created `open-next.config.ts` and `src/utils/cloudflare.ts` (`getCloudflareEnv()`, `getDB()`, `getBucket()` via `getCloudflareContext({ async: true })`), updated `wrangler.toml` (`main = ".open-next/worker.js"`, `[assets]`, `nodejs_compat`, `global_fetch_strictly_public`, `[observability]`, D1 + R2 bindings), wired `initOpenNextCloudflareForDev()` for dev in `next.config.ts`, updated `package.json` scripts (`build:worker`, `preview`, `deploy`), and removed `runtime = 'edge'` across API routes / pages.
- **Patched Framework & Auth Upgrades**: Upgraded `next` `16.2.6 → 16.5.1`, `eslint-config-next` `16.1.7 → 16.5.1`, and `next-auth` `5.0.0-beta.31 → 5.0.0-beta.32` (fixing the 6 newly surfaced React 19 `set-state-in-effect` lint checks cleanly).
- **Security Audit Gate Clean**: Emptied `.github/audit-allowlist.json` (`allow: []`) — `npm audit --omit=dev --json | node .github/audit-gate.mjs` now passes with **0 allowlisted or open critical advisories**.
- **Cutover & CI/Config Hardening**: Merged to `master` with all 11 Worker secrets configured, remote D1 migration `0005` applied, `.github/workflows/worker-ci.yml` and `.github/workflows/deploy-worker.yml` added, `security-scan.yml` updated (`aquasecurity/trivy-action@0.35.0`, Node 22, `--audit-level=critical`), and `NEXT_PUBLIC_R2_PUBLIC_URL` fallback added in `src/utils/config.ts`.
- **Verification**: `npx tsc --noEmit`, `npm run lint` (0 errors / 0 warnings), `npm run build:worker` (`opennextjs-cloudflare build`), and `npm audit --omit=dev --json | node .github/audit-gate.mjs` all exited `0`.

---

### 40. ⚡ Scalability, Right-Sized Thumbnails, Touch Polish & CI Pinning (Live Locally)
- **Thumbnail Bandwidth & Lazy Print Mount**: Lowered default `getPrinterQualityImage(..., false)` grid size in `src/utils/wixUtils.ts` from `1000×1000 q_95` to `450×450 q_85` (keeping `1500×1500 q_100` for high-res modal/lightbox/details/print), and lazy-mounted `.print-only` slip artwork in `src/app/orders/print/page.tsx` only during print (`beforeprint`/`afterprint`).
- **API & UI Scaling**: Trimmed default `GET /api/orders` to explicit columns with a `2000`-row ceiling, batched per-order `/api/shipping/status` queries (`shipmentsByCustomer`) so `orders/details` fetches once per batch instead of once per customer, and paginated `/import` preview cards (`48` per page + Show More / Show All).
- **Touch & Mobile Usability**: Added `touch-none` single-finger pan + two-finger pinch-to-zoom in `src/components/ItemDetailModal.tsx`, and tap-to-toggle metadata popover on `src/components/PriorityBadge.tsx`.
- **CI Security Workflow**: Pinned `aquasecurity/trivy-action@0.30.0` in `.github/workflows/security-scan.yml` instead of `@master`.
- **Verification**: `npx tsc --noEmit`, `npm run lint` (0 errors / 0 warnings), and `npm run build` all pass cleanly.

---

### 39. 📡 Axiom Observability & Global Client Error Boundary (Live Locally)
- **Edge-Reliable Delivery (`src/utils/logger.ts`)**: Replaced the `setTimeout`-based buffer (which dropped `info` logs when Cloudflare Edge isolates froze after responses returned) with immediate dispatch wrapped in Cloudflare's `ctx.waitUntil()` when available (zero added response latency, falls back to awaited `fetch`). Added `AbortSignal.timeout(2500)`, explicit `!res.ok` error surfacing, URL-encoded dataset path, and `log.batch()` so `/api/telemetry` sends up to 50 client events in **1 HTTP call** instead of sequential awaits.
- **Unified Schema, Redaction & Field-Cap Guard (`src/utils/logger.ts`)**: Standardized `user` → `userEmail` across all log callers, added `env` (`production`/`CF_PAGES_BRANCH`) and 7-char `commit` (`CF_PAGES_COMMIT_SHA`) tags, moved protected fields (`_time`, `level`, `message`, `project`, `runtime`, `env`, `commit`) last so caller payloads cannot overwrite them, added recursive redaction for secret/password/token/auth/cookie keys, and packed dynamic extra keys into a bounded JSON `meta` field to prevent Axiom dataset column explosion.
- **Shared `sanitizeError()` (`src/utils/sanitizeError.ts`)**: Deduplicated the 6 per-route `sanitizeError()` helpers (`orders`, `admin`, `shipping`, `notifications`, `upload`, `webhooks/wix`) into one shared utility that logs stack snippets + route metadata + CSPRNG trace IDs.
- **Stronger Trace IDs (`src/utils/trace.ts`)**: Switched from 4-char `Math.random()` (`PF-XXXX`) to CSPRNG `crypto.getRandomValues` (`PF-XXXX-XXXX`).
- **Global Client Error Capture (`src/utils/clientLogger.ts`, `src/components/Providers.tsx`, `src/app/error.tsx`)**: Automatically attaches `pathname`, registers rate-capped `window.error` and `window.unhandledrejection` listeners via `initClientTelemetry()`, and adds a light/dark React error boundary (`src/app/error.tsx`) that reports crashes (`error.digest` + truncated stack) to Axiom.
- **Verification**: `npx tsc --noEmit`, `npm run lint` (0 errors / 0 warnings), and `npm run build` all pass cleanly.

---

### 38. 🎨 Phase 2 — Frontend Performance, Shirt Color Swatches, Dark Mode, Responsive Nav & UX Hardening (Live Locally)
- **Performance & Rendering**: Extracted `src/components/AutoRefreshControl.tsx` so its 1-second countdown tick no longer re-renders the entire `/dashboard` grid, paused refresh/notification polling when `document.visibilityState === 'hidden'`, memoized `filteredItems` and `orderedGroups` with `useMemo` on `/dashboard`, and added an `AbortController` to debounced search in `Sidebar`.
- **Prominent Shirt Color Parsing & Swatch Badge**: Created `src/utils/variantUtils.ts` (`parseVariantMeta`, `resolveColorSwatches`, `isPdfUrl`) and `src/components/ColorVariantBadge.tsx` — parses shirt color and size from Wix/CSV/manual `variant` strings into high-visibility color swatches across `/dashboard` queue cards, `ItemDetailModal`, `/orders/details`, `/orders/print`, and `/import` (Review & Select preview), surfacing unmapped color warnings where relevant.
- **Working Light/Dark Theme (Polarized Simplified Out)**: Added Tailwind v4 `@custom-variant dark (&:where(.dark, .dark *));` in `src/app/globals.css`, dropped the unfinished Polarized theme variants, refactored `src/context/ThemeContext.tsx` to `useSyncExternalStore` (`light` | `dark`, eliminating SSR `setState`-in-effect lint errors), and wired full `dark:` styling across layout, sidebar, modals, and every application page.
- **Responsive Mobile Navigation & Search Keyboard Nav**: Added `print:hidden`, mobile header + slide-over navigation drawer, fixed empty-quote search escaping, and `ArrowUp`/`ArrowDown`/`Enter`/scoped-`Escape` keyboard navigation in `src/components/Sidebar.tsx`.
- **Dashboard, Lightbox, Modals, Order Details, Print & Calculator Upgrades**:
  - `src/app/dashboard/page.tsx`: Added `ARCHIVED` tab, inline `actionError` banner, optimistic `priority_by`/`priority_at` updates, `isPdfUrl` fallback tiles, `<Link>` navigation, and clears `selectedIds` on stage filter switch.
  - `src/components/ImageLightbox.tsx` & `src/components/ItemDetailModal.tsx`: Fixed bounds clamping, drag pan `offsetRef` drift, modal `role="dialog"`, arrow-key input guards, `R2_PUBLIC_URL` import, and `isPdfUrl` fallback.
  - `src/app/orders/details/page.tsx`: Displays Shippo USPS `validation_warnings` and applies `corrected_address` inline, scopes rate radios per customer (`order-rate-${customerName}`), adds multi-image thumbnails + PDF fallback + loading/not-found states, replaces accidental Global Note `onBlur` overwrite with an explicit confirm button, and adds per-item saved/error status.
  - `src/app/orders/print/page.tsx`, `src/app/vinyl-calculator/page.tsx`, `src/app/login/page.tsx`, `src/app/settings/page.tsx`, `src/app/admin/audit/page.tsx`, `src/app/admin/users/page.tsx`, `src/app/import/page.tsx`, `src/app/orders/new/page.tsx`, `src/app/orders/[id]/edit/page.tsx`: Removed unused state, fixed timezone/slice issues in Velocity stats (`T12:00:00`, all 7 days), added `USER_CREATE`/`USER_UPDATE`/`USER_DELETE` audit configs, replaced `prompt`/`confirm`/`alert` with inline controls and error banners, kept `/import` preview visible on error, and replaced hardcoded R2 URLs with `R2_PUBLIC_URL`.
- **Verification**: `npx tsc --noEmit`, `npm run lint` (repo-wide, 0 errors / 0 warnings), and `npm run build` all pass cleanly.

---

### 37. 🛡️ Batch 2 — Security Hardening, Backend Correctness & Migration `0005` (Live Locally)
- **Migration `0005_security_and_indexes.sql`** (also folded into `schema.sql`): Recreated `rate_limits` with a UUID primary key (`id TEXT PRIMARY KEY` + `idx_rate_limits_lookup`) to fix concurrent same-second burst bypasses, added `lock_token` ownership to `shipment_locks`, and added missing indexes (`idx_orders_source_order_number`, `idx_shipments_order_customer_created`, `idx_users_email_lower`). **Must be applied to remote D1 (`wrangler d1 migrations apply printfrenzy_db --remote`) before production deploy.**
- **Auth, Crypto & Rate Limiter**: Constant-time PBKDF2 byte comparison + strict hex/iteration validation in `src/utils/hashUtils.ts`; removed password `.trim()` mismatch and prioritized `cf-connecting-ip` in `src/auth.ts`; added `/vinyl-calculator` to `src/middleware.ts` matcher; updated `getCurrentUser()` (`src/utils/session.ts`) to `LOWER(email) = LOWER(?)` and switched all remaining API routes (`orders` GET, `shipping` GET, `search`, `upload`, `notifications`, `telemetry`, `user`) to `getCurrentUser()`; immediate Axiom flush on `error`/`warn` in `src/utils/logger.ts`; fixed `wix:image://` `parts[3]` parser and centralized `R2_PUBLIC_URL` in `src/utils/wixUtils.ts`.
- **Upload, User, Telemetry, Search, Notifications & Webhook Hardening**: Derived R2 extensions strictly from server-side `MIME_TO_EXT`, added ISOBMFF `ftyp` checks (HEIC/HEIF/AVIF), `<svg` check + SVG script/handler sanitization + `contentDisposition: 'attachment'` on SVG uploads; validated/rate-limited `POST /api/user/password`; stopped `/api/telemetry` key spoofing and added rate limiting; capped FTS5 tokens/length in `/api/search`; normalized ISO `since` timestamps in `/api/notifications/poll` (fixes UTC `' '` vs `'T'` same-day notification blackout) and fixed empty-array `ids` marking all read; hardened `/api/webhooks/wix` (IP, rate limit, 1MB cap, customer name fallback, batch dedup).
- **Admin, Orders & Shipping Correctness**: Reordered `/api/admin/audit/users` above `/api/admin/audit` (was unreachable), clamped `audit` `limit` (1–500), normalized user emails lowercase + duplicate checks, added `USER_CREATE`/`USER_UPDATE`/`USER_DELETE` audit logging + self/last-admin delete guards, cleared `batch_priorities`/`shipment_locks`/`notifications` in `admin/clear`; replaced `constantTimeCompare` in `orders` with SHA-256 digest compare, stripped UTF-8 BOM in `parseCSV`, unified Quick Import with `extractRow()` + chunked `db.batch()`, fixed N+1 queries in Wix Sync and `UNDEFINED UNDEFINED` names, validated all 4 image URLs and preserved `priority_by`/`priority_at` on edit; added UUID `lock_token` ownership and 4-field USPS correction checks in `shipping`.
- **Headers, CI Gate & Safe Dependency Updates**: Added HTTP security headers in `next.config.ts`, made `.github/audit-gate.mjs` fail-closed on invalid audit JSON, added `set -o pipefail` to `.github/workflows/security-scan.yml`, exact-pinned `next@16.2.6` and `next-auth@5.0.0-beta.31` in `package.json`, and updated `postcss@8.5.34`, `tailwindcss@4.3.5`, `@tailwindcss/postcss@4.3.5`, and `wrangler@4.172.1`.

---

### 36. 🔎 Top-Down Review & Batch 1 Fixes — Accidental Deletes & Repo Hygiene (Live Locally)
- **Accidental Delete Trap Fixed (UI + API)**:
  - `src/app/dashboard/page.tsx`: Computed true per-batch totals and stage breakdowns across **all** stages (`batchStatsByOrderNum`), removed `rows: items` variable shadowing, now displays `#X Shown · Y Total` when filtered, made per-item `Remove Item` always visible (touch-safe, `ADMIN`/`MANAGER`), restricted `Delete Batch (total)` to **`ADMIN` only**, and added `encodeURIComponent()` on batch/item URLs while pruning `selectedIds` on delete.
  - `src/components/DeleteConfirmModal.tsx`: Replaced native `confirm()`/`alert()` on `/dashboard` and `/orders/details` with an accessible modal — single-item modal displays product/customer/variant/qty/stage and confirms other batch items stay untouched; whole-batch modal displays total item count across all stages, stage breakdown badges, notes that paid Shippo records are preserved, and requires typing the exact batch name to enable deletion.
  - `src/app/api/orders/[[...slug]]/route.ts` (`DELETE /api/orders/delete`): Single `getCurrentUser()` D1 check (`401`/`403`), enforces `ADMIN` only for whole-batch deletes, rejects missing or dual `id`+`order_number` params (`400`), returns `404` on non-existent targets, blocks batch delete (`409`) when an active `shipment_locks` claim exists, preserves paid `shipments` records, removes `PRAGMA foreign_keys = OFF/ON`, nulls `audit_logs.order_id` inside `db.batch()` (preserving history), cleans up `notifications` and orphaned `batch_priorities`, and inserts structured `ORDER_DELETE` audit rows using D1-verified `user.email` (rendered clearly in `/admin/audit`).
  - Also removed the duplicate `useNotifications()` mount in `dashboard/page.tsx` and the double initial `fetchLogs()` call in `admin/audit/page.tsx`.
- **Repo Hygiene Cleanup**: Removed tracked `admin_creds.txt`, `user_list.txt`, `build_error.txt`, `build_output.log`, `build_result.txt`, `vinyl_calc.jpeg`, and 5 unused `public/*.svg` boilerplate assets; updated `.gitignore` and `eslint.config.mjs` (`.vercel/**`, `.wrangler/**`).
- **Remaining Open Work (Tracked for Subsequent Batches)**:
  - Blocking CI audit gate currently fails on **8 newly-published `next@16.2.6` advisories** (29 total across `next` + `next-auth`; patched in `next >=16.4.5`), notably `GHSA-f3mh-rxg3-f5g2` (HttpOnly cookie exposure on Edge runtime routes), pending Workers migration off `@cloudflare/next-on-pages`.
  - Batch 2+ items (security hardening, safe dependency updates, notifications UTC timestamp fix, CSV shirt-color swatch/badge, Dark/Light theme fix, mobile nav, performance & remaining ESLint cleanup).

---

### 35. 🚩 Priority Tagging — Item & Batch (Live)
- **Two Independent Scopes**: A PRIORITY flag can be set on a single line item (new `orders` columns `is_priority`, `priority_by`, `priority_at`, `priority_note`) or on an entire batch / `order_number` (new `batch_priorities` table) — so "whole batch is priority" is decoupled from item flags and each carries one canonical who/why. A batch counts as priority if its batch flag is set OR any of its items is priority. Any authenticated user may flag priority (live-account checked via `getCurrentUser()`).
- **Visual Marker + Hover + Click-to-Note**: An amber flag badge (`src/components/PriorityBadge.tsx`) marks priority items and batches. Hovering shows who marked it and when (plus the note); clicking opens the note area — for an item, the `ItemDetailModal`; for a batch, the `/orders/details` batch note.
- **Queue Ordering**: Priority batches float to the top of each stage and priority items float to the top within a batch / customer group (stable sort, `created_at` preserved for ties). Dashboard `orderedGroups` + details-page customer groups.
- **Dedicated Priority Note**: Never clobbers production notes. Editable in `ItemDetailModal`, `/orders/details` (per-item + batch), `/orders/[id]/edit`, and `/orders/new` via the reusable `src/components/PriorityControl.tsx`; dashboard cards get per-item toggles and the batch header gets a batch toggle.
- **API & Data**: New `POST /api/orders/priority` (`scope: 'item' | 'batch'`; note preserved when omitted; sets `priority_by`/`priority_at` on set, nulls them on clear). `GET /api/orders` and `GET /api/orders/details` LEFT JOIN `batch_priorities` to return `batch_is_priority*`. `manual` + `update` accept `is_priority`/`priority_note`. Whole-batch delete purges the `batch_priorities` row (single-item delete does not). Writes `PRIORITY_CHANGE` to `audit_logs` (new amber badge + "Priority Changes" quick filter on `/admin/audit`).
- **Migration**: `0004_priority.sql` (adds the four `orders` columns, creates `batch_priorities`, indexes `orders.is_priority`); also folded into canonical `schema.sql`. FTS unaffected. Applied to remote D1 and verified (`EXPLAIN QUERY PLAN` uses `idx_orders_created_at` + the `batch_priorities` PK for the LEFT JOIN).
- **CI allowlist expansion (same batch)**: the pre-push audit gate began failing on 5 newly-published Next advisories (all patched only in `next >=16.3.8`) that ride the critical `next` package. Added to `.github/audit-allowlist.json` with per-advisory reachability mitigations — allowlist now **21 (17 Next + 4 Auth.js)**. App stays pinned to `next@16.2.6` on next-on-pages (no dependency/build change); the gate passes. Startup production is unaffected.
- Verified: `tsc --noEmit` clean, no new ESLint errors, `npm audit --omit=dev --json | node .github/audit-gate.mjs` passes.

---

### 34. 🔍 Zoomable Item Detail View (Live)
- **Explode Button on Every Queue Card**: A circular magnifier FAB in the lower-right of each item's artwork (all stages, always visible for touch/tablet) opens a read-only "exploded" detail modal for that single item.
- **Left Pane — Zoomable Artwork**: Scroll-wheel zoom (100–500%), double-click toggle, drag-to-pan when zoomed, +/−/Reset controls with live zoom %, and a thumbnail strip for all 4 images with arrow-key navigation (Escape/backdrop closes).
- **Right Pane — Full Order Record**: Customer, Product, Size/Variant, Quantity, Personalization, Production Notes, Stage (color badge), and Date Added — nothing editable.
- **Live & Self-Healing**: The modal reads the item from polling state by id, so stage changes appear live; it remounts per item (resets zoom) and auto-closes if the item is deleted elsewhere. `src/components/ItemDetailModal.tsx`, zero API/schema changes (`/api/orders` already returns every field).
- **Null-Artwork Crash Fixed**: D1 `SELECT *` returns `null` (not `undefined`) for empty `image_url`/`image_url2-4` columns, and a loose `img !== undefined` guard let `null` through — calling `.includes` on it threw a client-side TypeError that crashed the route to its error boundary on open. Now filters with `typeof img === 'string' && length > 0`; artwork-less items open to a clean "No artwork attached" panel. (Deploy `0f48a33d`.)
- **New pinned-Next critical allowlisted**: the pre-push CI gate surfaced **GHSA-vcvr-r3jv-pc5j** (`next/og` `ImageResponse` RCE), published against the pinned `next@16.2.6` (range runs through 16.3.5, so no unpatched drop-in exists while next-on-pages pins the build). The app **never imports `next/og`/`ImageResponse` and has no `opengraph-image`/`twitter-image` routes** (verified by grep), so the vulnerable code path is unreachable; added to `.github/audit-allowlist.json` (now **16** entries: 12 Next + 4 Auth.js) with a re-check note should dynamic OG ever be added. Removal condition unchanged: migrate off next-on-pages.

---

### 33. 🔒 P1 Security & Correctness Pass (Cloudflare-MCP audit) (Live)
Audited against current Cloudflare Workers/D1/Pages best practices (via the Cloudflare MCP) and fixed the P1 findings. All runtime-agnostic (Pages/next-on-pages unaffected).
- **Rate limiter hardened (C1)**: `INSERT OR IGNORE` (kills the concurrent same-second PK-collision that aborted the batch and let the limiter fail open), plus a `failClosed` option now used for `login` and `purchase_label` so a D1 error blocks rather than admits brute force.
- **Bulk + notification reads no longer break at ~100 ids (H2/M11)**: `bulk-status` and `notifications/read` now dedupe + chunk their `IN(...)` under D1's ~100 bind-param cap.
- **System Clear fixed (H4)**: D1 enforces foreign keys by default and `PRAGMA foreign_keys` is a no-op inside a batch, so the old `DELETE FROM orders` hit `FOREIGN KEY constraint failed`. Now one ordered `db.batch` nulls `audit_logs.order_id` first (history preserved via the audit LEFT JOIN) then clears shipments+orders atomically.
- **Instant auth revocation (H5)**: new `src/utils/session.ts` `getCurrentUser()` re-reads the live `role` from D1 on every authed request; swapped into admin GET/POST/DELETE, orders POST/DELETE, and the real-money label purchase — deleted/demoted users lose access immediately instead of at JWT expiry.
- **Double-charge guard (H3)**: new `shipment_locks` table (migration `0003`) makes label purchase atomic — the INSERT is the claim, Shippo is called only if the claim wins, released in `finally`, stale claims reclaimed after 90s.
- **Upload validation fail-closed (M2)**: added the `%PDF` magic signature, fixed webp to match `"WEBP"` at offset 8 (was checking offset 0 so any RIFF/WAV passed), and unknown signed-whitelist types are now rejected instead of accepted.
- **Dependency upgrade — blocked by the Pages builder**: both security bumps **break the Cloudflare Pages build** and had to be reverted. next→16.3.5 and next-auth→beta.32/`@auth/core`→0.41.3 each fail the deprecated `@cloudflare/next-on-pages@1.13.16` bundler (peer `next: ">=14.3.0 && <=15.5.2"`; bundled `@vercel/next@4.12.4` rejects Next 16.3 output; `@auth/core` 0.41.3 fails the edge bundle). Confirmed by controlled Pages builds: `next`→16.3.5 (8f049372/00afe73c ❌), `@auth/core`→0.41.3 on next 16.2.6 (preview 7f7aab57 ❌), vs code + pinned deps (a627f348 ✅ — my code alone builds green). **The app stays pinned at `next@16.2.6` + `next-auth@5.0.0-beta.31`.** (Also fixed the stale `--minify` flag in `pages:build`; note Pages ignores `wrangler.toml` and uses the project's stored build command + compatibility_date, which remains 2024-11-18.)
- **Deploy script fixed**: `pages:build` had a stale `--minify` flag (never valid for next-on-pages 1.13.16 — minification is on by default) that broke the build; removed.
- **CI security gate fixed & made real**: the workflow previously died at the SARIF-upload steps (missing `semgrep.sarif`) *before* reaching the npm audit; those uploads now skip-if-absent and the scanners are non-blocking. The blocking check is `npm audit --omit=dev --json | node .github/audit-gate.mjs`, failing on any production CRITICAL not in `.github/audit-allowlist.json`. The 15 pinned advisories (11 `next@16.2.6` + 4 `@auth/core@0.41.2`/`next-auth@beta.31`) are allowlisted in `.github/audit-allowlist.json` with an explicit removal condition (migrate off next-on-pages). A full-tree audit stays non-blocking/informational.
- Verified: `tsc --noEmit` clean, ESLint unchanged (0 new errors), `next build` green, `0003` applied to remote D1 with the claim query confirmed index-served.
- **Deferred (the real fix)**: clearing the 15 allowlisted criticals (11 Next framework — incl. *middleware/proxy bypass* + *unbounded Edge Server-Action payload* — and 4 Auth.js, incl. the *existence-check fail-open*) requires migrating off the deprecated `@cloudflare/next-on-pages` to **OpenNext or vinext on Workers**, then bumping to patched Next ≥16.3.3 + `@auth/core` ≥0.41.3. `middleware`→`proxy` and Edge-runtime deprecation warnings are accepted (edge is required for Pages). The next-on-pages Vercel build step can't run on native Windows (`spawn bash ENOENT`) — it builds only in Cloudflare Pages CI (Linux).

---

### 32. 🧱 Auto-Growing Order Form Textareas (Live)
- **Size/Variant Wraps & Grows**: The single-line Size/Variant input on `/orders/[id]/edit` and `/orders/new` is now a wrapping, auto-resizing textarea via the new reusable `src/components/AutoGrowTextarea.tsx`. Long values (e.g. jersey `NAME ON BACK::` / `NUMBER::` options) wrap and the box height grows to fit all text — no sideways scrolling.
- **Consistent Treatment**: Personalization / Prints Name and Production Notes on both pages now use the same auto-grow component (they were fixed-height textareas that scrolled vertically).

---

### 31. 📡 Client-Side Telemetry & Login Source Data (Live)
- **Client Errors → Axiom**: New `src/utils/clientLogger.ts` buffers client-side events (fire-and-forget, `keepalive`) and POSTs them to a new session-protected `POST /api/telemetry` route, which forwards them through the existing Axiom logger tagged with the user's email. All browser `console.error` calls across pages/components now route through it, so silent UI failures (dashboard polls, imports, note saves, search, uploads, label purchase) are debuggable after the fact.
- **Login IP / User-Agent**: `auth.ts` now captures `x-forwarded-for`/`cf-connecting-ip` + `user-agent` on login success, wrong-password, and user-not-found events for security analysis.

---

### 30. 🧮 CSV Import Review & Select (Live)
- **D1 Bound-Parameter Fix**: The dedup lookup (`loadExistingKeys`) chunks at 40 order numbers per query because D1 caps prepared statements at 100 bound parameters (each order number binds twice — `order_number` OR `source_order_number`). The initial build generated a 140-param query for a 70-order export, which D1 rejected with `too many SQL variables`, surfacing as a 500 on `/api/orders/import/preview`.
- **Side-by-Side Modes**: The `/import` page now offers **Quick Import** (the original blind upload — unchanged) and **Review & Select** (preview every line item, tick what to import, skip what's already in the queue).
- **Preview & Duplicate Flagging**: `POST /api/orders/import/preview` parses the CSV, normalizes each row, and flags rows already in the queue via an exact line-item key (order number + customer + product + variant + quantity, case-insensitive). Duplicate cards render disabled with an "Already in Queue" badge.
- **One Submission = One Order**: `POST /api/orders/import/select` inserts only the checked line items as a single batch — the batch name becomes the display name (`order_number`) in the queue; if empty, an `IMPORT-<timestamp>` name is auto-generated. Server-side re-dedup skips anything that now matches (also prevents duplicate rows within one file). Inserts are chunked 100/batch to stay within D1 limits.
- **Wix Order Number Preserved**: The original Wix order number is stored in the new `source_order_number` column so future exports of the same orders are still flagged as already imported after the batch name replaces `order_number`. Requires migration `0002_orders_source_order_number.sql`.
- **No-Image Rows Importable**: Rows with a missing/invalid image URL (e.g. literal `Unknown`) now import with a `null` `image_url` instead of being silently skipped.

---

### 29. ⚡ Cloudflare Best-Practice Alignment (Live)
D1, R2, Edge, and search brought in line with Cloudflare best practices:
- **D1 Indexes**: Added indexes on the hot query paths — `orders(status)`, `orders(order_number)`, `orders(created_at DESC)`, `audit_logs(action_type/user_email/timestamp DESC/order_id)`, `shipments(order_number)`, `rate_limits(timestamp)`. Verified via `EXPLAIN QUERY PLAN` (full table `SCAN orders` → `SEARCH ... USING INDEX`).
- **N+1 → Batch Writes**: Converted per-row `.run()` loops in bulk-status, status, Wix sync, CSV import, and Wix webhook to single atomic `db.batch([...])` calls (audit + notification + order inserts).
- **Column Projection**: Trimmed `SELECT *` on hot paths (auth login, user password, notification poll) to only the columns consumed.
- **Rate Limiter**: Kept the D1-backed limiter (the native Rate Limiting binding is Workers-only and not supported on Cloudflare Pages). Optimized cleanup to delete only the requester's expired rows instead of scanning the whole table.
- **Axiom Logging**: Logger now buffers and flushes events in batches, fire-and-forget, so logging never blocks the request/response path.
- **FTS5 Full-Text Search**: Replaced the 7-column `LIKE '%term%'` scan with an FTS5 virtual table (`orders_fts`) kept in sync via triggers (using the reliable `DELETE WHERE rowid` pattern). `/api/search` now uses `MATCH`. See `migrations/0001_orders_fts.sql`.
- **R2 Cache Headers**: Uploads now set `Cache-Control: public, max-age=31536000, immutable` (safe — keys are UUID-versioned). R2 public URL centralized in `src/utils/config.ts`.
- **Migrations Workflow**: Added `migrations/` directory and `migrations_dir` to `wrangler.toml`. Removed stale `d1_backup-03192026.sql` and legacy `migration.sql` (superseded by `schema.sql`).
- **Git Hygiene**: Removed tracked `.wrangler/` local D1 state files from the repo (`.wrangler/` is gitignored).
- **console.error → log.error**: Replaced remaining unstructured `console.error` calls in admin, notifications, and shipping routes.

---

### 28. ⚡ Notification Query Optimization (Live)
- **Composite Index**: Added `idx_notifications_poll` on `notifications (user_email, read, timestamp DESC)` to `schema.sql`. The poll query (`WHERE user_email = ? AND read = 0 AND timestamp > ? ORDER BY timestamp DESC LIMIT 50`) previously had no index and full-scanned the table on every poll. Verified via `EXPLAIN QUERY PLAN` that D1 now uses the index (`SEARCH notifications USING INDEX idx_notifications_poll`) with no sort step.
- **Client Poll Cursor Fix**: `ToastNotifications.tsx` previously only advanced `lastPoll` when `data.length > 0`. When nothing new arrived (the normal steady state), `since` stayed pinned at page-load time, so every 10s poll re-read **all** unread rows for the user across every open dashboard tab. The cursor now advances on every successful poll, so steady-state polls return ~0 rows.
- **Impact**: Per-poll rows-read drops from the full unread table size to just newly-arrived rows, cutting D1 row-read volume substantially.

---

### 27. 🛡️ Privilege Escalation and Security Hardening (Live)
- **Role Segregation**: Restrained all user management APIs (CRUD operations, password resets, and email changes) and database-clearing operations (`/api/admin/clear`) to the `ADMIN` role. This prevents `MANAGER` accounts from escalating privileges, managing other admins, or performing full database purges.
- **Frontend Route Protection**: Added path-level role checks in `middleware.ts` to redirect unauthorized users (role `USER`) trying to access `/admin/*` routes to the dashboard page early.
- **Local Schema Sync**: Synchronized the local database schema to include the `action_type` column in `audit_logs` to match production.

---

### 26. 🖼️ CSV Image Import and Wix URL Parsing Fixes (Live)
- **Direct Header Matching**: Added direct support for the `"Product image URL"` (lowercased to `product image url`) column key during CSV import, bypassing the fallback URL extractor when the column is explicitly present.
- **Wix URL Resizing Regex Fix**: Removed the comma constraint from the fallback URL matching regex (`[^\s,"]+` -> `[^\s"]+`). This ensures that complex resized Wix media URLs containing commas (e.g. `w_50,h_50`) are parsed fully without truncation, preventing broken/forbidden image displays.

---

### 25. 🔧 Database Robustness and Deletion Foreign Key Bug Fixes (Live)
- **Delete Dependency Resolution**: Resolved `D1_ERROR: FOREIGN KEY constraint failed` when deleting items/batches by re-ordering the transaction batch execution, deleting matching entries from the dependent table `audit_logs` prior to the main `orders` deletion.
- **Audit Logging Null Binding Safety**: Bound `null` to `order_id` in subsequent audit log insertions after an order is completely removed. This fully prevents orphaned reference errors in SQLite, avoiding the need for unreliable, connection-scoped `PRAGMA foreign_keys` toggle controls.
- **CSV Ingest Parameter Safeguard**: Patched a D1 type mismatch error (`D1_TYPE_ERROR: Type 'undefined' not supported`) during CSV imports by explicitly defaulting optional fields (such as missing `"Date"` or `"ordered_at"` headers) to `null` instead of letting them evaluate to `undefined`.
- **Shipping Endpoint Sanitization**: Pre-sanitized all destructured shipping/address parameters (such as `customer_name`, `street`, `city`, `state`, and `zip`) to guarantee no `undefined` keys are passed to database query bindings when labels are purchased.

---

### 24. 🏠 USPS Address Validation (Live)
- **Client-Side Format Checks**: ZIP code format validation (5 digits or ZIP+4), state must be 2-letter code, minimum length checks on name/street/city.
- **Input Sanitization**: State field auto-uppercases and blocks non-alpha characters. ZIP field blocks non-digit/dash input.
- **Shippo Address Validation API**: Every address is validated against USPS via Shippo before rate fetching.
- **Auto-Correction**: When USPS provides a corrected address, it's displayed in a green confirmation panel and auto-used for label purchase.
- **Validation Warnings**: Amber panel shows USPS metadata (e.g., "Residential" vs "Commercial" classification).
- **Rejection of Invalid Addresses**: Orders with unresolvable addresses are rejected before any Shippo API charges occur.
- **Axiom Logging**: Validation failures logged with full address context for debugging.

---

### 23. 📡 Comprehensive Axiom Logging (Live)
- **Full API Coverage**: Added structured Axiom logging to 17 operations across 7 API route files and auth provider.
- **Login Monitoring**: All login attempts logged (success, failure, error) with user email and trace ID.
- **Wix Webhook Visibility**: Signature validation results, payload errors, and processed order counts logged.
- **Admin Operations**: CRUD, clear, stats, audit, backfill, and user management all logged with user context.
- **Order Lifecycle**: DELETE, status changes, update-notes, and update-item operations logged with before/after values.
- **Shipping & Search**: Rate lookups, status checks, and search queries logged for usage analytics.
- **Notifications**: Subscribe, poll, and mark-read operations logged.
- **User Preferences**: Password changes and theme switches logged.
- **Edge Runtime Safety**: Replaced `console.error` with `await log.error` to prevent log loss in Cloudflare Edge.
- **TypeScript Fixes**: Resolved `TS2304` scope errors in catch blocks by safely re-parsing request bodies.

---

### 22. 🗑️ Single-Item Delete Fix (Live)
- **Batch Deletion Bug Fixed**: Deleting a single item from a multi-item order/batch no longer deletes the entire batch.
- **FOREIGN KEY Constraint Resolved**: Fixed `D1_ERROR: FOREIGN KEY constraint failed` by wrapping delete batches in `PRAGMA foreign_keys = OFF/ON` to handle `audit_logs` FK dependency correctly.
- **Per-Item Delete Button**: Added hover-reveal "Remove Item" button on dashboard cards (ADMIN/MANAGER only).
- **Improved Batch Delete UX**: Batch delete button now shows item count ("Delete Batch (N)"), uses red styling, and displays explicit confirmation dialog.
- **Error Handling**: Both delete paths now show user-friendly error messages on failure.

---

### 21. 🖼️ Expanded Image Format Support
- **New Formats**: Added support for `.avif`, `.svg`, `.bmp`, and `.tiff` image uploads for manual orders.
- **Clipart Optimization**: SVG support enables high-quality vector clipart uploads with full transparency.
- **Backend Validation**: Updated `ALLOWED_MIME_TYPES` and `MAGIC_BYTES` to include the new formats.
- **Variable Container Support**: Implemented a validation bypass for AVIF and SVG to handle complex/variable file headers while maintaining strict checks for standard formats.
- **Frontend Integration**: Updated manual order and edit order pages with explicit file type selection for the new formats.

---

## 🚀 Recent Major Updates (April 27, 2026 — Session 5)

### 17. 📏 RGC Vinyl Pricing Engine (Calculator v2)
- **Hybrid Pricing Model**: Replaced simple square-foot pricing with a pro-grade "Per Square Inch" engine.
- **Smart Presets**: One-click modes for `1-Color Cut` ($0.60/sq in), `Layered/Multi` ($1.00/sq in), and `Printed & Lami` ($0.85/sq in).
- **Advanced Cost Factors**: 
    - **Weeding Difficulty**: Slider to add up to 200% labor overhead for complex designs.
    - **Minimum Charges**: Configurable shop minimums (default $25) to protect margins on tiny jobs.
    - **Setup Fees**: Flat-rate design/prep fee integration.
- **Detailed Quote Breakdown**: Shows base total, setup fees, and minimum charge adjustments in a high-contrast dark mode display.

### 18. 🍎 Apple HEIC Image Support
- **Mobile Compatibility**: Added support for `.heic` and `.heif` files, allowing staff to upload airdropped photos directly from iPhones.
- **Magic-Byte Bypass**: Implemented a targeted validation bypass for HEIC/HEIF containers (which vary by device) while maintaining strict validation for PNG/JPEG/PDF.
- **MIME Whitelist**: Expanded backend whitelist to include HEIC formats.

### 19. 🛠️ "Auto-Heal" & High-Signal Error Handling
- **Trace IDs (Support Codes)**: Every 500 error now generates a unique ID (e.g., `PF-A1B2`).
- **Support-Ready UI**: When an error occurs, the user is given a "Support ID" and a "Copy Diagnostic Data" button.
- **Diagnostic Payloads**: One-click copying of error context (Trace ID, URL, parameters, timestamp) to help staff report bugs with 100% precision.
- **Resilient Shipping**: 
    - **Duplicate Prevention**: Auto-recovers existing labels if a user retries a purchase within 2 minutes.
    - **Post-Purchase Safety**: If the database fails after a successful charge, the app now returns the label anyway, preventing double-billing.
- **SQL Hardening**: Fixed a critical parameter binding mismatch in the shipping API that was causing silent data loss.

### 20. 📑 Professional Customer Quoting
- **Quote Notes**: Added a free-form "Notes for Customer" area to the Vinyl Calculator for material specs and disclaimers.
- **Print-to-PDF Template**: Engineered a professional, branded quote layout (`@media print`) for customer-facing PDFs.
- **Auto-Generated Ref IDs**: Every quote includes a unique reference timestamp for tracking.
- **Branded Header**: Quotes feature "RGC SIGNS" branding with clean typography optimized for 2'x3' and larger job estimates.

---

## 🚀 Recent Major Updates (April 20, 2026 — Session 3)

### 11. 🛡️ Security Synchronization (Live)
- **Unified Hashing Standards**: Synchronized PBKDF2 iterations to **100,000** across the production app and all helper scripts (`create-admin.js`, `seed-admin.mjs`).
- **Standardized Format**: Ensured scripts generate the exact `iterations.salt.hash` format required by the production `hashUtils.ts`.
- **Bcrypt Removal**: Fully removed legacy bcrypt references from seeding scripts to prevent login failures.

### 12. 📊 Admin Command Center (Live)
- **Just-In-Time Reporting**: The Audit page has been transformed into a Command Center with quick-action intelligence reports.
- **One-Click Investigation**: Dedicated buttons to instantly filter for `Order Deletions`, `Label Purchases`, and `System Clears`.
- **Production Velocity Widget**: Real-time stats dashboard showing order volume for the last 7 days to monitor system health and ingestion consistency.
- **Stats API**: New secure endpoint `/api/admin/stats` providing aggregated daily totals.

### 13. ✍️ Multi-Line Personalization & Enhanced Editing (Live)
- **Textarea Upgrade**: "Personalization / Prints Name" is now a multi-line textarea across the New Order, Edit Order, and Order Details pages, supporting complex lists of names.
- **Full Edit Support**: The Edit Order page now supports all 4 artwork image slots, production notes, and personalization (previously limited to 1 image).
- **Manual Order Parity**: Manual orders now support production notes and personalization fields at creation time.

### 14. 🔍 Investigation: Order Integrity
- **Audit Verification**: Investigated reports of missing orders. Confirmed via D1 audit log analysis that no mass-deletions or system clears occurred in the last week.
- **Upload Reliability**: Verified R2 upload functionality with live testing and log tailing. Confirmed that magic-byte validation and 10MB limits are enforced and working.

---

## 🚀 Recent Major Updates (April 1, 2026 — Session 2)

### 7. 📋 Copy Label URL to Clipboard (Live)
- **Quick Copy Button**: Added clipboard icon button next to "Print Label" on both the Shipping Tool page and Order Details page.
- **One-Click Copy**: Uses `navigator.clipboard.writeText()` to copy the label URL instantly.
- **Visual Confirmation**: Shows "Copied!" with green checkmark for 1.5 seconds after clicking.
- **Use Case**: Easily paste label URLs into external tools, customer emails, or tracking systems.

### 8. 🔗 Wix Webhook Integration (Live)
- **Real-Time Order Ingestion**: `/api/webhooks/wix` endpoint receives order created/updated events from Wix in real-time.
- **HMAC-SHA256 Verification**: Validates `X-Wix-Signature` header using `WIX_WEBHOOK_SECRET` env var with constant-time comparison.
- **Automatic Dedup**: Checks existing orders before inserting to prevent duplicates.
- **No Manual Sync Needed**: Orders appear in the `RECEIVED` queue immediately when customers checkout on Wix.
- **Setup Required**: Configure webhook URL and secret in Wix dashboard → Settings → Webhooks.

### 9. 📄 Wix Sync Pagination (Live)
- **Cursor-Based Pagination**: Replaced hardcoded 20-order limit with 50 orders per page, up to 5 pages (250 orders max per sync).
- **Continuation Tokens**: Uses Wix `pagingMetadata.next` cursor to fetch all pending orders.
- **Efficient Sync**: Fetches only what's needed, stops when no more pages exist.
- **Response Enhancement**: Returns `pages` count in sync response for visibility.

### 10. 📦 Shipping Audit Log Entries (Live)
- **Label Purchase Tracking**: Every shipping label purchase now creates an `audit_logs` entry with `SHIPMENT_CREATED` action type.
- **Rich Details**: Captures tracking number, destination address, label URL, and user email (who purchased it).
- **Audit UI Integration**: Green "Label Purchase" badge in `/admin/audit` with tracking number and destination display.
- **Accountability**: Tracks who bought which label and when — critical for multi-user environments.

---

## 🚀 Recent Major Updates (April 1, 2026 — Session 1)

### 1. 🔔 Stage Subscription Notifications (Live)
- **Subscribe to Stages**: Users can subscribe to any production stage (RECEIVED → COMPLETED) via the bell icon in the dashboard header.
- **Popup Toast Notifications**: When anyone moves an order into a stage you're subscribed to, a toast popup appears: "alice moved #12345 from PRINTING → STAGING".
- **5-Second Polling**: Client polls `/api/notifications/poll` every 5 seconds — no WebSocket infrastructure needed *(later tuned to 10s; see #28)*.
- **Click-to-Navigate**: Click any notification toast to auto-filter the dashboard to that order's new stage.
- **Self-Filter**: You don't get notified for your own moves — only other users' actions.
- **Database-Backed**: `notification_subscriptions` and `notifications` tables store preferences and unread notifications.

### 2. 📋 Enhanced Audit Logging (Live)
- **Complete Coverage**: Every status change (single + bulk), order edit, note update, deletion, and system clear is now logged.
- **Rich Details**: Each log entry captures `action_type`, `details` (JSON with before/after values), `order_number`, and `user_email`.
- **Filterable Audit UI**: `/admin/audit` now has dropdowns to filter by action type and user, with color-coded badges for each action type.
- **Sidebar Link**: "Audit Log" link visible to ADMIN and MANAGER roles.

### 3. 📦 Order Sheets v3 — Per-Batch Selection (Live)
- **Batch Selection Cards**: Visual grid of all available batches with item counts and previews.
- **Select/Deselect Per Batch**: Toggle individual batches on or off before printing.
- **Select All / Clear All**: Quick controls for bulk selection.
- **Packing Slip Format**: Each item prints on its own page as a compact packing slip — ready to attach to physical orders.
- **QC Sign-Off Checkboxes**: Art OK / Printed / Applied checkboxes on each slip.
- **Live Item Counter**: Shows how many batches and items are selected.

### 4. 🖼️ Multi-Image Support (Live)
- **Up to 4 Images per Order**: Manual orders now support uploading or pasting URLs for up to 4 artwork images.
- **2x2 Quadrant Display**: In the queue and print view, multiple images are shown in a compact 2x2 grid.
- **Click-to-Enlarge Lightbox**: Click any image or quadrant to open a full-screen lightbox with arrow navigation, thumbnail strip, and keyboard controls (←→, Escape).
- **Print Integration**: Packing slips display all 4 images in a 2x2 layout per item.

### 5. 🔍 Universal Search (Live)
- **Sidebar Search Bar**: Positioned under the logo, searches across order number, customer name, product name, variant, notes, print name, and status.
- **⌘K Shortcut**: Quick-focus the search from anywhere.
- **Debounced Results**: 250ms debounce with instant dropdown results showing order context and status badges.

### 6. 🔒 Security Hardening (Live)
- **Error Sanitization**: All API routes return generic "Internal server error" to clients; real errors logged server-side only.
- **R2 Upload Security**: 10MB limit, MIME whitelist, magic-byte validation, UUID-based storage keys.
- **Input Validation**: Email format, password min 8 chars, role whitelist, URL validation, positive quantity enforcement.
- **Bulk Status Limits**: Max 500 items per bulk operation, status enum validation.
- **CSV Import Limits**: 5MB max file size, 10,000 record cap.
- **PBKDF2 Hardened**: Set to 100k iterations (Cloudflare Workers Web Crypto API limit).
- **Constant-Time API Key Comparison**: Timing-safe comparison for import API key.
- **Backup Hardening**: `password_hash` excluded from full database backups.
- **CI Fixed**: `npm audit --audit-level=critical` to stop false-positive dev dependency failures.

---

## 📋 Historical Updates

### ✏️ Order Modification Suite (Live)
- **Universal Editing**: Added full support for modifying any order field (Customer Name, Product, Variant, Quantity) directly from the dashboard.
- **Artwork Swap**: Ability to re-upload design files to R2 or paste new artwork URLs for existing orders.
- **Audit Logging**: Every manual modification is recorded in the `audit_logs` table with the user's email and timestamp for accountability.
- **Dashboard Hooks**: Quick-access floating pencil icons on every order card.

### 📦 Standalone Shipping Tool *(Superseded — consolidated into Order Details; see YAGNI Cleanup)*
- **Carrier Integration**: Full USPS rate shopping and label purchasing via Shippo API.
- **Auto-Address Tracking**: Remembers previously used shipping addresses per customer to speed up label generation.
- **Tracking History**: Dedicated `shipments` table stores tracking numbers and label URLs for audit trails and returns.
- **Universal Support**: Works for both internal Wix orders and manual external shipments.

### 🖐️ Manual Order & R2 Uploads
- **Direct Design Uploads**: Drag-and-drop file uploads directly to Cloudflare R2 on the Manual Order page.
- **Workflow Flexibility**: Artwork is now optional—order can be created first and artwork linked/uploaded later.
- **Live Preview**: Instant visual confirmation of design assets before the job is pushed to production.

### 🧹 Data Utility & Quality
- **Robust CSV Parsing**: Fixed image URL misalignment by implementing a quote-aware CSV parser.
- **Wix Transform Utility**: Automatic surgical replacement of Wix URL segments to convert low-res thumbnails into 1000px+ high-res production assets.
- **Auto-Casing**: Order descriptions and customer names are automatically converted to uppercase for consistent manifest aesthetics.

### 🔄 Wix Real-time Direct Sync (Live)
- **API Integration**: Replaced manual CSV exports with a "Sync Wix" button that pulls directly from Wix Stores.
- **Deduplication Logic**: Automatically scans existing orders to prevent duplicates when syncing multiple times.
- **Instant Processing**: New orders appear immediately in the `RECEIVED` queue with all metadata and variant details.

### 🎨 Multi-Theme System (Live)
- **Four Distinct Modes**: `light`, `dark`, `polarized-light`, and `polarized-dark`.
- **User Persistence**: Theme preferences are saved per-user in the database, syncing across devices *(superseded — `/api/user/theme` removed in YAGNI Cleanup; localStorage only)*.
- **Polarization Support**: Forced square-edge high-contrast mode for professional production environments.
- **Micro-Animations**: Smooth HSL transitions across all UI components.

### 🏗️ Staging Workflow Integration
- **New Status: STAGING**: Added a critical verification step between `PRINTING` and `PRODUCTION`.
- **Batch Verification**: Ensures all multi-item orders are physically accounted for before final assembly.
- **Dashboard Filters**: dedicated `STAGING` queue for production managers.

### 🛡️ Automated Security Audit
- **Pipeline Integration**: Gitleaks (secrets), Semgrep (vulnerabilities), and Trivy (dependencies) run on every push.
- **SARIF Uploads**: Instant feedback in the GitHub Security Dashboard.

---

## ✅ Database Integrity & Schema
The live production database schema (`schema.sql` + `migrations/0001`–`0007`) includes:
- **Tables**: `users` (incl. `token_version`), `orders`, `orders_fts` (FTS5 virtual table), `audit_logs`, `shipments`, `shipment_locks`, `app_locks`, `batch_priorities`, `notification_subscriptions`, `notifications`, `webhook_events`, and `rate_limits`.
- **Order Columns**: `image_url2`–`image_url4`, `print_name`, `source_order_number`, `is_priority`, `priority_by`, `priority_at`, `priority_note`, `ordered_at`.

## ⏳ Next Phase / Ideas
- **Automated Tracking Uploads**: Push tracking numbers back to Wix orders automatically after purchase.
- **Barcode Support**: Generate barcodes on packing slips for scanning/status updates.
- **Email Notifications**: Extend the notification system to send email alerts for critical stage transitions.
- **Multi-Image Wix/CSV Import**: Add `image_url2-4` support to Wix sync and CSV import (currently only manual orders).
- **Webhook Retry Handling**: Add retry logic for failed webhook deliveries from Wix.
- **Scheduled Sync Fallback**: Add cron-based sync as backup if webhooks fail.
- **Cloudflare WAF / Workers `[[ratelimits]]` Rules**: Optional dashboard WAF rules or Workers rate-limit bindings complementing the D1 rate limiter.
- **Optional Custom Domain Cutover**: Production currently serves on `https://printfrenzy.curtislamasters.workers.dev`; attaching `printfrenzy.rusticgraphiccreations.com` later requires moving DNS to Cloudflare or Cloudflare for SaaS Custom Hostnames.

## 🧹 YAGNI Cleanup (July 26, 2026)
A YAGNI audit identified 8 items (~560 lines) of unnecessary code. Completed:
- **`src/utils/backupUtils.ts`**: Deleted — never imported anywhere, 79 lines dead code.
- **`src/app/admin/reports/page.tsx`**: Deleted — fetched from non-existent API endpoints.
- **`src/app/api/user/theme/route.ts`**: Deleted — localStorage alone suffices for theme persistence.
- **`src/app/shipping/page.tsx`**: Deleted — duplicated the shipping block in `orders/details/page.tsx` *(later restored & hardened in #43)*.
- **5 legacy scripts**: Deleted `gen-hash.js`, `gen-light-hash.js`, `test-hash.js`, `fix-password.js`, `create-admin.js`. Kept `seed-admin.mjs` as the single admin seed script.
- **`scripts/email-worker.ts`**: Deleted — premature email infra, no dependent code exists.
- **`ThemeContext.tsx`**: Removed backend sync call to deleted `/api/user/theme` endpoint.
- **`Sidebar.tsx`**: Removed "Shipping Tool" nav link *(later restored in #43)*.

See [`CLEANUP.md`](./CLEANUP.md) for full details and remaining optional items.

## 🧹 Cleanup Notes (April 1, 2026)
- Removed temporary `image-diagnostic` admin endpoint (one-time use only).
- Added `.wrangler/` to `.gitignore`.
- All placeholder images now served from R2 (`pub-0a9a68a0e7bd45fd90bf38ff3ec0e00b.r2.dev/placeholder.svg`) instead of local `/placeholder.png`.
- Database backfilled: all orders with missing images now reference the R2 placeholder.
