import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { isRateLimited } from "@/utils/rateLimiter";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";
import { getDB, getBucket } from "@/utils/cloudflare";
import { parseJsonBody, verifySameOrigin } from "@/utils/csrf";
import { deleteUnreferencedR2Urls } from "@/utils/r2Cleanup";

const ALLOWED_STATUSES = ['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION', 'COMPLETED', 'ARCHIVED'] as const;
const MAX_BULK_IDS = 500;
const MAX_CSV_SIZE = 5 * 1024 * 1024;
const MAX_CSV_RECORDS = 10000;
const MAX_ORDER_NUM_LEN = 120;
const MAX_NAME_LEN = 200;
const MAX_TEXT_LEN = 2000;

function clampQty(raw: unknown): number {
  const parsed = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw ?? '1'), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 10000);
}

function clampText(raw: unknown, maxLen: number): string {
  return typeof raw === 'string' ? raw.slice(0, maxLen) : '';
}

async function constantTimeSecretMatch(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

function parseCSV(text: string) {
  const cleanText = text.replace(/^\uFEFF/, '');
  const lines: string[] = [];

  let currentLine = "";
  let inQuotes = false;
  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    if (char === '"') {
      inQuotes = !inQuotes;
      currentLine += char;
    } else if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && cleanText[i + 1] === '\n') {
        i++;
      }
      if (currentLine.trim() !== "") {
        lines.push(currentLine);
      }
      currentLine = "";
    } else {
      currentLine += char;
    }
  }
  if (currentLine.trim() !== "") {
    lines.push(currentLine);
  }

  if (lines.length === 0) return [];

  const parseLine = (line: string) => {
    const result: string[] = [];
    let cur = "";
    let lineQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (lineQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          lineQuotes = !lineQuotes;
        }
      } else if (char === ',' && !lineQuotes) {
        result.push(cur.trim());
        cur = "";
      } else {
        cur += char;
      }
    }
    result.push(cur.trim());
    return result;
  };

  const headers = parseLine(lines[0]).map(h => h.trim().toLowerCase());
  return lines.slice(1).map(line => {
    const values = parseLine(line);
    const record: Record<string, string> = {};
    headers.forEach((header, i) => {
      record[header] = values[i] || "";
    });
    return record;
  });
}

interface ImportRow {
  orderNumber: string | null;
  customerName: string;
  productName: string;
  variant: string;
  imageUrl: string | null;
  orderedAt: string | null;
  quantity: number;
}

interface SelectedImportRow {
  orderNumber?: string | null;
  customerName?: string;
  productName?: string;
  variant?: string;
  imageUrl?: string | null;
  orderedAt?: string | null;
  quantity?: number | string;
}

function extractRow(record: Record<string, string>): ImportRow {
  const rawOrderNum = record['order number'] || record['order id'] || record['order_number'] || null;
  const orderNumber = rawOrderNum ? rawOrderNum.trim().slice(0, MAX_ORDER_NUM_LEN) : null;
  const customerName = (record['customer name'] || record['billing name'] || record['customer_name'] || 'Unknown').trim().slice(0, MAX_NAME_LEN) || 'Unknown';
  const productName = (record['product name'] || record['lineitem name'] || record['product_name'] || 'Product').trim().slice(0, MAX_NAME_LEN) || 'Product';
  const variant = (record['product variant'] || record['lineitem options'] || record['variant'] || '').trim().slice(0, MAX_TEXT_LEN);
  let imageUrl = record['product image url'] || record['product image'] || record['lineitem image url'] || record['image_url'] || null;
  const orderedAt = record['date'] || record['ordered_at'] || null;
  const quantity = clampQty(record['quantity'] || '1');

  if (imageUrl) {
    const trimmed = imageUrl.trim().toLowerCase();
    if (trimmed === 'unknown' || trimmed === 'none' || trimmed === 'n/a' || trimmed === 'null') {
      imageUrl = null;
    }
  }

  if (!imageUrl) {
    for (const key of Object.keys(record)) {
      const val = record[key];
      if (typeof val === 'string' && val) {
        const matches = val.match(/(https?:\/\/[^\s"]+|wix:image:\/\/[^\s"]+)/gi);
        if (matches) {
          for (const url of matches) {
            const lowercaseUrl = url.toLowerCase();
            const hasImageExt = /\.(jpg|jpeg|png|gif|webp|heic|heif|avif|svg|bmp|tiff)(?:[?#]|$)/.test(lowercaseUrl);
            const isWixUrl = lowercaseUrl.includes('wixstatic.com') || lowercaseUrl.startsWith('wix:image://');
            if (hasImageExt || isWixUrl) {
              imageUrl = url;
              break;
            }
          }
        }
        if (imageUrl) break;
      }
    }
  }

  if (imageUrl && !/^(https?:\/\/|wix:image:\/\/)/i.test(imageUrl.trim())) {
    imageUrl = null;
  }

  let cleanedVariant = variant;
  if (imageUrl) {
    cleanedVariant = cleanedVariant.replace(imageUrl, '').trim();
    cleanedVariant = cleanedVariant.replace(/(?:Upload\s+)?(?:design|artwork|file|image|photo)s?(?:\s*file)?\s*:\s*(?=[,;]|$)/gi, '');
    cleanedVariant = cleanedVariant.replace(/^[,;\s]+|[,;\s]+$/g, '').replace(/,\s*,/g, ',').replace(/;\s*;/g, ';').trim();
  }

  return { orderNumber, customerName, productName, variant: cleanedVariant.slice(0, MAX_TEXT_LEN), imageUrl, orderedAt, quantity };
}

function buildDedupKey(orderNumber: string | null, customerName: string, productName: string, variant: string, quantity: number): string {
  return [orderNumber || '', customerName, productName, variant, quantity]
    .map(v => String(v).trim().toLowerCase())
    .join('||');
}

async function loadExistingKeys(db: D1Database, orderNumbers: (string | null)[]): Promise<Set<string>> {
  const keys = new Set<string>();
  const distinct = Array.from(new Set(orderNumbers.filter((n): n is string => Boolean(n && n.trim()))));
  const CHUNK = 40;
  for (let i = 0; i < distinct.length; i += CHUNK) {
    const chunk = distinct.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db.prepare(
      `SELECT order_number, source_order_number, customer_name, product_name, variant, quantity FROM orders WHERE order_number IN (${placeholders}) OR source_order_number IN (${placeholders})`
    ).bind(...chunk, ...chunk).all();
    for (const row of (res.results as { order_number: string | null; source_order_number: string | null; customer_name: string; product_name: string; variant: string; quantity: number }[])) {
      const wixNum = row.source_order_number || row.order_number;
      if (wixNum) {
        keys.add(buildDedupKey(wixNum, row.customer_name, row.product_name, row.variant || '', row.quantity));
      }
    }
  }
  return keys;
}

const sanitizeError = (e: unknown, context: Record<string, unknown> = {}) =>
  sharedSanitizeError(e, 'Orders API failure', { route: '/api/orders', ...context });

function isAllowedImageUrl(str: string): boolean {
  const trimmed = str.trim();
  if (trimmed.startsWith('wix:image://')) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);

  try {
    const db = await getDB();

    if (slug?.[0] === 'details') {
      const orderNumber = searchParams.get('order_number');
      const batchSelect = `o.*, COALESCE(bp.is_priority, 0) AS batch_is_priority, bp.priority_by AS batch_priority_by, bp.priority_at AS batch_priority_at, bp.priority_note AS batch_priority_note`;
      const batchJoin = `FROM orders o LEFT JOIN batch_priorities bp ON bp.order_number = o.order_number`;
      if (orderNumber) {
        const results = await db.prepare(`SELECT ${batchSelect} ${batchJoin} WHERE o.order_number = ? ORDER BY o.customer_name ASC`).bind(orderNumber).all();
        return NextResponse.json(results.results);
      } else {
        const results = await db.prepare(`SELECT ${batchSelect} ${batchJoin} WHERE o.status = 'PRINTING' ORDER BY o.order_number DESC, o.customer_name ASC LIMIT 1000`).all();
        return NextResponse.json(results.results);
      }
    }

    if (slug?.[0] === 'single') {
      const id = searchParams.get('id');
      if (!id) return NextResponse.json({ error: "Missing ID" }, { status: 400 });
      const result = await db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first();
      if (!result) return NextResponse.json({ error: "Order not found" }, { status: 404 });
      return NextResponse.json(result);
    }

    const scope = searchParams.get('scope');
    const orderCols = `o.id, o.order_number, o.customer_name, o.product_name, o.variant, o.quantity,
              o.image_url, o.image_url2, o.image_url3, o.image_url4, o.status, o.created_at,
              o.notes, o.print_name, o.is_priority, o.priority_by, o.priority_at, o.priority_note,
              COALESCE(bp.is_priority, 0) AS batch_is_priority,
              bp.priority_by AS batch_priority_by,
              bp.priority_at AS batch_priority_at,
              bp.priority_note AS batch_priority_note`;

    const results = scope === 'active'
      ? await db.prepare(
          `SELECT ${orderCols}
           FROM orders o
           LEFT JOIN batch_priorities bp ON bp.order_number = o.order_number
           WHERE o.order_number IN (
             SELECT DISTINCT order_number FROM orders
             WHERE status NOT IN ('COMPLETED', 'ARCHIVED')
           )
           ORDER BY o.created_at DESC
           LIMIT 1000`
        ).all()
      : await db.prepare(
          `SELECT ${orderCols}
           FROM orders o
           LEFT JOIN batch_priorities bp ON bp.order_number = o.order_number
           ORDER BY o.created_at DESC
           LIMIT 2000`
        ).all();
    return NextResponse.json(results.results);
  } catch (e: unknown) {
    return sanitizeError(e, { slug, userEmail: user.email });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;

  const apiKey = req.headers.get("x-api-key");
  const validApiKey = process.env.API_IMPORT_KEY;

  // Restrict API-key auth strictly to headless POST /api/orders/import.
  const isDirectImportPath = slug?.[0] === 'import' && slug?.length === 1;
  const importViaApiKey = isDirectImportPath && !!apiKey && !!validApiKey && (await constantTimeSecretMatch(apiKey, validApiKey));

  if (!importViaApiKey && !verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const user = await getCurrentUser();
  const authorized = !!user || importViaApiKey;

  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const userEmail = user?.email || "API_IMPORT";

  try {
    const db = await getDB();

    if (importViaApiKey && db) {
      const limited = await isRateLimited(db, req, "import_api_key", 20, 60);
      if (limited) {
        return NextResponse.json({ error: "Too many import requests" }, { status: 429 });
      }
    } else if (user && slug?.[0] === 'import' && db) {
      const limited = await isRateLimited(db, req, "csv_import", 15, 60, false, `user:${user.id}`);
      if (limited) {
        return NextResponse.json({ error: "Too many import requests. Please wait a minute." }, { status: 429 });
      }
    }

    if (slug?.[0] === 'import' && slug?.[1] === 'preview') {
      const formData = await req.formData();
      const rawFile = formData.get('file');
      if (!(rawFile instanceof File)) {
        await log.warn("CSV Import preview failed: No file", { userEmail });
        return NextResponse.json({ error: "No file" }, { status: 400 });
      }
      if (rawFile.size > MAX_CSV_SIZE) {
        await log.warn("CSV Import preview rejected: File too large", { userEmail, size: rawFile.size });
        return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
      }

      const text = await rawFile.text();
      const records = parseCSV(text);

      if (records.length > MAX_CSV_RECORDS) {
        await log.warn("CSV Import preview rejected: Too many records", { userEmail, count: records.length });
        return NextResponse.json({ error: `Too many records (max ${MAX_CSV_RECORDS})` }, { status: 400 });
      }
      if (records.length === 0) {
        return NextResponse.json({ error: "CSV has no data rows" }, { status: 400 });
      }

      const rows = records.map((r) => extractRow(r));
      const existingKeys = await loadExistingKeys(db, rows.map((r) => r.orderNumber));
      let duplicateCount = 0;
      const flagged = rows.map((r, i) => {
        const duplicate = existingKeys.has(buildDedupKey(r.orderNumber, r.customerName, r.productName, r.variant, r.quantity));
        if (duplicate) duplicateCount++;
        return {
          rowIndex: i,
          orderNumber: r.orderNumber,
          customerName: r.customerName,
          productName: r.productName,
          variant: r.variant,
          imageUrl: r.imageUrl,
          orderedAt: r.orderedAt,
          quantity: r.quantity,
          duplicate,
        };
      });

      await log.info("CSV Import preview generated", { userEmail, filename: rawFile.name, total: flagged.length, duplicateCount });
      return NextResponse.json({ rows: flagged, total: flagged.length, duplicateCount });
    }

    if (slug?.[0] === 'import' && slug?.[1] === 'select') {
      const parsed = await parseJsonBody<{ batch_name?: unknown; rows?: unknown }>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const batchName = (typeof body.batch_name === 'string' ? body.batch_name : "").trim().slice(0, MAX_ORDER_NUM_LEN);
      const rows: SelectedImportRow[] = Array.isArray(body.rows) ? (body.rows as SelectedImportRow[]) : [];

      if (rows.length === 0) {
        await log.warn("CSV Import failed: No rows selected", { userEmail });
        return NextResponse.json({ error: "No rows selected" }, { status: 400 });
      }
      if (rows.length > MAX_CSV_RECORDS) {
        return NextResponse.json({ error: `Too many records (max ${MAX_CSV_RECORDS})` }, { status: 400 });
      }

      await log.info("CSV Import started", { userEmail, count: rows.length, batchName });

      const orderNumber = batchName || `IMPORT-${Date.now()}`;
      const existingKeys = await loadExistingKeys(db, rows.map((r) => r.orderNumber || null));

      let count = 0;
      let skipped = 0;
      const importInserts: D1PreparedStatement[] = [];
      const seenKeys = new Set(existingKeys);

      for (const row of rows) {
        const orderNo = typeof row.orderNumber === 'string' && row.orderNumber.trim() ? row.orderNumber.trim().slice(0, MAX_ORDER_NUM_LEN) : null;
        const customerName = (typeof row.customerName === 'string' && row.customerName.trim() ? row.customerName.trim() : 'Unknown').slice(0, MAX_NAME_LEN);
        const productName = (typeof row.productName === 'string' && row.productName.trim() ? row.productName.trim() : 'Product').slice(0, MAX_NAME_LEN);
        const variant = (typeof row.variant === 'string' ? row.variant.trim() : '').slice(0, MAX_TEXT_LEN);
        const imageUrl = typeof row.imageUrl === 'string' && row.imageUrl.trim() && isAllowedImageUrl(row.imageUrl)
          ? row.imageUrl.trim()
          : null;
        const orderedAt = typeof row.orderedAt === 'string' && row.orderedAt ? row.orderedAt : null;
        const qty = clampQty(row.quantity);

        const key = buildDedupKey(orderNo, customerName, productName, variant, qty);
        if (seenKeys.has(key)) {
          skipped++;
          continue;
        }
        seenKeys.add(key);

        importInserts.push(
          db.prepare("INSERT INTO orders (id, order_number, source_order_number, customer_name, product_name, variant, image_url, ordered_at, quantity, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')")
            .bind(crypto.randomUUID(), orderNumber, orderNo, customerName, productName, variant, imageUrl, orderedAt, qty)
        );
        count++;
      }

      for (let i = 0; i < importInserts.length; i += 100) {
        await db.batch(importInserts.slice(i, i + 100));
      }

      await log.info("CSV Import successful", { userEmail, imported: count, total: rows.length, skipped });
      return NextResponse.json({ count, skipped });
    }

    if (slug?.[0] === 'import' && slug?.length === 1) {
      const formData = await req.formData();
      const rawFile = formData.get('file');
      const batchNameRaw = formData.get('batch_name');
      const batchName = (typeof batchNameRaw === 'string' ? batchNameRaw : "").trim().slice(0, MAX_ORDER_NUM_LEN);

      if (!(rawFile instanceof File)) {
        await log.warn("CSV Import failed: No file", { userEmail });
        return NextResponse.json({ error: "No file" }, { status: 400 });
      }

      await log.info("CSV Import started", { userEmail, filename: rawFile.name, size: rawFile.size, batchName });

      if (rawFile.size > MAX_CSV_SIZE) {
        await log.warn("CSV Import rejected: File too large", { userEmail, size: rawFile.size });
        return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
      }

      const text = await rawFile.text();
      const records = parseCSV(text);

      if (records.length > MAX_CSV_RECORDS) {
        await log.warn("CSV Import rejected: Too many records", { userEmail, count: records.length });
        return NextResponse.json({ error: `Too many records (max ${MAX_CSV_RECORDS})` }, { status: 400 });
      }

      const extracted = records.map(extractRow);
      const existingKeys = await loadExistingKeys(db, extracted.map(r => r.orderNumber));
      const seenKeys = new Set(existingKeys);

      let count = 0;
      let skipped = 0;
      const importInserts: D1PreparedStatement[] = [];
      for (const r of extracted) {
        const validImg = r.imageUrl && isAllowedImageUrl(r.imageUrl) ? r.imageUrl : null;
        if (!validImg) {
          skipped++;
          continue;
        }
        const key = buildDedupKey(r.orderNumber, r.customerName, r.productName, r.variant, r.quantity);
        if (r.orderNumber && seenKeys.has(key)) {
          skipped++;
          continue;
        }
        if (r.orderNumber) seenKeys.add(key);

        importInserts.push(
          db.prepare("INSERT INTO orders (id, order_number, source_order_number, customer_name, product_name, variant, image_url, ordered_at, quantity, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')")
            .bind(crypto.randomUUID(), batchName || r.orderNumber || "IMPORT", r.orderNumber, r.customerName, r.productName, r.variant, validImg, r.orderedAt, r.quantity)
        );
        count++;
      }

      for (let i = 0; i < importInserts.length; i += 100) {
        await db.batch(importInserts.slice(i, i + 100));
      }

      await log.info("CSV Import successful", { userEmail, imported: count, total: records.length, skipped });
      return NextResponse.json({ count, skipped });
    }

    if (slug?.[0] === 'bulk-status') {
      const parsed = await parseJsonBody<{ orderIds?: unknown; status?: unknown }>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const { orderIds, status } = parsed.data;

      if (!Array.isArray(orderIds) || orderIds.length === 0) return NextResponse.json({ error: "Invalid orderIds" }, { status: 400 });
      if (orderIds.length > MAX_BULK_IDS) return NextResponse.json({ error: `Too many items (max ${MAX_BULK_IDS})` }, { status: 400 });
      if (typeof status !== 'string' || !ALLOWED_STATUSES.includes(status as typeof ALLOWED_STATUSES[number])) {
        return NextResponse.json({ error: "Invalid status" }, { status: 400 });
      }

      await log.info("Bulk status update started", { userEmail, count: orderIds.length, targetStatus: status });

      const uniqueIds = Array.from(new Set(orderIds.map(String)));
      const IN_CHUNK = 45;

      const existingOrders: { id: string; order_number: string; customer_name: string; product_name: string; status: string }[] = [];
      for (let i = 0; i < uniqueIds.length; i += IN_CHUNK) {
        const chunk = uniqueIds.slice(i, i + IN_CHUNK);
        const ph = chunk.map(() => '?').join(',');
        const res = await db.prepare(`SELECT id, order_number, customer_name, product_name, status FROM orders WHERE id IN (${ph})`).bind(...chunk).all();
        existingOrders.push(...(res.results as typeof existingOrders));
      }

      const changedOrders = existingOrders.filter(o => o.status !== status);
      if (changedOrders.length === 0) {
        return NextResponse.json({ success: true, unchanged: true, updated: 0 });
      }

      const subscribers = await db.prepare("SELECT user_email FROM notification_subscriptions WHERE stage = ?").bind(status).all();
      const subscribersList = (subscribers.results as { user_email: string }[])
        .map(s => s.user_email)
        .filter(subEmail => subEmail !== userEmail);

      // Pair UPDATE + audit_logs per chunk so partial chunk failure never splits orders from audits
      const PAIR_CHUNK = 45;
      for (let i = 0; i < changedOrders.length; i += PAIR_CHUNK) {
        const chunk = changedOrders.slice(i, i + PAIR_CHUNK);
        const ph = chunk.map(() => '?').join(',');
        const chunkIds = chunk.map(o => o.id);
        const stmts: D1PreparedStatement[] = [
          db.prepare(`UPDATE orders SET status = ? WHERE id IN (${ph})`).bind(status, ...chunkIds),
          ...chunk.map(order =>
            db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'STATUS_CHANGE', ?, ?)")
              .bind(order.id, order.order_number, userEmail, `Status: ${order.status} → ${status}`, JSON.stringify({ from: order.status, to: status }))
          ),
        ];
        await db.batch(stmts);
      }

      if (subscribersList.length > 0) {
        const notifStmts: D1PreparedStatement[] = [];
        if (changedOrders.length > 5) {
          const sample = changedOrders[0];
          for (const subEmail of subscribersList) {
            notifStmts.push(
              db.prepare("INSERT INTO notifications (user_email, order_id, order_number, customer_name, product_name, from_stage, to_stage, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                .bind(subEmail, sample.id, `${changedOrders.length} ITEMS`, 'Bulk Update', `${changedOrders.length} items moved to ${status}`, sample.status, status, userEmail)
            );
          }
        } else {
          for (const order of changedOrders) {
            for (const subEmail of subscribersList) {
              notifStmts.push(
                db.prepare("INSERT INTO notifications (user_email, order_id, order_number, customer_name, product_name, from_stage, to_stage, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                  .bind(subEmail, order.id, order.order_number, order.customer_name, order.product_name, order.status, status, userEmail)
              );
            }
          }
        }
        for (let i = 0; i < notifStmts.length; i += 100) {
          await db.batch(notifStmts.slice(i, i + 100));
        }
      }

      await log.info("Bulk status update successful", { userEmail, count: changedOrders.length });
      return NextResponse.json({ success: true, updated: changedOrders.length });
    }

    if (slug?.[0] === 'status') {
      const parsed = await parseJsonBody<{ id?: unknown; status?: unknown }>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const id = typeof parsed.data?.id === 'string' ? parsed.data.id.trim() : '';
      const status = parsed.data?.status;
      if (!id || typeof status !== 'string' || !ALLOWED_STATUSES.includes(status as typeof ALLOWED_STATUSES[number])) {
        return NextResponse.json({ error: "Invalid input" }, { status: 400 });
      }

      const existing = await db.prepare("SELECT order_number, status, customer_name, product_name FROM orders WHERE id = ?").bind(id).first() as { order_number: string; status: string; customer_name: string; product_name: string } | null;
      if (!existing) {
        return NextResponse.json({ error: "Order not found" }, { status: 404 });
      }

      if (existing.status === status) {
        return NextResponse.json({ success: true, unchanged: true });
      }

      const statements: D1PreparedStatement[] = [
        db.prepare("UPDATE orders SET status = ? WHERE id = ?").bind(status, id),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'STATUS_CHANGE', ?, ?)")
          .bind(id, existing.order_number, userEmail, `Status: ${existing.status} → ${status}`, JSON.stringify({ from: existing.status, to: status })),
      ];

      const subscribers = await db.prepare("SELECT user_email FROM notification_subscriptions WHERE stage = ?").bind(status).all();
      const subscribersList = (subscribers.results as { user_email: string }[]).map(s => s.user_email);

      for (const subEmail of subscribersList) {
        if (subEmail !== userEmail) {
          statements.push(
            db.prepare("INSERT INTO notifications (user_email, order_id, order_number, customer_name, product_name, from_stage, to_stage, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(subEmail, id, existing.order_number, existing.customer_name, existing.product_name, existing.status, status, userEmail)
          );
        }
      }
      for (let i = 0; i < statements.length; i += 100) {
        await db.batch(statements.slice(i, i + 100));
      }

      await log.info("order_status_changed", {
        traceId: generateTraceId(),
        userEmail,
        orderId: id,
        orderNumber: existing.order_number,
        fromStatus: existing.status,
        toStatus: status,
      });

      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'priority') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const scope = body.scope === 'batch' ? 'batch' : 'item';
      const isPriority = body.is_priority ? 1 : 0;
      const hasNote = typeof body.note === 'string';
      const noteText = hasNote ? (body.note as string).slice(0, MAX_TEXT_LEN) : undefined;
      const actorEmail = user?.email || userEmail;

      if (scope === 'item') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) return NextResponse.json({ error: "Missing ID" }, { status: 400 });

        const existing = await db.prepare("SELECT order_number, product_name FROM orders WHERE id = ?").bind(id).first() as { order_number: string; product_name: string } | null;
        if (!existing) return NextResponse.json({ error: "Order not found" }, { status: 404 });

        const setClause = isPriority
          ? "is_priority = 1, priority_by = ?, priority_at = CURRENT_TIMESTAMP"
          : "is_priority = 0, priority_by = NULL, priority_at = NULL";
        const noteClause = hasNote ? ", priority_note = ?" : "";
        const binds: (string | number | null)[] = [
          ...(isPriority ? [actorEmail] : []),
          ...(hasNote ? [noteText ?? ""] : []),
          id,
        ];

        await db.batch([
          db.prepare(`UPDATE orders SET ${setClause}${noteClause} WHERE id = ?`).bind(...binds),
          db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'PRIORITY_CHANGE', ?, ?)")
            .bind(id, existing.order_number, actorEmail, isPriority ? `Priority set on ${existing.product_name}` : `Priority cleared on ${existing.product_name}`, JSON.stringify({ scope: 'item', is_priority: !!isPriority })),
        ]);

        await log.info("priority_changed", { traceId: generateTraceId(), userEmail: actorEmail, scope: 'item', isPriority: !!isPriority, orderId: id, orderNumber: existing.order_number });
        return NextResponse.json({ success: true });
      }

      const orderNumber = typeof body.order_number === 'string' ? body.order_number.trim() : '';
      if (!orderNumber) return NextResponse.json({ error: "Missing order_number" }, { status: 400 });

      const batchExists = await db.prepare("SELECT 1 FROM orders WHERE order_number = ? LIMIT 1").bind(orderNumber).first();
      if (!batchExists) return NextResponse.json({ error: "Batch not found" }, { status: 404 });

      const priorityAt = isPriority ? "CURRENT_TIMESTAMP" : "NULL";
      const noteValue = hasNote ? "?" : "NULL";
      const batchBinds: (string | number | null)[] = [
        orderNumber,
        isPriority,
        isPriority ? actorEmail : null,
        ...(hasNote ? [noteText ?? ""] : []),
      ];

      await db.batch([
        db.prepare(
          `INSERT INTO batch_priorities (order_number, is_priority, priority_by, priority_at, priority_note) VALUES (?, ?, ?, ${priorityAt}, ${noteValue}) ON CONFLICT(order_number) DO UPDATE SET is_priority = excluded.is_priority, priority_by = excluded.priority_by, priority_at = excluded.priority_at${hasNote ? ", priority_note = excluded.priority_note" : ""}`
        ).bind(...batchBinds),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'PRIORITY_CHANGE', ?, ?)")
          .bind(null, orderNumber, actorEmail, isPriority ? "Batch priority set" : "Batch priority cleared", JSON.stringify({ scope: 'batch', is_priority: !!isPriority })),
      ]);

      await log.info("priority_changed", { traceId: generateTraceId(), userEmail: actorEmail, scope: 'batch', isPriority: !!isPriority, orderNumber });
      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'update-notes') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

      const orderNumber = typeof parsed.data?.order_number === 'string' ? parsed.data.order_number.trim() : '';
      const notes = clampText(parsed.data?.notes, MAX_TEXT_LEN);
      if (!orderNumber) return NextResponse.json({ error: "Missing order_number" }, { status: 400 });

      const existing = await db.prepare("SELECT id, notes FROM orders WHERE order_number = ?").bind(orderNumber).first() as { id: string; notes: string } | null;
      if (!existing) return NextResponse.json({ error: "Batch not found" }, { status: 404 });

      await db.batch([
        db.prepare("UPDATE orders SET notes = ? WHERE order_number = ?").bind(notes, orderNumber),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'NOTES_UPDATE', 'Notes updated', ?)")
          .bind(existing.id, orderNumber, userEmail, JSON.stringify({ from: existing.notes, to: notes })),
      ]);

      await log.info("order_notes_updated", {
        traceId: generateTraceId(),
        userEmail,
        orderNumber,
        orderId: existing.id,
      });

      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'update-item') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

      const id = typeof parsed.data?.id === 'string' ? parsed.data.id.trim() : '';
      const rawPrintName = parsed.data?.print_name;
      const rawNotes = parsed.data?.notes;
      if (!id) return NextResponse.json({ error: "Missing ID" }, { status: 400 });
      if (rawPrintName === undefined && rawNotes === undefined) {
        return NextResponse.json({ error: "No fields to update" }, { status: 400 });
      }
      if (rawPrintName !== undefined && rawPrintName !== null && typeof rawPrintName !== 'string') {
        return NextResponse.json({ error: "Invalid print_name" }, { status: 400 });
      }
      if (rawNotes !== undefined && rawNotes !== null && typeof rawNotes !== 'string') {
        return NextResponse.json({ error: "Invalid notes" }, { status: 400 });
      }

      const existing = await db.prepare("SELECT order_number, product_name, customer_name, notes FROM orders WHERE id = ?")
        .bind(id).first() as { order_number: string; product_name: string; customer_name: string; notes: string | null } | null;
      if (!existing) return NextResponse.json({ error: "Order item not found" }, { status: 404 });

      const printNameVal = rawPrintName === undefined ? undefined : (rawPrintName === null ? null : rawPrintName.slice(0, MAX_TEXT_LEN));
      const notesVal = rawNotes === undefined ? undefined : (rawNotes === null ? null : rawNotes.slice(0, MAX_TEXT_LEN));

      const stmts: D1PreparedStatement[] = [];
      if (printNameVal !== undefined && notesVal !== undefined) {
        stmts.push(db.prepare("UPDATE orders SET print_name = ?, notes = ? WHERE id = ?").bind(printNameVal, notesVal, id));
      } else if (printNameVal !== undefined) {
        stmts.push(db.prepare("UPDATE orders SET print_name = ? WHERE id = ?").bind(printNameVal, id));
      } else if (notesVal !== undefined) {
        stmts.push(db.prepare("UPDATE orders SET notes = ? WHERE id = ?").bind(notesVal, id));
      }

      if (notesVal !== undefined) {
        stmts.push(
          db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'NOTES_UPDATE', 'Item notes updated', ?)")
            .bind(id, existing.order_number, userEmail, JSON.stringify({ from: existing.notes, to: notesVal }))
        );
      } else {
        stmts.push(
          db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'ORDER_UPDATE', 'Personalization updated', ?)")
            .bind(id, existing.order_number, userEmail, JSON.stringify({ product_name: existing.product_name, customer_name: existing.customer_name }))
        );
      }

      await db.batch(stmts);
      await log.info("order_item_updated", {
        traceId: generateTraceId(),
        userEmail,
        orderId: id,
        fieldsUpdated: { print_name: printNameVal !== undefined, notes: notesVal !== undefined },
      });
      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'sync') {
      if (user && db) {
        const limited = await isRateLimited(db, req, "wix_sync", 5, 60, false, `user:${user.id}`);
        if (limited) {
          return NextResponse.json({ error: "Sync rate limit reached. Please wait a minute." }, { status: 429 });
        }
      }

      const WIX_API_KEY = process.env.WIX_API_KEY;
      const WIX_SITE_ID = process.env.WIX_SITE_ID;

      if (!WIX_API_KEY || !WIX_SITE_ID) {
        await log.error("Wix Sync failed: Missing credentials", { userEmail });
        return NextResponse.json({ error: "Missing Wix environment variables" }, { status: 500 });
      }

      const syncLockToken = crypto.randomUUID();
      await db.prepare("DELETE FROM app_locks WHERE lock_key = 'wix_sync' AND created_at < datetime('now', '-120 seconds')").run();
      try {
        await db.prepare("INSERT INTO app_locks (lock_key, lock_token) VALUES ('wix_sync', ?)").bind(syncLockToken).run();
      } catch (lockErr: unknown) {
        const lockMsg = lockErr instanceof Error ? lockErr.message : String(lockErr);
        if (/UNIQUE|PRIMARY KEY/i.test(lockMsg)) {
          return NextResponse.json({ error: "A Wix sync is already in progress. Please wait a moment." }, { status: 409 });
        }
        throw lockErr;
      }

      try {
        await log.info("Wix API Sync started", { userEmail });
        let addedCount = 0;
        let skippedCount = 0;
        let cursor: string | null = null;
        const maxPages = 5;
        let pageCount = 0;

        while (pageCount < maxPages) {
          const paging: Record<string, unknown> = { limit: 50 };
          if (cursor) paging.cursor = cursor;

          const wRes = await fetch('https://www.wixapis.com/stores/v2/orders/query', {
            method: 'POST',
            headers: {
              'Authorization': WIX_API_KEY,
              'wix-site-id': WIX_SITE_ID,
              'Content-Type': 'application/json'
            },
            signal: AbortSignal.timeout(15_000),
            body: JSON.stringify({
              query: {
                filter: { "status": "PAID" },
                sort: [{ "field": "number", "order": "DESC" }],
                paging
              }
            })
          });

          if (!wRes.ok) {
            const errText = await wRes.text();
            await log.error("Wix API returned error", { status: wRes.status, body: errText.slice(0, 500), userEmail });
            return NextResponse.json({ error: "Failed to sync with Wix" }, { status: 502 });
          }

          const data = await wRes.json();
          const orders = data.orders || [];
          const orderNumbers = orders
            .map((o: { number?: unknown; _id?: string }) => (o.number ?? o._id)?.toString() || null)
            .filter(Boolean) as string[];
          const existingKeys = await loadExistingKeys(db, orderNumbers);
          const seenKeys = new Set(existingKeys);
          const pageInserts: D1PreparedStatement[] = [];

          for (const order of orders) {
            const orderNumber = (order.number ?? order._id ?? 'UNKNOWN').toString().slice(0, MAX_ORDER_NUM_LEN);
            const contactName = [
              order.billingInfo?.contactDetails?.firstName,
              order.billingInfo?.contactDetails?.lastName,
            ].filter(Boolean).join(' ').trim();
            const customerName = (
              order.billingInfo?.address?.fullName ||
              contactName ||
              "Unknown"
            ).toUpperCase().slice(0, MAX_NAME_LEN);

            for (const item of (order.lineItems || [])) {
              const productName = (item.name || "Product").toUpperCase().slice(0, MAX_NAME_LEN);
              const variant = (item.description || "").trim().toUpperCase().slice(0, MAX_TEXT_LEN);
              const imageUrl = typeof item.image === 'string' && isAllowedImageUrl(item.image) ? item.image.trim() : null;
              const qty = clampQty(item.quantity);
              const orderedAt = order._createdDate || new Date().toISOString();

              const dedupKey = buildDedupKey(orderNumber, customerName, productName, variant, qty);
              if (seenKeys.has(dedupKey)) {
                skippedCount++;
                continue;
              }
              seenKeys.add(dedupKey);

              if (imageUrl) {
                pageInserts.push(
                  db.prepare("INSERT INTO orders (id, order_number, source_order_number, customer_name, product_name, variant, image_url, ordered_at, quantity, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')")
                    .bind(crypto.randomUUID(), orderNumber, orderNumber, customerName, productName, variant, imageUrl, orderedAt, qty)
                );
                addedCount++;
              } else {
                skippedCount++;
              }
            }
          }

          for (let i = 0; i < pageInserts.length; i += 100) {
            await db.batch(pageInserts.slice(i, i + 100));
          }

          pageCount++;
          const pagingMetadata = data.pagingMetadata;
          cursor = pagingMetadata?.next || null;
          if (!cursor) break;
        }

        await log.info("Wix API Sync successful", { userEmail, added: addedCount, skipped: skippedCount, pages: pageCount });
        return NextResponse.json({ success: true, added: addedCount, skipped: skippedCount, pages: pageCount });
      } finally {
        await db.prepare("DELETE FROM app_locks WHERE lock_key = 'wix_sync' AND lock_token = ?").bind(syncLockToken).run().catch(() => {});
      }
    }

    if (slug?.[0] === 'manual') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const order_number = clampText(body?.order_number, MAX_ORDER_NUM_LEN).trim();
      const customer_name = clampText(body?.customer_name, MAX_NAME_LEN).trim();
      const product_name = clampText(body?.product_name, MAX_NAME_LEN).trim();
      const variant = clampText(body?.variant, MAX_TEXT_LEN);

      if (!order_number || !customer_name || !product_name) {
        return NextResponse.json({ error: "order_number, customer_name, and product_name are required" }, { status: 400 });
      }

      const imgs = [body?.image_url, body?.image_url2, body?.image_url3, body?.image_url4].map((u) => {
        if (!u || typeof u !== 'string' || !u.trim()) return null;
        return u.trim();
      });
      for (const img of imgs) {
        if (img && !isAllowedImageUrl(img)) {
          await log.warn("Manual injection rejected: Invalid image URL", { userEmail, order_number, image_url: img });
          return NextResponse.json({ error: "Invalid image URL" }, { status: 400 });
        }
      }

      await log.info("Manual order injection started", { userEmail, order_number, customer_name });

      const qty = clampQty(body?.quantity);
      const isPriority = body?.is_priority ? 1 : 0;
      const printName = typeof body?.print_name === 'string' && body.print_name ? body.print_name.slice(0, MAX_TEXT_LEN) : null;
      const notes = typeof body?.notes === 'string' && body.notes ? body.notes.slice(0, MAX_TEXT_LEN) : null;
      const priorityNote = typeof body?.priority_note === 'string' && body.priority_note ? body.priority_note.slice(0, MAX_TEXT_LEN) : null;
      const newOrderId = crypto.randomUUID();

      await db.batch([
        db.prepare(
          `INSERT INTO orders (id, order_number, customer_name, product_name, variant, image_url, image_url2, image_url3, image_url4, quantity, status, print_name, notes, is_priority, priority_by, priority_at, priority_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED', ?, ?, ?, ?, ${isPriority ? 'CURRENT_TIMESTAMP' : 'NULL'}, ?)`
        ).bind(newOrderId, order_number, customer_name, product_name, variant, imgs[0], imgs[1], imgs[2], imgs[3], qty, printName, notes, isPriority, isPriority ? userEmail : null, priorityNote),
        db.prepare(
          "INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'ORDER_CREATE', 'Manual order created', ?)"
        ).bind(newOrderId, order_number, userEmail, JSON.stringify({ customer_name, product_name, variant, quantity: qty })),
      ]);

      await log.info("Manual order injection successful", { userEmail, order_number });
      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'update') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const id = typeof body?.id === 'string' ? body.id.trim() : '';
      const order_number = clampText(body?.order_number, MAX_ORDER_NUM_LEN).trim();
      const customer_name = clampText(body?.customer_name, MAX_NAME_LEN).trim();
      const product_name = clampText(body?.product_name, MAX_NAME_LEN).trim();
      const variant = clampText(body?.variant, MAX_TEXT_LEN);

      if (!id) return NextResponse.json({ error: "Missing ID" }, { status: 400 });
      if (!order_number || !customer_name || !product_name) {
        return NextResponse.json({ error: "order_number, customer_name, and product_name are required" }, { status: 400 });
      }

      const imgs = [body?.image_url, body?.image_url2, body?.image_url3, body?.image_url4].map((u) => {
        if (!u || typeof u !== 'string' || !u.trim()) return null;
        return u.trim();
      });
      for (const img of imgs) {
        if (img && !isAllowedImageUrl(img)) {
          return NextResponse.json({ error: "Invalid image URL" }, { status: 400 });
        }
      }

      const existing = await db
        .prepare("SELECT is_priority, priority_by, priority_at, image_url, image_url2, image_url3, image_url4 FROM orders WHERE id = ?")
        .bind(id)
        .first() as {
          is_priority: number;
          priority_by: string | null;
          priority_at: string | null;
          image_url: string | null;
          image_url2: string | null;
          image_url3: string | null;
          image_url4: string | null;
        } | null;
      if (!existing) return NextResponse.json({ error: "Order not found" }, { status: 404 });

      await log.info("Order update started", { userEmail, id, order_number });

      const qty = clampQty(body?.quantity);
      const isPriority = body?.is_priority ? 1 : 0;
      const printName = typeof body?.print_name === 'string' && body.print_name ? body.print_name.slice(0, MAX_TEXT_LEN) : null;
      const notes = typeof body?.notes === 'string' && body.notes ? body.notes.slice(0, MAX_TEXT_LEN) : null;
      const priorityNote = typeof body?.priority_note === 'string' && body.priority_note ? body.priority_note.slice(0, MAX_TEXT_LEN) : null;

      let priorityBySql = "NULL";
      let priorityAtSql = "NULL";
      const priorityBinds: string[] = [];
      if (isPriority) {
        if (existing.is_priority && existing.priority_by) {
          priorityBySql = "?";
          priorityBinds.push(existing.priority_by);
          if (existing.priority_at) {
            priorityAtSql = "?";
            priorityBinds.push(existing.priority_at);
          } else {
            priorityAtSql = "CURRENT_TIMESTAMP";
          }
        } else {
          priorityBySql = "?";
          priorityBinds.push(userEmail);
          priorityAtSql = "CURRENT_TIMESTAMP";
        }
      }

      await db.batch([
        db.prepare(
          `UPDATE orders SET order_number = ?, customer_name = ?, product_name = ?, variant = ?, image_url = ?, image_url2 = ?, image_url3 = ?, image_url4 = ?, quantity = ?, print_name = ?, notes = ?, is_priority = ?, priority_by = ${priorityBySql}, priority_at = ${priorityAtSql}, priority_note = ? WHERE id = ?`
        ).bind(order_number, customer_name, product_name, variant, imgs[0], imgs[1], imgs[2], imgs[3], qty, printName, notes, isPriority, ...priorityBinds, priorityNote, id),
        db.prepare(
          "INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'ORDER_UPDATE', 'Order modified', ?)"
        ).bind(id, order_number, userEmail, JSON.stringify({ customer_name, product_name, variant, quantity: qty })),
      ]);

      const nextImgSet = new Set(imgs.filter(Boolean) as string[]);
      const removedUrls = [existing.image_url, existing.image_url2, existing.image_url3, existing.image_url4]
        .filter((u): u is string => Boolean(u && !nextImgSet.has(u)));
      if (removedUrls.length > 0) {
        const bucket = await getBucket().catch(() => null);
        await deleteUnreferencedR2Urls(db, bucket, removedUrls);
      }

      await log.info("Order update successful", { userEmail, id, order_number });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail, slug });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { slug } = await params;

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userRole = user.role;

  if (slug?.[0] === 'delete') {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id')?.trim() || null;
    const orderNumber = searchParams.get('order_number')?.trim() || null;

    if (!id && !orderNumber) {
      return NextResponse.json({ error: "Missing id or order_number" }, { status: 400 });
    }
    if (id && orderNumber) {
      return NextResponse.json({ error: "Specify either id or order_number, not both" }, { status: 400 });
    }

    try {
      const db = await getDB();

      if (id) {
        if (userRole !== 'ADMIN' && userRole !== 'MANAGER') {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }

        const existing = await db
          .prepare("SELECT id, order_number, customer_name, product_name, variant, status, image_url, image_url2, image_url3, image_url4 FROM orders WHERE id = ?")
          .bind(id)
          .first() as {
            id: string;
            order_number: string | null;
            customer_name: string | null;
            product_name: string | null;
            variant: string | null;
            status: string | null;
            image_url: string | null;
            image_url2: string | null;
            image_url3: string | null;
            image_url4: string | null;
          } | null;

        if (!existing) {
          return NextResponse.json({ error: "Order item not found" }, { status: 404 });
        }

        let remainingCount = 0;
        if (existing.order_number) {
          const remaining = await db
            .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE order_number = ? AND id != ?")
            .bind(existing.order_number, id)
            .first() as { cnt: number } | null;
          remainingCount = Number(remaining?.cnt ?? 0);
        }

        const statements: D1PreparedStatement[] = [
          db.prepare("UPDATE audit_logs SET order_id = NULL WHERE order_id = ?").bind(id),
          db.prepare("DELETE FROM notifications WHERE order_id = ?").bind(id),
          db.prepare("DELETE FROM orders WHERE id = ?").bind(id),
        ];
        if (existing.order_number && remainingCount === 0) {
          statements.push(
            db.prepare("DELETE FROM batch_priorities WHERE order_number = ?").bind(existing.order_number)
          );
        }
        statements.push(
          db.prepare(
            "INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, ?, ?, 'ORDER_DELETE', 'Item deleted', ?)"
          ).bind(
            existing.order_number || id,
            user.email,
            JSON.stringify({
              scope: 'item',
              order_number: existing.order_number,
              customer_name: existing.customer_name,
              product_name: existing.product_name,
              variant: existing.variant,
              status: existing.status,
            })
          )
        );

        await db.batch(statements);

        const bucket = await getBucket().catch(() => null);
        await deleteUnreferencedR2Urls(db, bucket, [existing.image_url, existing.image_url2, existing.image_url3, existing.image_url4]);

        await log.info("order_deleted", {
          traceId: generateTraceId(),
          userEmail: user.email,
          userRole,
          orderId: id,
          orderNumber: existing.order_number,
        });

        return NextResponse.json({ success: true, scope: 'item', deletedCount: 1 });
      } else if (orderNumber) {
        if (userRole !== 'ADMIN') {
          return NextResponse.json({ error: "Only administrators can delete an entire batch" }, { status: 403 });
        }

        const ordersToDelete = await db
          .prepare("SELECT id, status, image_url, image_url2, image_url3, image_url4 FROM orders WHERE order_number = ?")
          .bind(orderNumber)
          .all();
        const rows = (ordersToDelete.results || []) as {
          id: string;
          status: string | null;
          image_url: string | null;
          image_url2: string | null;
          image_url3: string | null;
          image_url4: string | null;
        }[];

        if (rows.length === 0) {
          return NextResponse.json({ error: "Batch not found" }, { status: 404 });
        }

        const activeLock = await db
          .prepare("SELECT COUNT(*) AS cnt FROM shipment_locks WHERE order_number = ? AND created_at > datetime('now', '-90 seconds')")
          .bind(orderNumber)
          .first() as { cnt: number } | null;

        if (Number(activeLock?.cnt ?? 0) > 0) {
          return NextResponse.json(
            { error: "A shipping label purchase is currently in progress for this batch. Please retry shortly." },
            { status: 409 }
          );
        }

        const stageBreakdown: Record<string, number> = {};
        const candidateUrls: (string | null)[] = [];
        for (const r of rows) {
          const st = r.status || 'UNKNOWN';
          stageBreakdown[st] = (stageBreakdown[st] || 0) + 1;
          candidateUrls.push(r.image_url, r.image_url2, r.image_url3, r.image_url4);
        }

        await db.batch([
          db.prepare("UPDATE audit_logs SET order_id = NULL WHERE order_id IN (SELECT id FROM orders WHERE order_number = ?)").bind(orderNumber),
          db.prepare("DELETE FROM notifications WHERE order_number = ?").bind(orderNumber),
          db.prepare("DELETE FROM batch_priorities WHERE order_number = ?").bind(orderNumber),
          db.prepare("DELETE FROM orders WHERE order_number = ?").bind(orderNumber),
          db.prepare(
            "INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, ?, ?, 'ORDER_DELETE', ?, ?)"
          ).bind(
            orderNumber,
            user.email,
            `Batch deleted (${rows.length} items)`,
            JSON.stringify({
              scope: 'batch',
              order_number: orderNumber,
              count: rows.length,
              stages: stageBreakdown,
            })
          ),
        ]);

        const bucket = await getBucket().catch(() => null);
        await deleteUnreferencedR2Urls(db, bucket, candidateUrls);

        await log.info("orders_deleted_by_number", {
          traceId: generateTraceId(),
          userEmail: user.email,
          userRole,
          orderNumber,
          countDeleted: rows.length,
          stages: stageBreakdown,
        });

        return NextResponse.json({ success: true, scope: 'batch', deletedCount: rows.length });
      }
    } catch (e: unknown) {
      return sanitizeError(e, { userEmail: user.email, slug, orderId: id, orderNumber });
    }
  }

  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}
