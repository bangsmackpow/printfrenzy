import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { verifyPassword, hashPassword } from "@/utils/hashUtils";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { isRateLimited } from "@/utils/rateLimiter";
import { getDB } from "@/utils/cloudflare";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";
import { parseJsonBody, verifySameOrigin } from "@/utils/csrf";

const sanitizeError = (e: unknown, context: Record<string, unknown> = {}) =>
  sharedSanitizeError(e, 'User API error', { route: '/api/user', ...context });

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const db = await getDB();

    // 1. POST /api/user/password (Self-reset)
    if (slug?.[0] === 'password') {
      if (db) {
        const limited = await isRateLimited(db, req, "password_change", 5, 60, true, `user:${user.id}`);
        if (limited) {
          return NextResponse.json({ error: "Too many password change attempts. Please wait a minute." }, { status: 429 });
        }
      }

      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

      if (!currentPassword || currentPassword.length > 128) {
        return NextResponse.json({ error: "Current password is required" }, { status: 400 });
      }
      if (newPassword.length < 8 || newPassword.length > 128) {
        return NextResponse.json({ error: "New password must be 8-128 characters" }, { status: 400 });
      }

      const dbUser = await db.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first() as { password_hash: string } | null;
      if (!dbUser || !(await verifyPassword(currentPassword, dbUser.password_hash))) {
        await log.warn("user_password_change_rejected", {
          traceId: generateTraceId(),
          userEmail: user.email,
          reason: "incorrect_current_password",
        });
        return NextResponse.json({ error: "Incorrect current password" }, { status: 400 });
      }

      const newHash = await hashPassword(newPassword);
      await db
        .prepare("UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?")
        .bind(newHash, user.id)
        .run();

      await log.info("user_password_changed", {
        traceId: generateTraceId(),
        userEmail: user.email,
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: user.email, slug });
  }
}
