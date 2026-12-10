import { auth } from "@/auth";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isRateLimited } from "@/utils/rateLimiter";
import { getDB } from "@/utils/cloudflare";

async function extractLoginEmail(request: NextRequest): Promise<string | null> {
  try {
    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    const cloned = request.clone();
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const form = await cloned.formData();
      const email = form.get("email");
      return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
    }
    if (contentType.includes("application/json")) {
      const body = (await cloned.json()) as { email?: unknown };
      return typeof body?.email === "string" && body.email.trim() ? body.email.trim().toLowerCase() : null;
    }
  } catch {
    // Ignore unparseable bodies
  }
  return null;
}

export default async function middleware(request: NextRequest) {
  const isLoginPage = request.nextUrl.pathname === "/login";
  const isCredentialsLogin =
    request.nextUrl.pathname === "/api/auth/callback/credentials" && request.method === "POST";

  // Rate limit credentials login by IP (/64 for IPv6) and by target email
  if (isCredentialsLogin) {
    const db = await getDB();
    if (db) {
      const ipLimited = await isRateLimited(db, request, "login", 5, 60, true);
      if (ipLimited) {
        return new NextResponse(
          JSON.stringify({ error: "Too many login attempts. Please try again in a minute." }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }
      const targetEmail = await extractLoginEmail(request);
      if (targetEmail) {
        const emailLimited = await isRateLimited(
          db,
          request,
          "login_email",
          8,
          300,
          true,
          `email:${targetEmail}`
        );
        if (emailLimited) {
          return new NextResponse(
            JSON.stringify({ error: "Too many login attempts for this account. Please wait a few minutes." }),
            { status: 429, headers: { "Content-Type": "application/json" } }
          );
        }
      }
    }
    return NextResponse.next();
  }

  const session = await auth();

  // Redirect to login if unauthenticated (and not accessing login page)
  if (!session && !isLoginPage) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Protect admin routes from non-admin/non-manager roles
  if (session && request.nextUrl.pathname.startsWith("/admin")) {
    const role = (session.user as { role?: string })?.role;
    if (role !== "ADMIN" && role !== "MANAGER") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/',
    '/dashboard',
    '/orders/:path*',
    '/shipping',
    '/admin/:path*',
    '/import',
    '/settings',
    '/vinyl-calculator',
    '/api/auth/callback/credentials'
  ],
};
