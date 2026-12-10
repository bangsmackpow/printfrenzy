import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { getDB } from "@/utils/cloudflare";
import { isRateLimited } from "@/utils/rateLimiter";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";

const MAX_QUERY_LENGTH = 100;
const MAX_TOKENS = 8;

// Escape a raw user term for use inside a quoted FTS5 phrase. Only append the
// prefix wildcard (*) when the term is >=3 chars to avoid scanning huge posting lists.
function ftsToken(term: string): string {
  const escaped = term.replace(/"/g, '""');
  return term.length >= 3 ? `"${escaped}"*` : `"${escaped}"`;
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const q = searchParams.get('q');
  if (!q || q.trim().length < 2) return NextResponse.json([]);

  const raw = q.trim().slice(0, MAX_QUERY_LENGTH);

  try {
    const db = await getDB();
    if (db) {
      const limited = await isRateLimited(db, req, "search", 60, 60, false, `user:${user.id}`);
      if (limited) {
        return NextResponse.json({ error: "Too many search requests" }, { status: 429 });
      }
    }

    const tokens = raw
      .split(/\s+/)
      .filter((t) => /[a-z0-9]/i.test(t))
      .slice(0, MAX_TOKENS)
      .map(ftsToken);

    if (tokens.length === 0) return NextResponse.json([]);
    const matchQuery = tokens.join(' AND ');

    const results = await db.prepare(
      `SELECT o.id, o.order_number, o.customer_name, o.product_name, o.variant, o.notes, o.print_name, o.status, o.quantity, o.image_url, o.created_at
       FROM orders_fts f
       JOIN orders o ON o.id = f.order_id
       WHERE orders_fts MATCH ?
       ORDER BY o.created_at DESC
       LIMIT 50`
    ).bind(matchQuery).all();

    await log.info("search_executed", {
      traceId: generateTraceId(),
      userEmail: user.email,
      query: raw,
      matchQuery,
      resultCount: results.results?.length || 0,
    });

    return NextResponse.json(results.results);
  } catch (e: unknown) {
    return sharedSanitizeError(e, 'Search error', { route: '/api/search', userEmail: user.email, query: raw });
  }
}
