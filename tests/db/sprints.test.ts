// Phase 12 A against real Postgres and the parity seed: the sprint mutations
// through the real mutation route.
// - SEC-1: every sprint mutation × owner, manager, member, guest and a removed user
// - one active sprint (the partial unique index; start answers 409)
// - complete: one transaction moving unfinished tasks, recording done_stats
//   and writing an audit row (SEC-22)
// - doneStats reaches the owner only (security.md F21, differences.md #70)
// - moving tasks skips the ones the caller can't edit
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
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
const REMOVED = "demo-zainab";
const DONE_SPRINT = "s1w8k3dq5n";
const ACTIVE = "s2m4t7xc9b";
const PLANNED = "s3p6v2hz8f";
const NEW_ID = "s9n2w4k7qa";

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
async function snapshot(who: string) {
  const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  return (await res.json()) as { sprints: { id: string; status: string; doneStats?: unknown }[]; tasks: Record<string, { sprintId?: string }> };
}
const sprintRow = async (id: string) => (await db().select().from(schema.sprints).where(eq(schema.sprints.id, id)))[0];
const liveTasks = () => db().select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, WS), isNull(schema.tasks.deletedAt)));
const audits = (action: string) => db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, action)));

type Persona = "owner" | "manager" | "member" | "guest" | "removed";
const UID: Record<Persona, string> = { owner: OWNER, manager: MANAGER, member: MEMBER, guest: GUEST, removed: REMOVED };
const STAFF: Persona[] = ["owner", "manager"];

// One valid body per mutation, and who may send it (security.md §5, sprint rows).
const ROWS: [label: string, name: string, body: () => Record<string, unknown>, allowed: Persona[]][] = [
  ["create", "sprint.create", () => ({ id: NEW_ID, name: "Sprint 9", goal: "", start: "2027-01-04", end: "2027-01-15" }), STAFF],
  ["edit", "sprint.update", () => ({ id: PLANNED, name: "Sprint 3b", start: "2026-12-14", end: "2026-12-25" }), STAFF],
  ["delete", "sprint.delete", () => ({ id: PLANNED }), STAFF],
  ["complete", "sprint.complete", () => ({ id: ACTIVE, moveTo: "", newId: NEW_ID }), STAFF],
];

describe.skipIf(!hasDb)("Phase 12: sprints", () => {
  const events: Routed[] = [];
  async function reseed() {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().insert(schema.user).values({ id: REMOVED, name: "Zainab", email: "zainab@example.com", emailVerified: true }).onConflictDoNothing();
    for (const uid of Object.values(UID)) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  }
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(reseed);
  afterAll(async () => {
    setPublisher(undefined);
    await db().delete(schema.user).where(eq(schema.user.id, REMOVED));
    await closePool();
  });

  describe("SEC-1: who may send each sprint mutation", () => {
    for (const [label, name, body, allowed] of ROWS) {
      it(`${label} (${name}): ${allowed.join(", ")}`, async () => {
        for (const p of ["removed", "guest", "member", "manager", "owner"] as Persona[]) {
          await reseed();
          const res = await call(UID[p], name, body());
          if (allowed.includes(p)) expect(res.status, `${p}: ${JSON.stringify(res.body)}`).toBe(200);
          else {
            expect(res.status, p).toBe(403);
            expect(events, p).toHaveLength(0);
          }
        }
      });
    }
    it("start (sprint.start): owner, manager", async () => {
      for (const p of ["removed", "guest", "member", "manager", "owner"] as Persona[]) {
        await reseed();
        await call(OWNER, "sprint.complete", { id: ACTIVE, moveTo: "", newId: NEW_ID });
        const res = await call(UID[p], "sprint.start", { id: PLANNED });
        expect(res.status, p).toBe(STAFF.includes(p) ? 200 : 403);
      }
    });
  });

  it("only one sprint is active: starting another answers 409", async () => {
    expect((await call(OWNER, "sprint.start", { id: PLANNED })).status).toBe(409);
    expect((await sprintRow(PLANNED)).status).toBe("planned");
  });

  it("two starts at once: one wins, the other is refused", async () => {
    // "new" makes NEW_ID, so two planned sprints race to start.
    await call(OWNER, "sprint.complete", { id: ACTIVE, moveTo: "new", newId: NEW_ID });
    const [a, b] = await Promise.all([call(OWNER, "sprint.start", { id: PLANNED }), call(MANAGER, "sprint.start", { id: NEW_ID })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await db().select().from(schema.sprints).where(and(eq(schema.sprints.workspaceId, WS), eq(schema.sprints.status, "active")))).length).toBe(1);
  });

  it("an invalid draft (end before start) is refused", async () => {
    expect((await call(OWNER, "sprint.create", { id: NEW_ID, name: "Bad", goal: "", start: "2027-01-15", end: "2027-01-04" })).status).toBe(400);
  });

  it("excluded days: stored inside the sprint's working days only, kept on edit, read back by everyone", async () => {
    // 2027-01-04 is a Monday; Jan 9 a Saturday; Jan 20 after the end.
    const draft = { id: NEW_ID, name: "Sprint 9", goal: "", start: "2027-01-04", end: "2027-01-15" };
    expect((await call(MANAGER, "sprint.create", { ...draft, excludedDays: ["2027-01-06", "2027-01-09", "2027-01-20", "2027-01-06"] })).status).toBe(200);
    expect((await sprintRow(NEW_ID)).excludedDays).toEqual(["2027-01-06"]);
    // Left out of an edit: kept, trimmed to the new dates.
    expect((await call(MANAGER, "sprint.update", { ...draft, name: "Renamed" })).status).toBe(200);
    expect((await sprintRow(NEW_ID)).excludedDays).toEqual(["2027-01-06"]);
    expect((await call(MANAGER, "sprint.update", { ...draft, start: "2027-01-07" })).status).toBe(200);
    expect((await sprintRow(NEW_ID)).excludedDays).toEqual([]);
    expect((await call(MANAGER, "sprint.update", { ...draft, excludedDays: ["2027-01-05", "2027-01-04"] })).status).toBe(200);
    const snap = (await snapshot(GUEST)) as unknown as { sprints: { id: string; excludedDays?: string[] }[] };
    expect(snap.sprints.find((s) => s.id === NEW_ID)?.excludedDays).toEqual(["2027-01-04", "2027-01-05"]);
    // Members can't change them (a sprint edit).
    expect((await call(MEMBER, "sprint.update", { ...draft, excludedDays: [] })).status).toBe(403);
  });

  it("excluded days that leave no working day are refused", async () => {
    const draft = { id: NEW_ID, name: "Short", goal: "", start: "2027-01-04", end: "2027-01-05" };
    expect((await call(OWNER, "sprint.create", { ...draft, excludedDays: ["2027-01-04", "2027-01-05"] })).status).toBe(400);
    expect(await sprintRow(NEW_ID)).toBeUndefined();
  });

  it("complete moves unfinished tasks to the picked sprint, records done_stats and writes an audit row (SEC-22)", async () => {
    const unfinished = (await liveTasks()).filter((t) => t.sprintId === ACTIVE && t.status !== "done").map((t) => t.id);
    const finished = (await liveTasks()).filter((t) => t.sprintId === ACTIVE && t.status === "done").map((t) => t.id);
    expect(unfinished.length).toBeGreaterThan(0);
    expect((await call(MANAGER, "sprint.complete", { id: ACTIVE, moveTo: PLANNED, newId: NEW_ID })).status).toBe(200);
    const after = await sprintRow(ACTIVE);
    expect(after.status).toBe("done");
    expect(after.doneAt).toBeTruthy();
    expect(after.doneStats).toMatchObject({ total: unfinished.length + finished.length, done: finished.length });
    const tasks = await liveTasks();
    for (const id of unfinished) expect(tasks.find((t) => t.id === id)?.sprintId).toBe(PLANNED);
    for (const id of finished) expect(tasks.find((t) => t.id === id)?.sprintId).toBe(ACTIVE);
    const [row] = await audits("sprint.complete");
    expect(row).toMatchObject({ targetType: "sprint", targetId: ACTIVE });
    expect(JSON.stringify(row.details)).not.toMatch(/@/);
  });

  it("complete into a new sprint creates it after the old one; into the backlog clears the sprint", async () => {
    expect((await call(OWNER, "sprint.complete", { id: ACTIVE, moveTo: "new", newId: NEW_ID })).status).toBe(200);
    expect((await sprintRow(NEW_ID)).status).toBe("planned");
    await reseed();
    expect((await call(OWNER, "sprint.complete", { id: ACTIVE, moveTo: "", newId: NEW_ID })).status).toBe(200);
    expect((await liveTasks()).filter((t) => t.sprintId === ACTIVE && t.status !== "done")).toHaveLength(0);
    expect(await sprintRow(NEW_ID)).toBeUndefined();
  });

  it("completing a sprint that isn't active answers 409 and changes nothing", async () => {
    expect((await call(OWNER, "sprint.complete", { id: PLANNED, moveTo: "", newId: NEW_ID })).status).toBe(409);
    expect(await audits("sprint.complete")).toHaveLength(0);
  });

  it("completing records each task's sprint, and later sprints don't change it", async () => {
    const before = await liveTasks();
    const inIt = before.filter((t) => t.sprintId === ACTIVE);
    const [open] = inIt.filter((t) => t.status !== "done");
    const [extra] = before.filter((t) => !t.sprintId && t.status !== "done");
    expect((await call(OWNER, "task.setSprint", { id: extra.id, sprint: "out" })).status).toBe(200);
    expect((await call(OWNER, "sprint.complete", { id: ACTIVE, moveTo: "", newId: NEW_ID })).status).toBe(200);
    const record = () => db().select().from(schema.sprintTasks).where(eq(schema.sprintTasks.sprintId, ACTIVE));
    const rows = await record();
    const stats = (await sprintRow(ACTIVE)).doneStats as { total: number; done: number; out: number };
    expect(rows.filter((r) => !r.out)).toHaveLength(stats.total);
    expect(rows.filter((r) => !r.out && r.status === "done")).toHaveLength(stats.done);
    expect(rows.filter((r) => r.out)).toHaveLength(stats.out);
    const history = async (id: string) => ((await snapshot(OWNER)).tasks[id] as { sprints?: unknown }).sprints;
    const wasIn = [{ id: ACTIVE, out: false, status: open.status }];
    const wasOut = [{ id: ACTIVE, out: true, status: extra.status }];
    expect(await history(open.id)).toEqual(wasIn);
    expect(await history(extra.id)).toEqual(wasOut);
    // The next sprint takes one and marks the other: the completed sprint's record stays.
    await call(OWNER, "sprint.start", { id: PLANNED });
    await call(OWNER, "sprint.moveTasks", { ids: [extra.id], sprintId: PLANNED });
    await call(OWNER, "task.setSprint", { id: open.id, sprint: "out" });
    expect(await history(open.id)).toEqual(wasIn);
    expect(await history(extra.id)).toEqual(wasOut);
    expect(await record()).toEqual(rows);
  });

  it("deleting a sprint takes its tasks back to the backlog", async () => {
    await call(OWNER, "sprint.delete", { id: ACTIVE });
    expect((await liveTasks()).filter((t) => t.sprintId === ACTIVE || t.outOfSprint === ACTIVE)).toHaveLength(0);
  });

  it("doneStats reaches the owner only (F21)", async () => {
    expect((await snapshot(OWNER)).sprints.find((s) => s.id === DONE_SPRINT)?.doneStats).toBeTruthy();
    for (const who of [MANAGER, MEMBER, GUEST]) {
      const sp = (await snapshot(who)).sprints.find((s) => s.id === DONE_SPRINT);
      expect(sp, who).toBeTruthy();
      expect(sp?.doneStats, who).toBeUndefined();
    }
  });

  it("moving tasks skips the ones the caller can't edit", async () => {
    const backlog = (await liveTasks()).filter((t) => !t.sprintId && t.status !== "done");
    const guestSees = new Set(Object.keys((await snapshot(GUEST)).tasks));
    const visible = backlog.filter((t) => guestSees.has(t.id)).map((t) => t.id);
    const hidden = backlog.filter((t) => !guestSees.has(t.id)).map((t) => t.id);
    expect(hidden.length).toBeGreaterThan(0);
    expect((await call(GUEST, "sprint.moveTasks", { ids: [...visible.slice(0, 1), ...hidden.slice(0, 1)], sprintId: ACTIVE })).status).toBe(200);
    const tasks = await liveTasks();
    expect(tasks.find((t) => t.id === hidden[0])?.sprintId).toBeFalsy();
  });

  it("moving tasks into a completed sprint answers 409", async () => {
    const [t] = (await liveTasks()).filter((x) => !x.sprintId && x.status !== "done");
    expect((await call(OWNER, "sprint.moveTasks", { ids: [t.id], sprintId: DONE_SPRINT })).status).toBe(409);
  });

  it("task.setSprint: into the active sprint, out of sprint; refused when no sprint is active", async () => {
    const [t] = (await liveTasks()).filter((x) => !x.sprintId && x.status !== "done" && x.projectId);
    expect((await call(OWNER, "task.setSprint", { id: t.id, sprint: ACTIVE })).status).toBe(200);
    expect((await liveTasks()).find((x) => x.id === t.id)?.sprintId).toBe(ACTIVE);
    expect((await call(OWNER, "task.setSprint", { id: t.id, sprint: "out" })).status).toBe(200);
    const out = (await liveTasks()).find((x) => x.id === t.id);
    expect(out?.sprintId).toBeFalsy();
    expect(out?.outOfSprint).toBe(ACTIVE);
    expect((await call(OWNER, "task.setSprint", { id: t.id, sprint: PLANNED })).status).toBe(409);
    await call(OWNER, "sprint.complete", { id: ACTIVE, moveTo: "", newId: NEW_ID });
    expect((await call(OWNER, "task.setSprint", { id: t.id, sprint: "out" })).status).toBe(409);
  });

  it("task.setSprint on a task in a project the caller can't open answers 404", async () => {
    const guestSees = new Set(Object.keys((await snapshot(GUEST)).tasks));
    const [t] = (await db().select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, WS), ne(schema.tasks.status, "done"), isNull(schema.tasks.deletedAt)))).filter((x) => !guestSees.has(x.id));
    expect((await call(GUEST, "task.setSprint", { id: t.id, sprint: ACTIVE })).status).toBe(404);
  });
});
