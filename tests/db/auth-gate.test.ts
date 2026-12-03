// Spike S2 / SEC-6, SEC-7 (flags at the source), SEC-8: the Better Auth
// invite gate, driven through the real OAuth endpoints of better-auth 1.7.29
// against Postgres. No real Google call: only Google's token endpoint is
// stubbed, and it returns an ID token for a fake Google profile. Everything
// after it (state check, user info, validateUserInfo, user/account/session
// rows, cookies, redirects) is Better Auth's own code.
import { makeSignature } from "better-auth/crypto";
import { fromNodeHeaders } from "better-auth/node";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { createAuth } from "@/server/auth";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

const BASE = "https://tasky.test";
const WS = "s2gatewsid";
const OWNER = { id: "s2-owner", email: "s2-owner@example.test" };
const INVITEE = "s2-invitee@example.test";
const CREATOR = "s2-creator@example.test";
const STRANGER = "s2-stranger@example.test";
/** Invited through Settings → Team (member.invite), then removed (member.remove). */
const INVITED_IN_APP = "s2-team-invite@example.test";
const ALL_EMAILS = [OWNER.email, INVITEE, CREATOR, STRANGER, INVITED_IN_APP];

/** An unsigned JWT: Google's ID token as Better Auth decodes it after the code exchange. */
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (claims: Record<string, unknown>) => `${b64({ alg: "RS256", kid: "fake" })}.${b64(claims)}.sig`;

/** The profile the stubbed Google token endpoint returns, keyed by the auth code. */
const profiles = new Map<string, Record<string, unknown>>();
const realFetch = globalThis.fetch;

function stubGoogle() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const body = new URLSearchParams(String(init?.body ?? ""));
      const claims = profiles.get(body.get("code") ?? "");
      if (!claims) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "fake-access", token_type: "Bearer", expires_in: 3600, scope: "openid email profile", id_token: idToken(claims) });
    }
    if (url.startsWith("https://")) throw new Error(`unexpected network call: ${new URL(url).host}`);
    return realFetch(input, init);
  });
}

const env = {
  ...process.env,
  NODE_ENV: "test",
  BETTER_AUTH_URL: BASE,
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake-client-id",
  GOOGLE_CLIENT_SECRET: "fake-client-secret",
} as NodeJS.ProcessEnv;

type Auth = ReturnType<typeof createAuth>;
let auth: Auth;

/** Set-Cookie headers → a Cookie header and the raw lines. */
function cookiesOf(res: Response) {
  const lines = res.headers.getSetCookie();
  return { lines, header: lines.map((l) => l.split(";")[0]).join("; ") };
}

/** "Continue with Google" then Google's redirect back, for this profile. */
async function signInWithGoogle(claims: Record<string, unknown>, origin = BASE) {
  const start = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "/" }),
    }),
  );
  if (start.status !== 200) return { start, callback: null as Response | null };
  const { url } = (await start.json()) as { url: string };
  const google = new URL(url);
  const code = `code-${profiles.size}`;
  profiles.set(code, { iss: "https://accounts.google.com", aud: "fake-client-id", ...claims });
  const callback = await auth.handler(
    new Request(`${BASE}/api/auth/callback/google?code=${code}&state=${google.searchParams.get("state")}`, {
      headers: { cookie: cookiesOf(start).header },
    }),
  );
  return { start, callback, googleUrl: google };
}

const db = () => getDb();
const userRows = (email: string) => db().select().from(schema.user).where(eq(schema.user.email, email));
const sessionCount = async (email: string) => {
  const [row] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.session)
    .innerJoin(schema.user, eq(schema.user.id, schema.session.userId))
    .where(eq(schema.user.email, email));
  return row.n;
};

async function cleanup() {
  await db().delete(schema.workspaces).where(eq(schema.workspaces.id, WS));
  await db().delete(schema.creatorAllowlist).where(inArray(schema.creatorAllowlist.email, ALL_EMAILS));
  await db().delete(schema.user).where(inArray(schema.user.email, ALL_EMAILS));
}

describe.skipIf(!hasDb)("S2: Better Auth invite gate (fake Google profile)", () => {
  beforeAll(async () => {
    await cleanup();
    await db().insert(schema.user).values({ id: OWNER.id, name: "Owner", email: OWNER.email, emailVerified: true });
    await db().insert(schema.workspaces).values({ id: WS, slug: "s2-gate", name: "S2", ownerId: OWNER.id });
    await db().insert(schema.memberships).values([
      { workspaceId: WS, email: OWNER.email, userId: OWNER.id, role: "owner", status: "active" },
      { workspaceId: WS, email: INVITEE, userId: null, role: "member", status: "invited" },
    ]);
    await db().insert(schema.creatorAllowlist).values({ email: CREATOR });
    auth = createAuth(env);
    stubGoogle();
  });
  afterEach(() => profiles.clear());
  afterAll(async () => {
    vi.unstubAllGlobals();
    await cleanup();
    await closePool();
  });

  it("asks Google for openid email profile only, with select_account", async () => {
    const { googleUrl } = await signInWithGoogle({ sub: "g-0", email: "x@example.test", email_verified: true });
    expect(googleUrl!.host).toBe("accounts.google.com");
    expect(googleUrl!.searchParams.get("scope")!.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    expect(googleUrl!.searchParams.get("prompt")).toBe("select_account");
    expect(googleUrl!.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/callback/google`);
  });

  it("an uninvited Google account: no user row, no session, lands on /no-access", async () => {
    const { callback } = await signInWithGoogle({ sub: "g-stranger", email: STRANGER, email_verified: true, name: "S" });
    expect(callback!.status).toBe(302);
    const location = callback!.headers.get("location")!;
    expect(new URL(location, BASE).pathname).toBe("/no-access");
    expect(new URL(location, BASE).searchParams.get("error")).toBe("not_invited");
    expect(cookiesOf(callback!).lines.some((l) => l.includes("session_token=") && !/max-age=0/i.test(l))).toBe(false);
    expect(await userRows(STRANGER)).toHaveLength(0);
  });

  it("an invited account with email_verified=false is refused the same way", async () => {
    const { callback } = await signInWithGoogle({ sub: "g-unverified", email: INVITEE, email_verified: false, name: "I" });
    expect(new URL(callback!.headers.get("location")!, BASE).pathname).toBe("/no-access");
    expect(await userRows(INVITEE)).toHaveLength(0);
  });

  it("an invited account signs in: user + session, invite linked and active, secure cookie (SEC-7)", async () => {
    const before = Date.now();
    const { callback } = await signInWithGoogle({ sub: "g-invitee", email: INVITEE.toUpperCase(), email_verified: true, name: "Invitee" });
    expect(callback!.status).toBe(302);
    expect(callback!.headers.get("location")).toBe("/");
    const [u] = await userRows(INVITEE);
    expect(u.emailVerified).toBe(true);
    const [m] = await db().select().from(schema.memberships).where(eq(schema.memberships.email, INVITEE));
    expect(m).toMatchObject({ userId: u.id, status: "active", role: "member" });

    // Cookie name, prefix and flags on an https base URL.
    const line = cookiesOf(callback!).lines.find((l) => l.startsWith("__Secure-better-auth.session_token="))!;
    expect(line).toBeTruthy();
    expect(line).toMatch(/;\s*HttpOnly/i);
    expect(line).toMatch(/;\s*Secure/i);
    expect(line).toMatch(/;\s*SameSite=Lax/i);
    expect(line).toMatch(/;\s*Path=\//i);
    expect(line).toMatch(/;\s*Max-Age=604800/i);

    // 7-day session, read back through getSession with web Headers and with
    // Node headers (the SSE path), resolving the same user.
    const [s] = await db().select().from(schema.session).where(eq(schema.session.userId, u.id));
    expect(s.expiresAt.getTime() - before).toBeGreaterThan(7 * 864e5 - 60_000);
    const cookie = cookiesOf(callback!).header;
    const viaWeb = await auth.api.getSession({ headers: new Headers({ cookie }) });
    const viaNode = await auth.api.getSession({ headers: fromNodeHeaders({ cookie }) });
    expect(viaWeb?.user.id).toBe(u.id);
    expect(viaNode?.user.id).toBe(u.id);
  });

  it("a removed returning user gets no new session", async () => {
    const [u] = await userRows(INVITEE);
    await db().delete(schema.memberships).where(eq(schema.memberships.email, INVITEE));
    const sessionsBefore = await sessionCount(INVITEE);
    const { callback } = await signInWithGoogle({ sub: "g-invitee", email: INVITEE, email_verified: true, name: "Invitee" });
    expect(new URL(callback!.headers.get("location")!, BASE).pathname).toBe("/no-access");
    expect(await sessionCount(INVITEE)).toBe(sessionsBefore);
    // And no path around the gate: the session hook refuses direct creation.
    const ctx = await auth.$context;
    // The before hook vetoes it: Better Auth returns null and writes nothing.
    expect(await ctx.internalAdapter.createSession(u.id)).toBeNull();
    expect(await sessionCount(INVITEE)).toBe(sessionsBefore);
  });

  it("Phase 9: an email invited in Settings signs in and is active; once removed, it gets no session", async () => {
    // The mutation route reads its auth from process.env: the same base URL and secret as `auth`.
    Object.assign(process.env, { BETTER_AUTH_URL: BASE, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET, GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET });
    const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
    const ctx = await auth.$context;
    const s = await ctx.internalAdapter.createSession(OWNER.id);
    const ownerCookie = `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${s!.token}.${await makeSignature(s!.token, ctx.secret)}`)}`;
    const call = async (name: string, body: unknown) =>
      (
        await mutationRoute.POST(
          new Request(`${BASE}/api/w/s2-gate/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: ownerCookie }, body: JSON.stringify(body) }),
          { params: Promise.resolve({ ws: "s2-gate", name }) },
        )
      ).status;

    // Not invited yet: refused.
    let { callback } = await signInWithGoogle({ sub: "g-team", email: INVITED_IN_APP, email_verified: true, name: "Team" });
    expect(new URL(callback!.headers.get("location")!, BASE).pathname).toBe("/no-access");

    expect(await call("member.invite", { email: INVITED_IN_APP, role: "guest" })).toBe(200);
    ({ callback } = await signInWithGoogle({ sub: "g-team", email: INVITED_IN_APP, email_verified: true, name: "Team" }));
    expect(callback!.headers.get("location")).toBe("/");
    const [u] = await userRows(INVITED_IN_APP);
    const [m] = await db().select().from(schema.memberships).where(eq(schema.memberships.email, INVITED_IN_APP));
    expect(m).toMatchObject({ userId: u.id, status: "active", role: "guest", invitedBy: OWNER.id });
    expect(await sessionCount(INVITED_IN_APP)).toBe(1);

    // Removed: their session goes at once (no other workspace), and signing in again makes none.
    expect(await call("member.remove", { email: INVITED_IN_APP })).toBe(200);
    expect(await sessionCount(INVITED_IN_APP)).toBe(0);
    ({ callback } = await signInWithGoogle({ sub: "g-team", email: INVITED_IN_APP, email_verified: true, name: "Team" }));
    expect(new URL(callback!.headers.get("location")!, BASE).pathname).toBe("/no-access");
    expect(await sessionCount(INVITED_IN_APP)).toBe(0);
    expect(await ctx.internalAdapter.createSession(u.id)).toBeNull();
  });

  it("an approved creator without a workspace may sign in", async () => {
    const { callback } = await signInWithGoogle({ sub: "g-creator", email: CREATOR, email_verified: true, name: "C" });
    expect(callback!.headers.get("location")).toBe("/");
    expect(await sessionCount(CREATOR)).toBe(1);
  });

  it("SEC-8: trustedOrigins is exactly the app origin; foreign origins and callback URLs are refused", async () => {
    // Better Auth adds the base URL itself too; the distinct set is one origin.
    expect([...new Set((await auth.$context).trustedOrigins)]).toEqual([BASE]);
    const post = (headers: Record<string, string>, body: Record<string, unknown>) =>
      auth.handler(
        new Request(`${BASE}/api/auth/sign-in/social`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ provider: "google", ...body }),
        }),
      );
    // A cookie-bearing request from another origin (CSRF) is refused.
    expect((await post({ origin: "https://evil.test", cookie: "a=b" }, { callbackURL: "/" })).status).toBe(403);
    expect((await post({ cookie: "a=b" }, { callbackURL: "/" })).status).toBe(403);
    // Redirect targets outside the app origin are refused, cookie or not.
    expect((await post({ origin: BASE }, { callbackURL: "https://evil.test/" })).status).toBe(403);
    expect((await post({ origin: BASE }, { callbackURL: "/", errorCallbackURL: "https://evil.test/" })).status).toBe(403);
    // Same origin is fine.
    expect((await post({ origin: BASE, cookie: "a=b" }, { callbackURL: "/" })).status).toBe(200);
  });

  it("config: cookieCache off, 7-day sessions refreshed daily", () => {
    expect(auth.options.advanced?.disableOriginCheck).toBe(false);
    expect(auth.options.session).toMatchObject({ expiresIn: 604800, updateAge: 86400, cookieCache: { enabled: false } });
  });
});
