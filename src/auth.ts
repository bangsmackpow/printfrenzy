import NextAuth, { type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { verifyPassword } from "@/utils/hashUtils";
import { log } from "@/utils/logger";
import { getDB } from "@/utils/cloudflare";

// Module augmentation to add 'role' to the session and user types
declare module "next-auth" {
  interface Session {
    user: {
      role: string;
      theme: string;
    } & DefaultSession["user"]
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Credentials({
      async authorize(credentials, request) {
        try {
          const db = await getDB();
          if (!db) return null;

          const ip = request?.headers?.get('cf-connecting-ip')
            || (request?.headers?.get('x-forwarded-for') || '').split(',')[0]?.trim()
            || 'unknown';
          const userAgent = request?.headers?.get('user-agent') || 'unknown';
          const client = { ip, userAgent };

          const email = (credentials?.email as string || "").trim();
          const userQueryResult = await db.prepare("SELECT id, email, role, theme, password_hash FROM users WHERE LOWER(email) = LOWER(?)")
            .bind(email)
            .first();
          
          const user = userQueryResult as { id: string; email: string; role: string; theme: string; password_hash: string } | null;

          if (!user) {
            await log.warn("Login attempt failed: User not found", { email, ...client });
            return null;
          }

          const inputPass = typeof credentials?.password === 'string' ? credentials.password : '';
          const isMatch = await verifyPassword(inputPass, user.password_hash);

          if (isMatch) {
            await log.info("Login successful", { email, role: user.role, id: user.id, ...client });
            return { id: user.id, email: user.email, role: user.role, theme: user.theme || 'light' };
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
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.role = (user as { role: string }).role;
        token.theme = (user as { theme: string }).theme;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.role = token.role as string;
        session.user.theme = token.theme as string;
      }
      return session;
    },
  },
  pages: { signIn: "/login" },
  trustHost: true,
  secret: process.env.AUTH_SECRET,
});