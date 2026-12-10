import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";
import { getDB } from "@/utils/cloudflare";
import { parseJsonBody, verifySameOrigin } from "@/utils/csrf";

const VALID_STAGES = ['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION', 'COMPLETED', 'ARCHIVED'];
const MAX_READ_IDS = 500;

const sanitizeError = (e: unknown, context: Record<string, unknown> = {}) =>
  sharedSanitizeError(e, 'Notification API error', { route: '/api/notifications', ...context });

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

  const email = user.email;

  try {
    const db = await getDB();

    if (slug?.[0] === 'subscribe') {
      const results = await db.prepare("SELECT stage FROM notification_subscriptions WHERE user_email = ?").bind(email).all();
      return NextResponse.json(results.results);
    }

    if (slug?.[0] === 'poll') {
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

      query += " ORDER BY id ASC LIMIT 50";

      const results = await db.prepare(query).bind(...bindParams).all();
      return NextResponse.json(results.results);
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: email, slug });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const email = user.email;

  try {
    const db = await getDB();

    if (slug?.[0] === 'subscribe') {
      const parsed = await parseJsonBody<{ stage?: unknown; subscribe?: unknown }>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const stage = typeof parsed.data?.stage === 'string' ? parsed.data.stage : '';
      const subscribe = Boolean(parsed.data?.subscribe);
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
    }

    if (slug?.[0] === 'read') {
      const parsed = await parseJsonBody<{ ids?: unknown }>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const ids = parsed.data?.ids;

      if (ids === undefined) {
        await db.prepare("UPDATE notifications SET read = 1 WHERE user_email = ? AND read = 0")
          .bind(email).run();
        await log.info("notifications_mark_all_read", {
          traceId: generateTraceId(),
          userEmail: email,
        });
      } else {
        const numericIds = Array.isArray(ids)
          ? Array.from(new Set(ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)))
              .slice(0, MAX_READ_IDS)
          : [];

        if (numericIds.length === 0) {
          return NextResponse.json({ success: true, updated: 0 });
        }

        const CHUNK = 50; // id params + user_email param stay under D1's 100-bind limit
        const updateStatements: D1PreparedStatement[] = [];
        for (let i = 0; i < numericIds.length; i += CHUNK) {
          const chunk = numericIds.slice(i, i + CHUNK);
          const placeholders = chunk.map(() => '?').join(',');
          updateStatements.push(
            db.prepare(`UPDATE notifications SET read = 1 WHERE id IN (${placeholders}) AND user_email = ?`)
              .bind(...chunk, email)
          );
        }
        await db.batch(updateStatements);
        await log.info("notifications_marked_read", {
          traceId: generateTraceId(),
          userEmail: email,
          count: numericIds.length,
        });
      }

      if (Math.random() < 0.05) {
        try {
          await db.batch([
            db.prepare("DELETE FROM notifications WHERE read = 1 AND timestamp < datetime('now', '-30 days')"),
            db.prepare("DELETE FROM notifications WHERE read = 0 AND timestamp < datetime('now', '-90 days')"),
          ]);
        } catch {
          // best-effort prune
        }
      }

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: email, slug });
  }
}
