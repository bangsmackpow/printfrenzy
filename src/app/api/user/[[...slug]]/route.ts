import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { verifyPassword, hashPassword } from "@/utils/hashUtils";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { isRateLimited } from "@/utils/rateLimiter";

export const runtime = 'edge';

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = (process.env as unknown as { DB: D1Database }).DB;

  // 1. POST /api/user/password (Self-reset)
  if (slug?.[0] === 'password') {
    if (db) {
      const limited = await isRateLimited(db, req, "password_change", 5, 60, true);
      if (limited) {
        return NextResponse.json({ error: "Too many password change attempts. Please wait a minute." }, { status: 429 });
      }
    }

    try {
      const body = await req.json();
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

      if (!currentPassword) {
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
      await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(newHash, user.id).run();
      await log.info("user_password_changed", {
        traceId: generateTraceId(),
        userEmail: user.email,
      });
      return NextResponse.json({ success: true });
    } catch (e: unknown) {
      await log.error("user_password_change_failed", {
        traceId: generateTraceId(),
        userEmail: user.email,
        error: e instanceof Error ? e.message : 'Unknown',
      });
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}
