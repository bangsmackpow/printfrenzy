import { auth } from "@/auth";
import { log } from "@/utils/logger";
import { getDB } from "@/utils/cloudflare";

export type CurrentUser = { id: string; email: string; role: string };

/**
 * Resolves the NextAuth session AND re-validates the user against D1 on every call.
 *
 * The JWT is treated as a hint only: its embedded role/email/tokenVersion can go stale
 * when an admin deletes, demotes, or resets a user's password, so we read the live row
 * here. Returns null when there is no session, the account no longer exists, or
 * tokenVersion no longer matches — giving immediate revocation.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await auth();
  const sessionEmail = session?.user?.email;
  if (!sessionEmail) return null;

  const db = await getDB();
  if (!db) return null;

  try {
    const row = (await db
      .prepare("SELECT id, email, role, token_version FROM users WHERE LOWER(email) = LOWER(?)")
      .bind(sessionEmail)
      .first()) as { id: string; email: string; role: string; token_version?: number } | null;

    if (!row) return null; // deleted or email-changed → revoke

    const sessionVersion = session.user.tokenVersion ?? 1;
    const dbVersion = Number(row.token_version ?? 1);
    if (sessionVersion !== dbVersion) return null; // password changed/reset → revoke

    return { id: row.id, email: row.email, role: row.role }; // live role, not the JWT's
  } catch (e: unknown) {
    // Fail closed: if we can't confirm the account, treat as unauthenticated.
    await log.error("session_user_lookup_failed", {
      sessionEmail,
      error: e instanceof Error ? e.message : "Unknown",
    });
    return null;
  }
}
