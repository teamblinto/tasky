// Phase 9 A against real Postgres and the parity seed: the settings and
// member mutations through the real mutation route.
// - SEC-1: every mutation × owner, manager, member, guest and a removed user
// - SEC-3: no role is defaulted; the owner can't be demoted or removed
// - SEC-22: an audit row per settings save and member change, with no email
// - removal clears share lists, sessions and API tokens; demotion to guest
//   clears share lists and revokes tokens (SEC-21, the token part)
// - department renames move tasks; logo and avatar must be our own uploads
// The pure persona tables are tests/unit/settings-policy.test.ts; the socket
// side of SEC-13 is tests/db/collab.test.ts.
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { and, eq, isNull } from "drizzle-orm";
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
const WS = SEED_WORKSPACE_ID;
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const REMOVED = "demo-zainab"; // a user with no membership here
const WEBSITE = "r4x8b3nf6a";
const NEW_EMAIL = "new.person@example.com";

const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } };
}
const snapStatus = async (who: string) =>
  (await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }))).status;

const emails: Record<string, string> = {};
const settingsRow = async () => (await db().select({ s: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, WS)))[0].s as Record<string, unknown>;
const membership = async (uid: string) =>
  (await db().select().from(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, uid))))[0];
const audits = (action: string) => db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, action)));
async function addToken(uid: string) {
  const token = randomBytes(24).toString("hex");
  await db()
    .insert(schema.apiTokens)
    .values({ id: `tok${randomBytes(4).toString("hex")}`, workspaceId: WS, userId: uid, tokenHash: createHash("sha256").update(token).digest(), last4: token.slice(-4) });
}
const liveTokens = async (uid: string) =>
  (await db().select().from(schema.apiTokens).where(and(eq(schema.apiTokens.userId, uid), eq(schema.apiTokens.workspaceId, WS), isNull(schema.apiTokens.revokedAt)))).length;

type Persona = "owner" | "manager" | "member" | "guest" | "removed";
const UID: Record<Persona, string> = { owner: OWNER, manager: MANAGER, member: MEMBER, guest: GUEST, removed: REMOVED };
const STAFF: Persona[] = ["owner", "manager"];
const EVERYONE: Persona[] = ["owner", "manager", "member", "guest"];

// One valid body per mutation (built after the seed is loaded), and who may send it.
const ROWS: [label: string, name: string, body: () => Record<string, unknown>, allowed: Persona[]][] = [
  ["company name", "settings.company", () => ({ company: "Noor Studio Ltd" }), ["owner"]],
  ["default priority", "settings.tasks", () => ({ defPrio: "High" }), STAFF],
  ["billable default", "settings.tasks", () => ({ billableDefault: true }), ["owner"]],
  ["departments", "settings.depts", () => ({ depts: [{ name: "Management", color: "gray", prev: "Management" }] }), STAFF],
  ["work schedule", "settings.work", () => ({ workStart: "08:00" }), STAFF],
  ["sprint rules", "settings.sprints", () => ({ sprintDays: 10 }), STAFF],
  ["teams", "settings.teams", () => ({ defTeamName: "Everyone" }), STAFF],
  ["team photos", "settings.teams", () => ({ teamPhotos: { default: "" } }), STAFF],
  ["own profile", "me.settings", () => ({ title: "Lead" }), EVERYONE],
  ["own preferences", "me.prefs", () => ({ prefs: { showDone: true } }), EVERYONE],
  ["invite", "member.invite", () => ({ email: NEW_EMAIL, role: "member" }), STAFF],
  ["change a member's role", "member.setRole", () => ({ email: emails[MEMBER], role: "guest" }), STAFF],
  ["remove a guest", "member.remove", () => ({ email: emails[GUEST] }), STAFF],
];

describe.skipIf(!hasDb)("Phase 9: settings and members", () => {
  const events: Routed[] = [];
  async function reseed() {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().insert(schema.user).values({ id: REMOVED, name: "Zainab", email: "zainab@example.com", emailVerified: true }).onConflictDoNothing();
    await db().delete(schema.session).where(eq(schema.session.userId, REMOVED));
    for (const uid of Object.values(UID)) cookies[uid] = await cookieFor(uid);
    for (const m of await db().select().from(schema.memberships).where(eq(schema.memberships.workspaceId, WS))) if (m.userId) emails[m.userId] = m.email;
    events.length = 0;
  }
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(reseed);
  afterAll(async () => {
    setPublisher(undefined);
    await db().delete(schema.user).where(eq(schema.user.id, REMOVED));
    await closePool();
  });

  describe("SEC-1: who may send each mutation", () => {
    for (const [label, name, body, allowed] of ROWS) {
      it(`${label} (${name}): ${allowed.join(", ")}`, async () => {
        for (const p of ["removed", "guest", "member", "manager", "owner"] as Persona[]) {
          await reseed();
          const before = await settingsRow();
          const res = await call(UID[p], name, JSON.parse(JSON.stringify(body())));
          if (allowed.includes(p)) expect(res.status, `${p}: ${JSON.stringify(res.body)}`).toBe(200);
          else {
            expect(res.status, p).toBe(403);
            expect(await settingsRow(), p).toEqual(before);
            expect(events, p).toEqual([]);
          }
        }
      });
    }
    it("one key someone may not change refuses the whole save", async () => {
      const res = await call(MANAGER, "settings.tasks", { defPrio: "Low", billableDefault: true });
      expect(res.status).toBe(403);
      expect((await settingsRow()).defPrio).not.toBe("Low");
    });
    it("every mutation rejects an unknown field", async () => {
      for (const [, name, body] of ROWS) expect((await call(OWNER, name, { ...JSON.parse(JSON.stringify(body())), extra: 1 })).status, name).toBe(400);
    });
  });

  describe("SEC-3: roles", () => {
    it("an invite without a role, or with owner, is refused; nothing is defaulted", async () => {
      expect((await call(OWNER, "member.invite", { email: NEW_EMAIL })).status).toBe(400);
      expect((await call(OWNER, "member.invite", { email: NEW_EMAIL, role: "owner" })).status).toBe(400);
      expect((await call(OWNER, "member.setRole", { email: emails[MEMBER], role: "owner" })).status).toBe(400);
      expect(await db().select().from(schema.memberships).where(eq(schema.memberships.email, NEW_EMAIL))).toEqual([]);
      expect((await membership(MEMBER)).role).toBe("member");
    });
    it("the owner can't be demoted or removed, by a manager or by themself", async () => {
      for (const who of [MANAGER, OWNER]) {
        expect((await call(who, "member.setRole", { email: emails[OWNER], role: "manager" })).status, who).toBe(403);
        expect((await call(who, "member.remove", { email: emails[OWNER] })).status, who).toBe(403);
      }
      expect(await membership(OWNER)).toMatchObject({ role: "owner", status: "active" });
    });
    it("an invite saves exactly the role chosen, as an invited row; listing someone twice is a 409", async () => {
      expect((await call(MANAGER, "member.invite", { email: " New.Person@Example.com ", role: "guest" })).status).toBe(200);
      const [row] = await db().select().from(schema.memberships).where(eq(schema.memberships.email, NEW_EMAIL));
      expect(row).toMatchObject({ role: "guest", status: "invited", userId: null, invitedBy: MANAGER });
      expect(await call(OWNER, "member.invite", { email: NEW_EMAIL.toUpperCase(), role: "member" })).toMatchObject({ status: 409, body: { error: "already_listed" } });
      expect(await call(OWNER, "member.invite", { email: emails[MEMBER], role: "member" })).toMatchObject({ status: 409 });
    });
    it("O5: a manager may change another manager's role and their own", async () => {
      await db().update(schema.memberships).set({ role: "manager" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
      expect((await call(MANAGER, "member.setRole", { email: emails[MEMBER], role: "member" })).status).toBe(200);
      expect((await call(MANAGER, "member.setRole", { email: emails[MANAGER], role: "member" })).status).toBe(200);
      expect((await membership(MANAGER)).role).toBe("member");
      // …and from then on can't.
      expect((await call(MANAGER, "member.setRole", { email: emails[MEMBER], role: "guest" })).status).toBe(403);
    });
    it("an unknown email is a 404", async () => {
      expect((await call(OWNER, "member.setRole", { email: "nobody@example.com", role: "member" })).status).toBe(404);
      expect((await call(OWNER, "member.remove", { email: "nobody@example.com" })).status).toBe(404);
    });
  });

  describe("removal and demotion (security.md §4.4, §8.6; SEC-21 token part)", () => {
    it("removal deletes the membership, share lists, sessions and tokens; the person is refused at once", async () => {
      await db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: WEBSITE, userId: MEMBER, kind: "revoke" });
      await addToken(MEMBER);
      expect(await snapStatus(MEMBER)).toBe(200);
      expect((await call(MANAGER, "member.remove", { email: emails[MEMBER] })).status).toBe(200);
      expect(await membership(MEMBER)).toBeUndefined();
      expect(await db().select().from(schema.placeAccess).where(and(eq(schema.placeAccess.workspaceId, WS), eq(schema.placeAccess.userId, MEMBER)))).toEqual([]);
      expect(await liveTokens(MEMBER)).toBe(0);
      expect(await db().select().from(schema.session).where(eq(schema.session.userId, MEMBER))).toEqual([]);
      expect(await snapStatus(MEMBER)).toBeGreaterThanOrEqual(401);
      expect((await call(MEMBER, "me.prefs", { prefs: { showDone: true } })).status).toBeGreaterThanOrEqual(401);
      expect(events).toEqual(
        expect.arrayContaining([
          { event: { type: "member", id: MEMBER, op: "del" }, to: "workspace" },
          { event: { type: "access", id: MEMBER, op: "upd" }, to: { userId: MEMBER } },
        ]),
      );
      // Their tasks stay (the prototype kept them).
      expect((await db().select().from(schema.tasks).where(eq(schema.tasks.workspaceId, WS))).length).toBeGreaterThan(0);
    });
    it("someone removed can be invited again, and comes back as an invite", async () => {
      expect((await call(OWNER, "member.remove", { email: emails[GUEST] })).status).toBe(200);
      expect((await call(OWNER, "member.invite", { email: emails[GUEST], role: "guest" })).status).toBe(200);
      const [row] = await db().select().from(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.email, emails[GUEST])));
      expect(row).toMatchObject({ status: "invited", userId: null, role: "guest" });
    });
    it("removing an invite drops the row", async () => {
      await call(OWNER, "member.invite", { email: NEW_EMAIL, role: "member" });
      expect((await call(OWNER, "member.remove", { email: NEW_EMAIL })).status).toBe(200);
      expect(await db().select().from(schema.memberships).where(eq(schema.memberships.email, NEW_EMAIL))).toEqual([]);
    });
    it("demotion to guest clears share lists and revokes tokens, keeps sessions; the snapshot is a guest's", async () => {
      await addToken(MEMBER);
      await db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: WEBSITE, userId: MEMBER, kind: "revoke" });
      expect((await call(OWNER, "member.setRole", { email: emails[MEMBER], role: "guest" })).status).toBe(200);
      expect(await liveTokens(MEMBER)).toBe(0);
      expect(await db().select().from(schema.placeAccess).where(and(eq(schema.placeAccess.workspaceId, WS), eq(schema.placeAccess.userId, MEMBER)))).toEqual([]);
      const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[MEMBER] } }), params({ ws: SLUG }));
      const s = (await res.json()) as { membership: { role: string }; projects: unknown[] };
      expect(s.membership.role).toBe("guest");
      expect(s.projects).toEqual([]);
      expect(events).toEqual(expect.arrayContaining([{ event: { type: "access", id: MEMBER, op: "upd" }, to: { userId: MEMBER } }]));
    });
    it("a change between member and manager clears share lists but keeps tokens", async () => {
      await addToken(MEMBER);
      expect((await call(OWNER, "member.setRole", { email: emails[MEMBER], role: "manager" })).status).toBe(200);
      expect(await liveTokens(MEMBER)).toBe(1);
    });
  });

  describe("SEC-22: audit rows, with no email", () => {
    it("a settings save records who, what and the values changed", async () => {
      await call(OWNER, "settings.company", { company: "Noor Studio Ltd", coWeb: "" });
      const [row] = await audits("settings.company");
      expect(row).toMatchObject({ actorId: OWNER, via: "session", targetType: "workspace", targetId: WS });
      expect((row.details as { changes: Record<string, { to: unknown }> }).changes.company.to).toBe("Noor Studio Ltd");
    });
    it("invite, role change and removal each leave one row naming nobody by email", async () => {
      await call(OWNER, "member.invite", { email: NEW_EMAIL, role: "member" });
      await call(MANAGER, "member.setRole", { email: emails[MEMBER], role: "guest" });
      await call(OWNER, "member.remove", { email: emails[GUEST] });
      const rows = [...(await audits("member.invite")), ...(await audits("member.role")), ...(await audits("member.remove"))];
      expect(rows.map((r) => [r.action, r.actorId])).toEqual([
        ["member.invite", OWNER],
        ["member.role", MANAGER],
        ["member.remove", OWNER],
      ]);
      expect(rows[1]).toMatchObject({ targetId: MEMBER, details: { from: "member", to: "guest" } });
      expect(rows[2]).toMatchObject({ targetId: GUEST, details: { role: "guest" } });
      expect(JSON.stringify(rows)).not.toContain("@");
      expect(JSON.stringify(events)).not.toContain("@");
    });
    it("a refused change writes no row", async () => {
      await call(MEMBER, "settings.company", { company: "X" });
      await call(GUEST, "member.invite", { email: NEW_EMAIL, role: "member" });
      expect(await audits("settings.company")).toEqual([]);
      expect(await audits("member.invite")).toEqual([]);
    });
  });

  describe("the snapshot's settings and team list (Phase 9 B; security.md F2, SEC-2)", () => {
    type Snap = {
      wsSettings: { workHours: Record<string, string>; fullHours: Record<string, string>; teams: { members: string[] }[] };
      invites: { email: string }[];
      people: { id: string; name: string; title?: string; email?: string }[];
      membership: { prefs: Record<string, unknown> };
      me: { name: string };
    };
    const snapOf = async (who: string) =>
      (await (await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }))).json()) as Snap;
    beforeEach(async () => {
      await call(OWNER, "member.invite", { email: NEW_EMAIL, role: "member" });
      await call(OWNER, "settings.sprints", { workHours: { [GUEST]: "4h", [MEMBER]: "6h" }, fullHours: { [MANAGER]: "7h" } });
    });
    it("a guest gets no email anywhere, no invites, only their own hours, and teams by visible person id", async () => {
      const s = await snapOf(GUEST);
      // Their own email (the profile control) is theirs; nobody else's is sent.
      const text = JSON.stringify(s).toLowerCase();
      for (const [uid, email] of Object.entries(emails)) if (uid !== GUEST) expect(text.includes(email.toLowerCase()), uid).toBe(false);
      expect(text.includes(NEW_EMAIL)).toBe(false);
      expect(s.invites).toEqual([]);
      expect(s.wsSettings.workHours).toEqual({ [GUEST]: "4h" });
      expect(s.wsSettings.fullHours).toEqual({});
      const ids = new Set(s.people.map((p) => p.id));
      for (const t of s.wsSettings.teams) for (const m of t.members) expect(ids.has(m), m).toBe(true);
      expect(s.wsSettings.teams[0].members.length).toBeGreaterThan(0);
    });
    it("a member sees the team list with emails and invites, but only their own hours", async () => {
      const s = await snapOf(MEMBER);
      expect(s.invites.map((i) => i.email)).toEqual([NEW_EMAIL]);
      expect(s.wsSettings.workHours).toEqual({ [MEMBER]: "6h" });
      expect(s.wsSettings.fullHours).toEqual({});
      expect(s.people.find((p) => p.id === OWNER)?.email).toBe(emails[OWNER]);
    });
    it("owners and managers get every person's hours", async () => {
      for (const who of [OWNER, MANAGER]) {
        const s = await snapOf(who);
        expect(s.wsSettings.workHours).toMatchObject({ [GUEST]: "4h", [MEMBER]: "6h" });
        expect(s.wsSettings.fullHours).toEqual({ [MANAGER]: "7h" });
      }
    });
    it("someone's Profile name and title are what others see; preferences come back on the next load", async () => {
      await call(MEMBER, "me.settings", { name: "Yusuf K.", title: "Lead developer" });
      await call(MEMBER, "me.prefs", { prefs: { collapsed: true, closed: { x: true } } });
      const guest = await snapOf(GUEST);
      const owner = await snapOf(OWNER);
      expect(owner.people.find((p) => p.id === MEMBER)).toMatchObject({ name: "Yusuf K.", title: "Lead developer" });
      // A guest gets a name and picture only (security.md F2).
      expect(guest.people.find((p) => p.id === MEMBER)).toEqual({ id: MEMBER, name: "Yusuf K.", image: expect.anything(), role: "member" });
      const mine = await snapOf(MEMBER);
      expect(mine.me.name).toBe("Yusuf K.");
      expect(mine.membership.prefs).toMatchObject({ collapsed: true, closed: { x: true } });
    });
  });

  describe("section rules", () => {
    it("Work schedule and Sprint rules are re-checked on the server", async () => {
      expect((await call(OWNER, "settings.work", { workStart: "18:00", workEnd: "09:00" })).status).toBe(400);
      expect((await call(OWNER, "settings.sprints", { sprintDays: 0 })).status).toBe(400);
      expect((await call(OWNER, "settings.sprints", { planMin: 90, planMax: 80 })).status).toBe(400);
      expect((await call(OWNER, "settings.sprints", { workHours: { "not-a-member": "4h" } })).status).toBe(400);
      expect((await call(OWNER, "settings.sprints", { workHours: { [MEMBER]: "6h" } })).status).toBe(200);
    });
    it("a renamed department moves its tasks and people; a deleted one clears them", async () => {
      await db().update(schema.tasks).set({ dept: "Design" }).where(eq(schema.tasks.id, "p8w4n1zr6t"));
      await db().update(schema.tasks).set({ dept: "Marketing" }).where(eq(schema.tasks.id, "emf2k3pveu"));
      const touched = (await db().select({ id: schema.tasks.id, dept: schema.tasks.dept }).from(schema.tasks).where(eq(schema.tasks.workspaceId, WS)))
        .filter((t) => t.dept === "Design" || t.dept === "Marketing")
        .map((t) => t.id)
        .sort();
      const res = await call(MANAGER, "settings.depts", {
        depts: [
          { name: "Management", color: "gray", prev: "Management" },
          { name: "Development", color: "blue", prev: "Development" },
          { name: "Product design", color: "purple", prev: "Design" },
        ],
      });
      expect(res.status).toBe(200);
      const dept = async (id: string) => (await db().select({ d: schema.tasks.dept }).from(schema.tasks).where(eq(schema.tasks.id, id)))[0].d;
      expect(await dept("p8w4n1zr6t")).toBe("Product design");
      expect(await dept("emf2k3pveu")).toBe("");
      expect((await settingsRow()).depts).toEqual([
        { name: "Management", color: "gray" },
        { name: "Development", color: "blue" },
        { name: "Product design", color: "purple" },
      ]);
      expect(events.filter((e) => e.event.type === "task").map((e) => e.event.id).sort()).toEqual(touched);
    });
    it("a department can't claim a name that wasn't loaded, or twice", async () => {
      expect((await call(OWNER, "settings.depts", { depts: [{ name: "X", color: "gray", prev: "Nope" }] })).status).toBe(400);
      expect(
        (await call(OWNER, "settings.depts", { depts: [{ name: "X", color: "gray", prev: "Design" }, { name: "Y", color: "gray", prev: "Design" }] })).status,
      ).toBe(400);
    });
    it("teams keep only people on the team list, and ids are unique", async () => {
      const res = await call(OWNER, "settings.teams", { teams: [{ id: "zzteam0001", name: " ", color: "blue", members: [emails[MEMBER].toUpperCase(), "stranger@example.com"] }] });
      expect(res.status).toBe(200);
      expect((await settingsRow()).teams).toEqual([{ id: "zzteam0001", name: "Untitled team", color: "blue", members: [emails[MEMBER]] }]);
      const dup = { id: "zzteam0001", name: "A", color: "blue", members: [] };
      expect((await call(OWNER, "settings.teams", { teams: [dup, dup] })).status).toBe(400);
    });
    it("a logo or avatar must be a file uploaded as exactly that", async () => {
      expect((await call(OWNER, "settings.company", { coLogo: "zznofile01" })).status).toBe(400);
      expect((await call(MEMBER, "me.settings", { avatar: "zznofile01" })).status).toBe(400);
      expect((await call(OWNER, "settings.company", { coLogo: "" })).status).toBe(200);
    });
    describe("team photos", () => {
      const A = { id: "zzteam0001", name: "A", color: "blue", members: [] };
      const B = { id: "zzteam0002", name: "B", color: "teal", members: [] };
      const OTHER = "zzotherws1";
      let n = 0;
      /** A stored file's row (the upload itself is tests/db/files.test.ts). */
      async function file(o: Partial<typeof schema.files.$inferInsert> = {}) {
        const id = `zzphoto${String(n++).padStart(3, "0")}`;
        await db()
          .insert(schema.files)
          .values({ id, workspaceId: WS, key: `ws/${WS}/${id}`, name: "team.jpg", size: 10, mime: "image/jpeg", uploadedBy: MANAGER, ownerType: "teamphoto", ownerId: WS, ...o });
        return id;
      }
      const save = async (who: string, body: Record<string, unknown>) => (await call(who, "settings.teams", body)).status;
      const photos = async () => (await settingsRow()).teamPhotos;
      beforeEach(async () => {
        n = 0;
        expect(await save(OWNER, { teams: [A, B] })).toBe(200);
      });

      it("an owner and a manager set, change and remove one, on a team and on the default team", async () => {
        for (const who of [OWNER, MANAGER]) {
          const [first, second, everyone] = [await file(), await file(), await file()];
          events.length = 0;
          expect(await save(who, { teamPhotos: { [A.id]: first, default: everyone } })).toBe(200);
          expect(await photos()).toEqual({ [A.id]: first, default: everyone });
          // Another open window reads it again on this event.
          expect(events).toEqual([{ event: { type: "settings", id: WS, op: "upd" }, to: "workspace" }]);
          expect(await save(who, { teamPhotos: { [A.id]: second } })).toBe(200);
          expect(await photos()).toEqual({ [A.id]: second, default: everyone });
          expect(await save(who, { teamPhotos: { [A.id]: "", default: "" } })).toBe(200);
          expect(await photos()).toEqual({});
        }
      });
      it("a save without photos keeps them; a new team gets one with its first save; a deleted team's goes", async () => {
        const [a, b, d] = [await file(), await file(), await file()];
        expect(await save(MANAGER, { teamPhotos: { [A.id]: a, default: d } })).toBe(200);
        expect(await save(MANAGER, { teams: [{ ...A, name: "Renamed" }, B] })).toBe(200);
        expect(await photos()).toEqual({ [A.id]: a, default: d });
        const C = { ...B, id: "zzteam0003" };
        expect(await save(MANAGER, { teams: [A, B, C], teamPhotos: { [C.id]: b } })).toBe(200);
        expect(await photos()).toEqual({ [A.id]: a, default: d, [C.id]: b });
        expect(await save(MANAGER, { teams: [B, C] })).toBe(200);
        expect(await photos()).toEqual({ default: d, [C.id]: b });
        // A photo for a team that isn't there is dropped.
        expect(await save(MANAGER, { teamPhotos: { [A.id]: a } })).toBe(200);
        expect(await photos()).toEqual({ default: d, [C.id]: b });
      });
      it("refuses an unknown file, a logo, another workspace's and a removed one, and changes nothing", async () => {
        await db().insert(schema.workspaces).values({ id: OTHER, slug: "zz-other-ws", name: "Other", ownerId: OWNER, timezone: "UTC", settings: {} });
        try {
          const good = await file();
          expect(await save(OWNER, { teamPhotos: { [A.id]: good } })).toBe(200);
          const bad = {
            unknown: "zznofile01",
            logo: await file({ ownerType: "logo" }),
            "another workspace's": await file({ workspaceId: OTHER, ownerId: OTHER }),
            removed: await file({ deletedAt: new Date() }),
          };
          for (const [label, id] of Object.entries(bad)) expect(await save(OWNER, { teamPhotos: { [A.id]: id }, defTeamName: "Changed" }), label).toBe(400);
          expect(await photos()).toEqual({ [A.id]: good });
          expect((await settingsRow()).defTeamName).not.toBe("Changed");
        } finally {
          await db().delete(schema.workspaces).where(eq(schema.workspaces.id, OTHER));
        }
      });
      it("a saved photo whose file is gone doesn't block another save", async () => {
        const a = await file();
        expect(await save(OWNER, { teamPhotos: { [A.id]: a } })).toBe(200);
        await db().update(schema.files).set({ deletedAt: new Date() }).where(eq(schema.files.id, a));
        expect(await save(OWNER, { teams: [{ ...A, name: "Renamed" }, B], teamPhotos: { [A.id]: a } })).toBe(200);
        expect(await photos()).toEqual({ [A.id]: a });
      });
      it("a guest and a member get the photos in their snapshot", async () => {
        const a = await file();
        expect(await save(OWNER, { teamPhotos: { [A.id]: a } })).toBe(200);
        for (const who of [GUEST, MEMBER]) {
          const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
          expect(((await res.json()) as { wsSettings: { teamPhotos: unknown } }).wsSettings.teamPhotos, who).toEqual({ [A.id]: a });
        }
      });
    });
    it("own settings go to the caller's membership only, and only name, title and picture tell everyone", async () => {
      expect((await call(GUEST, "me.settings", { title: "Consultant", dateFmt: "dmy", notif: { assign: true, mention: false, like: true, comment: true, due: true, status: false } })).status).toBe(200);
      expect((await membership(GUEST)).profile).toMatchObject({ title: "Consultant", dateFmt: "dmy", notif: { mention: false } });
      expect((await membership(MEMBER)).profile).not.toMatchObject({ title: "Consultant" });
      expect(events).toEqual([{ event: { type: "member", id: GUEST, op: "upd" }, to: "workspace" }]);
      events.length = 0;
      await call(GUEST, "me.settings", { time24: true });
      expect(events).toEqual([{ event: { type: "member", id: GUEST, op: "upd" }, to: { userId: GUEST } }]);
    });
    it("a save that doesn't send a notification switch keeps it (an older tab)", async () => {
      const older = { assign: true, mention: false, like: true, comment: true, due: true, status: false };
      expect((await call(MEMBER, "me.settings", { notif: { ...older, approval: false } })).status).toBe(200);
      expect((await call(MEMBER, "me.settings", { title: "Lead", notif: { ...older, mention: true } })).status).toBe(200);
      expect((await membership(MEMBER)).profile).toMatchObject({ title: "Lead", notif: { mention: true, approval: false } });
    });
    it("preferences merge and emit nothing", async () => {
      await call(MEMBER, "me.prefs", { prefs: { showDone: true } });
      await call(MEMBER, "me.prefs", { prefs: { mtView: "board" } });
      expect((await membership(MEMBER)).prefs).toMatchObject({ showDone: true, mtView: "board" });
      expect(events).toEqual([]);
      expect((await call(MEMBER, "me.prefs", { prefs: { notAPref: 1 } })).status).toBe(400);
    });
  });
});
