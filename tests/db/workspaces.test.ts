// Workspace deletion, recovery and ownership transfer against real Postgres
// and the parity seed, through the real mutation routes:
// - only the owner deletes or transfers (SEC-1 personas), with the link name
//   typed back and a recent sign-in
// - a deleted workspace is closed to everyone (pages, snapshot, mutations)
//   until its owner restores it; nobody else can restore it or learn of it
// - after 30 days it can't be restored, and the purge job removes it and
//   everything in it; a newer deletion is kept
// - a transfer swaps the roles, moves workspaces.owner_id, keeps the former
//   owner as a manager, and is audited
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { Routed } from "@/server/events";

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
const { runWorkspacePurge, deletedWorkspacesOf } = await import("@/server/workspaces");
const { homeFor } = await import("@/server/policy");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const accountRoute = await import("@/app/api/m/[name]/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const DAY = 86_400_000;

const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const post = (url: string, who: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) });
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(post(`${ORIGIN}/api/w/${SLUG}/m/${name}`, who, body), params({ ws: SLUG, name }));
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string; result?: Record<string, unknown> } };
}
async function account(who: string, name: string, body: unknown) {
  const res = await accountRoute.POST(post(`${ORIGIN}/api/m/${name}`, who, body), params({ name }));
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string; result?: Record<string, unknown> } };
}
const snapStatus = async (who: string) =>
  (await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }))).status;
const wsRow = async () => (await db().select().from(schema.workspaces).where(eq(schema.workspaces.id, WS)))[0];
const roleOf = async (uid: string) =>
  (await db().select({ role: schema.memberships.role }).from(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, uid))))[0]?.role;
const audits = (action: string) => db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, action)));
const emailOf = async (uid: string) =>
  (await db().select({ email: schema.memberships.email }).from(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, uid))))[0].email;
const backdate = (days: number) => db().update(schema.workspaces).set({ deletedAt: new Date(Date.now() - days * DAY) }).where(eq(schema.workspaces.id, WS));
/** Makes every session of `uid` older than the re-authentication window. */
const staleSessions = (uid: string) => db().update(schema.session).set({ createdAt: sql`now() - interval '1 hour'` }).where(eq(schema.session.userId, uid));

describe.skipIf(!hasDb)("workspace deletion, recovery and ownership transfer", () => {
  const events: Routed[] = [];
  async function reseed() {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  }
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(reseed);
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  describe("delete", () => {
    it("only the owner may delete (SEC-1); others change nothing", async () => {
      for (const who of [MANAGER, MEMBER, GUEST]) {
        expect((await call(who, "workspace.delete", { confirm: SLUG })).status, who).toBe(403);
        expect((await wsRow()).deletedAt, who).toBeNull();
      }
      expect(events).toEqual([]);
    });

    it("needs the link name typed back, and a recent sign-in", async () => {
      expect(await call(OWNER, "workspace.delete", { confirm: "noor studio" })).toMatchObject({ status: 400, body: { error: "confirm_mismatch" } });
      await staleSessions(OWNER);
      expect(await call(OWNER, "workspace.delete", { confirm: SLUG })).toMatchObject({ status: 403, body: { error: "reauth_required" } });
      expect((await wsRow()).deletedAt).toBeNull();
    });

    it("is a soft delete: nothing removed, everyone shut out, audited, streams told", async () => {
      const tasksBefore = (await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.workspaceId, WS))).length;
      const res = await call(OWNER, "workspace.delete", { confirm: ` ${SLUG.toUpperCase()} ` });
      expect(res.status).toBe(200);
      const row = await wsRow();
      expect(row.deletedAt).not.toBeNull();
      expect(row.deletedBy).toBe(OWNER);
      expect((await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.workspaceId, WS))).length).toBe(tasksBefore);
      for (const who of [OWNER, MANAGER, MEMBER, GUEST]) expect(await snapStatus(who), who).toBe(403);
      // Mutations refuse too, the owner's included (a second delete).
      expect((await call(OWNER, "workspace.delete", { confirm: SLUG })).status).toBe(403);
      expect((await call(MANAGER, "settings.tasks", { defPrio: "High" })).status).toBe(403);
      expect(await audits("workspace.delete")).toHaveLength(1);
      expect(events.some((e) => e.event.type === "access")).toBe(true);
      // "/" sends the owner to the restore page, the others nowhere near it.
      expect(await homeFor(OWNER, "omar@example.com")).toBe("/deleted-workspaces");
      expect(await homeFor(MANAGER, "amina@example.com")).not.toBe("/deleted-workspaces");
    });
  });

  describe("restore", () => {
    beforeEach(async () => {
      expect((await call(OWNER, "workspace.delete", { confirm: SLUG })).status).toBe(200);
    });

    it("only the owner sees and restores it; others get the same answer as for nothing", async () => {
      expect((await deletedWorkspacesOf(OWNER)).map((w) => w.slug)).toEqual([SLUG]);
      expect(await deletedWorkspacesOf(MANAGER)).toEqual([]);
      for (const who of [MANAGER, MEMBER, GUEST]) {
        expect(await account(who, "workspace.restore", { id: WS }), who).toMatchObject({ status: 404, body: { error: "not_found" } });
      }
      expect(await account(OWNER, "workspace.restore", { id: "nope000000" })).toMatchObject({ status: 404 });
      expect((await wsRow()).deletedAt).not.toBeNull();
    });

    it("brings everything back for everyone", async () => {
      expect(await account(OWNER, "workspace.restore", { id: WS })).toMatchObject({ status: 200, body: { result: { slug: SLUG } } });
      const row = await wsRow();
      expect(row.deletedAt).toBeNull();
      expect(row.deletedBy).toBeNull();
      for (const who of [OWNER, MANAGER, MEMBER, GUEST]) expect(await snapStatus(who), who).toBe(200);
      expect(await audits("workspace.restore")).toHaveLength(1);
      // A live workspace can't be "restored".
      expect((await account(OWNER, "workspace.restore", { id: WS })).status).toBe(404);
    });

    it("not after 30 days", async () => {
      await backdate(31);
      expect(await account(OWNER, "workspace.restore", { id: WS })).toMatchObject({ status: 410, body: { error: "expired" } });
      expect(await deletedWorkspacesOf(OWNER)).toEqual([]);
    });
  });

  describe("purge", () => {
    it("removes a workspace deleted over 30 days ago, with its rows", async () => {
      expect((await call(OWNER, "workspace.delete", { confirm: SLUG })).status).toBe(200);
      await backdate(31);
      expect(await runWorkspacePurge(new Date())).toMatchObject({ workspaces: 1 });
      expect(await wsRow()).toBeUndefined();
      expect(await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.workspaceId, WS))).toEqual([]);
      expect(await db().select({ e: schema.memberships.email }).from(schema.memberships).where(eq(schema.memberships.workspaceId, WS))).toEqual([]);
      // The people keep their accounts.
      expect(await db().select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, OWNER))).toHaveLength(1);
    });

    it("keeps a newer deletion and every live workspace", async () => {
      expect(await runWorkspacePurge(new Date())).toMatchObject({ workspaces: 0 });
      expect((await call(OWNER, "workspace.delete", { confirm: SLUG })).status).toBe(200);
      await backdate(29);
      expect(await runWorkspacePurge(new Date())).toMatchObject({ workspaces: 0 });
      expect(await wsRow()).toBeDefined();
    });
  });

  describe("transfer ownership", () => {
    it("only the owner may transfer (SEC-1)", async () => {
      const email = await emailOf(MEMBER);
      for (const who of [MANAGER, MEMBER, GUEST]) expect((await call(who, "workspace.transferOwnership", { email, confirm: SLUG })).status, who).toBe(403);
      expect((await wsRow()).ownerId).toBe(OWNER);
    });

    it("refuses guests, the owner themself, strangers, a wrong name and a stale sign-in", async () => {
      expect(await call(OWNER, "workspace.transferOwnership", { email: await emailOf(GUEST), confirm: SLUG })).toMatchObject({ status: 409, body: { error: "not_eligible" } });
      expect(await call(OWNER, "workspace.transferOwnership", { email: await emailOf(OWNER), confirm: SLUG })).toMatchObject({ status: 409 });
      expect(await call(OWNER, "workspace.transferOwnership", { email: "nobody@example.com", confirm: SLUG })).toMatchObject({ status: 404 });
      expect(await call(OWNER, "workspace.transferOwnership", { email: await emailOf(MANAGER), confirm: "nope" })).toMatchObject({ status: 400 });
      await staleSessions(OWNER);
      expect(await call(OWNER, "workspace.transferOwnership", { email: await emailOf(MANAGER), confirm: SLUG })).toMatchObject({ status: 403, body: { error: "reauth_required" } });
      expect(await roleOf(OWNER)).toBe("owner");
      expect((await wsRow()).ownerId).toBe(OWNER);
    });

    it("swaps the roles: the new owner runs everything, the former owner stays as a manager", async () => {
      // A revoke left on the member: as owner it no longer applies, so it goes.
      await db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: "r4x8b3nf6a", userId: MEMBER, kind: "revoke" }).onConflictDoNothing();
      const res = await call(OWNER, "workspace.transferOwnership", { email: (await emailOf(MEMBER)).toUpperCase(), confirm: SLUG });
      expect(res).toMatchObject({ status: 200, body: { result: { ownerId: MEMBER, role: "manager" } } });
      expect(await roleOf(MEMBER)).toBe("owner");
      expect(await roleOf(OWNER)).toBe("manager");
      expect((await wsRow()).ownerId).toBe(MEMBER);
      expect(await db().select().from(schema.placeAccess).where(eq(schema.placeAccess.userId, MEMBER))).toEqual([]);
      const [a] = await audits("workspace.transfer");
      expect(a.details).toMatchObject({ from: OWNER, to: MEMBER, toRoleBefore: "member", formerOwnerRole: "manager" });
      expect(events.filter((e) => e.event.type === "access").map((e) => e.to)).toEqual([{ userId: MEMBER }, { userId: OWNER }]);
      // The former owner keeps working here, but can't delete or hand it over any more; the new owner can.
      expect(await snapStatus(OWNER)).toBe(200);
      expect((await call(OWNER, "workspace.delete", { confirm: SLUG })).status).toBe(403);
      expect((await call(OWNER, "workspace.transferOwnership", { email: await emailOf(MANAGER), confirm: SLUG })).status).toBe(403);
      expect((await call(OWNER, "settings.company", { company: "Mine" })).status).toBe(403);
      expect((await call(MEMBER, "settings.company", { company: "Noor Studio Ltd" })).status).toBe(200);
      // One owner: the new owner can't be demoted or removed by the former one.
      expect((await call(OWNER, "member.setRole", { email: await emailOf(MEMBER), role: "member" })).status).toBe(403);
      // And can hand it back.
      cookies[MEMBER] = await cookieFor(MEMBER);
      expect((await call(MEMBER, "workspace.transferOwnership", { email: await emailOf(OWNER), confirm: SLUG })).status).toBe(200);
      expect(await roleOf(OWNER)).toBe("owner");
      expect(await roleOf(MEMBER)).toBe("manager");
    });
  });
});
