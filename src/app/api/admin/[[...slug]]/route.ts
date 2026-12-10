import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { hashPassword, verifyPassword } from "@/utils/hashUtils";
import { log } from "@/utils/logger";
import { generateTraceId } from "@/utils/trace";
import { R2_PUBLIC_URL } from "@/utils/config";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";
import { getDB, getBucket } from "@/utils/cloudflare";
import { parseJsonBody, verifySameOrigin } from "@/utils/csrf";
import { isRateLimited } from "@/utils/rateLimiter";
import { deleteUnreferencedR2Urls } from "@/utils/r2Cleanup";

const VALID_ROLES = ['ADMIN', 'MANAGER', 'USER'] as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const sanitizeError = (e: unknown, context: Record<string, unknown> = {}) =>
  sharedSanitizeError(e, 'Admin API error', { route: '/api/admin', ...context });

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;

  // H5: single live-D1 lookup for role + revocation check.
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = user.role;
  if (role !== 'ADMIN' && role !== 'MANAGER') {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const db = await getDB();

    if (slug?.[0] === 'users') {
      const results = await db.prepare("SELECT id, email, role, created_at FROM users ORDER BY created_at DESC").all();
      await log.info("admin_users_list", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        userCount: results.results?.length || 0,
      });
      return NextResponse.json(results.results);
    }

    // Must precede `slug?.[0] === 'audit'` so /api/admin/audit/users is reachable!
    if (slug?.[0] === 'audit' && slug?.[1] === 'users') {
      const results = await db.prepare("SELECT DISTINCT user_email FROM audit_logs WHERE user_email != 'SYSTEM' ORDER BY user_email ASC").all();
      return NextResponse.json(results.results);
    }

    if (slug?.[0] === 'audit') {
      const { searchParams } = new URL(req.url);
      const actionType = searchParams.get('action_type');
      const userEmail = searchParams.get('user_email');
      const parsedLimit = Number.parseInt(searchParams.get('limit') || '200', 10);
      const limit = Number.isInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : 200;

      let query = `
        SELECT al.*, o.customer_name, o.product_name, o.variant
        FROM audit_logs al
        LEFT JOIN orders o ON al.order_id = o.id
      `;
      const conditions: string[] = [];
      const bindParams: (string | number)[] = [];

      if (actionType) {
        conditions.push('al.action_type = ?');
        bindParams.push(actionType);
      }
      if (userEmail) {
        conditions.push('al.user_email = ?');
        bindParams.push(userEmail);
      }

      if (conditions.length > 0) {
        query += ' WHERE ' + conditions.join(' AND ');
      }

      query += ' ORDER BY al.timestamp DESC LIMIT ?';
      bindParams.push(limit);

      const results = await db.prepare(query).bind(...bindParams).all();
      await log.info("admin_audit_query", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        actionType: actionType || 'all',
        filterUserEmail: userEmail || 'all',
        limit,
        resultCount: results.results?.length || 0,
      });
      return NextResponse.json(results.results);
    }

    if (slug?.[0] === 'stats') {
      const results = await db.prepare(`
        SELECT DATE(created_at) as date, COUNT(*) as count
        FROM orders
        WHERE created_at >= datetime('now', '-7 days')
        GROUP BY date
        ORDER BY date DESC
      `).all();
      return NextResponse.json(results.results);
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: user.email, slug });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { slug } = await params;

  // H5: single live-D1 lookup for role + revocation check.
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = user.role;
  if (role !== 'ADMIN' && role !== 'MANAGER') {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if ((slug?.[0] === 'users' || slug?.[0] === 'clear' || slug?.[0] === 'backfill-images') && role !== 'ADMIN') {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const db = await getDB();

    if (slug?.[0] === 'users' && slug?.[1] === 'password') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const targetId = typeof body?.id === 'string' ? body.id.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!targetId) return NextResponse.json({ error: "Missing user ID" }, { status: 400 });
      if (password.length < 8 || password.length > 128) {
        return NextResponse.json({ error: "Password must be 8-128 characters" }, { status: 400 });
      }

      const target = await db.prepare("SELECT email FROM users WHERE id = ?").bind(targetId).first() as { email: string } | null;
      if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

      const hashedPassword = await hashPassword(password);
      await db.batch([
        db.prepare("UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?").bind(hashedPassword, targetId),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, NULL, ?, 'USER_UPDATE', 'Admin password reset', ?)")
          .bind(user.email, JSON.stringify({ target_user_id: targetId, target_email: target.email })),
      ]);

      await log.info("admin_user_password_reset", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        targetUserId: targetId,
      });
      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'users' && slug?.[1] === 'email') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const targetId = typeof body?.id === 'string' ? body.id.trim() : '';
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!targetId) return NextResponse.json({ error: "Missing user ID" }, { status: 400 });
      if (!email || !EMAIL_RE.test(email)) return NextResponse.json({ error: "Invalid email" }, { status: 400 });

      const target = await db.prepare("SELECT email FROM users WHERE id = ?").bind(targetId).first() as { email: string } | null;
      if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

      const conflict = await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?").bind(email, targetId).first();
      if (conflict) return NextResponse.json({ error: "Email already in use" }, { status: 409 });

      await db.batch([
        db.prepare("UPDATE users SET email = ?, token_version = token_version + 1 WHERE id = ?").bind(email, targetId),
        db.prepare("UPDATE notification_subscriptions SET user_email = ? WHERE LOWER(user_email) = LOWER(?)").bind(email, target.email),
        db.prepare("UPDATE notifications SET user_email = ? WHERE LOWER(user_email) = LOWER(?)").bind(email, target.email),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, NULL, ?, 'USER_UPDATE', 'User email updated', ?)")
          .bind(user.email, JSON.stringify({ target_user_id: targetId, from: target.email, to: email })),
      ]);

      await log.info("admin_user_email_updated", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        targetUserId: targetId,
        newEmail: email,
      });
      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'users') {
      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const newRole = typeof body?.role === 'string' && body.role ? body.role : 'USER';

      if (!email || !EMAIL_RE.test(email)) return NextResponse.json({ error: "Invalid email" }, { status: 400 });
      if (password.length < 8 || password.length > 128) return NextResponse.json({ error: "Password must be 8-128 characters" }, { status: 400 });
      if (!VALID_ROLES.includes(newRole as typeof VALID_ROLES[number])) return NextResponse.json({ error: "Invalid role" }, { status: 400 });

      const existing = await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").bind(email).first();
      if (existing) return NextResponse.json({ error: "A user with that email already exists" }, { status: 409 });

      const hashedPassword = await hashPassword(password);
      const userId = crypto.randomUUID();
      await db.batch([
        db.prepare("INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)")
          .bind(userId, email, hashedPassword, newRole),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, NULL, ?, 'USER_CREATE', 'User created', ?)")
          .bind(user.email, JSON.stringify({ new_user_id: userId, new_user_email: email, role: newRole })),
      ]);

      await log.info("admin_user_created", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        newUserId: userId,
        newUserEmail: email,
        newUserRole: newRole,
      });
      return NextResponse.json({ success: true });
    }

    if (slug?.[0] === 'backfill-images') {
      const before = await db.prepare("SELECT COUNT(*) as count FROM orders WHERE image_url IS NULL OR image_url = ''").first() as { count: number };
      await db.batch([
        db.prepare("UPDATE orders SET image_url = ? WHERE image_url IS NULL OR image_url = ''").bind(`${R2_PUBLIC_URL}/placeholder.svg`),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, NULL, ?, 'ORDER_UPDATE', 'Backfilled missing images', ?)")
          .bind(user.email, JSON.stringify({ product_name: `Backfilled ${before.count} orders with placeholder image` })),
      ]);
      await log.info("admin_backfill_images", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        imagesBackfilled: before.count,
      });
      return NextResponse.json({ success: true, updated: before.count });
    }

    if (slug?.[0] === 'clear') {
      const limited = await isRateLimited(db, req, "admin_clear", 3, 900, true, `user:${user.id}`);
      if (limited) {
        return NextResponse.json({ error: "Too many system clear attempts. Please wait 15 minutes." }, { status: 429 });
      }

      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const password = typeof body?.password === 'string' ? body.password : '';
      if (!password || password.length > 128) return NextResponse.json({ error: "Password is required" }, { status: 400 });

      const adminUser = await db.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first() as { password_hash: string } | null;
      if (!adminUser || !(await verifyPassword(password, adminUser.password_hash))) {
        await log.warn("admin_clear_rejected_invalid_password", {
          traceId: generateTraceId(),
          userEmail: user.email,
        });
        return NextResponse.json({ error: "Invalid admin password" }, { status: 401 });
      }

      const imageRows = await db.prepare(
        "SELECT image_url, image_url2, image_url3, image_url4 FROM orders"
      ).all<{ image_url: string | null; image_url2: string | null; image_url3: string | null; image_url4: string | null }>();
      const candidateUrls: (string | null)[] = [];
      for (const r of imageRows.results || []) {
        candidateUrls.push(r.image_url, r.image_url2, r.image_url3, r.image_url4);
      }

      const orderCount = await db.prepare("SELECT COUNT(*) as count FROM orders").first() as { count: number };
      await db.batch([
        db.prepare("UPDATE audit_logs SET order_id = NULL WHERE order_id IS NOT NULL"),
        db.prepare("DELETE FROM notifications"),
        db.prepare("DELETE FROM batch_priorities"),
        db.prepare("DELETE FROM shipment_locks"),
        db.prepare("DELETE FROM shipments"),
        db.prepare("DELETE FROM orders"),
        db.prepare("INSERT INTO audit_logs (user_email, action_type, action, details) VALUES (?, 'SYSTEM_CLEAR', 'All orders cleared', ?)")
          .bind(user.email, JSON.stringify({ orders_cleared: orderCount.count })),
      ]);

      const bucket = await getBucket().catch(() => null);
      await deleteUnreferencedR2Urls(db, bucket, candidateUrls);

      await log.info("admin_clear_executed", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        ordersCleared: orderCount.count,
        shipmentsCleared: true,
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: user.email, slug });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { slug } = await params;

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = user.role;
  if (role !== 'ADMIN') {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const db = await getDB();

    if (slug?.[0] === 'users') {
      const id = new URL(req.url).searchParams.get('id')?.trim() || '';
      if (!id) return NextResponse.json({ error: "No ID provided" }, { status: 400 });
      if (id === user.id) {
        return NextResponse.json({ error: "You cannot delete your own account" }, { status: 400 });
      }

      const target = await db.prepare("SELECT id, email, role FROM users WHERE id = ?").bind(id).first() as { id: string; email: string; role: string } | null;
      if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

      // Enforce last-admin invariant atomically in SQL to close concurrent delete races.
      const deleteRes = await db
        .prepare("DELETE FROM users WHERE id = ? AND (role != 'ADMIN' OR (SELECT COUNT(*) FROM users WHERE role = 'ADMIN') > 1)")
        .bind(id)
        .run();

      if ((deleteRes.meta?.changes ?? 0) === 0) {
        return NextResponse.json({ error: "Cannot delete the last remaining administrator" }, { status: 400 });
      }

      await db.batch([
        db.prepare("DELETE FROM notification_subscriptions WHERE LOWER(user_email) = LOWER(?)").bind(target.email),
        db.prepare("DELETE FROM notifications WHERE LOWER(user_email) = LOWER(?)").bind(target.email),
        db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (NULL, NULL, ?, 'USER_DELETE', 'User deleted', ?)")
          .bind(user.email, JSON.stringify({ deleted_user_id: id, deleted_email: target.email, deleted_role: target.role })),
      ]);

      await log.info("admin_user_deleted", {
        traceId: generateTraceId(),
        userEmail: user.email,
        role,
        deletedUserId: id,
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: user.email, slug });
  }
}
