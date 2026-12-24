// Phase 5 task mutations against real Postgres and the parity seed, through
// the real mutation route: validation, the task rows of security.md §5
// (SEC-1, DB side: a guest outside their project, a removed user, assignee
// rules, F18 convert-to-parent), the domain rules (status placement, depth,
// completion and repeats, moves, delete to Trash), activity, routing of
// events, and that the client's optimistic apply matches what the server
// stores (implementation-plan risk 8).
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import { TASK_APPLY, type TaskResult } from "@/lib/taskMutations";
import { DEFAULT_STATUSES, taskFromRow, type Task } from "@/lib/tasks";
import type { Routed } from "@/server/events";
import type { Snapshot } from "@/server/snapshot";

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
const { TASK_COLUMNS } = await import("@/server/snapshot");
const { loadWorld, writeTaskChange } = await import("@/server/tasks");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const tasksRoute = await import("@/app/api/w/[ws]/tasks/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const db = () => getDb();
// Seed projects: Website (shared with the guest), Online Store, Campaign (Noor Studio); Operations, Hiring (Internal).
const WEBSITE = "r4x8b3nf6a";
const STORE = "d289ftm4io";
const CAMPAIGN = "g7t2k9cm5w";
const OPERATIONS = "y1q6v4hd8e";
const HIRING = "10r4763hh0";
const INTERNAL = "d6w9m2qj4t";
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
// Seed tasks. Website: PLAN (top-level, To Do); DEV → PREP → INSTALL (levels 0–2);
// WRITE (assigned to the guest) with two subtasks. Campaign: CAMPAIGN_PLAN.
// Operations: DOCS repeats weekly, due 2026-12-01.
const PLAN = "k3m9x2qa7d";
const DEV = "p8w4n1zr6t";
const PREP = "h2v7c5ye9m";
const INSTALL = "q6t1b8ws3k";
const LAYOUTS = "x9d4f7ja2n";
const WRITE = "m5r2k8pv1g";
const CAMPAIGN_PLAN = "w6e3q9kd1z";
const DOCS = "j2p7m4xb9s";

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
  return { status: res.status, body: (await res.json()) as { ok?: boolean; result?: TaskResult; error?: string } };
}
async function snap(who: string): Promise<Snapshot> {
  const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  expect(res.status).toBe(200);
  return res.json();
}
const row = async (id: string) => (await db().select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0];

let n = 0;
const nid = () => `zt${(n++).toString(36).padStart(8, "0")}`;
const newTask = (over: Record<string, unknown> = {}) => ({
  id: nid(),
  projectId: WEBSITE,
  parent: "",
  name: "A new task",
  status: "todo",
  priority: "Normal",
  assignee: OWNER,
  pm: OWNER,
  dept: "",
  due: "",
  start: "",
  startTime: "",
  time: "",
  estimate: {},
  repeat: null,
  descHtml: "",
  links: [],
  ...over,
});

const VALID: Record<string, () => Record<string, unknown>> = {
  "task.create": () => newTask(),
  "task.duplicate": () => ({ id: PLAN, newId: nid() }),
  "task.update": () => ({ id: PLAN, patch: { name: "Renamed" } }),
  "task.move": () => ({ id: PLAN, projectId: STORE }),
  "task.setParent": () => ({ id: PLAN, parent: "" }),
  "task.delete": () => ({ id: PLAN }),
  "priority.set": () => ({ order: [PLAN], removed: [] }),
  "statuses.set": () => ({ placeType: "project", placeId: HIRING, statuses: null }),
  "statusTemplate.save": () => ({ id: createId(), name: "Agency", statuses: DEFAULT_STATUSES }),
  "statusTemplate.delete": () => ({ id: createId() }),
};

describe.skipIf(!hasDb)("Phase 5: task mutations", () => {
  const events: Routed[] = [];

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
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
    it("refuses server-owned fields, a bad id, a blank name, an unknown priority and a bad date", async () => {
      for (const extra of [{ createdBy: GUEST }, { completedAt: "2026-01-01" }, { outOfSprint: "x" }, { workspaceId: "other" }, { project: "Website" }]) {
        expect((await call(OWNER, "task.create", newTask(extra))).status).toBe(400);
      }
      expect((await call(OWNER, "task.update", { id: PLAN, patch: { completedAt: "2026-01-01" } })).status).toBe(400);
      expect((await call(OWNER, "task.create", newTask({ id: "Bad-Id" }))).status).toBe(400);
      expect((await call(OWNER, "task.create", newTask({ name: "   " }))).status).toBe(400);
      expect((await call(OWNER, "task.create", newTask({ priority: "Huge" }))).status).toBe(400);
      expect((await call(OWNER, "task.update", { id: PLAN, patch: { due: "12/01/2026" } })).status).toBe(400);
    });
    it("create keeps a sanitised description and links, and a Blocked reason only for a Blocked task", async () => {
      expect((await call(OWNER, "task.create", newTask({ blockNoteHtml: 5 }))).status).toBe(400);
      const blocked = newTask({
        status: "blocked",
        descHtml: '<p>Hi <a href="javascript:alert(1)">x</a></p>',
        blockNoteHtml: '<p>Waiting <img src="x" onerror="alert(1)"></p>',
        links: [{ url: "https://example.com", title: " Ex " }, { url: "javascript:alert(1)", title: "bad" }],
      });
      expect((await call(OWNER, "task.create", blocked)).status).toBe(200);
      const r = await row(blocked.id as string);
      expect(r.descHtml).toBe('<p>Hi <a target="_blank" rel="noopener noreferrer">x</a></p>');
      expect(r.blockNoteHtml).toBe("<p>Waiting </p>");
      expect(r.links).toEqual([{ url: "https://example.com", title: "Ex" }]);
      const open = newTask({ blockNoteHtml: "<p>Not blocked</p>" });
      expect((await call(OWNER, "task.create", open)).status).toBe(200);
      expect((await row(open.id as string)).blockNoteHtml).toBeNull();
    });
    it("reusing an id is a 409 id conflict (R3)", async () => {
      const body = newTask();
      expect((await call(OWNER, "task.create", body)).status).toBe(200);
      expect(await call(OWNER, "task.create", body)).toMatchObject({ status: 409, body: { error: "id_conflict" } });
    });
  });

  describe("create in a sprint (CreateTaskDialog → Sprint)", () => {
    const ACTIVE = "s2m4t7xc9b";
    const PLANNED = "s3p6v2hz8f";
    const DONE_SPRINT = "s1w8k3dq5n";
    it("stores an open sprint for anyone who can create the task, and the snapshot shows it", async () => {
      const a = newTask({ sprintId: ACTIVE });
      const p = newTask({ sprintId: PLANNED, assignee: MEMBER, pm: MEMBER });
      const none = newTask({ sprintId: "" });
      expect((await call(OWNER, "task.create", a)).status).toBe(200);
      expect((await call(MEMBER, "task.create", p)).status).toBe(200);
      expect((await call(OWNER, "task.create", none)).status).toBe(200);
      expect((await row(a.id as string)).sprintId).toBe(ACTIVE);
      expect((await row(p.id as string)).sprintId).toBe(PLANNED);
      expect((await row(none.id as string)).sprintId).toBeNull();
      expect((await snap(MEMBER)).tasks[p.id as string]).toMatchObject({ sprintId: PLANNED, outOfSprint: "" });
    });
    it("a done or unknown sprint is a 409 and creates nothing", async () => {
      for (const sprintId of [DONE_SPRINT, "nosuchspr1"]) {
        const t = newTask({ sprintId });
        expect(await call(OWNER, "task.create", t)).toMatchObject({ status: 409, body: { error: "conflict" } });
        expect(await row(t.id as string)).toBeUndefined();
      }
    });
    it("a sprint doesn't widen access: a guest still can't create outside their project", async () => {
      const t = newTask({ projectId: CAMPAIGN, sprintId: ACTIVE, assignee: GUEST, pm: GUEST });
      expect((await call(GUEST, "task.create", t)).status).not.toBe(200);
      expect(await row(t.id as string)).toBeUndefined();
    });
  });

  describe("SEC-1 task rows (DB side)", () => {
    it("a guest works in their shared project (F24) but nowhere else, and never learns a hidden id", async () => {
      expect((await call(GUEST, "task.create", newTask({ assignee: GUEST, pm: GUEST }))).status).toBe(200);
      expect((await call(GUEST, "task.update", { id: PLAN, patch: { status: "progress" } })).status).toBe(200);
      expect((await call(GUEST, "task.create", newTask({ projectId: CAMPAIGN, assignee: GUEST, pm: GUEST }))).status).toBe(403);
      for (const [name, body] of [
        ["task.update", { id: CAMPAIGN_PLAN, patch: { name: "x" } }],
        ["task.delete", { id: CAMPAIGN_PLAN }],
        ["task.move", { id: CAMPAIGN_PLAN, projectId: WEBSITE }],
        ["task.setParent", { id: CAMPAIGN_PLAN, parent: "" }],
      ] as const) {
        expect(await call(GUEST, name, body)).toMatchObject({ status: 404, body: { error: "not_found" } });
      }
      // Moving out of their project into a hidden one is refused too.
      expect((await call(GUEST, "task.move", { id: PLAN, projectId: CAMPAIGN })).status).toBe(403);
      expect((await row(CAMPAIGN_PLAN)).name).toBe("Plan the autumn campaign");
      expect((await call(GUEST, "task.delete", { id: PLAN })).status).toBe(200);
    });
    it("a manager taken off a project can't touch its tasks", async () => {
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: CAMPAIGN, userId: MANAGER, kind: "revoke" });
      expect((await call(MANAGER, "task.update", { id: CAMPAIGN_PLAN, patch: { name: "x" } })).status).toBe(404);
      expect((await call(MANAGER, "task.move", { id: PLAN, projectId: CAMPAIGN })).status).toBe(403);
    });
    it("a removed user gets 403 on every task mutation", async () => {
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MEMBER));
      for (const name of Object.keys(VALID)) expect((await call(MEMBER, name, VALID[name]())).status).toBe(403);
    });
    it("the assignee and manager must be active members who can open the project (TM:902-915)", async () => {
      expect((await call(OWNER, "task.update", { id: CAMPAIGN_PLAN, patch: { assignee: GUEST } })).status).toBe(403);
      expect((await call(OWNER, "task.create", newTask({ projectId: CAMPAIGN, pm: GUEST }))).status).toBe(403);
      expect((await call(OWNER, "task.create", newTask({ assignee: "nobody-at-all" }))).status).toBe(403);
      expect((await call(OWNER, "task.update", { id: PLAN, patch: { assignee: GUEST } })).status).toBe(200);
    });
    it("convert to a subtask needs a parent in the same project and within the level limit (F18)", async () => {
      expect((await call(OWNER, "task.setParent", { id: PLAN, parent: CAMPAIGN_PLAN })).status).toBe(403);
      // INSTALL is at level 2: under it PLAN would be at 3 (limit 3), but DEV's subtree (3 levels) can't go under PLAN.
      expect((await call(OWNER, "task.setParent", { id: PLAN, parent: INSTALL })).status).toBe(200);
      expect((await row(PLAN)).parentId).toBe(INSTALL);
      expect(await call(OWNER, "task.setParent", { id: DEV, parent: LAYOUTS })).toMatchObject({ status: 409, body: { error: "too_deep" } });
      // A cycle is refused the same way.
      expect((await call(OWNER, "task.setParent", { id: DEV, parent: INSTALL })).status).toBe(409);
      // To a parent task: checked like an edit of the task's own project.
      expect((await call(GUEST, "task.setParent", { id: LAYOUTS, parent: "" })).status).toBe(200);
      expect((await row(LAYOUTS)).parentId).toBeNull();
    });
  });

  // Pictures: tests/db/files.test.ts; text being typed: tests/db/collab.test.ts; AI stages: tests/db/runs.test.ts.
  describe("duplicate", () => {
    const notes = async () => (await db().select().from(schema.notifications).orderBy(schema.notifications.seq)).map((r) => [r.recipientId, r.taskId, r.actorId]);
    const duplicate = async (who: string, id: string, newId = nid()) => ({ newId, ...(await call(who, "task.duplicate", { id, newId })) });
    const LINKS = [{ url: "https://example.com", title: "Ex" }];
    beforeEach(async () => {
      await db().delete(schema.notifications);
      await db().delete(schema.activity);
      await db().update(schema.memberships).set({ profile: { notif: { assign: true, status: true, due: true } } }).where(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID));
      await db()
        .update(schema.tasks)
        .set({ status: "done", completedAt: "2026-11-30", assigneeId: MEMBER, pmId: MANAGER, due: "2026-12-01", time: "17:30", dept: "Design", links: LINKS, descHtml: "<p>Read <strong>this</strong></p>", descText: "Read this", descYdoc: null, blockNoteHtml: "<p>Why</p>", pmEstimate: "9h", outcome: true, repeat: { every: 1, unit: "week", mode: "copy", when: "done", ends: "never", done: 0 }, repo: { number: 7 } })
        .where(eq(schema.tasks.id, LAYOUTS));
    });

    it("stores the details, description and links in a To Do task of its own; the original stays as it was", async () => {
      const before = await row(LAYOUTS);
      const { newId, status, body } = await duplicate(OWNER, LAYOUTS);
      expect(status).toBe(200);
      expect(body.result).toMatchObject({ tasks: [{ id: newId, status: "todo" }], removed: [] });
      const copy = await row(newId);
      expect(copy).toMatchObject({
        name: `Copy of ${before.name}`, projectId: WEBSITE, parentId: DEV, priority: before.priority, assigneeId: MEMBER, pmId: MANAGER, dept: "Design",
        due: "2026-12-01", start: before.start, time: "17:30", startTime: before.startTime, estimate: before.estimate, links: LINKS, descHtml: before.descHtml, descText: "Read this", createdBy: OWNER,
        status: "todo", completedAt: null, blockNoteHtml: null, pmEstimate: null, pmEstimateDays: null, outcome: null, repeat: null, repo: null, lastDone: null, descYdoc: null,
      });
      expect(await row(LAYOUTS)).toEqual(before);
      // The parent's history, and nothing of the original's.
      const history = await db().select().from(schema.activity);
      expect(history.map((l) => [l.taskId, l.type, l.to, l.subId, l.actorId])).toEqual([[DEV, "subtask", copy.name, newId, OWNER]]);
      const to = { places: [{ type: "project", id: WEBSITE }] };
      expect(events.filter((e) => e.event.type === "task")).toEqual([{ event: { type: "task", id: newId, op: "new" }, to }, { event: { type: "task", id: DEV, op: "upd" }, to }]);
      // Any other window reads it like any task.
      expect((await snap(GUEST)).tasks[newId]).toMatchObject({ name: copy.name, status: "todo" });
    });

    it("leaves subtasks, comments, time and followers behind", async () => {
      const { newId } = await duplicate(OWNER, DEV);
      expect(await db().select().from(schema.tasks).where(eq(schema.tasks.parentId, newId))).toEqual([]);
      expect(await db().select().from(schema.comments).where(eq(schema.comments.taskId, newId))).toEqual([]);
      expect(await db().select().from(schema.timeEntries).where(eq(schema.timeEntries.taskId, newId))).toEqual([]);
      expect(await db().select().from(schema.taskFollowers).where(eq(schema.taskFollowers.taskId, newId))).toEqual([]);
    });

    it("an edit or a delete of one doesn't touch the other", async () => {
      const { newId } = await duplicate(OWNER, LAYOUTS);
      const [original, copy] = [await row(LAYOUTS), await row(newId)];
      expect((await call(OWNER, "task.setLinks", { id: newId, links: [] })).status).toBe(200);
      expect((await call(OWNER, "task.delete", { id: newId })).status).toBe(200);
      expect(await row(LAYOUTS)).toEqual(original);
      const second = await duplicate(OWNER, LAYOUTS);
      expect((await call(OWNER, "task.delete", { id: LAYOUTS })).status).toBe(200);
      expect(await row(second.newId)).toMatchObject({ deletedAt: null, links: copy.links, descHtml: copy.descHtml });
    });

    it("sent again it answers with the same copy, also once the original is deleted", async () => {
      const first = await duplicate(OWNER, LAYOUTS);
      const count = async () => (await db().select({ id: schema.tasks.id }).from(schema.tasks)).length;
      const [n, told] = [await count(), await notes()];
      const again = await duplicate(OWNER, LAYOUTS, first.newId);
      expect([again.status, again.body.result]).toEqual([200, first.body.result]);
      await call(OWNER, "task.delete", { id: LAYOUTS });
      expect((await duplicate(OWNER, LAYOUTS, first.newId)).body.result).toEqual(first.body.result);
      await call(OWNER, "task.delete", { id: first.newId });
      expect((await duplicate(OWNER, LAYOUTS, first.newId)).body.result).toEqual({ tasks: [], removed: [first.newId] });
      expect(await count()).toBe(n);
      expect(await notes()).toEqual(told);
    });

    it("two of the same request at one moment make one copy, and both answer with it", async () => {
      const newId = nid();
      const both = await Promise.all([duplicate(OWNER, LAYOUTS, newId), duplicate(OWNER, LAYOUTS, newId)]);
      expect(both.map((r) => [r.status, r.body.result?.tasks.map((t) => t.id)])).toEqual([[200, [newId]], [200, [newId]]]);
      expect(await notes()).toEqual([[MEMBER, newId, OWNER]]);
    });

    it("an id that is someone else's task is a 409, and tells nothing about it", async () => {
      expect(await duplicate(OWNER, LAYOUTS, (await duplicate(MEMBER, LAYOUTS)).newId)).toMatchObject({ status: 409, body: { error: "id_conflict" } });
    });

    it("whoever can't open the project gets a 404, and nothing is made", async () => {
      const { newId, status, body } = await duplicate(GUEST, CAMPAIGN_PLAN);
      expect([status, body]).toEqual([404, { error: "not_found" }]);
      expect(await row(newId)).toBeUndefined();
      expect((await duplicate(GUEST, LAYOUTS)).status).toBe(200);
    });

    it("leaves out an assignee and a manager who can no longer open the project", async () => {
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: WEBSITE, userId: MANAGER, kind: "revoke" });
      await db().update(schema.memberships).set({ status: "invited" }).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.userId, MEMBER)));
      const { newId, status } = await duplicate(OWNER, LAYOUTS);
      expect(status).toBe(200);
      expect(await row(newId)).toMatchObject({ assigneeId: null, pmId: null });
      expect(await notes()).toEqual([]);
    });

    it("tells the assignee only, and nobody of their own copy", async () => {
      const { newId } = await duplicate(OWNER, LAYOUTS);
      expect(await notes()).toEqual([[MEMBER, newId, OWNER]]);
      await duplicate(MEMBER, LAYOUTS);
      expect(await notes()).toHaveLength(1);
    });

    it("a subtask whose parent is gone becomes a top-level task", async () => {
      await db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, DEV));
      const { newId } = await duplicate(OWNER, LAYOUTS);
      expect((await row(newId)).parentId).toBeNull();
    });
  });

  describe("domain rules", () => {
    it("a new task with a status its project doesn't have starts in To Do; a subtask joins the parent's open sprint", async () => {
      expect((await call(MANAGER, "statuses.set", { placeType: "project", placeId: STORE, statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") })).status).toBe(200);
      const a = newTask({ projectId: STORE, status: "review" });
      expect((await call(OWNER, "task.create", a)).status).toBe(200);
      expect((await row(a.id)).status).toBe("todo");
      const sub = newTask({ parent: DEV, status: "progress" });
      const res = await call(OWNER, "task.create", sub);
      expect(res.body.result?.tasks[0]).toMatchObject({ id: sub.id, sprintId: "s2m4t7xc9b", status: "progress", parent: DEV });
      expect(await db().select().from(schema.activity).where(and(eq(schema.activity.taskId, DEV), eq(schema.activity.type, "subtask")))).toHaveLength(1);
    });
    it("a subtask deeper than the limit is refused", async () => {
      const level3 = newTask({ parent: INSTALL });
      expect((await call(OWNER, "task.create", level3)).status).toBe(200);
      expect(await call(OWNER, "task.create", newTask({ parent: level3.id }))).toMatchObject({ status: 409, body: { error: "too_deep" } });
    });
    it("editing records history; an unknown status is undone", async () => {
      expect((await call(MEMBER, "task.update", { id: PLAN, patch: { name: "  Plan it  ", priority: "Urgent", status: "nope" } })).status).toBe(200);
      const r = await row(PLAN);
      expect([r.name, r.priority, r.status]).toEqual(["Plan it", "Urgent", "todo"]);
      const lines = await db().select().from(schema.activity).where(eq(schema.activity.taskId, PLAN));
      expect(lines.map((l) => [l.type, l.from, l.to, l.actorId]).sort()).toEqual([
        ["name", "Plan the website launch", "Plan it", MEMBER],
        ["priority", "High", "Urgent", MEMBER],
      ]);
    });
    it("completing stamps the day; a repeating task makes its next copy under the client's id", async () => {
      expect((await call(OWNER, "task.update", { id: PLAN, patch: { status: "done" } })).status).toBe(200);
      expect((await row(PLAN)).completedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const copyId = nid();
      const res = await call(MANAGER, "task.update", { id: DOCS, patch: { status: "done" }, copyId });
      expect(res.status).toBe(200);
      const [done, copy] = [await row(DOCS), await row(copyId)];
      expect(done).toMatchObject({ status: "done", repeat: null });
      expect(copy).toMatchObject({ status: "todo", due: "2026-12-08", projectId: OPERATIONS, name: done.name, createdBy: MANAGER });
      expect((copy.repeat as { done: number }).done).toBe(1);
      expect(res.body.result?.tasks.map((t) => t.id).sort()).toEqual([DOCS, copyId].sort());
      const types = (await db().select().from(schema.activity).where(eq(schema.activity.taskId, DOCS))).map((l) => l.type).sort();
      expect(types).toEqual(["repeat", "status"]);
      expect(events.map((e) => [e.event.type, e.event.id, e.event.op])).toContainEqual(["task", copyId, "new"]);
    });
    it("a move takes the subtasks, resets unknown statuses, replaces people who can't open the new project and routes to both projects", async () => {
      await call(OWNER, "statuses.set", { placeType: "project", placeId: CAMPAIGN, statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") });
      events.length = 0;
      expect((await call(OWNER, "task.move", { id: WRITE, projectId: CAMPAIGN })).status).toBe(200);
      const moved = await db().select().from(schema.tasks).where(eq(schema.tasks.projectId, CAMPAIGN));
      const byId = Object.fromEntries(moved.map((t) => [t.id, t]));
      expect(byId[WRITE]).toMatchObject({ parentId: null, assigneeId: OWNER, status: "progress" });
      expect(byId.hhz630s6hz).toMatchObject({ parentId: WRITE, assigneeId: OWNER, status: "todo" });
      expect(byId.i35wrk5no5).toMatchObject({ parentId: WRITE, status: "progress" });
      const routes = events.filter((e) => e.event.id === WRITE).map((e) => e.to);
      expect(routes).toEqual([{ places: [{ type: "project", id: WEBSITE }, { type: "project", id: CAMPAIGN }] }]);
      expect((await db().select().from(schema.activity).where(and(eq(schema.activity.taskId, WRITE), eq(schema.activity.type, "project"))))[0]).toMatchObject({ from: WEBSITE, to: CAMPAIGN });
    });
    it("delete sends the task and its subtasks to Trash in one batch and out of the Priority List", async () => {
      await call(OWNER, "priority.set", { order: [PREP, PLAN], removed: [] });
      const res = await call(OWNER, "task.delete", { id: DEV });
      expect(res.status).toBe(200);
      const gone = await db().select().from(schema.tasks).where(eq(schema.tasks.deletedBatch, res.body.result!.batch!));
      expect(gone.map((t) => t.id).sort()).toEqual(res.body.result!.removed.slice().sort());
      expect(gone.length).toBe(6);
      const [entry] = await db().select().from(schema.trash).where(eq(schema.trash.deletedBatch, res.body.result!.batch!));
      expect(entry).toMatchObject({ type: "task", rootId: DEV, ownerId: OWNER, priorityIds: [PREP] });
      const [me] = await db().select().from(schema.memberships).where(eq(schema.memberships.userId, OWNER));
      expect(me.priorityOrder).toEqual([PLAN]);
      expect((await snap(OWNER)).tasks[PREP]).toBeUndefined();
    });
    it("the Priority List keeps only tasks the caller can open", async () => {
      expect((await call(GUEST, "priority.set", { order: [PLAN, CAMPAIGN_PLAN, "nonexistent"], removed: [CAMPAIGN_PLAN] })).status).toBe(200);
      const [me] = await db().select().from(schema.memberships).where(eq(schema.memberships.userId, GUEST));
      expect(me.priorityOrder).toEqual([PLAN]);
      expect((me.prefs as { removed: string[] }).removed).toEqual([]);
    });
    it("status lists: owners and managers only; removed statuses send tasks to To Do; audited", async () => {
      const list = DEFAULT_STATUSES.filter((s) => s.id !== "progress");
      expect((await call(MEMBER, "statuses.set", { placeType: "space", placeId: INTERNAL, statuses: list })).status).toBe(403);
      expect((await call(MEMBER, "statuses.set", { placeType: "workspace", placeId: "", statuses: list })).status).toBe(403);
      expect((await call(MANAGER, "statuses.set", { placeType: "space", placeId: INTERNAL, statuses: DEFAULT_STATUSES.filter((s) => s.id !== "todo") })).status).toBe(400);
      const res = await call(MANAGER, "statuses.set", { placeType: "space", placeId: INTERNAL, statuses: list });
      expect(res.status).toBe(200);
      const ops = await db().select().from(schema.tasks).where(and(eq(schema.tasks.projectId, OPERATIONS), isNull(schema.tasks.deletedAt)));
      expect(ops.filter((t) => t.status === "progress")).toEqual([]);
      expect(res.body.result!.tasks.map((t) => t.status)).toEqual(res.body.result!.tasks.map(() => "todo"));
      expect((await row(DEV)).status).toBe("progress"); // Website (another space) is untouched
      const [audit] = await db().select().from(schema.auditLog).where(eq(schema.auditLog.action, "statuses.set"));
      expect(audit).toMatchObject({ actorId: MANAGER, targetType: "space", targetId: INTERNAL });
      // Back to the inherited list.
      expect((await call(MANAGER, "statuses.set", { placeType: "space", placeId: INTERNAL, statuses: null })).status).toBe(200);
      expect((await snap(MANAGER)).spaces.find((s) => s.id === INTERNAL)?.statuses).toBeNull();
    });
  });

  // Pinned before the shared writeTaskChange (P1-7): every path that writes a status, and what follows from it, in order.
  describe("what a status change leaves behind", () => {
    const lines = async (...ids: string[]) =>
      (await db().select().from(schema.activity).where(inArray(schema.activity.taskId, ids)).orderBy(schema.activity.seq)).map((l) => [l.taskId, l.type, l.from, l.to, l.subId, l.actorId]);
    const notes = async () => (await db().select().from(schema.notifications).orderBy(schema.notifications.seq)).map((r) => [r.recipientId, r.taskId, r.actorId, r.parts]);
    const sent = () => events.map((e) => [e.event.type, e.event.id, e.event.op]);
    const status = (hl: string) => ({ pre: "changed status to ", hl, post: "" });
    /** Until `n` requests wait for a lock. */
    const waiting = (n: number) =>
      vi.waitFor(async () => {
        const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        expect(rows[0].n).toBe(n);
      }, { timeout: 10_000 });
    beforeEach(async () => {
      await db().delete(schema.notifications);
      await db().delete(schema.activity);
      await db().update(schema.memberships).set({ profile: { notif: { assign: true, status: true, due: true } } }).where(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID));
      await db().update(schema.tasks).set({ assigneeId: MEMBER, pmId: MANAGER, due: "2026-12-01", start: null }).where(inArray(schema.tasks.id, [PLAN, LAYOUTS]));
    });

    it("completing a repeating subtask: history, notes and events, in order", async () => {
      await db().update(schema.tasks).set({ repeat: { every: 1, unit: "week", mode: "copy", when: "done", ends: "never", done: 0 } }).where(eq(schema.tasks.id, LAYOUTS));
      const { name, status: was } = await row(LAYOUTS);
      const copyId = nid();
      expect((await call(OWNER, "task.update", { id: LAYOUTS, patch: { status: "done" }, copyId })).status).toBe(200);
      expect(await lines(LAYOUTS, copyId, DEV)).toEqual([
        [copyId, "created", null, { repeat: true }, null, OWNER],
        [LAYOUTS, "status", was, "done", null, OWNER],
        [LAYOUTS, "repeat", null, "", null, OWNER],
        [DEV, "subdone", null, name, LAYOUTS, OWNER],
      ]);
      expect(await notes()).toEqual([
        [MEMBER, LAYOUTS, OWNER, status("Complete")],
        [MANAGER, LAYOUTS, OWNER, status("Complete")],
      ]);
      expect(sent()).toEqual([["task", copyId, "new"], ["inbox", MEMBER, "new"], ["inbox", MANAGER, "new"], ["task", LAYOUTS, "upd"], ["task", DEV, "upd"]]);
    });

    it('a "reopen" repeat goes back to To Do; its note says what was asked for', async () => {
      await db().update(schema.tasks).set({ status: "progress", repeat: { every: 1, unit: "week", mode: "reopen", when: "done", ends: "never", done: 0 } }).where(eq(schema.tasks.id, PLAN));
      expect((await call(MEMBER, "task.update", { id: PLAN, patch: { status: "done" } })).status).toBe(200);
      const r = await row(PLAN);
      expect(r).toMatchObject({ status: "todo", completedAt: null });
      expect(r.due! > "2026-12-01").toBe(true);
      expect(r.lastDone).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect((await lines(PLAN)).map((l) => l.slice(1, 4))).toEqual([["status", "progress", "done"], ["repeat", null, ""]]);
      expect(await notes()).toEqual([[MANAGER, PLAN, MEMBER, status("Complete")]]);
    });

    it("leaving Complete keeps the completion day; an edit that changes nothing only refetches", async () => {
      await db().update(schema.tasks).set({ status: "done", completedAt: "2026-11-30" }).where(eq(schema.tasks.id, PLAN));
      expect((await call(OWNER, "task.update", { id: PLAN, patch: { status: "progress" } })).status).toBe(200);
      expect(await row(PLAN)).toMatchObject({ status: "progress", completedAt: "2026-11-30" });
      const [history, inbox] = [await lines(PLAN), await notes()];
      events.length = 0;
      expect((await call(OWNER, "task.update", { id: PLAN, patch: { status: "progress" } })).status).toBe(200);
      expect(await lines(PLAN)).toEqual(history);
      expect(await notes()).toEqual(inbox);
      expect(sent()).toEqual([["task", PLAN, "upd"]]);
    });

    it("a move to a project without the status: history and notes per task, all notes at one time", async () => {
      await db().update(schema.projects).set({ statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") }).where(eq(schema.projects.id, STORE));
      await db().update(schema.tasks).set({ status: "review" }).where(inArray(schema.tasks.id, [DEV, LAYOUTS]));
      expect((await call(OWNER, "task.move", { id: DEV, projectId: STORE })).status).toBe(200);
      for (const id of [DEV, LAYOUTS]) {
        expect((await row(id)).status).toBe("todo");
        const mine = (await lines(id)).map((l) => l.slice(1, 4));
        expect(mine).toContainEqual(["status", "review", "todo"]);
        expect(mine.at(-1)).toEqual(["project", WEBSITE, STORE]);
      }
      expect((await notes()).filter((r) => r[1] === LAYOUTS)).toEqual([[MEMBER, LAYOUTS, OWNER, status("To Do")], [MANAGER, LAYOUTS, OWNER, status("To Do")]]);
      // The Inbox orders by time, then by the order made: one time keeps the tasks in order.
      expect(new Set((await db().select().from(schema.notifications)).map((r) => +r.createdAt)).size).toBe(1);
    });

    it("a status removed from the list: notes and events, no history", async () => {
      await db().update(schema.tasks).set({ status: "review" }).where(eq(schema.tasks.id, PLAN));
      expect((await call(OWNER, "statuses.set", { placeType: "project", placeId: WEBSITE, statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") })).status).toBe(200);
      expect((await row(PLAN)).status).toBe("todo");
      expect(await lines(PLAN)).toEqual([]);
      expect((await notes()).filter((r) => r[1] === PLAN)).toEqual([[MEMBER, PLAN, OWNER, status("To Do")], [MANAGER, PLAN, OWNER, status("To Do")]]);
      expect(sent()).toContainEqual(["task", PLAN, "upd"]);
    });

    it("a project moved to a place without the status: silent (no history, notes or task events)", async () => {
      await db().update(schema.tasks).set({ status: "review" }).where(eq(schema.tasks.id, PLAN));
      await db().update(schema.spaces).set({ statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") }).where(eq(schema.spaces.id, INTERNAL));
      expect((await call(OWNER, "project.move", { id: WEBSITE, spaceId: INTERNAL, folderId: null })).status).toBe(200);
      expect((await row(PLAN)).status).toBe("todo");
      expect(await lines(PLAN)).toEqual([]);
      expect(await notes()).toEqual([]);
      expect(sent().filter((e) => e[0] === "task")).toEqual([]);
    });

    it("writeTaskChange with no person: no actor, the run on each line, and both the assignee and the manager told", async () => {
      const runId = createId();
      await db().insert(schema.aiRuns).values({ id: runId, workspaceId: SEED_WORKSPACE_ID, projectId: WEBSITE, taskId: PLAN, statusId: "progress", state: "running", startedBy: OWNER });
      await db().update(schema.tasks).set({ status: "progress", repeat: { every: 1, unit: "week", mode: "copy", when: "done", ends: "never", done: 0 } }).where(eq(schema.tasks.id, PLAN));
      const made = await db().transaction(async (tx) => {
        const w = await loadWorld(tx, { workspaceId: SEED_WORKSPACE_ID });
        const before = taskFromRow((await tx.select(TASK_COLUMNS).from(schema.tasks).where(eq(schema.tasks.id, PLAN)))[0]);
        return writeTaskChange(tx, w, (event, to) => void events.push({ event, to }), before, { ...before, status: "done" }, { workspaceId: SEED_WORKSPACE_ID, userId: "", runId });
      });
      expect(made.after).toMatchObject({ id: PLAN, status: "done", repeat: null, completedAt: expect.stringMatching(/^\d{4}-/) });
      expect(await row(PLAN)).toMatchObject({ status: "done", completedAt: made.after.completedAt });
      const copy = made.copy!;
      expect(await row(copy.id)).toMatchObject({ status: "todo", due: copy.due, createdBy: null });
      const history = await db().select().from(schema.activity).orderBy(schema.activity.seq);
      expect(history.map((l) => [l.taskId, l.type, l.actorId, l.runId])).toEqual([
        [copy.id, "created", null, runId],
        [PLAN, "status", null, runId],
        [PLAN, "repeat", null, runId],
      ]);
      const ai = { ...status("Complete"), ai: "1" };
      expect(await notes()).toEqual([
        [MEMBER, PLAN, null, ai],
        [MANAGER, PLAN, null, ai],
      ]);
      expect(sent()).toEqual([["task", copy.id, "new"], ["inbox", MEMBER, "new"], ["inbox", MANAGER, "new"], ["task", PLAN, "upd"]]);
    });

    it("two updates of one task at once both commit, the second from what the first saved", async () => {
      const { name } = await row(PLAN);
      let both: Promise<{ status: number }[]>;
      // Hold the task until both wait for it, so they really overlap.
      await db().transaction(async (tx) => {
        await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.id, PLAN)).for("no key update");
        both = Promise.all(["One", "Two"].map((to) => call(OWNER, "task.update", { id: PLAN, patch: { name: to } })));
        await waiting(2);
      });
      expect((await both!).map((r) => r.status)).toEqual([200, 200]);
      const [a, b] = await lines(PLAN);
      expect(a.slice(1, 3)).toEqual(["name", name]);
      expect(b.slice(1, 3)).toEqual(["name", a[3]]);
      expect((await row(PLAN)).name).toBe(b[3]);
    });

    it.each([
      ["task.update", { id: PLAN, patch: { name: "x" } }],
      ["task.move", { id: PLAN, projectId: STORE }],
      ["task.setParent", { id: PLAN, parent: PREP }],
      ["task.delete", { id: PLAN }],
    ] as const)("%s waits for whoever holds the task, then reads it: deleted meanwhile is a 404", async (name, body) => {
      let res: ReturnType<typeof call>;
      await db().transaction(async (tx) => {
        await tx.update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, PLAN));
        res = call(OWNER, name, body);
        await waiting(1);
      });
      expect(await res!).toMatchObject({ status: 404, body: { error: "not_found" } });
    });

    // Both wait for the older LAYOUTS, `first` in front, so whoever locks out of `seq` order makes a deadlock (a 500).
    const crossing = async (first: [string, unknown], second: [string, unknown]) => {
      const both: ReturnType<typeof call>[] = [];
      await db().transaction(async (tx) => {
        await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.id, LAYOUTS)).for("no key update");
        both.push(call(OWNER, ...first));
        await waiting(1);
        both.push(call(OWNER, ...second));
        await waiting(2);
      });
      return (await Promise.all(both)).map((r) => r.status);
    };
    /** A new task under `parent`, with the older LAYOUTS under it. */
    const newerParent = async (parent: string) => {
      const t = newTask({ parent });
      expect((await call(OWNER, "task.create", t)).status).toBe(200);
      await db().update(schema.tasks).set({ parentId: t.id, sprintId: null }).where(eq(schema.tasks.id, LAYOUTS));
      return t.id;
    };

    it("moving a task and its subtask at once: both commit, whatever the age of what is under them", async () => {
      const sub = await newerParent(DEV);
      expect(await crossing(["task.move", { id: DEV, projectId: STORE }], ["task.move", { id: sub, projectId: CAMPAIGN }])).toEqual([200, 200]);
      expect((await row(DEV)).projectId).toBe(STORE);
      expect(await row(sub)).toMatchObject({ projectId: CAMPAIGN, parentId: null });
      expect(await row(LAYOUTS)).toMatchObject({ projectId: CAMPAIGN, parentId: sub });
    });

    it("moving a task while it and its older subtask are put in a sprint: both commit", async () => {
      const top = await newerParent("");
      const sprintId = "s3p6v2hz8f";
      expect(await crossing(["sprint.moveTasks", { ids: [top, LAYOUTS], sprintId }], ["task.move", { id: top, projectId: STORE }])).toEqual([200, 200]);
      for (const id of [top, LAYOUTS]) expect(await row(id)).toMatchObject({ projectId: STORE, sprintId });
    });

    it("task.setParent doesn't wait for whoever holds the new parent", async () => {
      await db().transaction(async (tx) => {
        await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.id, PREP)).for("no key update");
        expect((await call(OWNER, "task.setParent", { id: PLAN, parent: PREP })).status).toBe(200);
      });
    });
  });

  it("status templates: owners and managers only; unique names, valid lists; audited", async () => {
    const id = createId();
    const agency = { id, name: "Agency", statuses: DEFAULT_STATUSES.filter((s) => s.id !== "blocked") };
    expect((await call(MEMBER, "statusTemplate.save", agency)).status).toBe(403);
    expect((await call(MANAGER, "statusTemplate.save", { ...agency, statuses: DEFAULT_STATUSES.slice(0, 2) })).status).toBe(400);
    expect((await call(MANAGER, "statusTemplate.save", agency)).status).toBe(200);
    expect((await call(OWNER, "statusTemplate.save", { ...agency, id: createId(), name: "agency " })).status).toBe(400);
    expect((await call(OWNER, "statusTemplate.save", { ...agency, id: createId(), name: "Standard" })).status).toBe(400);
    expect((await snap(OWNER)).wsSettings.statusTemplates).toEqual([agency]);
    expect((await snap(MEMBER)).wsSettings.statusTemplates).toEqual([]);
    expect((await call(MEMBER, "statusTemplate.delete", { id })).status).toBe(403);
    expect((await call(OWNER, "statusTemplate.delete", { id })).status).toBe(200);
    expect((await snap(OWNER)).wsSettings.statusTemplates).toEqual([]);
    const rows = await db().select().from(schema.auditLog).where(eq(schema.auditLog.action, "statusTemplate.save"));
    expect(rows).toHaveLength(1);
    expect(rows[0].actorId).toBe(MANAGER);
  });

  describe("snapshot and refetch scope (Phase 5 B)", () => {
    async function refetch(who: string, ids: string) {
      const res = await tasksRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tasks?ids=${ids}`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
      return { status: res.status, text: await res.text() };
    }
    it("a guest's snapshot holds tasks of their shared project only, and no hidden task id or name", async () => {
      const guest = await snap(GUEST);
      const all = await db().select({ id: schema.tasks.id, projectId: schema.tasks.projectId, name: schema.tasks.name }).from(schema.tasks).where(isNull(schema.tasks.deletedAt));
      const mine = all.filter((t) => t.projectId === WEBSITE);
      expect(Object.keys(guest.tasks).sort()).toEqual(mine.map((t) => t.id).sort());
      const raw = JSON.stringify(guest);
      for (const t of all.filter((x) => x.projectId !== WEBSITE)) {
        expect(raw, `leaked ${t.id}`).not.toContain(t.id);
        expect(raw, `leaked ${t.name}`).not.toContain(t.name);
      }
      // No description in any snapshot (lazy, Phase 6).
      expect(raw).not.toContain("descHtml");
      // The owner gets them all.
      expect(Object.keys((await snap(OWNER)).tasks)).toHaveLength(all.length);
    });
    it("the places refetch carries no tasks", async () => {
      const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot?only=places`, { headers: { cookie: cookies[OWNER] } }), params({ ws: SLUG }));
      const body = await res.json();
      expect(body.tasks).toBeUndefined();
      expect(body.membership.priorityOrder).toBeInstanceOf(Array);
    });
    it("the task refetch returns what the caller can open; hidden or deleted ids come back as missing, without fields", async () => {
      await call(OWNER, "task.delete", { id: PLAN });
      const res = await refetch(GUEST, [LAYOUTS, CAMPAIGN_PLAN, PLAN, "no-such-id"].join(","));
      expect(res.status).toBe(200);
      const body = JSON.parse(res.text) as { tasks: Record<string, Task>; missing: string[] };
      expect(Object.keys(body.tasks)).toEqual([LAYOUTS]);
      expect(body.missing.sort()).toEqual([CAMPAIGN_PLAN, PLAN, "no-such-id"].sort());
      expect(res.text).not.toContain("Plan the autumn campaign");
      expect((await refetch(GUEST, "")).status).toBe(400);
      const other = await tasksRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tasks?ids=${LAYOUTS}`), params({ ws: SLUG }));
      expect(other.status).toBe(401);
    });
  });

  describe("the client's apply matches the server (risk 8)", () => {
    const strip = (t: Task) => ({ ...t, completedAt: t.completedAt ? "day" : "" });
    it.each([
      ["task.create", () => newTask({ parent: DEV, status: "review", due: "2026-12-02", priority: "High" })],
      ["task.duplicate", () => ({ id: DEV, newId: nid() })],
      ["task.duplicate", () => ({ id: LAYOUTS, newId: nid() })],
      ["task.update", () => ({ id: PLAN, patch: { name: "Renamed", due: "2026-12-04", status: "done", priority: "Low" } })],
      ["task.update", () => ({ id: DOCS, patch: { status: "done" }, copyId: nid() })],
      ["task.move", () => ({ id: WRITE, projectId: STORE })],
      ["task.setParent", () => ({ id: PLAN, parent: PREP })],
    ] as const)("%s", async (name, body) => {
      const args = body();
      const before = await snap(OWNER);
      const optimistic = (TASK_APPLY[name] as (s: Snapshot, a: unknown) => Snapshot)(before, args);
      const res = await call(OWNER, name, args);
      expect(res.status).toBe(200);
      const after = await snap(OWNER);
      for (const t of res.body.result!.tasks) {
        expect(strip(t)).toEqual(strip(after.tasks[t.id]));
        // The move replaces people who can't open the new project: the client can't see share lists it isn't given, so the server's rows win there.
        expect({ ...strip(optimistic.tasks[t.id]), assignee: "", pm: "" }).toEqual({ ...strip(t), assignee: "", pm: "" });
      }
    });
  });
});
