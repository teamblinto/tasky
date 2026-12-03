// Phase 3 mutations and snapshot scope against real Postgres and the parity
// seed: each place mutation's validation and policy refusal, a manager
// taken off a project, share-list rules (TM:842-855), delete → batch →
// trash rows, and SEC-2 (a guest's snapshot leaks no unshared place and no
// other user's email). The pure persona × action table is
// tests/unit/place-policy.test.ts (SEC-1).
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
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
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const db = () => getDb();
// Seed places: Noor Studio (s3n7c1vk8p) with folder Client sites (f5c2j8wn3b:
// Website r4x8b3nf6a, Online Store d289ftm4io) and Campaign (g7t2k9cm5w);
// Internal (d6w9m2qj4t): Operations (y1q6v4hd8e), Hiring (10r4763hh0).
// The guest Ibrahim has Website only.
const NOOR = "s3n7c1vk8p";
const INTERNAL = "d6w9m2qj4t";
const CLIENT_SITES = "f5c2j8wn3b";
const WEBSITE = "r4x8b3nf6a";
const STORE = "d289ftm4io";
const CAMPAIGN = "g7t2k9cm5w";
const OPERATIONS = "y1q6v4hd8e";
const HIRING = "10r4763hh0";

const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";

async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}

const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const cookies: Record<string, string> = {};
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; result?: unknown; error?: string } };
}
async function snap(who: string) {
  const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  expect(res.status).toBe(200);
  return res.json();
}
const revoke = (userId: string, placeType: "space" | "folder" | "project", placeId: string) =>
  db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType, placeId, userId, kind: "revoke" });

let n = 0;
/** A fresh valid id (R3 format). */
const nid = () => `zz${(n++).toString(36).padStart(8, "0")}`;

// One valid body per write mutation, against the seed.
const VALID: Record<string, () => Record<string, unknown>> = {
  "space.create": () => ({ id: nid(), name: `Space ${n}` }),
  "space.rename": () => ({ id: INTERNAL, name: "Internal" }),
  "space.delete": () => ({ id: INTERNAL }),
  "folder.create": () => ({ id: nid(), spaceId: INTERNAL, name: `Folder ${n}` }),
  "folder.rename": () => ({ id: CLIENT_SITES, name: "Client sites" }),
  "folder.move": () => ({ id: CLIENT_SITES, spaceId: INTERNAL }),
  "folder.delete": () => ({ id: CLIENT_SITES }),
  "project.create": () => ({ id: nid(), spaceId: INTERNAL, folderId: null, name: `Project ${n}` }),
  "project.rename": () => ({ id: HIRING, name: "Hiring" }),
  "project.move": () => ({ id: HIRING, spaceId: NOOR, folderId: null }),
  "project.reorder": () => ({ from: HIRING, to: OPERATIONS }),
  "project.delete": () => ({ id: HIRING }),
  "access.set": () => ({ placeType: "project", placeId: WEBSITE, guests: [GUEST], removed: [] }),
};
const FAVORITES: Record<string, () => Record<string, unknown>> = {
  "favorite.add": () => ({ targetType: "project", targetId: WEBSITE }),
  "favorite.remove": () => ({ targetType: "project", targetId: WEBSITE }),
  "favorite.reorder": () => ({ keys: [] }),
};
const ALL_BODIES = { ...VALID, ...FAVORITES };

describe.skipIf(!hasDb)("Phase 3: places, sharing, favourites", () => {
  const events: Routed[] = [];

  /** The seed, fresh; its users' sessions go with it, so new cookies too. */
  async function reseed() {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
    await db().insert(schema.user).values({ id: "demo-zainab", name: "Zainab", email: "zainab@example.com", emailVerified: true }).onConflictDoNothing();
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST, "demo-zainab"]) cookies[uid] = await cookieFor(uid);
  }

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    await reseed();
    events.length = 0;
  });
  afterAll(async () => {
    setPublisher(undefined);
    await db().delete(schema.user).where(eq(schema.user.id, "demo-zainab"));
    await closePool();
  });

  describe("validation (zod .strict(), R3 ids)", () => {
    it.each(Object.keys(VALID))("%s rejects an unknown field and a missing one", async (name) => {
      expect((await call(OWNER, name, { ...VALID[name](), extra: 1 })).status).toBe(400);
      expect((await call(OWNER, name, {})).status).toBe(400);
    });
    it("a create needs a client id in the R3 format, and a blank name is refused", async () => {
      expect((await call(OWNER, "space.create", { id: "Not-An-Id", name: "X" })).status).toBe(400);
      expect((await call(OWNER, "space.create", { id: nid(), name: "   " })).status).toBe(400);
    });
    it("reusing an id is a 409 id conflict (R3)", async () => {
      const id = nid();
      expect((await call(OWNER, "space.create", { id, name: "A" })).status).toBe(200);
      expect(await call(OWNER, "space.create", { id, name: "B" })).toMatchObject({ status: 409, body: { error: "id_conflict" } });
    });
    it("a duplicate name is a 409 (case-insensitive)", async () => {
      expect((await call(OWNER, "project.create", { id: nid(), spaceId: INTERNAL, folderId: null, name: "website" })).status).toBe(409);
      expect((await call(OWNER, "space.create", { id: nid(), name: "INTERNAL" })).status).toBe(409);
      expect((await call(OWNER, "folder.create", { id: nid(), spaceId: NOOR, name: "client SITES" })).status).toBe(409);
      expect((await call(OWNER, "project.rename", { id: HIRING, name: "Operations" })).status).toBe(409);
    });
  });

  describe("policy refusal (security.md §5)", () => {
    it.each(Object.keys(VALID))("%s: members and guests get 403 and nothing changes", async (name) => {
      for (const who of [MEMBER, GUEST]) {
        const before = await snap(OWNER);
        expect((await call(who, name, VALID[name]())).status, who).toBe(403);
        expect(await snap(OWNER)).toEqual(before);
      }
      expect(events).toEqual([]);
    });
    it.each(Object.keys(ALL_BODIES))("%s: a removed user (no active membership) gets 403", async (name) => {
      const body = ALL_BODIES[name]();
      expect((await call("demo-zainab", name, body)).status).toBe(403);
      await db().update(schema.memberships).set({ status: "invited" }).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.userId, MANAGER)));
      expect((await call(MANAGER, name, body)).status).toBe(403);
    });
    it("a manager taken off a project can't rename, move, share, delete or favourite it, nor delete its space", async () => {
      await revoke(MANAGER, "project", HIRING);
      expect((await call(MANAGER, "project.rename", { id: HIRING, name: "H2" })).status).toBe(403);
      expect((await call(MANAGER, "project.move", { id: HIRING, spaceId: NOOR, folderId: null })).status).toBe(403);
      expect((await call(MANAGER, "project.reorder", { from: OPERATIONS, to: HIRING })).status).toBe(403);
      expect((await call(MANAGER, "access.set", { placeType: "project", placeId: HIRING, guests: [], removed: [] })).status).toBe(403);
      expect((await call(MANAGER, "project.delete", { id: HIRING })).status).toBe(403);
      expect((await call(MANAGER, "space.delete", { id: INTERNAL })).status).toBe(403);
      expect((await call(MANAGER, "favorite.add", { targetType: "project", targetId: HIRING })).status).toBe(403);
      // …but still manages what they can open.
      expect((await call(MANAGER, "project.rename", { id: OPERATIONS, name: "Ops" })).status).toBe(200);
    });
    it("a guest can't favourite an unshared project, but can a shared one", async () => {
      expect((await call(GUEST, "favorite.add", { targetType: "project", targetId: CAMPAIGN })).status).toBe(403);
      expect((await call(GUEST, "favorite.add", { targetType: "project", targetId: WEBSITE })).status).toBe(200);
    });
    it("a project can't be created in a folder of another space", async () => {
      expect((await call(OWNER, "project.create", { id: nid(), spaceId: INTERNAL, folderId: CLIENT_SITES, name: "X" })).status).toBe(403);
    });
  });

  describe("share lists (TM:842-855)", () => {
    it("the owner shares a project with the guest and takes a member off", async () => {
      const r = await call(OWNER, "access.set", { placeType: "project", placeId: CAMPAIGN, guests: [GUEST], removed: [MEMBER] });
      expect(r.status).toBe(200);
      const rows = await db().select().from(schema.placeAccess).where(and(eq(schema.placeAccess.placeType, "project"), eq(schema.placeAccess.placeId, CAMPAIGN)));
      expect(rows.map((x) => [x.userId, x.kind, x.addedBy]).sort()).toEqual([
        [GUEST, "grant", OWNER],
        [MEMBER, "revoke", OWNER],
      ]);
      const [log] = await db().select().from(schema.auditLog).where(eq(schema.auditLog.action, "share.update"));
      expect(log).toMatchObject({ actorId: OWNER, targetType: "project", targetId: CAMPAIGN });
      expect(events).toHaveLength(3);
      expect(events).toEqual(
        expect.arrayContaining([
          { event: { type: "access", id: CAMPAIGN, op: "upd" }, to: { userId: GUEST } },
          { event: { type: "access", id: CAMPAIGN, op: "upd" }, to: { userId: MEMBER } },
          { event: { type: "project", id: CAMPAIGN, op: "upd" }, to: { places: [{ type: "project", id: CAMPAIGN }] } },
        ]),
      );
      expect((await snap(GUEST)).projects.map((p: { id: string }) => p.id).sort()).toEqual([CAMPAIGN, WEBSITE].sort());
    });
    it("a guest can't be put on the taken-off list, nor a member on the guest list", async () => {
      expect((await call(OWNER, "access.set", { placeType: "project", placeId: CAMPAIGN, guests: [MEMBER], removed: [] })).status).toBe(400);
      expect((await call(OWNER, "access.set", { placeType: "project", placeId: CAMPAIGN, guests: [], removed: [GUEST] })).status).toBe(400);
    });
    it("nobody takes the owner off; only the owner takes a manager off; nobody changes their own entry", async () => {
      expect((await call(OWNER, "access.set", { placeType: "space", placeId: NOOR, guests: [], removed: [OWNER] })).status).toBe(400);
      expect((await call(MANAGER, "access.set", { placeType: "project", placeId: CAMPAIGN, guests: [], removed: [MANAGER] })).status).toBe(403);
      expect((await call(OWNER, "access.set", { placeType: "project", placeId: CAMPAIGN, guests: [], removed: [MANAGER] })).status).toBe(200);
      // The manager saving again without changing anything is fine…
      expect((await call(OWNER, "access.set", { placeType: "project", placeId: CAMPAIGN, guests: [], removed: [MANAGER] })).status).toBe(200);
    });
    it("a manager puts a member back and shares with a guest", async () => {
      await revoke("demo-maryam", "project", OPERATIONS);
      expect((await call(MANAGER, "access.set", { placeType: "project", placeId: OPERATIONS, guests: [GUEST], removed: [] })).status).toBe(200);
      const rows = await db().select().from(schema.placeAccess).where(eq(schema.placeAccess.placeId, OPERATIONS));
      expect(rows.map((r) => r.userId)).toEqual([GUEST]);
    });
  });

  describe("create, rename, move, reorder", () => {
    it("the owner creates a space, a folder in it and a project in the folder; positions and events are the server's", async () => {
      const [s, f, p] = [nid(), nid(), nid()];
      expect((await call(OWNER, "space.create", { id: s, name: "Clients" })).status).toBe(200);
      expect((await call(MANAGER, "folder.create", { id: f, spaceId: s, name: "Retainers" })).status).toBe(200);
      expect((await call(MANAGER, "project.create", { id: p, spaceId: s, folderId: f, name: "Acme" })).status).toBe(200);
      const owner = await snap(OWNER);
      expect(owner.spaces.at(-1)).toMatchObject({ id: s, name: "Clients", position: 2 });
      expect(owner.folders.find((x: { id: string }) => x.id === f)).toMatchObject({ spaceId: s, position: 0 });
      expect(owner.projects.find((x: { id: string }) => x.id === p)).toMatchObject({ spaceId: s, folderId: f, position: 0 });
      expect(events.map((e) => e.event.type)).toEqual(["space", "folder", "project"]);
      // Guests see none of it.
      const guest = await snap(GUEST);
      expect(JSON.stringify(guest)).not.toContain(s);
    });
    it("moving a project out of its folder keeps the folder's share lists on the project", async () => {
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "folder", placeId: CLIENT_SITES, userId: GUEST, kind: "grant" });
      expect((await call(OWNER, "project.move", { id: STORE, spaceId: INTERNAL, folderId: null })).status).toBe(200);
      const [p] = await db().select().from(schema.projects).where(eq(schema.projects.id, STORE));
      expect(p).toMatchObject({ spaceId: INTERNAL, folderId: null, position: 2 });
      expect((await snap(GUEST)).projects.map((x: { id: string }) => x.id)).toContain(STORE);
    });
    it("moving a folder moves its projects and keeps the space's share lists on the folder", async () => {
      await revoke(MEMBER, "space", NOOR);
      expect((await call(OWNER, "folder.move", { id: CLIENT_SITES, spaceId: INTERNAL })).status).toBe(200);
      const projects = await db().select().from(schema.projects).where(inArray(schema.projects.id, [WEBSITE, STORE]));
      expect(projects.every((p) => p.spaceId === INTERNAL && p.folderId === CLIENT_SITES)).toBe(true);
      const member = await snap(MEMBER);
      expect(member.projects.map((x: { id: string }) => x.id)).not.toContain(WEBSITE);
    });
    it("moving a project remaps statuses its new place doesn't have to To Do", async () => {
      await db().update(schema.spaces).set({ statuses: [{ id: "todo" }, { id: "done" }] }).where(eq(schema.spaces.id, INTERNAL));
      await call(OWNER, "project.move", { id: CAMPAIGN, spaceId: INTERNAL, folderId: null });
      const statuses = await db().selectDistinct({ s: schema.tasks.status }).from(schema.tasks).where(and(eq(schema.tasks.projectId, CAMPAIGN), isNull(schema.tasks.deletedAt)));
      expect(statuses.every((r) => ["todo", "done"].includes(r.s))).toBe(true);
    });
    it("reorder moves a project to where another one is (links.js:65-83)", async () => {
      expect((await call(MANAGER, "project.reorder", { from: CAMPAIGN, to: WEBSITE })).status).toBe(200);
      const rows = await db().select({ id: schema.projects.id, pos: schema.projects.position }).from(schema.projects).where(eq(schema.projects.spaceId, NOOR));
      expect(rows.sort((a, b) => a.pos - b.pos).map((r) => r.id)).toEqual([CAMPAIGN, WEBSITE, STORE]);
      expect((await call(MANAGER, "project.reorder", { from: CAMPAIGN, to: HIRING })).status).toBe(403); // another space
    });
    it("favourites: add, reorder, remove — the caller's own only", async () => {
      const web = { targetType: "project", targetId: WEBSITE };
      const store = { targetType: "project", targetId: STORE };
      const folder = { targetType: "folder", targetId: CLIENT_SITES };
      // The seed: Website and Online Store. Adding one again changes nothing.
      expect((await snap(MEMBER)).favorites).toEqual([web, store]);
      await call(MEMBER, "favorite.add", web);
      await call(MEMBER, "favorite.add", folder);
      expect((await snap(MEMBER)).favorites).toEqual([web, store, folder]);
      // Unlisted ones keep their order after the listed ones.
      await call(MEMBER, "favorite.reorder", { keys: [folder, web] });
      expect((await snap(MEMBER)).favorites).toEqual([folder, web, store]);
      await call(MEMBER, "favorite.remove", folder);
      expect((await snap(MEMBER)).favorites).toEqual([web, store]);
      expect((await snap(OWNER)).favorites.some((f: { targetId: string }) => f.targetId === CLIENT_SITES)).toBe(false);
    });
  });

  describe("delete → batch → trash rows", () => {
    it("deleting a project soft-deletes it, its tasks and its notes in one batch, with one trash row per root task and note", async () => {
      const live = await db().select().from(schema.tasks).where(and(eq(schema.tasks.projectId, WEBSITE), isNull(schema.tasks.deletedAt)));
      const notes = await db().select().from(schema.notes).where(and(eq(schema.notes.projectId, WEBSITE), eq(schema.notes.kind, "project"), isNull(schema.notes.deletedAt)));
      expect(live.length).toBeGreaterThan(0);
      expect(notes.length).toBeGreaterThan(0);

      const r = await call(OWNER, "project.delete", { id: WEBSITE });
      expect(r.status).toBe(200);
      const batch = (r.body.result as { batch: string }).batch;
      expect(batch).toMatch(/^[a-z0-9]{10}$/);

      const [p] = await db().select().from(schema.projects).where(eq(schema.projects.id, WEBSITE));
      expect(p.deletedBatch).toBe(batch);
      expect(p.deletedAt).not.toBeNull();
      const tasks = await db().select().from(schema.tasks).where(inArray(schema.tasks.id, live.map((t) => t.id)));
      expect(tasks.every((t) => t.deletedBatch === batch && t.deletedAt && t.trashId)).toBe(true);

      const trash = await db().select().from(schema.trash).where(eq(schema.trash.deletedBatch, batch));
      const roots = live.filter((t) => !t.parentId || !live.some((x) => x.id === t.parentId));
      expect(trash.filter((e) => e.type === "task").map((e) => e.rootId).sort()).toEqual(roots.map((t) => t.id).sort());
      expect(trash.filter((e) => e.type === "projnote").map((e) => e.rootId).sort()).toEqual(notes.map((x) => x.id).sort());
      expect(trash.every((e) => e.deletedBy === OWNER && e.ownerId === OWNER && e.projectId === WEBSITE)).toBe(true);
      // Every task sits under its root's trash row.
      for (const t of tasks) expect(trash.find((e) => e.id === t.trashId)).toBeTruthy();

      const [log] = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "project.delete"), eq(schema.auditLog.targetId, WEBSITE)));
      expect(log.details).toMatchObject({ batch, name: "Website", tasks: live.length, notes: notes.length });
      // Website left everyone's favourites (the seed's Online Store stays).
      expect((await snap(MEMBER)).favorites).toEqual([{ targetType: "project", targetId: STORE }]);
      expect((await snap(GUEST)).projects).toEqual([]);
      expect(events).toEqual([{ event: { type: "project", id: WEBSITE, op: "del" }, to: { places: [{ type: "project", id: WEBSITE }] } }]);
    });
    it("deleting a space takes its folders and projects in one batch", async () => {
      const r = await call(OWNER, "space.delete", { id: NOOR });
      const batch = (r.body.result as { batch: string }).batch;
      const projects = await db().select().from(schema.projects).where(eq(schema.projects.spaceId, NOOR));
      expect(projects.every((p) => p.deletedBatch === batch)).toBe(true);
      const [folder] = await db().select().from(schema.folders).where(eq(schema.folders.id, CLIENT_SITES));
      expect(folder.deletedBatch).toBe(batch);
      expect((await db().select().from(schema.trash).where(eq(schema.trash.deletedBatch, batch))).length).toBeGreaterThan(0);
      expect((await db().select().from(schema.auditLog).where(eq(schema.auditLog.action, "space.delete"))).length).toBe(1);
      const owner = await snap(OWNER);
      expect(owner.spaces.map((s: { id: string }) => s.id)).toEqual([INTERNAL]);
    });
    it("deleting a folder moves its projects up and trashes nothing", async () => {
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "folder", placeId: CLIENT_SITES, userId: GUEST, kind: "grant" });
      const r = await call(MANAGER, "folder.delete", { id: CLIENT_SITES });
      const batch = (r.body.result as { batch: string }).batch;
      expect((await db().select().from(schema.trash).where(eq(schema.trash.deletedBatch, batch))).length).toBe(0);
      const projects = await db().select().from(schema.projects).where(inArray(schema.projects.id, [WEBSITE, STORE]));
      expect(projects.every((p) => p.folderId === null && !p.deletedAt)).toBe(true);
      // The guest keeps Online Store, shared through the folder.
      expect((await snap(GUEST)).projects.map((p: { id: string }) => p.id).sort()).toEqual([STORE, WEBSITE].sort());
    });
  });

  describe("SEC-2: a guest's snapshot", () => {
    it("holds no unshared place id and no other user's email", async () => {
      const owner = await snap(OWNER);
      const guest = await snap(GUEST);
      // The company's contact address (Settings → General, view-only for guests) is the workspace's, not a person's.
      const text = JSON.stringify({ ...guest, me: undefined, wsSettings: { ...guest.wsSettings, coEmail: undefined } });
      const shared = new Set([WEBSITE, NOOR, CLIENT_SITES]);
      const ids = [...owner.spaces, ...owner.folders, ...owner.projects].map((x: { id: string }) => x.id);
      expect(ids.length).toBeGreaterThan(shared.size);
      for (const id of ids) if (!shared.has(id)) expect(text, `unshared ${id} leaked`).not.toContain(id);
      for (const person of owner.people) if (person.id !== GUEST) expect(text).not.toContain(person.email);
      expect(text).not.toMatch(/@example\.com/);
      // Only the guest's own share entries.
      expect(guest.placeAccess.every((a: { userId: string }) => a.userId === GUEST)).toBe(true);
    });
    it("a member taken off a space doesn't see it, and gets only their own share entries", async () => {
      await revoke(MEMBER, "space", INTERNAL);
      const member = await snap(MEMBER);
      const text = JSON.stringify(member);
      for (const id of [INTERNAL, OPERATIONS, HIRING]) expect(text).not.toContain(id);
      expect(member.placeAccess.every((a: { userId: string }) => a.userId === MEMBER)).toBe(true);
    });
  });
});
