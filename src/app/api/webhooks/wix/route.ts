import { NextRequest, NextResponse } from 'next/server';
import { log } from '@/utils/logger';
import { isRateLimited } from '@/utils/rateLimiter';
import { generateTraceId } from '@/utils/trace';

export const runtime = 'edge';

const MAX_WEBHOOK_BYTES = 1024 * 1024; // 1MB

async function sanitizeError(e: unknown): Promise<NextResponse> {
  const traceId = generateTraceId();
  const message = e instanceof Error ? e.message : "Unknown";
  await log.error("Wix webhook error", { traceId, error: message });
  return NextResponse.json({ error: "Internal server error", traceId }, { status: 500 });
}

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

// Constant-time comparison for strings/buffers
function constantTimeCompare(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}

async function verifyWixSignature(payload: string, signature: string, secret: string): Promise<boolean> {
  try {
    const [algorithm, hash] = signature.split('=');
    if (algorithm !== 'sha256' || !hash) return false;

    const encoder = new TextEncoder();
    const keyData = encoder.encode(secret);
    const data = encoder.encode(payload);

    const key = await crypto.subtle.importKey(
      'raw',
      keyData,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const signatureBuffer = await crypto.subtle.sign('HMAC', key, data);
    const computedHash = Array.from(new Uint8Array(signatureBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');

    const computedBuffer = encoder.encode(computedHash);
    const receivedBuffer = encoder.encode(hash);

    return constantTimeCompare(computedBuffer, receivedBuffer);
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const WIX_WEBHOOK_SECRET = process.env.WIX_WEBHOOK_SECRET;
  if (!WIX_WEBHOOK_SECRET) {
    await log.error("Wix webhook: Webhook not configured", { missingEnv: "WIX_WEBHOOK_SECRET" });
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const db = (process.env as unknown as { DB: D1Database }).DB;
  if (db) {
    const limited = await isRateLimited(db, req, "wix_webhook", 60, 60);
    if (limited) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }
  }

  const clientIp = getClientIp(req);
  const signature = req.headers.get('x-wix-signature');
  if (!signature) {
    await log.warn("Wix webhook: Missing signature", { ip: clientIp });
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  const rawBody = await req.text();
  if (rawBody.length > MAX_WEBHOOK_BYTES) {
    await log.warn("Wix webhook: Payload too large", { ip: clientIp, size: rawBody.length });
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  if (!(await verifyWixSignature(rawBody, signature, WIX_WEBHOOK_SECRET))) {
    await log.warn("Wix webhook: Invalid signature (potential tampering)", { ip: clientIp });
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  try {
    const payload = JSON.parse(rawBody);
    const eventType = payload?.eventType || payload?.instance?.eventType;

    if (eventType !== 'wixstores:order' && eventType !== 'wixstores:order-created') {
      await log.info("Wix webhook: Ignored non-order event", { eventType });
      return NextResponse.json({ success: true, message: "Ignored non-order event" });
    }

    const order = payload?.data?.data?.order || payload?.data?.order;
    if (!order) {
      await log.warn("Wix webhook: Invalid payload", { eventType });
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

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

    for (const item of (order.lineItems || [])) {
      const productName = (item.name || "Product").toUpperCase();
      const variant = (item.description || "").trim().toUpperCase();
      const rawImage = typeof item.image === 'string' && isAllowedImageUrl(item.image) ? item.image.trim() : null;
      const qty = Number(item.quantity) > 0 ? Number(item.quantity) : 1;
      const orderedAt = order._createdDate || new Date().toISOString();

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
