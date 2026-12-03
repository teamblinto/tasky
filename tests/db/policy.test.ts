// SEC-3 (no defaulted role; 401/403), SEC-9 (foreign or missing Origin
// rejected; no GET side effects), the R3 id conflict, events after commit,
// and the guest snapshot's scope (security.md F2). Real Postgres, the parity
// seed, real Better Auth sessions.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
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

// Imported after the env is set: getAuth() reads it once.
const { getAuth } = await import("@/server/auth");
const { requireMember, HttpError } = await import("@/server/policy");
const { runMutation, defineMutation } = await import("@/server/mutation");
const { setPublisher } = await import("@/server/events");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const accountRoute = await import("@/app/api/m/[name]/route");

const SLUG = "noor-studio";
const db = () => getDb();

async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}

const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const post = (url: string, cookie: string | null, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const lastSeen = async (userId: string) =>
  (await db().select({ t: schema.memberships.lastSeenAt }).from(schema.memberships).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.userId, userId))))[0]?.t ?? null;

describe.skipIf(!hasDb)("policy, mutation wrapper and snapshot", () => {
  const cookies: Record<string, string> = {};

  beforeAll(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await db().delete(schema.workspaces).where(eq(schema.workspaces.id, "polcreate1"));
    await insertRows(db(), seedToRows(seed).rows);
    // An approved creator who belongs to no workspace (on the seed's allow-list).
    await db().insert(schema.user).values({ id: "demo-zainab", name: "Zainab", email: "zainab@example.com", emailVerified: true }).onConflictDoNothing();
    for (const uid of ["demo-omar", "demo-amina", "demo-yusuf", "demo-ibrahim", "demo-zainab"]) cookies[uid] = await cookieFor(uid);
  });
  afterAll(async () => {
    setPublisher(undefined);
    await db().delete(schema.workspaces).where(eq(schema.workspaces.id, "polcreate1"));
    await db().delete(schema.user).where(eq(schema.user.id, "demo-zainab"));
    await closePool();
  });

  describe("SEC-3: membership, never a defaulted role", () => {
    it("401 without a session", async () => {
      await expect(requireMember(new Headers(), SLUG)).rejects.toMatchObject({ status: 401 });
      const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`), params({ ws: SLUG }));
      expect(res.status).toBe(401);
    });

    it("403 for a signed-in non-member, and for a workspace that doesn't exist", async () => {
      await expect(requireMember(new Headers({ cookie: cookies["demo-zainab"] }), SLUG)).rejects.toMatchObject({ status: 403 });
      await expect(requireMember(new Headers({ cookie: cookies["demo-omar"] }), "no-such-ws")).rejects.toBeInstanceOf(HttpError);
      const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies["demo-zainab"] } }), params({ ws: SLUG }));
      expect(res.status).toBe(403);
    });

    it("403 for an inactive (invited) membership even when bound to the user", async () => {
      await db().update(schema.memberships).set({ status: "invited" }).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.userId, "demo-yusuf")));
      try {
        await expect(requireMember(new Headers({ cookie: cookies["demo-yusuf"] }), SLUG)).rejects.toMatchObject({ status: 403 });
      } finally {
        await db().update(schema.memberships).set({ status: "active" }).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.userId, "demo-yusuf")));
      }
    });

    it("the role is the row's, per person", async () => {
      for (const [uid, role] of [["demo-omar", "owner"], ["demo-amina", "manager"], ["demo-yusuf", "member"], ["demo-ibrahim", "guest"]]) {
        expect((await requireMember(new Headers({ cookie: cookies[uid] }), SLUG)).role).toBe(role);
      }
    });
  });

  describe("SEC-9: Origin, JSON only, no GET side effects", () => {
    const url = `${ORIGIN}/api/w/${SLUG}/m/workspace.visit`;
    const visit = (req: Request) => mutationRoute.POST(req, params({ ws: SLUG, name: "workspace.visit" }));

    it("rejects a foreign, missing or null Origin and changes nothing", async () => {
      const before = await lastSeen("demo-yusuf");
      for (const origin of ["https://evil.test", "null", "http://tasky.test", "https://tasky.test.evil.test"]) {
        const res = await visit(post(url, cookies["demo-yusuf"], {}, { origin }));
        expect(res.status, origin).toBe(403);
      }
      const noOrigin = new Request(url, { method: "POST", headers: { "content-type": "application/json", cookie: cookies["demo-yusuf"] }, body: "{}" });
      expect((await visit(noOrigin)).status).toBe(403);
      expect(await lastSeen("demo-yusuf")).toEqual(before);
    });

    it("rejects non-JSON bodies (no simple-request CSRF)", async () => {
      const res = await visit(post(url, cookies["demo-yusuf"], "{}", { "content-type": "text/plain" }));
      expect(res.status).toBe(415);
      const form = await visit(post(url, cookies["demo-yusuf"], "a=1", { "content-type": "application/x-www-form-urlencoded" }));
      expect(form.status).toBe(415);
    });

    it("rejects unknown fields (zod .strict())", async () => {
      expect((await visit(post(url, cookies["demo-yusuf"], { role: "owner" }))).status).toBe(400);
    });

    it("a same-origin JSON call by a member succeeds and writes", async () => {
      const res = await visit(post(url, cookies["demo-yusuf"], {}));
      expect(res.status).toBe(200);
      expect(await lastSeen("demo-yusuf")).not.toBeNull();
    });

    it("a non-member's mutation is 403; an unknown mutation is 404; mutation routes have no GET", async () => {
      expect((await visit(post(url, cookies["demo-zainab"], {}))).status).toBe(403);
      expect((await mutationRoute.POST(post(url, cookies["demo-yusuf"], {}), params({ ws: SLUG, name: "nope" }))).status).toBe(404);
      expect((await mutationRoute.POST(post(url, cookies["demo-yusuf"], {}), params({ ws: SLUG, name: "workspace.create" }))).status).toBe(404);
      expect("GET" in mutationRoute).toBe(false);
    });

    it("GET /snapshot writes nothing", async () => {
      const before = await lastSeen("demo-amina");
      const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies["demo-amina"] } }), params({ ws: SLUG }));
      expect(res.status).toBe(200);
      expect(await lastSeen("demo-amina")).toEqual(before);
    });
  });

  describe("transactions, events and ids", () => {
    it("events are published after commit, and never for a rolled-back call", async () => {
      const seen: string[] = [];
      setPublisher((_ws, events) => seen.push(...events.map((e) => e.event.id)));
      const ok = defineMutation({ name: "t.ok", scope: "workspace", schema: z.object({}).strict(), run: async ({ emit }) => emit({ type: "settings", id: "a", op: "upd" }, "workspace") });
      const bad = defineMutation({
        name: "t.bad",
        scope: "workspace",
        schema: z.object({}).strict(),
        run: async ({ emit, tx, ctx }) => {
          emit({ type: "settings", id: "b", op: "upd" }, "workspace");
          await tx.update(schema.memberships).set({ title: "ROLLED BACK" }).where(eq(schema.memberships.userId, ctx.userId));
          throw new Error("boom");
        },
      });
      expect((await runMutation(ok, post(`${ORIGIN}/x`, cookies["demo-omar"], {}), SLUG)).status).toBe(200);
      expect((await runMutation(bad, post(`${ORIGIN}/x`, cookies["demo-omar"], {}), SLUG)).status).toBe(500);
      expect(seen).toEqual(["a"]);
      const titles = await db().select({ t: schema.memberships.title }).from(schema.memberships).where(eq(schema.memberships.userId, "demo-omar"));
      expect(titles.every((r) => r.t !== "ROLLED BACK")).toBe(true);
    });

    it("an approved creator creates a workspace; reusing its id is a 409 id conflict (R3)", async () => {
      const body = { id: "polcreate1", name: "Policy Test", slug: "policy-test", timezone: "Asia/Dhaka" };
      const create = (b: unknown, who = "demo-zainab") => accountRoute.POST(post(`${ORIGIN}/api/m/workspace.create`, cookies[who], b), params({ name: "workspace.create" }));
      expect((await create(body, "demo-yusuf")).status).toBe(403); // not on the allow-list
      expect((await create(body)).status).toBe(200);
      const [m] = await db().select().from(schema.memberships).where(eq(schema.memberships.workspaceId, "polcreate1"));
      expect(m).toMatchObject({ userId: "demo-zainab", role: "owner", status: "active" });
      expect((await create({ ...body, slug: "policy-test-2" })).status).toBe(409);
      expect(await (await create({ ...body, slug: "policy-test-2" })).json()).toEqual({ error: "id_conflict" });
      expect((await create({ ...body, id: "polcreate2" })).status).toBe(409); // slug taken
      expect((await create({ ...body, id: "polcreate2", slug: "tasky-x" })).status).toBe(400); // reserved prefix
    });
  });

  describe("snapshot scope (security.md F2)", () => {
    const snap = async (uid: string) => {
      const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[uid] } }), params({ ws: SLUG }));
      return (await res.json()) as { me: { email: string }; people: Record<string, unknown>[]; projects: { id: string }[]; membership: { role: string }; wsSettings: Record<string, unknown> };
    };

    it("a guest's snapshot holds no one else's email and only shared projects", async () => {
      const owner = await snap("demo-omar");
      const guest = await snap("demo-ibrahim");
      expect(guest.membership.role).toBe("guest");
      expect(guest.projects.length).toBeGreaterThan(0);
      expect(guest.projects.length).toBeLessThan(owner.projects.length);
      // The company's contact address (Settings → General, view-only for guests) is the workspace's, not a person's.
      const text = JSON.stringify({ ...guest, me: undefined, wsSettings: { ...guest.wsSettings, coEmail: undefined } });
      expect(text).not.toMatch(/@example\.com/);
      for (const p of guest.people) expect(Object.keys(p).sort()).toEqual(["id", "image", "name", "role"]);
      expect(guest.people.length).toBeLessThanOrEqual(owner.people.length);
      expect(guest.me.email).toBe("ibrahim@example.com");
    });

    it("prefs, profile and timer are the caller's own only", async () => {
      const member = await snap("demo-yusuf");
      for (const p of member.people) expect(p).not.toHaveProperty("prefs");
      expect(member.people.some((p) => p.email)).toBe(true);
    });
  });
});
