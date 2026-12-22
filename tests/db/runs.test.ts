// When a task's AI run starts and stops (server/runState.ts), against real
// Postgres: every path that changes a task's status, project or parent
// (docs/ai-workflow-implementation-plan.md P1-9), two changes at once, and the
// `run-sweep` job.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID as WS, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import { DEFAULT_STATUSES } from "@/lib/tasks";
import { ACTIVE_STATES } from "@/lib/workflow";
import type { Routed } from "@/server/events";
import type { Tx } from "@/server/mutation";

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
const { MUTATIONS } = await import("@/server/mutations");
const { executeMutation } = await import("@/server/mutation");
const { membershipFor } = await import("@/server/policy");
const { JOBS, runJob } = await import("@/server/jobs/runner");
const { runRepeats } = await import("@/server/jobs/repeats");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const accountRoute = await import("@/app/api/m/[name]/route");

const db = () => getDb();
const SLUG = "noor-studio";
const OWNER = "demo-omar";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
// Website (shared with the guest) and Online Store are in the folder Client sites of Noor Studio.
const WEBSITE = "r4x8b3nf6a";
const STORE = "d289ftm4io";
const CLIENT_SITES = "f5c2j8wn3b";
const NOOR = "s3n7c1vk8p";
const INTERNAL = "d6w9m2qj4t";
// Website tasks: PLAN (top level) and DEV → PREP → INSTALL.
const PLAN = "k3m9x2qa7d";
const DEV = "p8w4n1zr6t";
const PREP = "h2v7c5ye9m";
const TREE = [DEV, PREP, "q6t1b8ws3k"];

const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const post = (who: string, path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) });
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(post(who, `/api/w/${SLUG}/m/${name}`, body), { params: Promise.resolve({ ws: SLUG, name }) });
  return { status: res.status, body: (await res.json()) as { result?: { batch?: string }; error?: string } };
}
/** Runs a mutation that must succeed. */
async function ok(who: string, name: string, body: unknown) {
  const res = await call(who, name, body);
  expect(res, name).toMatchObject({ status: 200 });
  return res.body.result;
}

const newTask = (over: Record<string, unknown> = {}) => ({
  id: createId(), projectId: WEBSITE, parent: "", name: "A new task", status: "progress", priority: "Normal", assignee: OWNER, pm: OWNER, dept: "",
  due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [], ...over,
});
const setStatus = (id: string, status: string, who = OWNER) => ok(who, "task.update", { id, patch: { status } });

type Mode = "ai" | "manual";
/** Gives a project a workflow whose In Progress and In Review are AI stages. */
async function workflow(projectId: string, modes: Record<string, Mode> = { progress: "ai", review: "ai" }, approveBefore = false) {
  await db().insert(schema.projectWorkflows).values({ projectId, workspaceId: WS, enabled: true });
  await db().insert(schema.workflowStages).values(DEFAULT_STATUSES.map((s) => ({ projectId, workspaceId: WS, statusId: s.id, mode: modes[s.id] ?? "manual", approveBefore })));
}
/** The task's runs, oldest first: stage and state. */
const runs = async (taskId: string) =>
  (await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.taskId, taskId)).orderBy(schema.aiRuns.createdAt)).map((r) => [r.statusId, r.state]);
const active = (...ids: string[]) => db().select().from(schema.aiRuns).where(and(inArray(schema.aiRuns.state, ACTIVE_STATES as string[]), ids.length ? inArray(schema.aiRuns.taskId, ids) : undefined));
const allRuns = () => db().select().from(schema.aiRuns);
async function addRun(taskId: string, over: Partial<typeof schema.aiRuns.$inferInsert> = {}) {
  const id = createId();
  await db().insert(schema.aiRuns).values({ id, workspaceId: WS, projectId: WEBSITE, taskId, statusId: "progress", state: "running", startedBy: OWNER, ...over });
  return id;
}
/** Puts a task straight into In Progress with a running run there. */
async function working(id: string, over: Partial<typeof schema.tasks.$inferInsert> = {}) {
  await db().update(schema.tasks).set({ status: "progress", ...over }).where(eq(schema.tasks.id, id));
  return addRun(id);
}
const run = async (id: string) => (await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.id, id)))[0];
const task = async (id: string) => (await db().select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0];
const without = (id: string) => DEFAULT_STATUSES.filter((s) => s.id !== id);
const saveBody = (over: Record<string, unknown> = {}) => ({
  projectId: WEBSITE,
  enabled: true,
  statuses: DEFAULT_STATUSES,
  project: { instruction: "", model: null, dailyRunLimit: 20, shell: false, network: "restricted", repoUrl: null },
  stages: DEFAULT_STATUSES.map((s) => ({ statusId: s.id, mode: s.id === "progress" || s.id === "review" ? "ai" : "manual", instruction: "", approveBefore: false, approveAfter: false, model: null, limits: {} })),
  ...over,
});
const manualAt = (id: string) => saveBody().stages.map((s) => (s.statusId === id ? { ...s, mode: "manual" } : s));

describe.skipIf(!hasDb)("AI runs follow the task's stage", () => {
  const events: Routed[] = [];
  const updated = () => events.filter((e) => e.event.type === "task" && e.event.op === "upd").map((e) => e.event.id);

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
    await db().update(schema.tasks).set({ status: "todo", repeat: null }).where(eq(schema.tasks.workspaceId, WS));
    await workflow(WEBSITE);
    events.length = 0;
  });
  afterAll(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    setPublisher(undefined);
    await closePool();
  });

  describe("every path", () => {
    it("1: a task created in an AI stage starts; in a manual one it doesn't", async () => {
      const t = newTask();
      await ok(MEMBER, "task.create", t);
      const [r] = await active(t.id);
      expect(r).toMatchObject({ workspaceId: WS, projectId: WEBSITE, statusId: "progress", state: "queued", startedBy: MEMBER, attempt: 0, config: null });
      expect(await db().select().from(schema.aiRunRequests)).toEqual([]);
      const manual = newTask({ status: "todo" });
      await ok(MEMBER, "task.create", manual);
      expect(await runs(manual.id)).toEqual([]);
    });

    it("2: a task moved into an AI stage starts, from an AI app too", async () => {
      await setStatus(PLAN, "progress");
      expect(await runs(PLAN)).toEqual([["progress", "queued"]]);
      // MCP tools run the same mutations through executeMutation.
      const member = (await membershipFor(OWNER, SLUG))!;
      await executeMutation(MUTATIONS["task.update"], { user: { id: OWNER, email: "", name: "", image: null }, member: { ...member, via: "token" }, headers: new Headers() }, { id: DEV, patch: { status: "review" } });
      expect(await runs(DEV)).toEqual([["review", "queued"]]);
    });

    it("3: leaving an AI stage cancels with its request, keeping the lease; the next AI stage starts", async () => {
      const id = await working(PLAN);
      const until = new Date(Date.now() + 60_000);
      await db().update(schema.aiRuns).set({ state: "awaiting_input", leaseToken: "lease", leaseUntil: until }).where(eq(schema.aiRuns.id, id));
      const request = (state: string) => ({ id: createId(), runId: id, workspaceId: WS, kind: "input", state });
      await db().insert(schema.aiRunRequests).values([request("answered"), request("pending")]);
      await setStatus(PLAN, "review");
      expect(await run(id)).toMatchObject({ state: "canceled", finishedAt: expect.any(Date), leaseToken: "lease", leaseUntil: until });
      expect((await db().select().from(schema.aiRunRequests)).map((r) => r.state).sort()).toEqual(["answered", "canceled"]);
      expect(await runs(PLAN)).toEqual([["progress", "canceled"], ["review", "queued"]]);
      await setStatus(PLAN, "todo");
      expect(await active()).toEqual([]);
      expect(updated()).toContain(PLAN);
    });

    it("leaves finished runs as they are", async () => {
      const id = await working(PLAN);
      await db().update(schema.aiRuns).set({ state: "succeeded" }).where(eq(schema.aiRuns.id, id));
      await setStatus(PLAN, "todo");
      expect(await run(id)).toMatchObject({ state: "succeeded", finishedAt: null });
    });

    it("4: an edit without a stage change, or to a status that doesn't exist, does nothing", async () => {
      const id = await working(PLAN);
      await ok(OWNER, "task.update", { id: PLAN, patch: { name: "Renamed", status: "progress" } });
      await setStatus(PLAN, "nope");
      expect((await allRuns()).map((r) => [r.id, r.state])).toEqual([[id, "running"]]);
      await db().delete(schema.aiRuns);
      await ok(OWNER, "task.update", { id: PLAN, patch: { name: "Again" } });
      expect(await allRuns()).toEqual([]);
    });

    it("5: a guest's create and update wait for approval", async () => {
      const t = newTask();
      await ok(GUEST, "task.create", t);
      await setStatus(PLAN, "progress", GUEST);
      for (const id of [t.id, PLAN]) {
        const [r] = await active(id);
        expect(r).toMatchObject({ state: "awaiting_start", startedBy: GUEST });
        expect(await db().select().from(schema.aiRunRequests).where(eq(schema.aiRunRequests.runId, r.id))).toMatchObject([{ workspaceId: WS, kind: "start", state: "pending" }]);
      }
    });

    it("6: a stage with approval before waits, whoever moves the task", async () => {
      await db().update(schema.workflowStages).set({ approveBefore: true }).where(eq(schema.workflowStages.statusId, "progress"));
      await setStatus(PLAN, "progress");
      expect(await runs(PLAN)).toEqual([["progress", "awaiting_start"]]);
      expect(await db().select().from(schema.aiRunRequests)).toMatchObject([{ kind: "start", state: "pending" }]);
    });

    it("7: a move to a project where the status is an AI stage cancels all and starts the root only, in the new project", async () => {
      await workflow(STORE);
      const old = await Promise.all(TREE.map((id) => working(id)));
      await ok(OWNER, "task.move", { id: DEV, projectId: STORE });
      for (const id of old) expect(await run(id)).toMatchObject({ state: "canceled", projectId: WEBSITE });
      expect(await active()).toMatchObject([{ taskId: DEV, projectId: STORE, statusId: "progress", state: "queued" }]);
    });

    it("8: a move to a project without a workflow, or one that is off, cancels", async () => {
      await working(PLAN);
      await ok(OWNER, "task.move", { id: PLAN, projectId: STORE });
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
      await workflow(STORE);
      await db().update(schema.projectWorkflows).set({ enabled: false }).where(eq(schema.projectWorkflows.projectId, STORE));
      await working(DEV);
      await ok(OWNER, "task.move", { id: DEV, projectId: STORE });
      expect(await runs(DEV)).toEqual([["progress", "canceled"]]);
    });

    it("9 and 10: becoming a subtask cancels; becoming a task again starts nothing", async () => {
      await working(PLAN);
      await ok(OWNER, "task.setParent", { id: PLAN, parent: DEV });
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
      await ok(OWNER, "task.setParent", { id: PLAN, parent: "" });
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
    });

    it("11: a subtask created in or moved into an AI stage starts nothing", async () => {
      const sub = newTask({ parent: PLAN });
      await ok(OWNER, "task.create", sub);
      await setStatus(PREP, "progress");
      expect(await allRuns()).toEqual([]);
    });

    it.each([
      ["project", WEBSITE],
      ["folder", CLIENT_SITES],
      ["space", NOOR],
      ["workspace", ""],
    ])("12: a status removed from the %s's list cancels only the tasks that were in it", async (placeType, placeId) => {
      await working(PLAN);
      await db().update(schema.tasks).set({ status: "review" }).where(eq(schema.tasks.id, DEV));
      const kept = await addRun(DEV, { statusId: "review" });
      await ok(OWNER, "statuses.set", { placeType, placeId, statuses: without("progress") });
      expect((await task(PLAN)).status).toBe("todo");
      expect((await active()).map((r) => r.id)).toEqual([kept]);
    });

    it("12: a template applied in the workflow save cancels the tasks it resets", async () => {
      await working(PLAN);
      await ok(OWNER, "workflow.save", saveBody({ statuses: without("progress"), stages: saveBody().stages.filter((s) => s.statusId !== "progress") }));
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
    });

    it.each([
      ["folder.move", { id: CLIENT_SITES, spaceId: INTERNAL }],
      ["folder.delete", { id: CLIENT_SITES }],
      ["project.move", { id: WEBSITE, spaceId: INTERNAL, folderId: null }],
    ])("13: %s cancels only the runs of tasks whose status the new place lacks", async (name, body) => {
      const lists = { folder: name === "folder.delete" ? DEFAULT_STATUSES : null, space: without("progress") };
      await db().update(schema.folders).set({ statuses: lists.folder }).where(eq(schema.folders.id, CLIENT_SITES));
      await db().update(schema.spaces).set({ statuses: lists.space }).where(inArray(schema.spaces.id, name === "folder.delete" ? [NOOR] : [INTERNAL]));
      await working(PLAN);
      await db().update(schema.tasks).set({ status: "review" }).where(eq(schema.tasks.id, DEV));
      const kept = await addRun(DEV, { statusId: "review" });
      await ok(OWNER, name, body);
      expect((await task(PLAN)).status).toBe("todo");
      expect((await active()).map((r) => r.id)).toEqual([kept]);
      expect(updated()).toContain(PLAN);
    });

    it.each([
      ["project.delete", { id: WEBSITE }],
      ["space.delete", { id: NOOR }],
    ])("14: %s cancels; a deleted project can't come back", async (name, body) => {
      await working(PLAN);
      const done = await ok(OWNER, name, body);
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
      expect((await call(OWNER, "undo", { batchId: done!.batch })).status).toBe(409);
      expect(await active()).toEqual([]);
    });

    it("15 and 16: deleting a task cancels it and its subtasks; undo and restore start nothing", async () => {
      for (const id of TREE) await working(id);
      const { batch } = (await ok(OWNER, "task.delete", { id: DEV }))!;
      expect(await active()).toEqual([]);
      await ok(OWNER, "undo", { batchId: batch });
      expect((await task(DEV)).deletedAt).toBeNull();
      await ok(OWNER, "task.delete", { id: DEV });
      const { trashId } = await task(DEV);
      await ok(OWNER, "trash.restore", { id: trashId });
      expect((await task(DEV)).deletedAt).toBeNull();
      expect(await active()).toEqual([]);
      expect(await allRuns()).toHaveLength(TREE.length);
    });

    const repeat = (mode: string, when: string) => ({ every: 1, unit: "week", mode, when, ends: "never", done: 0 });
    it.each(["copy", "reopen"])("17a: completing a repeating task (%s) cancels and starts nothing", async (mode) => {
      await working(PLAN, { due: "2026-12-01", repeat: repeat(mode, "done") });
      await setStatus(PLAN, "done");
      expect((await allRuns()).map((r) => [r.taskId, r.state])).toEqual([[PLAN, "canceled"]]);
    });

    it.each(["copy", "reopen"])("17b: the repeats job (%s) keeps the run, as the task stays in its stage; the copy has none", async (mode) => {
      const id = await working(PLAN, { due: "2026-12-01", repeat: repeat(mode, "schedule") });
      expect(await runRepeats(WS, "2026-12-10", new Date("2026-12-10T10:00:00Z"))).toEqual({ repeated: 1 });
      expect((await task(PLAN)).status).toBe("progress");
      expect((await allRuns()).map((r) => [r.id, r.state])).toEqual([[id, "running"]]);
    });

    it("18: turning the workflow off cancels", async () => {
      await working(PLAN);
      await ok(OWNER, "workflow.save", saveBody({ enabled: false }));
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
    });

    it("18: a stage changed to manual cancels its own runs only; one changed to AI starts none", async () => {
      await working(PLAN);
      await db().update(schema.tasks).set({ status: "review" }).where(eq(schema.tasks.id, DEV));
      const kept = await addRun(DEV, { statusId: "review" });
      await ok(OWNER, "workflow.save", saveBody({ stages: manualAt("progress") }));
      expect((await active()).map((r) => r.id)).toEqual([kept]);
      await ok(OWNER, "workflow.save", saveBody());
      expect((await active()).map((r) => r.id)).toEqual([kept]);
    });

    it("18: deleting the workspace cancels; restoring it starts nothing", async () => {
      await working(PLAN);
      await ok(OWNER, "workspace.delete", { confirm: SLUG });
      expect(await runs(PLAN)).toEqual([["progress", "canceled"]]);
      expect((await accountRoute.POST(post(OWNER, "/api/m/workspace.restore", { id: WS }), { params: Promise.resolve({ name: "workspace.restore" }) })).status).toBe(200);
      expect(await active()).toEqual([]);
    });

    it("sprint changes leave runs alone", async () => {
      const id = await working(PLAN);
      const sprintId = "s3p6v2hz8f";
      await ok(OWNER, "sprint.moveTasks", { ids: [PLAN], sprintId });
      await ok(OWNER, "sprint.delete", { id: sprintId });
      expect((await active()).map((r) => r.id)).toEqual([id]);
    });

    it("without a runner no path creates a run, and leaving a stage still cancels", async () => {
      delete process.env.RUNNER_TOKEN_HASH;
      await workflow(STORE);
      await ok(OWNER, "task.create", newTask());
      await ok(GUEST, "task.create", newTask());
      await setStatus(PLAN, "progress");
      await setStatus(PLAN, "review");
      await ok(OWNER, "task.move", { id: PLAN, projectId: STORE });
      expect(await allRuns()).toEqual([]);
      const id = await working(DEV);
      await setStatus(DEV, "review");
      expect((await run(id)).state).toBe("canceled");
      expect(await active()).toEqual([]);
    });
  });

  describe("two changes at once", () => {
    /** Until `n` requests wait for a lock. */
    const waiting = (n: number) =>
      vi.waitFor(async () => {
        const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        expect(rows[0].n).toBe(n);
      }, { timeout: 10_000 });
    /** Starts `first` then `second` while `held` is locked, so they really overlap, `first` in front. */
    const overlap = (held: string, first: () => ReturnType<typeof call>, second: () => ReturnType<typeof call>) =>
      behind((tx) => tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.id, held)).for("no key update"), first, second);
    async function behind(hold: (tx: Tx) => Promise<unknown>, first: () => ReturnType<typeof call>, second: () => ReturnType<typeof call>) {
      const both: ReturnType<typeof call>[] = [];
      await db().transaction(async (tx) => {
        await hold(tx);
        both.push(first());
        await waiting(1);
        both.push(second());
        await waiting(2);
      });
      return (await Promise.all(both)).map((r) => r.status);
    }
    const update = (id: string, status: string) => () => call(OWNER, "task.update", { id, patch: { status } });

    it("two moves into an AI stage leave one active run", async () => {
      expect(await overlap(PLAN, update(PLAN, "progress"), update(PLAN, "progress"))).toEqual([200, 200]);
      expect(await runs(PLAN)).toEqual([["progress", "queued"]]);
    });

    it("moves into two AI stages leave one active run, of the stage the task is in", async () => {
      expect(await overlap(PLAN, update(PLAN, "progress"), update(PLAN, "review"))).toEqual([200, 200]);
      expect((await active(PLAN)).map((r) => r.statusId)).toEqual([(await task(PLAN)).status]);
    });

    // The task is on its way into In Progress when the stage goes, whichever way it goes.
    const gone: [string, string, () => unknown][] = [
      ["the stage turned manual", "workflow.save", () => saveBody({ stages: manualAt("progress") })],
      ["the workflow turned off", "workflow.save", () => saveBody({ enabled: false })],
      ["the status removed", "statuses.set", () => ({ placeType: "project", placeId: WEBSITE, statuses: without("progress") })],
      ["the status removed from the workspace", "statuses.set", () => ({ placeType: "workspace", placeId: "", statuses: without("progress") })],
      ["the project moved to a place without the status", "project.move", () => ({ id: WEBSITE, spaceId: INTERNAL, folderId: null })],
      ["the project deleted", "project.delete", () => ({ id: WEBSITE })],
      ["the workspace deleted", "workspace.delete", () => ({ confirm: SLUG })],
    ];
    beforeEach(() => db().update(schema.spaces).set({ statuses: without("progress") }).where(eq(schema.spaces.id, INTERNAL)));
    it.each(gone)("a move into a stage, then %s: no run is left", async (_what, name, body) => {
      expect(await overlap(PLAN, update(PLAN, "progress"), () => call(OWNER, name, body()))).toEqual([200, 200]);
      expect(await active()).toEqual([]);
      const t = await task(PLAN);
      if (name === "statuses.set" || name === "project.move") expect(t.status).toBe("todo");
      if (name === "project.delete") expect(t.deletedAt).not.toBeNull();
    });
    // `project.move` writes no audit row; it is held in the test after this one.
    it.each(gone.filter(([, name]) => name !== "project.move"))("%s, then a move into the stage: no run starts", async (_what, name, body) => {
      const both: ReturnType<typeof call>[] = [];
      // The change to the places is held at its audit row, so all of it is written but not yet committed.
      await db().transaction(async (tx) => {
        await tx.execute(sql`lock table audit_log in share mode`);
        both.push(call(OWNER, name, body()));
        await waiting(1);
        both.push(update(PLAN, "progress")());
        await waiting(2);
      });
      const [changed, moved] = await Promise.all(both);
      expect(changed.status).toBe(200);
      expect(moved.status).toBeLessThan(500);
      expect(await active()).toEqual([]);
    });

    it("the project moved to a place without the status, then a move into the stage: the status is refused and no run starts", async () => {
      await db().update(schema.tasks).set({ status: "progress" }).where(eq(schema.tasks.id, DEV));
      const moved = () => call(OWNER, "project.move", { id: WEBSITE, spaceId: INTERNAL, folderId: null });
      expect(await overlap(DEV, moved, update(PLAN, "progress"))).toEqual([200, 200]);
      for (const id of [PLAN, DEV]) expect((await task(id)).status).toBe("todo");
      expect(await active()).toEqual([]);
    });

    it("a create into a project being deleted leaves no live task and no run", async () => {
      const t = newTask();
      const both: ReturnType<typeof call>[] = [];
      await db().transaction(async (tx) => {
        await tx.execute(sql`lock table audit_log in share mode`);
        both.push(call(OWNER, "project.delete", { id: WEBSITE }));
        await waiting(1);
        both.push(call(OWNER, "task.create", t));
        await waiting(2);
      });
      expect((await Promise.all(both)).map((r) => r.status)).toEqual([200, 403]);
      expect(await task(t.id)).toBeUndefined();
      expect(await active()).toEqual([]);
    });

    it("a task moved out of a project being deleted stays, with its run in the new project", async () => {
      await workflow(STORE);
      await working(PLAN);
      expect(await overlap(PLAN, () => call(OWNER, "task.move", { id: PLAN, projectId: STORE }), () => call(OWNER, "project.delete", { id: WEBSITE }))).toEqual([200, 200]);
      expect((await task(PLAN)).deletedAt).toBeNull();
      expect(await active()).toMatchObject([{ taskId: PLAN, projectId: STORE }]);
    });

    // `first` waits for the workflow, `second` behind it: taking the place rows and the workflow in another order is a deadlock (a 500).
    it.each<[string, unknown, string, () => unknown]>([
      ["project.delete", { id: WEBSITE }, "workflow.save", () => saveBody()],
      ["project.delete", { id: WEBSITE }, "statuses.set", () => ({ placeType: "project", placeId: WEBSITE, statuses: DEFAULT_STATUSES })],
      ["space.delete", { id: NOOR }, "statuses.set", () => ({ placeType: "folder", placeId: CLIENT_SITES, statuses: DEFAULT_STATUSES })],
    ])("%s %j and %s: both commit", async (first, body, second, other) => {
      const hold = (tx: Tx) => tx.select({ id: schema.projectWorkflows.projectId }).from(schema.projectWorkflows).for("update");
      expect(await behind(hold, () => call(OWNER, first, body), () => call(OWNER, second, other()))).toEqual([200, 200]);
    });

    it("a folder deleted while its space is: both commit", async () => {
      // Held at the folder's project, so each has written what it writes before that.
      const hold = (tx: Tx) => tx.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.id, WEBSITE)).for("no key update");
      expect(await behind(hold, () => call(OWNER, "folder.delete", { id: CLIENT_SITES }), () => call(OWNER, "space.delete", { id: NOOR }))).toEqual([200, 200]);
    });

    /** task.setParent as an AI app calls it: its audit row goes in last, in the same transaction. */
    const setParentByAi = async () => {
      const member = (await membershipFor(OWNER, SLUG))!;
      await executeMutation(MUTATIONS["task.setParent"], { user: { id: OWNER, email: "", name: "", image: null }, member, headers: new Headers() }, { id: PLAN, parent: DEV }, async (tx) => {
        await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: WS, actorId: OWNER, via: "mcp", action: "mcp.convert", targetType: "task.setParent", targetId: PLAN });
      });
      return { status: 200, body: {} };
    };
    it.each<[string, () => ReturnType<typeof call>]>([
      ["statuses.set", () => call(OWNER, "statuses.set", { placeType: "project", placeId: WEBSITE, statuses: without("progress") })],
      ["task.setParent by an AI app", setParentByAi],
    ])("%s cancelling a run while the workspace is deleted: both commit", async (_what, change) => {
      const runId = await working(PLAN, { assigneeId: null, pmId: null });
      await db().insert(schema.aiRunRequests).values({ id: createId(), runId, workspaceId: WS, kind: "input" });
      // Held at the run's request: the change has the run by then, and its audit row still needs the workspace.
      const hold = (tx: Tx) => tx.select({ id: schema.aiRunRequests.id }).from(schema.aiRunRequests).for("update");
      expect(await behind(hold, change, () => call(OWNER, "workspace.delete", { confirm: SLUG }))).toEqual([200, 200]);
      expect(await active()).toEqual([]);
    });

    it.each([
      ["task.delete", { id: PLAN }],
      ["task.setParent", { id: PLAN, parent: DEV }],
      ["task.move", { id: PLAN, projectId: STORE }],
    ])("a move into an AI stage, then %s: no run is left", async (name, body) => {
      expect(await overlap(PLAN, update(PLAN, "progress"), () => call(OWNER, name, body))).toEqual([200, 200]);
      expect(await active()).toEqual([]);
    });
  });

  describe("run-sweep", () => {
    const sweep = () => runJob(JOBS.find((j) => j.name === "run-sweep")!);

    it("cancels a run that no longer fits its task, once, and leaves the others", async () => {
      const [other] = await db().insert(schema.tasks).values({ id: createId(), workspaceId: WS, projectId: WEBSITE, name: "Fine", status: "progress", priority: "Normal" }).returning();
      const fine = await addRun(other.id);
      // In turn: another status, a subtask, deleted, a manual stage, a project without a workflow.
      const rows = [{ status: "review" }, { parentId: PLAN }, { deletedAt: new Date() }, { status: "todo" }, { projectId: STORE }].map((over, i) => ({ id: createId(), workspaceId: WS, projectId: WEBSITE, name: `T${i}`, status: "progress", priority: "Normal", ...over }));
      await db().insert(schema.tasks).values(rows);
      for (const r of rows) await addRun(r.id, { statusId: r.status === "todo" ? "todo" : "progress" });
      await sweep();
      expect((await active()).map((r) => r.id)).toEqual([fine]);
      expect(updated().sort()).toEqual(rows.map((r) => r.id).sort());
      events.length = 0;
      await sweep();
      expect(events).toEqual([]);
    });

    it("cancels when the workflow is off, and when there is no runner any more", async () => {
      await working(PLAN);
      await db().update(schema.projectWorkflows).set({ enabled: false });
      await sweep();
      expect(await active()).toEqual([]);
      await db().update(schema.projectWorkflows).set({ enabled: true });
      await addRun(PLAN);
      await sweep();
      expect(await active()).toHaveLength(1);
      delete process.env.RUNNER_TOKEN_HASH;
      await sweep();
      expect(await active()).toEqual([]);
    });
  });
});
