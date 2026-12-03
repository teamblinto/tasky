// Phase 11 A against real Postgres and the parity seed, through the real
// mutation route: time entries (SEC-5: own entries only, for every role;
// the server sets the author and the logged minutes), the time rows of the
// SEC-1 table (the snapshot's time slice follows the task's project), the
// Timesheet cell (time.setDay), soft deletes with a batch (Phase 13), the
// per-person timer and its events, and the estimate re-split on date changes.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { TimeResult } from "@/lib/timeEntries";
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
const { buildSnapshot } = await import("@/server/snapshot");
const { membershipFor } = await import("@/server/policy");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const MARYAM = "demo-maryam";
const GUEST = "demo-ibrahim";
const ROLES = { owner: OWNER, manager: MANAGER, member: MEMBER, guest: GUEST } as const;
// Website (shared with the guest): DEV has Omar's log-omar-1 and Amina's
// log-amina-pm-1; ABOUT is the guest's. Campaign (not shared): TEMPLATES,
// with Maryam's entries.
const DEV = "p8w4n1zr6t";
const ABOUT = "hhz630s6hz";
const TEMPLATES = "emf2k3pveu";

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
  return { status: res.status, body: (await res.json()) as { ok?: boolean; result?: TimeResult; error?: string } };
}
const entry = async (id: string) => (await db().select().from(schema.timeEntries).where(eq(schema.timeEntries.id, id)))[0];
const timerOf = async (uid: string) =>
  (await db().select({ timer: schema.memberships.timer }).from(schema.memberships).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.userId, uid))))[0]?.timer;
const snapshotOf = async (uid: string) => buildSnapshot((await membershipFor(uid, SLUG))!);

let n = 0;
const nid = () => `zt${(n++).toString(36).padStart(8, "0")}`;
const fields = { date: "2026-11-30", time: "10:00", workMins: 60, note: " Fixing ", billable: true };

const VALID: Record<string, () => Record<string, unknown>> = {
  "time.create": () => ({ id: nid(), taskId: DEV, ...fields }),
  "time.edit": () => ({ id: "log-omar-1", ...fields }),
  "time.delete": () => ({ id: "log-omar-1" }),
  "time.setDay": () => ({ id: nid(), taskId: DEV, date: "2026-11-30", time: "10:00", workMins: 30 }),
  "timer.start": () => ({ taskId: DEV }),
  "timer.log": () => ({ id: nid(), ...fields }),
};

describe.skipIf(!hasDb)("Phase 11: time entries and the timer", () => {
  const events: Routed[] = [];

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, MARYAM, GUEST]) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  });
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  describe("validation (SEC-4)", () => {
    it.each(Object.keys(VALID))("%s rejects an unknown field and a missing one", async (name) => {
      expect((await call(OWNER, name, { ...VALID[name](), extra: 1 })).status).toBe(400);
      expect((await call(OWNER, name, {})).status).toBe(400);
    });
    it("never takes the author or the logged minutes from the client (§8.3)", async () => {
      for (const extra of [{ who: MEMBER }, { userId: MEMBER }, { mins: 1 }, { deletedAt: null }]) {
        expect((await call(OWNER, "time.create", { ...VALID["time.create"](), ...extra })).status).toBe(400);
      }
    });
    it("refuses more than 24h of work, 0 minutes, and a bad date or time", async () => {
      for (const bad of [{ workMins: 1441 }, { workMins: 0 }, { date: "2026-02-30" }, { time: "24:00" }]) {
        expect((await call(OWNER, "time.create", { ...VALID["time.create"](), ...bad })).status).toBe(400);
      }
    });
  });

  describe("create: as the caller, with the break share (B1.4.3)", () => {
    it("stores the caller as author, the trimmed note and mins = work × 9/8", async () => {
      const id = nid();
      const res = await call(MEMBER, "time.create", { id, taskId: DEV, ...fields, workMins: 480 });
      expect(res.status).toBe(200);
      const row = await entry(id);
      expect(row).toMatchObject({ userId: MEMBER, taskId: DEV, workMins: 480, mins: 540, note: "Fixing", billable: true, date: "2026-11-30", time: "10:00" });
      expect(res.body.result?.entries).toEqual([expect.objectContaining({ id, who: MEMBER, mins: 540 })]);
      expect(events).toEqual([{ event: { type: "time", id: DEV, op: "new" }, to: { places: [{ type: "project", id: expect.any(String) }] } }]);
    });
    it("a guest logs time on a shared task, never on an unshared one (404, the id isn't confirmed)", async () => {
      expect((await call(GUEST, "time.create", { id: nid(), taskId: ABOUT, ...fields })).status).toBe(200);
      expect((await call(GUEST, "time.create", { id: nid(), taskId: TEMPLATES, ...fields })).status).toBe(404);
    });
    it("a reused id is 409 id_conflict (R3)", async () => {
      expect((await call(OWNER, "time.create", { id: "log-omar-1", taskId: DEV, ...fields })).status).toBe(400);
      const id = nid();
      await call(OWNER, "time.create", { id, taskId: DEV, ...fields });
      expect((await call(OWNER, "time.create", { id, taskId: DEV, ...fields })).status).toBe(409);
    });
  });

  // SEC-5: time entries are own only, for every role (security.md §5, §10).
  describe("SEC-5: own entries only, for every role", () => {
    it.each(Object.entries(ROLES))("%s can't edit or delete someone else's entry", async (_role, uid) => {
      // log-amina-pm-1 is the manager's; log-omar-1 the owner's (both on DEV, Website: every role can open it).
      const other = uid === MANAGER ? "log-omar-1" : "log-amina-pm-1";
      const before = await entry(other);
      expect((await call(uid, "time.edit", { id: other, ...fields })).status).toBe(403);
      expect((await call(uid, "time.delete", { id: other })).status).toBe(403);
      expect(await entry(other)).toEqual(before);
    });
    it.each(Object.entries(ROLES))("%s edits and deletes their own entry", async (_role, uid) => {
      const id = nid();
      expect((await call(uid, "time.create", { id, taskId: DEV, ...fields })).status).toBe(200);
      expect((await call(uid, "time.edit", { id, ...fields, note: "Changed" })).status).toBe(200);
      expect((await entry(id)).note).toBe("Changed");
      const del = await call(uid, "time.delete", { id });
      expect(del.status).toBe(200);
      expect(del.body.result?.removed).toEqual([id]);
      expect(del.body.result?.batch).toMatch(/^[a-z0-9]{10}$/);
    });
    it("an entry on a task the caller can't open answers 404 (guest, Campaign)", async () => {
      expect((await call(GUEST, "time.edit", { id: "log-maryam-2026-11-24-3", ...fields })).status).toBe(404);
      expect((await call(GUEST, "time.delete", { id: "log-maryam-2026-11-24-3" })).status).toBe(404);
    });
    it("an author taken off the project can no longer change their entry", async () => {
      const [task] = await db().select({ projectId: schema.tasks.projectId }).from(schema.tasks).where(eq(schema.tasks.id, TEMPLATES));
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: task.projectId, userId: MARYAM, kind: "revoke" });
      expect((await call(MARYAM, "time.delete", { id: "log-maryam-2026-11-24-3" })).status).toBe(404);
    });
  });

  describe("edit (B1.4.6)", () => {
    it("recomputes the minutes only when the duration or the date changes", async () => {
      // log-omar-1: 120 work, 135 logged (an older break share). A new note keeps 135.
      await call(OWNER, "time.edit", { id: "log-omar-1", date: "2026-11-30", time: "09:00", workMins: 120, note: "n", billable: false });
      expect(await entry("log-omar-1")).toMatchObject({ mins: 135, workMins: 120, note: "n" });
      await call(OWNER, "time.edit", { id: "log-omar-1", date: "2026-11-30", time: "09:00", workMins: 160, note: "n", billable: false });
      expect(await entry("log-omar-1")).toMatchObject({ mins: 180, workMins: 160 });
    });
    it("a deleted entry is 404 (the editor's \"This time entry was deleted\")", async () => {
      await call(OWNER, "time.delete", { id: "log-omar-1" });
      expect((await call(OWNER, "time.edit", { id: "log-omar-1", ...fields })).status).toBe(404);
    });
  });

  describe("delete: soft, in a batch (Phase 13 Undo)", () => {
    it("stamps deleted_at and deleted_batch, and the snapshot drops it", async () => {
      const res = await call(OWNER, "time.delete", { id: "log-omar-1" });
      const row = await entry("log-omar-1");
      expect(row.deletedAt).not.toBeNull();
      expect(row.deletedBatch).toBe(res.body.result?.batch);
      expect((await snapshotOf(OWNER)).time.entries["log-omar-1"]).toBeUndefined();
      expect(events.map((e) => e.event)).toEqual([{ type: "time", id: DEV, op: "del" }]);
    });
    it("Undo puts it back for its author only, and returns it for the store (Phase 11 C)", async () => {
      const batchId = (await call(OWNER, "time.delete", { id: "log-omar-1" })).body.result!.batch!;
      events.length = 0;
      expect((await call(MANAGER, "undo", { batchId })).status).toBe(403);
      const undo = await call(OWNER, "undo", { batchId });
      expect(undo.status).toBe(200);
      const result = undo.body.result as unknown as { entries: { id: string; who: string }[] };
      expect(result.entries.map((e) => [e.id, e.who])).toEqual([["log-omar-1", OWNER]]);
      expect((await entry("log-omar-1")).deletedAt).toBeNull();
      expect((await snapshotOf(OWNER)).time.entries["log-omar-1"]).toBeDefined();
      expect(events.map((e) => e.event)).toEqual([{ type: "time", id: DEV, op: "upd" }]);
      expect((await call(OWNER, "undo", { batchId })).status).toBe(404);
    });
  });

  describe("Team → Priorities data (B2 §3.5; security.md §5 Team page)", () => {
    it("owners and managers get each person's Priority List over tasks they can open; members and guests get none", async () => {
      for (const uid of [OWNER, MANAGER]) {
        const s = await snapshotOf(uid);
        const lists = s.teamPriorities ?? {};
        expect(Object.keys(lists).length, uid).toBeGreaterThan(1);
        for (const ids of Object.values(lists)) for (const id of ids) expect(s.tasks[id], `${uid} ${id}`).toBeDefined();
      }
      for (const uid of [MEMBER, GUEST]) expect((await snapshotOf(uid)).teamPriorities, uid).toEqual({});
    });
  });

  describe("time.setDay: a Timesheet cell (B2 §1.6)", () => {
    const mine = async (uid: string, task: string, date: string) =>
      (await db().select().from(schema.timeEntries).where(and(eq(schema.timeEntries.taskId, task), eq(schema.timeEntries.userId, uid), eq(schema.timeEntries.date, date)))).filter((r) => !r.deletedAt);
    it("grows by one new entry with the billable default", async () => {
      const id = nid();
      // log-omar-1: 120 working minutes on 2026-11-30. Typing 3h adds 60.
      expect((await call(OWNER, "time.setDay", { id, taskId: DEV, date: "2026-11-30", time: "14:00", workMins: 180 })).status).toBe(200);
      expect(await entry(id)).toMatchObject({ userId: OWNER, workMins: 60, mins: 68, time: "14:00", note: "", billable: false });
    });
    it("shrinks the latest entry first, and 0 clears the day softly in a batch", async () => {
      await call(OWNER, "time.create", { id: "zzlatest01", taskId: DEV, ...fields, time: "16:00", workMins: 30 });
      await call(OWNER, "time.setDay", { id: nid(), taskId: DEV, date: "2026-11-30", time: "10:00", workMins: 100 });
      // 150 → 100: the 16:00 entry (30) goes, then the 09:00 one loses 20.
      expect((await entry("zzlatest01")).deletedAt).not.toBeNull();
      expect(await entry("log-omar-1")).toMatchObject({ workMins: 100 });
      const res = await call(OWNER, "time.setDay", { id: nid(), taskId: DEV, date: "2026-11-30", time: "10:00", workMins: 0 });
      expect(res.body.result?.removed).toEqual(["log-omar-1"]);
      expect(await mine(OWNER, DEV, "2026-11-30")).toEqual([]);
      expect((await entry("log-omar-1")).deletedBatch).toBe(res.body.result?.batch);
    });
    it("never touches someone else's entries on that day", async () => {
      await call(MANAGER, "time.setDay", { id: nid(), taskId: DEV, date: "2026-11-30", time: "10:00", workMins: 0 });
      expect((await entry("log-omar-1")).deletedAt).toBeNull();
      expect((await entry("log-amina-pm-1")).deletedAt).not.toBeNull();
    });
    it("checks access (the prototype's vE didn't): a guest on Campaign is 404", async () => {
      expect((await call(GUEST, "time.setDay", { id: nid(), taskId: TEMPLATES, date: "2026-11-30", time: "10:00", workMins: 60 })).status).toBe(404);
    });
  });

  // SEC-1 rows for time: the snapshot's entries follow the task's project.
  describe("SEC-1: who sees which entries", () => {
    it("a guest gets entries of shared tasks only, and no timer but their own", async () => {
      const s = await snapshotOf(GUEST);
      const tasks = new Set(Object.keys(s.tasks));
      expect(Object.values(s.time.entries).every((e) => tasks.has(e.taskId))).toBe(true);
      expect(s.time.entries["log-maryam-2026-11-24-3"]).toBeUndefined();
      expect(s.time.entries["log-omar-1"]).toBeDefined();
      await call(OWNER, "timer.start", { taskId: DEV });
      expect((await snapshotOf(GUEST)).membership.timer).toBeNull();
    });
    it("a member taken off Campaign loses its entries; the owner sees all", async () => {
      expect((await snapshotOf(OWNER)).time.entries["log-maryam-2026-11-24-3"]).toBeDefined();
      expect((await snapshotOf(MEMBER)).time.entries["log-maryam-2026-11-24-3"]).toBeDefined();
      const [task] = await db().select({ projectId: schema.tasks.projectId }).from(schema.tasks).where(eq(schema.tasks.id, TEMPLATES));
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: task.projectId, userId: MEMBER, kind: "revoke" });
      expect((await snapshotOf(MEMBER)).time.entries["log-maryam-2026-11-24-3"]).toBeUndefined();
    });
  });

  describe("the timer (B1.4.4)", () => {
    it("start, pause, resume and discard, each with a timer event for the caller only", async () => {
      expect((await call(MEMBER, "timer.start", { taskId: DEV })).body.result?.timer).toMatchObject({ taskId: DEV, paused: false });
      expect((await call(MEMBER, "timer.pause", {})).body.result?.timer).toMatchObject({ paused: true, startedAt: null });
      expect((await call(MEMBER, "timer.resume", {})).body.result?.timer).toMatchObject({ paused: false });
      expect((await call(MEMBER, "timer.discard", {})).body.result?.timer).toBeNull();
      expect(await timerOf(MEMBER)).toBeNull();
      expect(events.every((e) => e.event.type === "timer" && JSON.stringify(e.to) === JSON.stringify({ userId: MEMBER }))).toBe(true);
      expect(events).toHaveLength(4);
    });
    it("another task's running timer isn't dropped silently: 409 unless replace", async () => {
      await call(MEMBER, "timer.start", { taskId: DEV });
      expect((await call(MEMBER, "timer.start", { taskId: ABOUT })).status).toBe(409);
      expect((await call(MEMBER, "timer.start", { taskId: ABOUT, replace: true })).body.result?.timer).toMatchObject({ taskId: ABOUT });
    });
    it("stop and log: one entry on the timer's task, then the timer clears or `next` starts", async () => {
      await call(MEMBER, "timer.start", { taskId: DEV });
      const id = nid();
      const res = await call(MEMBER, "timer.log", { id, ...fields, next: ABOUT });
      expect(await entry(id)).toMatchObject({ taskId: DEV, userId: MEMBER, workMins: 60 });
      expect(res.body.result?.timer).toMatchObject({ taskId: ABOUT, paused: false });
      await call(MEMBER, "timer.log", { id: nid(), ...fields });
      expect(await timerOf(MEMBER)).toBeNull();
    });
    it("a timer whose task was deleted is cleared quietly by Stop, logging nothing", async () => {
      await call(MEMBER, "timer.start", { taskId: DEV });
      await db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, DEV));
      const id = nid();
      const res = await call(MEMBER, "timer.log", { id, ...fields });
      expect(res.status).toBe(200);
      expect(res.body.result?.timer).toBeNull();
      expect(await entry(id)).toBeUndefined();
    });
    it("a guest can't start a timer on an unshared task", async () => {
      expect((await call(GUEST, "timer.start", { taskId: TEMPLATES })).status).toBe(404);
    });
  });

  describe("estimate re-split on date changes (syncEstimateDays, differences.md #23)", () => {
    it("moving the due date re-buckets a per-day estimate into the new span", async () => {
      await db()
        .update(schema.tasks)
        .set({ start: "2026-12-01", due: "2026-12-03", estimate: { estimate: "6h", estimateDays: { "2026-12-01": 120, "2026-12-02": 120, "2026-12-03": 120 } } })
        .where(eq(schema.tasks.id, DEV));
      expect((await call(OWNER, "task.update", { id: DEV, patch: { start: "2026-12-02", due: "2026-12-02" } })).status).toBe(200);
      const [t] = await db().select({ estimate: schema.tasks.estimate }).from(schema.tasks).where(eq(schema.tasks.id, DEV));
      expect(t.estimate).toEqual({ estimate: "6h", estimateDays: { "2026-12-02": 360 } });
    });
  });
});
