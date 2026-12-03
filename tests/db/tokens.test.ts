// Phase 15 A against real Postgres and the parity seed, through the real
// routes (tests/db/exports.test.ts is the export half).
// - SEC-21: tokens are stored as a SHA-256 hash and last4 only, scoped
//   `read`, expiry enforced, created only after a fresh sign-in (≤10 min),
//   at most 50; a token reads GET routes as its owner (exactly what they can
//   see), can't call a POST, can't list or manage tokens, and stops working
//   when its owner is demoted to guest or removed; rate limits per token and
//   per IP; last_used_at at most once a minute
// - SEC-22: token create and revoke are audited, with no token in the row
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

const ORIGIN = "https://tasky.test";
Object.assign(process.env, {
  BETTER_AUTH_URL: ORIGIN,
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const { setPublisher } = await import("@/server/events");
const { resetTokenLimits } = await import("@/server/apiTokens");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const inboxRoute = await import("@/app/api/w/[ws]/inbox/route");
const tokensRoute = await import("@/app/api/w/[ws]/tokens/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const MINUTE = 60_000;

const cookies: Record<string, string> = {};
const emails: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const json = async (res: Response) => (await res.json()) as Record<string, unknown> & { ok?: boolean; error?: string; result?: unknown };

async function call(who: string, name: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] ?? "", ...headers }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: await json(res) };
}
const bearer = (token: string, ip = "198.51.100.7") => ({ authorization: `Bearer ${token}`, "x-forwarded-for": ip });
const getSnapshot = (headers: Record<string, string>) => snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers }), params({ ws: SLUG }));
const getInbox = (headers: Record<string, string>) => inboxRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/inbox`, { headers }), params({ ws: SLUG }));

async function createToken(who: string, body: Record<string, unknown> = { desc: "CI", expiry: "never" }) {
  const res = await call(who, "token.create", body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as { token: string; view: { id: string; last4: string } };
}
const tokenRows = (uid: string) => db().select().from(schema.apiTokens).where(and(eq(schema.apiTokens.workspaceId, WS), eq(schema.apiTokens.userId, uid)));
const audits = (action: string) => db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, action)));
const sha = (s: string) => createHash("sha256").update(s).digest();

describe.skipIf(!hasDb)("Phase 15: API tokens", () => {
  async function reseed() {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
    for (const m of await db().select().from(schema.memberships).where(eq(schema.memberships.workspaceId, WS))) if (m.userId) emails[m.userId] = m.email;
    resetTokenLimits();
  }
  beforeAll(() => setPublisher(() => undefined));
  beforeEach(reseed);
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  describe("SEC-21: creating and storing tokens", () => {
    it("stores only the SHA-256 hash and last4, scoped read; the token is returned once and never audited", async () => {
      const { token, view } = await createToken(MEMBER, { desc: "  Reporting sync  ", expiry: "never" });
      expect(token).toMatch(/^tsk_[0-9a-f]{32}$/);
      const [row] = await tokenRows(MEMBER);
      expect(row.tokenHash.equals(sha(token))).toBe(true);
      expect(row.last4).toBe(token.slice(-4));
      expect(view.last4).toBe(token.slice(-4));
      expect(row.scopes).toEqual(["read"]);
      expect(row.description).toBe("Reporting sync");
      expect(row.expiresAt).toBeNull(); // O13: "Never" is the default
      expect(JSON.stringify(row)).not.toContain(token.slice(4));
      // The list carries no token and no hash.
      const list = await json(await tokensRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tokens`, { headers: { cookie: cookies[MEMBER] } }), params({ ws: SLUG })));
      expect(JSON.stringify(list)).not.toContain(token.slice(4));
      expect((list.tokens as unknown[]).length).toBe(1);
      // SEC-22.
      const [log] = await audits("token.create");
      expect(log).toMatchObject({ actorId: MEMBER, via: "session", targetType: "api_token", targetId: row.id });
      expect(JSON.stringify(log)).not.toContain(token.slice(4));
    });

    it("sets the expiry the dialog picked", async () => {
      const before = Date.now();
      await createToken(MEMBER, { desc: "", expiry: "30d" });
      const [row] = await tokenRows(MEMBER);
      expect(row.expiresAt!.getTime() - before).toBeGreaterThanOrEqual(30 * 1440 * MINUTE - 5000);
      expect(row.expiresAt!.getTime() - before).toBeLessThanOrEqual(30 * 1440 * MINUTE + 5000);
    });

    it("needs a sign-in within the last 10 minutes", async () => {
      await db().update(schema.session).set({ createdAt: new Date(Date.now() - 11 * MINUTE) }).where(eq(schema.session.userId, MEMBER));
      const res = await call(MEMBER, "token.create", { desc: "", expiry: "never" });
      expect(res).toMatchObject({ status: 403, body: { error: "reauth_required" } });
      expect(await tokenRows(MEMBER)).toHaveLength(0);
    });

    it("refuses guests, and a 51st live token", async () => {
      expect((await call(GUEST, "token.create", { desc: "", expiry: "never" })).status).toBe(403);
      await db().insert(schema.apiTokens).values(Array.from({ length: 50 }, (_, i) => ({ id: `tok-fill-${i}`, workspaceId: WS, userId: MEMBER, tokenHash: sha(`fill-${i}`), last4: "0000" })));
      expect(await call(MEMBER, "token.create", { desc: "", expiry: "never" })).toMatchObject({ status: 409, body: { error: "token_limit" } });
    });

    it("revokes only the caller's own token, audited", async () => {
      const { view } = await createToken(MEMBER);
      expect((await call(MANAGER, "token.revoke", { id: view.id })).status).toBe(404);
      expect((await call(MEMBER, "token.revoke", { id: view.id })).status).toBe(200);
      expect((await tokenRows(MEMBER))[0].revokedAt).not.toBeNull();
      expect(await audits("token.revoke")).toHaveLength(1);
    });
  });

  describe("SEC-21: bearer auth", () => {
    it("reads GET routes as its owner: the same snapshot the session gets", async () => {
      const { token } = await createToken(MEMBER);
      const viaToken = await getSnapshot(bearer(token));
      expect(viaToken.status).toBe(200);
      const a = (await json(viaToken)) as { tasks: object; projects: { id: string }[] };
      const b = (await json(await getSnapshot({ cookie: cookies[MEMBER] }))) as typeof a;
      expect(Object.keys(a.tasks).sort()).toEqual(Object.keys(b.tasks).sort());
      expect(a.projects.map((p) => p.id)).toEqual(b.projects.map((p) => p.id));
    });

    it("can't call a POST: mutations read the session cookie only", async () => {
      const { token } = await createToken(MEMBER);
      const res = await mutationRoute.POST(
        new Request(`${ORIGIN}/api/w/${SLUG}/m/workspace.visit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...bearer(token) }, body: "{}" }),
        params({ ws: SLUG, name: "workspace.visit" }),
      );
      expect(res.status).toBe(401);
    });

    it("can't list or manage tokens", async () => {
      const { token, view } = await createToken(MEMBER);
      const list = await tokensRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tokens`, { headers: bearer(token) }), params({ ws: SLUG }));
      expect(list.status).toBe(403);
      for (const [name, body] of [
        ["token.create", { desc: "", expiry: "never" }],
        ["token.revoke", { id: view.id }],
      ] as const) {
        const res = await mutationRoute.POST(
          new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...bearer(token) }, body: JSON.stringify(body) }),
          params({ ws: SLUG, name }),
        );
        expect(res.status, name).toBe(401);
      }
      expect((await tokenRows(MEMBER)).filter((r) => !r.revokedAt)).toHaveLength(1);
    });

    it("401 for an unknown, malformed, revoked or expired token", async () => {
      expect((await getInbox(bearer(`tsk_${"0".repeat(32)}`))).status).toBe(401);
      expect((await getInbox(bearer("not-a-token"))).status).toBe(401);
      const { token, view } = await createToken(MEMBER);
      await call(MEMBER, "token.revoke", { id: view.id });
      expect((await getInbox(bearer(token))).status).toBe(401);
      const expired = `tsk_${"e".repeat(32)}`;
      await db().insert(schema.apiTokens).values({ id: "tok-expired", workspaceId: WS, userId: MEMBER, tokenHash: sha(expired), last4: "eeee", expiresAt: new Date(Date.now() - MINUTE) });
      const res = await getInbox(bearer(expired));
      expect(res.status).toBe(401);
      expect((await json(res)).error).toBe("token_expired");
    });

    it("stops working when its owner is demoted to guest", async () => {
      const { token } = await createToken(MEMBER);
      expect((await getInbox(bearer(token))).status).toBe(200);
      expect((await call(OWNER, "member.setRole", { email: emails[MEMBER], role: "guest" })).status).toBe(200);
      expect((await getInbox(bearer(token))).status).toBe(401);
      expect((await tokenRows(MEMBER)).every((r) => r.revokedAt)).toBe(true);
    });

    it("stops working when its owner is removed", async () => {
      const { token } = await createToken(MANAGER);
      expect((await call(OWNER, "member.remove", { email: emails[MANAGER] })).status).toBe(200);
      expect((await getInbox(bearer(token))).status).toBe(401);
    });

    it("a guest's token (made before a rule change) is refused", async () => {
      const token = `tsk_${"9".repeat(32)}`;
      await db().insert(schema.apiTokens).values({ id: "tok-guest", workspaceId: WS, userId: GUEST, tokenHash: sha(token), last4: "9999" });
      expect((await getInbox(bearer(token))).status).toBe(403);
    });

    it("rate limits: 120 a minute per token, 20 failed lookups per IP", async () => {
      const { token } = await createToken(MEMBER);
      // The bucket refills 2 a second: hold the clock so the 120 calls take no time.
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
      try {
        for (let i = 0; i < 120; i++) expect((await getInbox(bearer(token))).status, `call ${i + 1}`).toBe(200);
        const limited = await getInbox(bearer(token));
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      } finally {
        clock.mockRestore();
      }

      const ip = "203.0.113.9";
      for (let i = 0; i < 20; i++) expect((await getInbox(bearer(`tsk_${String(i).padStart(32, "0")}`, ip))).status).toBe(401);
      expect((await getInbox(bearer(`tsk_${"1".repeat(32)}`, ip))).status).toBe(429);
      // Another IP isn't affected.
      expect((await getInbox(bearer(`tsk_${"1".repeat(32)}`, "203.0.113.10"))).status).toBe(401);
    });

    it("updates last_used_at at most once a minute", async () => {
      const { token } = await createToken(MEMBER);
      await getInbox(bearer(token));
      await new Promise((r) => setTimeout(r, 200)); // the write is not awaited by the request
      const [first] = await tokenRows(MEMBER);
      expect(first.lastUsedAt).not.toBeNull();
      await getInbox(bearer(token));
      await new Promise((r) => setTimeout(r, 200));
      const [second] = await tokenRows(MEMBER);
      expect(second.lastUsedAt!.getTime()).toBe(first.lastUsedAt!.getTime());
    });
  });
});
