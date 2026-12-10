import { NextRequest } from "next/server";
import { log } from "@/utils/logger";

/**
 * Normalizes IPv4 or IPv6 addresses for rate-limiting.
 * IPv6 addresses are collapsed to their /64 prefix to prevent /128 rotation bypasses.
 */
export function normalizeIpKey(rawIp: string): string {
  const ip = rawIp.trim();
  if (!ip) return "127.0.0.1";
  if (!ip.includes(":")) return ip;
  const lower = ip.toLowerCase();
  if (lower.includes("::")) {
    const [head = "", tail = ""] = lower.split("::");
    const headParts = head ? head.split(":") : [];
    const tailParts = tail ? tail.split(":") : [];
    const missing = Math.max(0, 8 - (headParts.length + tailParts.length));
    const expanded = [...headParts, ...Array<string>(missing).fill("0"), ...tailParts];
    return `${expanded.slice(0, 4).join(":")}::/64`;
  }
  const parts = lower.split(":");
  if (parts.length >= 4) {
    return `${parts.slice(0, 4).join(":")}::/64`;
  }
  return lower;
}

/**
 * Checks if a client is rate limited using D1 database storage.
 * Counts existing hits inside the window before inserting so blocked retries do not
 * endlessly reset the lockout or amplify D1 row writes.
 *
 * @param db D1Database instance
 * @param req NextRequest context to resolve client IP
 * @param endpoint Identifier for the endpoint (e.g., 'login', 'upload', 'purchase')
 * @param limit Max allowed requests within the window
 * @param durationSeconds Time window in seconds
 * @param failClosed When true, a limiter error blocks the request (use for auth-sensitive
 *   endpoints like 'login' / 'purchase_label'). When false (default), errors fail open.
 * @param subjectKey Optional override key (e.g., `user:${user.id}`) for authenticated routes
 *   to avoid office NAT IP collisions.
 * @returns true if rate limited (blocked), false otherwise (allowed)
 */
export async function isRateLimited(
  db: D1Database,
  req: NextRequest,
  endpoint: string,
  limit: number,
  durationSeconds: number,
  failClosed: boolean = false,
  subjectKey?: string
): Promise<boolean> {
  const rawIp = req.headers.get("cf-connecting-ip") || "127.0.0.1";
  const key = subjectKey || normalizeIpKey(rawIp);
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - durationSeconds;

  try {
    const results = (await db.batch([
      db.prepare("DELETE FROM rate_limits WHERE ip = ? AND endpoint = ? AND timestamp < ?").bind(key, endpoint, cutoff),
      db.prepare("SELECT COUNT(*) as count FROM rate_limits WHERE ip = ? AND endpoint = ? AND timestamp >= ?").bind(key, endpoint, cutoff),
    ])) as Array<{ results?: Array<{ count: number }> }>;

    const count = Number(results[1]?.results?.[0]?.count || 0);

    if (count >= limit) {
      await log.warn("Rate limit exceeded", { key, endpoint, count, limit });
      return true;
    }

    await db
      .prepare("INSERT INTO rate_limits (id, ip, endpoint, timestamp) VALUES (?, ?, ?, ?)")
      .bind(crypto.randomUUID(), key, endpoint, now)
      .run();

    // Opportunistically prune globally expired rows in a separate best-effort statement
    // so an unrelated prune never fails a fail-closed batch.
    if (Math.random() < 0.05) {
      try {
        await db.prepare("DELETE FROM rate_limits WHERE timestamp < ?").bind(now - 3600).run();
      } catch {
        // ignore prune failure
      }
    }

    return false;
  } catch (error) {
    await log.error("Rate limiter database error", {
      error: error instanceof Error ? error.message : String(error),
      key,
      endpoint,
      failClosed,
    });
    return failClosed;
  }
}
