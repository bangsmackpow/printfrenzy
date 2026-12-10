# 💡 Future Ideas & Enhancements

## 🖼️ Media & Imaging
- [ ] **R2 Image Synchronization**: On CSV import, download the high-res Wix source (2000x2000) and save it directly to Cloudflare R2.
  - *Benefits*: Faster serving, persistent asset ownership, and avoidance of Wix's "Forbidden" errors.
  - *Implementation*: Use Cloudflare Workers to stream the buffer during the `/import` process.
- [ ] **Auto-scaling for Dashboard**: Implement Cloudflare Image Resizing on the R2 source to serve small thumbnails for the queue and full res for printing.

## 🚚 Logistics & Shipping
- [x] **Address Validation**: Integrate Shippo's Global Address Validation to prevent USPS delivery errors before label purchase. *(Shipped — client format checks + Shippo Address Validation API in `/api/shipping/rates`.)*
- [ ] **Automated Wix Tracking Pushback**: Automatically update Wix order status and tracking numbers after label purchase.
- [ ] **Multi-Carrier Support**: Expand beyond USPS to include UPS and FedEx (pending customer demand).

## ⚙️ Production Workflow
- [ ] **Order Batching Logic**: Group similar products across multiple Wix orders into a single "Print Run" to optimize material usage.
- [ ] **Barcode Scanning**: Add a barcode scanner interface to the production manifest to "Mark as Printed" with a physical scan.
- [ ] **Email Notifications**: Send email alerts for critical stage transitions.
- [ ] **Multi-Image Wix/CSV Import**: Add `image_url2-4` support to Wix sync and CSV import.
- [ ] **Webhook Retry Handling & Scheduled Sync Fallback**: Retry failed Wix webhook deliveries and add cron-based sync fallback.

## 🏗️ Platform & Security
- [x] **Migrate off `@cloudflare/next-on-pages`**: Moved to `@opennextjs/cloudflare` on Cloudflare Workers (`next@16.5.1`, `next-auth@5.0.0-beta.32`), emptied the audit allowlist, added daily Cron maintenance + Smart Placement, and deleted the legacy Pages project.
- [ ] **Custom Domain Cutover (Optional)**: Production serves on `https://printfrenzy.curtislamasters.workers.dev`. To use `printfrenzy.rusticgraphiccreations.com` later, either transfer DNS to Cloudflare or route via Cloudflare for SaaS Custom Hostnames (external CNAMEs cannot target `*.workers.dev`).
