// Better Auth (architecture.md §8, security.md §4). Google only, DB sessions,
// cookieCache off, trustedOrigins = this deployment's own origin only.
//
// The invite gate (spike S2, result in architecture.md §16):
//   - user.validateUserInfo runs for create-user, link-account and sign-in in
//     1.7.29, so a stranger gets no user row, and a removed or unverified
//     returning user gets no new session. A rejection redirects to /no-access.
//   - databaseHooks.session.create.before re-checks the same rule for every
//     session, whatever path creates it (belt and braces: "no session row is
//     ever issued" to an uninvited, removed or unverified identity).
//   - databaseHooks.session.create.after links invited rows to the user and
//     flips them to active (first sign-in).
//
// Server code imported by both the Next bundle and server.ts: relative
// imports with .ts extensions only (tsconfig.server.json is NodeNext).
import { betterAuth } from "better-auth";
import { revoke } from "./collab/revoke.ts";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { logLine } from "./log.ts";
import { oauthPlugins } from "./oauth.ts";

const DAY = 60 * 60 * 24;

/** Cloudflare's addresses (https://www.cloudflare.com/ips), the hop in front of ours. */
const CLOUDFLARE = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
  "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];

/** Emails are matched trimmed and lowercase (security.md §3). */
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Whether this email may hold a session: an invited or active membership in
 * some workspace, or a place on the creator allow-list. Never logs the email.
 */
export async function isAllowedEmail(email: string): Promise<boolean> {
  const db = getDb();
  const e = normalizeEmail(email);
  const [member] = await db
    .select({ one: sql`1` })
    .from(schema.memberships)
    .where(sql`lower(${schema.memberships.email}) = ${e}`)
    .limit(1);
  if (member) return true;
  const [creator] = await db
    .select({ one: sql`1` })
    .from(schema.creatorAllowlist)
    .where(sql`lower(${schema.creatorAllowlist.email}) = ${e}`)
    .limit(1);
  return !!creator;
}

/** The gate as a pure rule over what Google told us (S2). */
export async function gate(user: { email?: string | null; emailVerified?: unknown }): Promise<{ error: string } | undefined> {
  if (user.emailVerified !== true) return { error: "email_not_verified" };
  if (!user.email || !(await isAllowedEmail(user.email))) return { error: "not_invited" };
  return undefined;
}

/** First sign-in: bind every invite row for this email to the user (security.md §3). */
export async function linkInvites(userId: string, email: string): Promise<void> {
  await getDb()
    .update(schema.memberships)
    .set({ userId, status: "active" })
    .where(
      and(
        sql`lower(${schema.memberships.email}) = ${normalizeEmail(email)}`,
        or(isNull(schema.memberships.userId), eq(schema.memberships.userId, userId)),
        eq(schema.memberships.status, "invited"),
      ),
    );
  // Rows already active but not yet bound (e.g. a seeded or re-added person).
  await getDb()
    .update(schema.memberships)
    .set({ userId })
    .where(and(sql`lower(${schema.memberships.email}) = ${normalizeEmail(email)}`, isNull(schema.memberships.userId)));
}

function origin(url: string): string {
  return new URL(url).origin;
}

export function createAuth(env: NodeJS.ProcessEnv = process.env) {
  const baseURL = env.BETTER_AUTH_URL;
  if (!baseURL) throw new Error("BETTER_AUTH_URL is not set");
  return betterAuth({
    appName: "Tasky",
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    basePath: "/api/auth",
    // Exactly this deployment's origin (SEC-8); nothing else is trusted.
    trustedOrigins: [origin(baseURL)],
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    emailAndPassword: { enabled: false },
    // The authorization server AI apps connect through (MCP, docs/mcp.md).
    plugins: [...oauthPlugins(baseURL)],
    // The jwt plugin's "a token for this session" endpoint: nothing here uses it.
    disabledPaths: ["/token"],
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID ?? "",
        clientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
        // openid email profile are Google's defaults; nothing more is asked.
        prompt: "select_account",
        // O3: no `hd` check. Keep the email Google gave at first sign-in.
        overrideUserInfoOnSignIn: false,
      },
    },
    account: {
      // Tokens aren't used after sign-in; nothing to refresh.
      updateAccountOnSignIn: false,
    },
    // O4: 7-day sliding sessions, refreshed at most once a day.
    session: {
      expiresIn: 7 * DAY,
      updateAge: DAY,
      cookieCache: { enabled: false },
    },
    user: {
      validateUserInfo: async ({ user }) => gate(user),
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const [u] = await getDb().select().from(schema.user).where(eq(schema.user.id, session.userId)).limit(1);
            if (!u || (await gate(u))) return false;
            return { data: session };
          },
          after: async (session) => {
            const [u] = await getDb().select().from(schema.user).where(eq(schema.user.id, session.userId)).limit(1);
            if (u) await linkInvites(u.id, u.email);
          },
        },
        // Sign-out (or any session deletion): that session's collaboration
        // sockets close now with 4403, not at the next re-check (SEC-13).
        delete: {
          after: async (session) => {
            await revoke({ sessionId: session.id }).catch(() => undefined);
          },
        },
      },
    },
    // Where the OAuth callback sends a rejected or failed sign-in.
    onAPIError: { errorURL: "/no-access" },
    advanced: {
      // Better Auth skips its Origin check when NODE_ENV=test or TEST is set
      // (1.7.29, context/create-context). Pin it on so no env var can turn
      // it off. It validates Origin on cookie-bearing POSTs and callback URLs
      // on every POST (S2 note, architecture.md §16).
      disableOriginCheck: false,
      // The proxy sets X-Forwarded-For: the visitor, then Cloudflare's own address (security.md §4.6).
      // Without knowing which is which, Better Auth counts everyone's requests together.
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"], trustedProxies: CLOUDFLARE },
    },
    telemetry: { enabled: false },
    // Through our log line: the message only (scrubbed there), never its extra arguments,
    // which can be OAuth responses, tokens or user rows (security.md §8.12).
    logger: { disabled: env.NODE_ENV === "test", log: (level, message) => logLine({ level, msg: "auth", detail: String(message).slice(0, 300) }) },
  });
}

export type Auth = ReturnType<typeof createAuth>;

type Holder = { __taskyAuth?: Auth };
const holder = globalThis as typeof globalThis & Holder;

/** The process-wide instance (shared by server.ts and the Next bundle). */
export function getAuth(): Auth {
  return (holder.__taskyAuth ??= createAuth());
}

/** The signed-in user for these request headers, or null. Never parses cookies itself. */
export async function getSessionUser(headers: Headers): Promise<{ id: string; email: string; name: string; image: string | null } | null> {
  const result = await getAuth().api.getSession({ headers });
  if (!result) return null;
  const { id, email, name, image } = result.user;
  return { id, email, name, image: image ?? null };
}

/** The session behind these headers (id and user), or null: the WebSocket upgrade keeps the id for revocation. */
export async function getSessionInfo(headers: Headers): Promise<{ sessionId: string; user: { id: string; email: string; name: string } } | null> {
  const result = await getAuth().api.getSession({ headers });
  if (!result) return null;
  return { sessionId: result.session.id, user: { id: result.user.id, email: result.user.email, name: result.user.name } };
}
