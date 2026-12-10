import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { isRateLimited } from "@/utils/rateLimiter";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";

export const runtime = 'edge';

const ALLOWED_STATUSES = ['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION', 'COMPLETED', 'ARCHIVED'] as const;
const MAX_BULK_IDS = 500;
const MAX_CSV_SIZE = 5 * 1024 * 1024;
const MAX_CSV_RECORDS = 10000;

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
  
  // Accurately split lines by newline, ignoring newlines inside quotes
  let currentLine = "";
  let inQuotes = false;
  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    if (char === '"') {
      inQuotes = !inQuotes;
      currentLine += char;
    } else if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && cleanText[i + 1] === '\n') {
        i++; // skip the \n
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
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        // Handle escaped quotes: "" inside a quoted field
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++; // skip next quote
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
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
  const orderNumber = record['order number'] || record['order id'] || record['order_number'] || null;
  const customerName = record['customer name'] || record['billing name'] || record['customer_name'] || 'Unknown';
  const productName = record['product name'] || record['lineitem name'] || record['product_name'] || 'Product';
  const variant = (record['product variant'] || record['lineitem options'] || record['variant'] || '').trim();
  let imageUrl = record['product image url'] || record['product image'] || record['lineitem image url'] || record['image_url'] || null;
  const orderedAt = record['date'] || record['ordered_at'] || null;
  const quantity = parseInt(record['quantity'] || '1', 10) || 1;

  if (imageUrl) {
    const trimmed = imageUrl.trim().toLowerCase();
    if (trimmed === 'unknown' || trimmed === 'none' || trimmed === 'n/a' || trimmed === 'null') {
      imageUrl = null;
    }
  }

  if (!imageUrl) {
    // Fallback: search all columns for any image or Wix image URL
    for (const key of Object.keys(record)) {
      const val = record[key];
      if (typeof val === 'string' && val) {
        // Find matches for HTTP/HTTPS or wix:image:// URLs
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
    // If the imageUrl is part of the variant string, remove it to keep the variant text clean in the UI.
    cleanedVariant = cleanedVariant.replace(imageUrl, '').trim();
    // Remove trailing labels like "Upload design: ", "Upload Artwork: ", "Design: ", etc., if they are now empty
    cleanedVariant = cleanedVariant.replace(/(?:Upload\s+)?(?:design|artwork|file|image|photo)s?(?:\s*file)?\s*:\s*(?=[,;]|$)/gi, '');
    // Clean up trailing/leading commas, semicolons, and spaces
    cleanedVariant = cleanedVariant.replace(/^[,;\s]+|[,;\s]+$/g, '').replace(/,\s*,/g, ',').replace(/;\s*;/g, ';').trim();
  }

  return { orderNumber, customerName, productName, variant: cleanedVariant, imageUrl, orderedAt, quantity };
}

function buildDedupKey(orderNumber: string | null, customerName: string, productName: string, variant: string, quantity: number): string {
  return [orderNumber || '', customerName, productName, variant, quantity]
    .map(v => String(v).trim().toLowerCase())
    .join('||');
}

async function loadExistingKeys(db: D1Database, orderNumbers: (string | null)[]): Promise<Set<string>> {
  const keys = new Set<string>();
  const distinct = Array.from(new Set(orderNumbers.filter((n): n is string => Boolean(n && n.trim()))));
  // D1 caps bound parameters at 100 per query. The IN(...) clause appears twice
  // (order_number OR source_order_number), so N order numbers consume 2N binds.
  // Chunk small enough to stay well under the cap regardless of file size.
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
  const db = (process.env as unknown as { DB: D1Database }).DB;

  if (slug?.[0] === 'details') {
    const orderNumber = searchParams.get('order_number');
    const batchSelect = `o.*, COALESCE(bp.is_priority, 0) AS batch_is_priority, bp.priority_by AS batch_priority_by, bp.priority_at AS batch_priority_at, bp.priority_note AS batch_priority_note`;
    const batchJoin = `FROM orders o LEFT JOIN batch_priorities bp ON bp.order_number = o.order_number`;
    try {
      if (orderNumber) {
        const results = await db.prepare(`SELECT ${batchSelect} ${batchJoin} WHERE o.order_number = ? ORDER BY o.customer_name ASC`).bind(orderNumber).all();
        return NextResponse.json(results.results);
      } else {
        const results = await db.prepare(`SELECT ${batchSelect} ${batchJoin} WHERE o.status = 'PRINTING' ORDER BY o.order_number DESC, o.customer_name ASC LIMIT 1000`).all();
        return NextResponse.json(results.results);
      }
    } catch (e: unknown) { return sanitizeError(e, { slug, orderNumber }); }
  }

  if (slug?.[0] === 'single') {
    const id = searchParams.get('id');
    try {
      if (!id) return NextResponse.json({ error: "Missing ID" }, { status: 400 });
      const result = await db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first();
      if (!result) return NextResponse.json({ error: "Order not found" }, { status: 404 });
      return NextResponse.json(result);
    } catch (e: unknown) { return sanitizeError(e, { slug, id }); }
  }

  try {
    const results = await db.prepare(
      `SELECT o.id, o.order_number, o.customer_name, o.product_name, o.variant, o.quantity,
              o.image_url, o.image_url2, o.image_url3, o.image_url4, o.status, o.created_at,
              o.notes, o.print_name, o.is_priority, o.priority_by, o.priority_at, o.priority_note,
              COALESCE(bp.is_priority, 0) AS batch_is_priority,
              bp.priority_by AS batch_priority_by,
              bp.priority_at AS batch_priority_at,
              bp.priority_note AS batch_priority_note
       FROM orders o
       LEFT JOIN batch_priorities bp ON bp.order_number = o.order_number
       ORDER BY o.created_at DESC
       LIMIT 2000`
    ).all();
    return NextResponse.json(results.results);
  } catch (e: unknown) { return sanitizeError(e, { slug }); }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const db = (process.env as unknown as { DB: D1Database }).DB;

  const apiKey = req.headers.get("x-api-key");
  const validApiKey = process.env.API_IMPORT_KEY;

  // H5: a session must still map to a live account, so deleted users lose write access
  // immediately instead of at token expiry. The import API-key path stays sessionless.
  const user = await getCurrentUser();
  const importViaApiKey = slug?.[0] === 'import' && !!apiKey && !!validApiKey && (await constantTimeSecretMatch(apiKey, validApiKey));
  const authorized = !!user || importViaApiKey;

  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (importViaApiKey && db) {
    const limited = await isRateLimited(db, req, "import_api_key", 20, 60);
    if (limited) {
      return NextResponse.json({ error: "Too many import requests" }, { status: 429 });
    }
  }

  const userEmail = user?.email || "API_IMPORT";

  if (slug?.[0] === 'import' && slug?.[1] === 'preview') {
    // NEW: preview a CSV, flag rows already in the queue, return checkable line items
    try {
      const formData = await req.formData();
      const file = formData.get('file') as File;
      if (!file) {
        await log.warn("CSV Import preview failed: No file", { user: userEmail });
        return NextResponse.json({ error: "No file" }, { status: 400 });
      }
      if (file.size > MAX_CSV_SIZE) {
        await log.warn("CSV Import preview rejected: File too large", { user: userEmail, size: file.size });
        return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
      }

      const text = await file.text();
      const records = parseCSV(text);

      if (records.length > MAX_CSV_RECORDS) {
        await log.warn("CSV Import preview rejected: Too many records", { user: userEmail, count: records.length });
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

      await log.info("CSV Import preview generated", { user: userEmail, filename: file.name, total: flagged.length, duplicateCount });
      return NextResponse.json({ rows: flagged, total: flagged.length, duplicateCount });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }

  if (slug?.[0] === 'import' && slug?.[1] === 'select') {
    // NEW: import only the user-selected line items as a single batch, skipping duplicates
    try {
      const body = await req.json();
      const batchName = (body.batch_name || "").trim();
      const rows: SelectedImportRow[] = Array.isArray(body.rows) ? (body.rows as SelectedImportRow[]) : [];

      if (rows.length === 0) {
        await log.warn("CSV Import failed: No rows selected", { user: userEmail });
        return NextResponse.json({ error: "No rows selected" }, { status: 400 });
      }
      if (rows.length > MAX_CSV_RECORDS) {
        return NextResponse.json({ error: `Too many records (max ${MAX_CSV_RECORDS})` }, { status: 400 });
      }

      await log.info("CSV Import started", { user: userEmail, count: rows.length, batchName });

      const orderNumber = batchName || `IMPORT-${Date.now()}`;
      const existingKeys = await loadExistingKeys(db, rows.map((r) => r.orderNumber || null));

      let count = 0;
      let skipped = 0;
      const importInserts: D1PreparedStatement[] = [];
      const seenKeys = new Set(existingKeys);

      for (const row of rows) {
        const orderNo = row.orderNumber || null;
        const customerName = row.customerName || 'Unknown';
        const productName = row.productName || 'Product';
        const variant = (row.variant || '').trim();
        const imageUrl = typeof row.imageUrl === 'string' && row.imageUrl.trim() && isAllowedImageUrl(row.imageUrl)
          ? row.imageUrl.trim()
          : null;
        const orderedAt = row.orderedAt || null;
        const qty = parseInt(String(row.quantity), 10) || 1;

        const key = buildDedupKey(orderNo, customerName, productName, variant, qty);
        if (seenKeys.has(key)) {
          skipped++;
          continue;
        }
        seenKeys.add(key);

        importInserts.push(db.prepare("INSERT INTO orders (id, order_number, source_order_number, customer_name, product_name, variant, image_url, ordered_at, quantity, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')")
          .bind(crypto.randomUUID(), orderNumber, orderNo, customerName, productName, variant, imageUrl, orderedAt, qty));
        count++;
      }

      for (let i = 0; i < importInserts.length; i += 100) {
        await db.batch(importInserts.slice(i, i + 100));
      }

      await log.info("CSV Import successful", { user: userEmail, imported: count, total: rows.length, skipped });
      return NextResponse.json({ count, skipped });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }

  if (slug?.[0] === 'import' && slug?.length === 1) {
    try {
        const formData = await req.formData();
        const file = formData.get('file') as File;
        const batchName = ((formData.get('batch_name') as string) || "").trim();

        if (!file) {
          await log.warn("CSV Import failed: No file", { user: userEmail });
          return NextResponse.json({ error: "No file" }, { status: 400 });
        }

        await log.info("CSV Import started", { user: userEmail, filename: file.name, size: file.size, batchName });

        if (file.size > MAX_CSV_SIZE) {
          await log.warn("CSV Import rejected: File too large", { user: userEmail, size: file.size });
          return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
        }

        const text = await file.text();
        const records = parseCSV(text);

        if (records.length > MAX_CSV_RECORDS) {
          await log.warn("CSV Import rejected: Too many records", { user: userEmail, count: records.length });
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

        await log.info("CSV Import successful", { user: userEmail, imported: count, total: records.length, skipped });
        return NextResponse.json({ count, skipped });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }


  if (slug?.[0] === 'bulk-status') {
    try {
      const { orderIds, status } = await req.json();
      if (!Array.isArray(orderIds) || orderIds.length === 0) return NextResponse.json({ error: "Invalid orderIds" }, { status: 400 });
      
      await log.info("Bulk status update started", { user: userEmail, count: orderIds.length, targetStatus: status });

      if (orderIds.length > MAX_BULK_IDS) return NextResponse.json({ error: `Too many items (max ${MAX_BULK_IDS})` }, { status: 400 });
      if (!ALLOWED_STATUSES.includes(status as typeof ALLOWED_STATUSES[number])) return NextResponse.json({ error: "Invalid status" }, { status: 400 });

      // D1 caps bind parameters at ~100 per statement, so a single IN(...) over up to
      // MAX_BULK_IDS (500) ids throws `too many SQL variables`. Dedupe + chunk the id
      // lists so both the SELECT and each UPDATE stay under the bind limit.
      const uniqueIds = Array.from(new Set((orderIds as unknown[]).map(String)));
      const IN_CHUNK = 45; // status param + id params stays well under 100

      const existingOrders: { id: string; order_number: string; customer_name: string; product_name: string; status: string }[] = [];
      for (let i = 0; i < uniqueIds.length; i += IN_CHUNK) {
        const chunk = uniqueIds.slice(i, i + IN_CHUNK);
        const ph = chunk.map(() => '?').join(',');
        const res = await db.prepare(`SELECT id, order_number, customer_name, product_name, status FROM orders WHERE id IN (${ph})`).bind(...chunk).all();
        existingOrders.push(...(res.results as typeof existingOrders));
      }

      const subscribers = await db.prepare("SELECT user_email FROM notification_subscriptions WHERE stage = ?").bind(status).all();
      const subscribersList = (subscribers.results as { user_email: string }[]).map(s => s.user_email);

      const statements: D1PreparedStatement[] = [];
      for (let i = 0; i < uniqueIds.length; i += IN_CHUNK) {
        const chunk = uniqueIds.slice(i, i + IN_CHUNK);
        const ph = chunk.map(() => '?').join(',');
        statements.push(db.prepare(`UPDATE orders SET status = ? WHERE id IN (${ph})`).bind(status, ...chunk));
      }

      for (const order of existingOrders) {
        statements.push(db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'STATUS_CHANGE', ?, ?)")
          .bind(order.id, order.order_number, userEmail, `Status: ${order.status} → ${status}`, JSON.stringify({ from: order.status, to: status })));
        
        for (const subEmail of subscribersList) {
          if (subEmail !== userEmail) {
            statements.push(db.prepare("INSERT INTO notifications (user_email, order_id, order_number, customer_name, product_name, from_stage, to_stage, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(subEmail, order.id, order.order_number, order.customer_name, order.product_name, order.status, status, userEmail));
          }
        }
      }
      for (let i = 0; i < statements.length; i += 100) {
        await db.batch(statements.slice(i, i + 100));
      }
      
      await log.info("Bulk status update successful", { user: userEmail, count: orderIds.length });
      return NextResponse.json({ success: true });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }

  if (slug?.[0] === 'status') {
    let id: string | undefined;
    try {
      const body = await req.json();
      id = typeof body?.id === 'string' ? body.id.trim() : '';
      const status = body?.status;
      if (!id || !ALLOWED_STATUSES.includes(status as typeof ALLOWED_STATUSES[number])) {
        return NextResponse.json({ error: "Invalid input" }, { status: 400 });
      }

      const existing = await db.prepare("SELECT order_number, status, customer_name, product_name FROM orders WHERE id = ?").bind(id).first() as { order_number: string; status: string; customer_name: string; product_name: string } | null;
      if (!existing) {
        return NextResponse.json({ error: "Order not found" }, { status: 404 });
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
          statements.push(db.prepare("INSERT INTO notifications (user_email, order_id, order_number, customer_name, product_name, from_stage, to_stage, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(subEmail, id, existing.order_number, existing.customer_name, existing.product_name, existing.status, status, userEmail));
        }
      }
      await db.batch(statements);

      await log.info("order_status_changed", {
        traceId: generateTraceId(),
        userEmail,
        orderId: id,
        orderNumber: existing.order_number,
        fromStatus: existing.status,
        toStatus: status,
      });

      return NextResponse.json({ success: true });
    } catch (e: unknown) {
      return sanitizeError(e, { user: userEmail, orderId: id, slug });
    }
  }

  if (slug?.[0] === 'priority') {
    try {
      const body = await req.json();
      const scope = body.scope === 'batch' ? 'batch' : 'item';
      const isPriority = body.is_priority ? 1 : 0;
      const hasNote = typeof body.note === 'string';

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
          ...(hasNote ? [body.note as string] : []),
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

      // scope === 'batch'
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
        ...(hasNote ? [body.note as string] : []),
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
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }

  if (slug?.[0] === 'update-notes') {
    let orderNumber: string | undefined;
    try {
      const body = await req.json();
      orderNumber = typeof body?.order_number === 'string' ? body.order_number.trim() : '';
      const notes = typeof body?.notes === 'string' ? body.notes : '';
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
    } catch (e: unknown) {
      return sanitizeError(e, { user: userEmail, orderNumber, slug });
    }
  }

  if (slug?.[0] === 'update-item') {
    let id: string | undefined;
    try {
      const body = await req.json();
      id = typeof body?.id === 'string' ? body.id.trim() : '';
      const { print_name, notes } = body;
      if (!id) return NextResponse.json({ error: "Missing ID" }, { status: 400 });

      if (print_name !== undefined && notes !== undefined) {
        await db.prepare("UPDATE orders SET print_name = ?, notes = ? WHERE id = ?").bind(print_name ?? null, notes ?? null, id).run();
      } else if (print_name !== undefined) {
        await db.prepare("UPDATE orders SET print_name = ? WHERE id = ?").bind(print_name ?? null, id).run();
      } else if (notes !== undefined) {
        await db.prepare("UPDATE orders SET notes = ? WHERE id = ?").bind(notes ?? null, id).run();
      }
      await log.info("order_item_updated", {
        traceId: generateTraceId(),
        userEmail,
        orderId: id,
        fieldsUpdated: { print_name: print_name !== undefined, notes: notes !== undefined },
      });
      return NextResponse.json({ success: true });
    } catch (e: unknown) {
      return sanitizeError(e, { user: userEmail, orderId: id, slug });
    }
  }

  if (slug?.[0] === 'sync') {
    const WIX_API_KEY = process.env.WIX_API_KEY;
    const WIX_SITE_ID = process.env.WIX_SITE_ID;

    if (!WIX_API_KEY || !WIX_SITE_ID) {
      await log.error("Wix Sync failed: Missing credentials", { user: userEmail });
      return NextResponse.json({ error: "Missing Wix environment variables" }, { status: 500 });
    }

    try {
        await log.info("Wix API Sync started", { user: userEmail });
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
                await log.error("Wix API returned error", { status: wRes.status, body: errText, user: userEmail });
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
                const orderNumber = (order.number ?? order._id ?? 'UNKNOWN').toString();
                const contactName = [
                  order.billingInfo?.contactDetails?.firstName,
                  order.billingInfo?.contactDetails?.lastName,
                ].filter(Boolean).join(' ').trim();
                const customerName = (
                  order.billingInfo?.address?.fullName ||
                  contactName ||
                  "Unknown"
                ).toUpperCase();

                for (const item of (order.lineItems || [])) {
                    const productName = (item.name || "Product").toUpperCase();
                    const variant = (item.description || "").trim().toUpperCase();
                    const imageUrl = typeof item.image === 'string' && isAllowedImageUrl(item.image) ? item.image.trim() : null;
                    const qty = Number(item.quantity) > 0 ? Number(item.quantity) : 1;
                    const orderedAt = order._createdDate || new Date().toISOString();

                    const dedupKey = buildDedupKey(orderNumber, customerName, productName, variant, qty);
                    if (seenKeys.has(dedupKey)) {
                        skippedCount++;
                        continue;
                    }
                    seenKeys.add(dedupKey);

                    if (imageUrl) {
                        pageInserts.push(db.prepare("INSERT INTO orders (id, order_number, source_order_number, customer_name, product_name, variant, image_url, ordered_at, quantity, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')")
                            .bind(crypto.randomUUID(), orderNumber, orderNumber, customerName, productName, variant, imageUrl, orderedAt, qty));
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

        await log.info("Wix API Sync successful", { user: userEmail, added: addedCount, skipped: skippedCount, pages: pageCount });
        return NextResponse.json({ success: true, added: addedCount, skipped: skippedCount, pages: pageCount });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }

  if (slug?.[0] === 'manual') {
    try {
      const body = await req.json();
      const order_number = typeof body?.order_number === 'string' ? body.order_number.trim() : '';
      const customer_name = typeof body?.customer_name === 'string' ? body.customer_name.trim() : '';
      const product_name = typeof body?.product_name === 'string' ? body.product_name.trim() : '';
      const variant = typeof body?.variant === 'string' ? body.variant : '';

      if (!order_number || !customer_name || !product_name) {
        return NextResponse.json({ error: "order_number, customer_name, and product_name are required" }, { status: 400 });
      }

      const imgs = [body?.image_url, body?.image_url2, body?.image_url3, body?.image_url4].map((u) => {
        if (!u || typeof u !== 'string' || !u.trim()) return null;
        return u.trim();
      });
      for (const img of imgs) {
        if (img && !isAllowedImageUrl(img)) {
          await log.warn("Manual injection rejected: Invalid image URL", { user: userEmail, order_number, image_url: img });
          return NextResponse.json({ error: "Invalid image URL" }, { status: 400 });
        }
      }

      await log.info("Manual order injection started", { user: userEmail, order_number, customer_name });

      const qty = typeof body?.quantity === 'number' && Number.isFinite(body.quantity) && body.quantity > 0 ? body.quantity : 1;
      const isPriority = body?.is_priority ? 1 : 0;
      const printName = typeof body?.print_name === 'string' && body.print_name ? body.print_name : null;
      const notes = typeof body?.notes === 'string' && body.notes ? body.notes : null;
      const priorityNote = typeof body?.priority_note === 'string' && body.priority_note ? body.priority_note : null;

      await db.prepare(
        `INSERT INTO orders (id, order_number, customer_name, product_name, variant, image_url, image_url2, image_url3, image_url4, quantity, status, print_name, notes, is_priority, priority_by, priority_at, priority_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED', ?, ?, ?, ?, ${isPriority ? 'CURRENT_TIMESTAMP' : 'NULL'}, ?)`
      )
        .bind(crypto.randomUUID(), order_number, customer_name, product_name, variant, imgs[0], imgs[1], imgs[2], imgs[3], qty, printName, notes, isPriority, isPriority ? userEmail : null, priorityNote).run();

      await log.info("Manual order injection successful", { user: userEmail, order_number });
      return NextResponse.json({ success: true });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }

  if (slug?.[0] === 'update') {
    try {
      const body = await req.json();
      const id = typeof body?.id === 'string' ? body.id.trim() : '';
      const order_number = typeof body?.order_number === 'string' ? body.order_number.trim() : '';
      const customer_name = typeof body?.customer_name === 'string' ? body.customer_name.trim() : '';
      const product_name = typeof body?.product_name === 'string' ? body.product_name.trim() : '';
      const variant = typeof body?.variant === 'string' ? body.variant : '';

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
        .prepare("SELECT is_priority, priority_by, priority_at FROM orders WHERE id = ?")
        .bind(id)
        .first() as { is_priority: number; priority_by: string | null; priority_at: string | null } | null;
      if (!existing) return NextResponse.json({ error: "Order not found" }, { status: 404 });

      await log.info("Order update started", { user: userEmail, id, order_number });

      const qty = typeof body?.quantity === 'number' && Number.isFinite(body.quantity) && body.quantity > 0 ? body.quantity : 1;
      const isPriority = body?.is_priority ? 1 : 0;
      const printName = typeof body?.print_name === 'string' && body.print_name ? body.print_name : null;
      const notes = typeof body?.notes === 'string' && body.notes ? body.notes : null;
      const priorityNote = typeof body?.priority_note === 'string' && body.priority_note ? body.priority_note : null;

      // Preserve existing priority_by / priority_at if item was already priority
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

      await log.info("Order update successful", { user: userEmail, id, order_number });
      return NextResponse.json({ success: true });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail, slug }); }
  }


  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const db = (process.env as unknown as { DB: D1Database }).DB;

  // H5: single live-D1 check so deleted/demoted staff lose access immediately.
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
      if (id) {
        if (userRole !== 'ADMIN' && userRole !== 'MANAGER') {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }

        const existing = await db
          .prepare("SELECT id, order_number, customer_name, product_name, variant, status FROM orders WHERE id = ?")
          .bind(id)
          .first() as {
            id: string;
            order_number: string | null;
            customer_name: string | null;
            product_name: string | null;
            variant: string | null;
            status: string | null;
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
          .prepare("SELECT id, status FROM orders WHERE order_number = ?")
          .bind(orderNumber)
          .all();
        const rows = (ordersToDelete.results || []) as { id: string; status: string | null }[];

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
        for (const r of rows) {
          const st = r.status || 'UNKNOWN';
          stageBreakdown[st] = (stageBreakdown[st] || 0) + 1;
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
      return sanitizeError(e, { user: user.email, slug, orderId: id, orderNumber });
    }
  }

  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}
