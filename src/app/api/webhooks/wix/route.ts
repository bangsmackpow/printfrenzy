import { NextRequest, NextResponse } from 'next/server';
import { log } from '@/utils/logger';
import { isRateLimited } from '@/utils/rateLimiter';
import { sanitizeError as sharedSanitizeError } from '@/utils/sanitizeError';
import { getDB } from '@/utils/cloudflare';

const MAX_WEBHOOK_BYTES = 1024 * 1024; // 1MB
const MAX_LINE_ITEMS = 500;

const sanitizeError = (e: unknown) =>
  sharedSanitizeError(e, 'Wix webhook error', { route: '/api/webhooks/wix' });

function getClientIp(req: NextRequest): string {
  return req.headers.get('cf-connecting-ip')
    || (req.headers.get('x-forwarded-for') || '').split(',')[0]?.trim()
    || 'unknown';
}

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

// Constant-time comparison for byte arrays
function constantTimeCompare(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function verifyWixSignature(payload: string, signature: string, secret: string): Promise<boolean> {
  try {
    const eqIdx = signature.indexOf('=');
    if (eqIdx === -1) return false;
    const algorithm = signature.slice(0, eqIdx).trim().toLowerCase();
    const hash = signature.slice(eqIdx + 1).trim().toLowerCase();
    if (algorithm !== 'sha256' || !/^[0-9a-f]{64}$/.test(hash)) return false;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const signatureBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
    const computedHash = Array.from(new Uint8Array(signatureBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');

    return constantTimeCompare(encoder.encode(computedHash), encoder.encode(hash));
  } catch {
    return false;
  }
}

async function readBodyWithByteLimit(req: NextRequest, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLength = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false };
  }

  if (!req.body) {
    return { ok: true, text: '' };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { ok: false };
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder('utf-8', { fatal: false }).decode(combined) };
}

export async function POST(req: NextRequest) {
  const WIX_WEBHOOK_SECRET = process.env.WIX_WEBHOOK_SECRET;
  if (!WIX_WEBHOOK_SECRET) {
    await log.error("Wix webhook: Webhook not configured", { missingEnv: "WIX_WEBHOOK_SECRET" });
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const clientIp = getClientIp(req);
  const signature = req.headers.get('x-wix-signature');
  if (!signature) {
    await log.warn("Wix webhook: Missing signature", { ip: clientIp });
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  const bodyResult = await readBodyWithByteLimit(req, MAX_WEBHOOK_BYTES);
  if (!bodyResult.ok) {
    await log.warn("Wix webhook: Payload too large", { ip: clientIp });
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  const rawBody = bodyResult.text;
  if (!(await verifyWixSignature(rawBody, signature, WIX_WEBHOOK_SECRET))) {
    await log.warn("Wix webhook: Invalid signature (potential tampering)", { ip: clientIp });
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  try {
    const db = await getDB();
    if (db) {
      const limited = await isRateLimited(db, req, "wix_webhook", 60, 60);
      if (limited) {
        return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
      }
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const instance = payload?.instance as Record<string, unknown> | undefined;
    const eventType = (payload?.eventType || instance?.eventType) as string | undefined;

    if (eventType !== 'wixstores:order' && eventType !== 'wixstores:order-created') {
      await log.info("Wix webhook: Ignored non-order event", { eventType });
      return NextResponse.json({ success: true, message: "Ignored non-order event" });
    }

    const payloadId = typeof payload?.id === 'string' ? payload.id
      : typeof payload?.eventId === 'string' ? payload.eventId
      : await sha256Hex(rawBody);

    const claim = await db
      .prepare("INSERT OR IGNORE INTO webhook_events (event_id) VALUES (?)")
      .bind(payloadId)
      .run();
    if ((claim.meta?.changes ?? 0) === 0) {
      await log.info("Wix webhook: Duplicate/replayed event skipped", { eventId: payloadId, eventType });
      return NextResponse.json({ success: true, duplicate: true });
    }
    if (Math.random() < 0.05) {
      try {
        await db.prepare("DELETE FROM webhook_events WHERE received_at < datetime('now', '-30 days')").run();
      } catch {
        // best-effort prune
      }
    }

    const dataObj = payload?.data as Record<string, unknown> | undefined;
    const nestedData = dataObj?.data as Record<string, unknown> | undefined;
    const order = (nestedData?.order || dataObj?.order) as {
      number?: unknown;
      _id?: unknown;
      _createdDate?: string;
      billingInfo?: {
        contactDetails?: { firstName?: string; lastName?: string };
        address?: { fullName?: string };
      };
      lineItems?: unknown;
    } | undefined;
    if (!order) {
      await log.warn("Wix webhook: Invalid payload", { eventType });
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const lineItems = Array.isArray(order.lineItems) ? order.lineItems.slice(0, MAX_LINE_ITEMS) : [];
    const orderNumber = String(order.number ?? order._id ?? "UNKNOWN");
    const contactName = [
      order.billingInfo?.contactDetails?.firstName,
      order.billingInfo?.contactDetails?.lastName,
    ].filter(Boolean).join(' ').trim();
    const customerName = (
      order.billingInfo?.address?.fullName ||
      contactName ||
      "Unknown"
    ).toUpperCase();

    const existingRes = await db.prepare(
      "SELECT customer_name, product_name, variant, quantity FROM orders WHERE order_number = ? OR source_order_number = ?"
    ).bind(orderNumber, orderNumber).all();

    const existingKeys = new Set(
      ((existingRes.results || []) as { customer_name: string; product_name: string; variant: string; quantity: number }[])
        .map((r) => `${r.customer_name}||${r.product_name}||${r.variant || ''}||${r.quantity}`.toUpperCase())
    );

    let addedCount = 0;
    let skippedCount = 0;
    const inserts: D1PreparedStatement[] = [];

    for (const rawItem of lineItems) {
      if (!rawItem || typeof rawItem !== 'object') {
        skippedCount++;
        continue;
      }
      const item = rawItem as { name?: unknown; description?: unknown; image?: unknown; quantity?: unknown };
      const productName = (typeof item.name === 'string' && item.name ? item.name : "Product").toUpperCase();
      const variant = (typeof item.description === 'string' ? item.description : "").trim().toUpperCase();
      const rawImage = typeof item.image === 'string' && isAllowedImageUrl(item.image) ? item.image.trim() : null;
      const qtyNum = Number(item.quantity);
      const qty = Number.isInteger(qtyNum) && qtyNum > 0 && qtyNum <= 10000 ? qtyNum : 1;
      const orderedAt = typeof order._createdDate === 'string' && order._createdDate ? order._createdDate : new Date().toISOString();

      const dedupKey = `${customerName}||${productName}||${variant}||${qty}`.toUpperCase();
      if (existingKeys.has(dedupKey)) {
        skippedCount++;
        continue;
      }
      existingKeys.add(dedupKey);

      if (rawImage) {
        inserts.push(db.prepare(
          "INSERT INTO orders (id, order_number, source_order_number, customer_name, product_name, variant, image_url, ordered_at, quantity, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')"
        ).bind(
          crypto.randomUUID(),
          orderNumber,
          orderNumber,
          customerName,
          productName,
          variant,
          rawImage,
          orderedAt,
          qty
        ));
        addedCount++;
      } else {
        skippedCount++;
      }
    }

    for (let i = 0; i < inserts.length; i += 100) {
      await db.batch(inserts.slice(i, i + 100));
    }

    await log.info("Wix webhook processed", { orderNumber, added: addedCount, skipped: skippedCount, eventType });

    return NextResponse.json({
      success: true,
      added: addedCount,
      skipped: skippedCount,
      order_number: orderNumber
    });
  } catch (e: unknown) {
    return sanitizeError(e);
  }
}
