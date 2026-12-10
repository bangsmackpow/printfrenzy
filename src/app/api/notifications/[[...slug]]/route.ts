import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";

export const runtime = 'edge';

const VALID_STAGES = ['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION', 'COMPLETED', 'ARCHIVED'];

async function sanitizeError(e: unknown, context: Record<string, unknown> = {}): Promise<NextResponse> {
  const traceId = generateTraceId();
  const message = e instanceof Error ? e.message : "Unknown error";
  await log.error("Notification API error", { traceId, error: message, ...context });
  return NextResponse.json({ error: "Internal server error", traceId }, { status: 500 });
}

function normalizeSinceTimestamp(raw: string): string | null {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    return raw;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 19).replace('T', ' ');
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = (process.env as unknown as { DB: D1Database }).DB;
  const email = user.email;

  if (slug?.[0] === 'subscribe') {
    try {
      const results = await db.prepare("SELECT stage FROM notification_subscriptions WHERE user_email = ?").bind(email).all();
      return NextResponse.json(results.results);
    } catch (e: unknown) {
      return sanitizeError(e, { userEmail: email, slug });
    }
  }

  if (slug?.[0] === 'poll') {
    try {
      const { searchParams } = new URL(req.url);
      const since = searchParams.get('since');
      const afterIdRaw = searchParams.get('after_id');
      const afterId = afterIdRaw ? Number.parseInt(afterIdRaw, 10) : null;

      let query = "SELECT id, order_id, order_number, customer_name, product_name, from_stage, to_stage, moved_by, timestamp FROM notifications WHERE user_email = ? AND read = 0";
      const bindParams: (string | number)[] = [email];

      if (afterId && Number.isInteger(afterId) && afterId > 0) {
        query += " AND id > ?";
        bindParams.push(afterId);
      } else if (since) {
        const normalizedSince = normalizeSinceTimestamp(since);
        if (normalizedSince) {
          query += " AND timestamp > ?";
          bindParams.push(normalizedSince);
        }
      }

      query += " ORDER BY timestamp DESC, id DESC LIMIT 50";

      const results = await db.prepare(query).bind(...bindParams).all();
      return NextResponse.json(results.results);
    } catch (e: unknown) {
      return sanitizeError(e, { userEmail: email, slug });
    }
  }

  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = (process.env as unknown as { DB: D1Database }).DB;
  const email = user.email;

  if (slug?.[0] === 'subscribe') {
    try {
      const { stage, subscribe } = await req.json();
      if (!stage || !VALID_STAGES.includes(stage)) return NextResponse.json({ error: "Invalid stage" }, { status: 400 });

      if (subscribe) {
        await db.prepare("INSERT OR IGNORE INTO notification_subscriptions (user_email, stage) VALUES (?, ?)")
          .bind(email, stage).run();
        await log.info("notification_subscribed", {
          traceId: generateTraceId(),
          userEmail: email,
          stage,
        });
      } else {
        await db.prepare("DELETE FROM notification_subscriptions WHERE user_email = ? AND stage = ?")
          .bind(email, stage).run();
        await log.info("notification_unsubscribed", {
          traceId: generateTraceId(),
          userEmail: email,
          stage,
        });
      }

      return NextResponse.json({ success: true });
    } catch (e: unknown) {
      return sanitizeError(e, { userEmail: email, slug });
    }
  }

  if (slug?.[0] === 'read') {
    try {
      const body = await req.json();
      const ids = body?.ids;

      if (ids === undefined) {
        await db.prepare("UPDATE notifications SET read = 1 WHERE user_email = ? AND read = 0")
          .bind(email).run();
        await log.info("notifications_mark_all_read", {
          traceId: generateTraceId(),
          userEmail: email,
        });
      } else {
        // Coerce to positive integers and chunk IN(...) under D1's ~100 bind-parameter cap.
        const numericIds = Array.isArray(ids)
          ? Array.from(new Set(ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)))
          : [];

        if (numericIds.length === 0) {
          return NextResponse.json({ success: true, updated: 0 });
        }

        const CHUNK = 50; // id params + the user_email param stay under the bind limit
        for (let i = 0; i < numericIds.length; i += CHUNK) {
          const chunk = numericIds.slice(i, i + CHUNK);
          const placeholders = chunk.map(() => '?').join(',');
          await db.prepare(`UPDATE notifications SET read = 1 WHERE id IN (${placeholders}) AND user_email = ?`)
            .bind(...chunk, email).run();
        }
        await log.info("notifications_marked_read", {
          traceId: generateTraceId(),
          userEmail: email,
          count: numericIds.length,
        });
      }

      if (Math.random() < 0.05) {
        await db.prepare("DELETE FROM notifications WHERE read = 1 AND timestamp < datetime('now', '-30 days')").run();
      }

      return NextResponse.json({ success: true });
    } catch (e: unknown) {
      return sanitizeError(e, { userEmail: email, slug });
    }
  }

  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}
