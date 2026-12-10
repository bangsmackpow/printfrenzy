import NextAuth, { type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { verifyPassword } from "@/utils/hashUtils";
import { log } from "@/utils/logger";
import { getDB } from "@/utils/cloudflare";

const DUMMY_PBKDF2_HASH =
  "100000.00000000000000000000000000000000.0000000000000000000000000000000000000000000000000000000000000000";

// Module augmentation to add 'role', 'theme', and 'tokenVersion' to the session and user types
declare module "next-auth" {
  interface Session {
    user: {
      role: string;
      theme: string;
      tokenVersion?: number;
    } & DefaultSession["user"];
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Credentials({
      async authorize(credentials, request) {
        try {
          const db = await getDB();
          if (!db) return null;

          const ip =
            request?.headers?.get("cf-connecting-ip") ||
            (request?.headers?.get("x-forwarded-for") || "").split(",")[0]?.trim() ||
            "unknown";
          const userAgent = request?.headers?.get("user-agent") || "unknown";
          const client = { ip, userAgent };

          const email = (credentials?.email as string || "").trim();
          const inputPass = typeof credentials?.password === "string" ? credentials.password : "";
          if (!email || inputPass.length === 0 || inputPass.length > 128) {
            return null;
          }

          const userQueryResult = await db
            .prepare("SELECT id, email, role, theme, password_hash, token_version FROM users WHERE LOWER(email) = LOWER(?)")
            .bind(email)
            .first();

          const user = userQueryResult as {
            id: string;
            email: string;
            role: string;
            theme: string;
            password_hash: string;
            token_version?: number;
          } | null;

          if (!user) {
            // Execute equal PBKDF2 work on missing users to prevent timing enumeration.
            await verifyPassword(inputPass, DUMMY_PBKDF2_HASH);
            await log.warn("Login attempt failed: User not found", { email, ...client });
            return null;
          }

          const isMatch = await verifyPassword(inputPass, user.password_hash);

          if (isMatch) {
            await log.info("Login successful", { email, role: user.role, id: user.id, ...client });
            return {
              id: user.id,
              email: user.email,
              role: user.role,
              theme: user.theme || "light",
              tokenVersion: Number(user.token_version ?? 1),
            };
          }

          await log.warn("Login attempt failed: Wrong password", { email, role: user.role, ...client });
          return null;
        } catch (error) {
          await log.error("Auth error", { error: error instanceof Error ? error.message : "Unknown" });
          return null;
        }
      },
    }),
  ],
  session: {
    strategy: "jwt",
    maxAge: 7 * 24 * 60 * 60, // 7 days
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const u = user as { role: string; theme: string; tokenVersion?: number };
        token.role = u.role;
        token.theme = u.theme;
        token.tokenVersion = u.tokenVersion ?? 1;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.role = token.role as string;
        session.user.theme = token.theme as string;
        session.user.tokenVersion = typeof token.tokenVersion === "number" ? token.tokenVersion : 1;
      }
      return session;
    },
  },
  pages: { signIn: "/login" },
  trustHost: true,
  secret: process.env.AUTH_SECRET,
});
