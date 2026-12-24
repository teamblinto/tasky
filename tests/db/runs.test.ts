// When a task's AI run starts and stops (server/runState.ts), against real
// Postgres: every path that changes a task's status, project or parent
// (docs/ai-workflow-implementation-plan.md P1-9), two changes at once, who may
// read a run and its events, how a run ends and moves its task on (P2-4), how
// people start, cancel and decide, and who is told (P2-5), and the `run-sweep` job.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb, getPool } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID as WS, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import type { FinishBody, UsageReport } from "@/lib/runner";
import { BUILTIN_TEMPLATES } from "@/lib/statusEditor";
import { DEFAULT_STATUSES, type Task } from "@/lib/tasks";
import { ACTIVE_STATES } from "@/lib/workflow";
import type { Routed } from "@/server/events";
import type { Tx } from "@/server/mutation";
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
const { MUTATIONS } = await import("@/server/mutations");
const { executeMutation } = await import("@/server/mutation");
const { membershipFor } = await import("@/server/policy");
const { JOBS, runJob } = await import("@/server/jobs/runner");
const { runRepeats } = await import("@/server/jobs/repeats");
const { resetTokenLimits } = await import("@/server/apiTokens");
const { claimRun, finishRun, loadTaskForRun, requeueRuns, saveEvents } = await import("@/server/runs");
const { sweepRuns } = await import("@/server/runState");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const accountRoute = await import("@/app/api/m/[name]/route");
const runRoute = await import("@/app/api/w/[ws]/runs/[id]/route");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const tasksRoute = await import("@/app/api/w/[ws]/tasks/route");
const runEventsRoute = await import("@/app/api/w/[ws]/runs/[id]/events/route");
const finishRoute = await import("@/app/api/runner/runs/[id]/finish/route");

const db = () => getDb();
const SLUG = "noor-studio";
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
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
const read = (who: string, path: string) => new Request(`${ORIGIN}/api/w/${SLUG}/${path}`, { headers: { cookie: cookies[who] } });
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

/** Why did the setup stall once in CI? Prints what the pool and this database were doing. */
async function dumpStuck(step: string) {
  const pool = getPool();
  console.error("setup stuck at", step, "pool", { total: pool?.totalCount, idle: pool?.idleCount, waiting: pool?.waitingCount });
  let client: pg.Client | undefined;
  try {
    // Its own connection, not the pool's; limits short enough to report before the hook's 10 s end.
    client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 1_000, query_timeout: 1_500 });
    client.on("error", () => {});
    await client.connect();
    const { rows } = await client.query(`select pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) as blocked_by,
        (now() - xact_start)::text as tx_age, query_start, left(query, 200) as query
      from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
    console.error("setup stuck, sessions", JSON.stringify(rows));
  } catch (error) {
    // The message only: the CI log is public and the error object may hold the connection string.
    console.error("setup stuck, no sessions:", (error as Error).message);
  } finally {
    await client?.end().catch(() => {});
  }
}

describe.skipIf(!hasDb)("AI runs follow the task's stage", () => {
  const events: Routed[] = [];
  const updated = () => events.filter((e) => e.event.type === "task" && e.event.op === "upd").map((e) => e.event.id);

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    let step = "delete";
    const stuck = setTimeout(() => void dumpStuck(step), 7_000).unref();
    try {
      const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
      await deleteWorkspace(db(), WS);
      step = "insert";
      await insertRows(db(), seedToRows(seed).rows);
      step = "cookies";
      for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
      step = "workflow";
      await db().update(schema.tasks).set({ status: "todo", repeat: null }).where(eq(schema.tasks.workspaceId, WS));
      await workflow(WEBSITE);
      events.length = 0;
    } finally {
      clearTimeout(stuck);
    }
  });
  afterAll(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    setPublisher(undefined);
    // One row for all workspaces, made by the claims here.
    await db().delete(schema.aiRunnerStatus);
    await closePool();
  });

  /** Until `n` requests wait for a lock. */
  const waiting = (n: number) =>
    vi.waitFor(async () => {
      const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      expect(rows[0].n).toBe(n);
    }, { timeout: 10_000 });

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

    it("a duplicate of a task in an AI stage is in To Do and starts nothing; the original's run goes on", async () => {
      const id = await working(PLAN);
      const newId = createId();
      expect(await ok(OWNER, "task.duplicate", { id: PLAN, newId })).toMatchObject({ tasks: [{ id: newId, status: "todo" }] });
      expect((await task(newId)).status).toBe("todo");
      expect(await runs(newId)).toEqual([]);
      expect((await run(id)).state).toBe("running");
      expect(await allRuns()).toHaveLength(1);
    });

    // The person's own events are skipped, so this answer is all their page hears of the run it now asks about.
    it("answers a status change, a new task and a move with the row and its new run", async () => {
      await workflow(STORE);
      const answered = async (name: string, body: { id: string }) => {
        const result = (await ok(OWNER, name, body)) as unknown as { tasks: Task[] };
        const [r] = await active(body.id);
        expect(result.tasks.find((t) => t.id === body.id)?.run, name).toEqual({ id: r.id, state: "queued", wait: null, until: null });
      };
      await answered("task.update", { id: PLAN, patch: { status: "progress" } } as { id: string });
      await answered("task.create", newTask());
      await answered("task.move", { id: PLAN, projectId: STORE } as { id: string });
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
      // An open run panel hears of it too.
      expect(events).toContainEqual({ event: { type: "run", id, op: "upd" }, to: { places: [{ type: "project", id: WEBSITE }] } });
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

  describe("a status change that is sent late (Retry saving)", () => {
    const late = (status: string, from?: string | string[]) => call(OWNER, "task.update", { id: PLAN, patch: { status, name: "Late" }, ...(from ? { from } : {}) });
    const at = (status: string) => db().update(schema.tasks).set({ status, name: "Now" }).where(eq(schema.tasks.id, PLAN));

    it("is refused once the task has moved on: nothing changes and no run starts", async () => {
      await at("review");
      expect(await late("progress", "todo")).toMatchObject({ status: 409, body: { error: "conflict" } });
      expect(await task(PLAN)).toMatchObject({ status: "review", name: "Now" });
      expect(await allRuns()).toEqual([]);
      expect(events).toEqual([]);
    });

    it("is saved while the task is where it was, and does nothing when it had arrived the first time", async () => {
      await at("todo");
      expect((await late("progress", "todo")).status).toBe(200);
      const once = await allRuns();
      expect(once).toMatchObject([{ state: "queued" }]);
      expect((await late("progress", "todo")).status).toBe(200);
      expect(await allRuns()).toEqual(once);
    });

    it("is saved as before from a tab that doesn't say where the task was, and where no workflow is on", async () => {
      await at("review");
      expect((await late("progress")).status).toBe(200);
      await at("review");
      await db().update(schema.projectWorkflows).set({ enabled: false });
      expect((await late("progress", "todo")).status).toBe(200);
      await at("review");
      await db().delete(schema.projectWorkflows);
      expect((await late("progress", "todo")).status).toBe(200);
      expect((await task(PLAN)).status).toBe("progress");
    });

    it("may name more than one status, for a change that replaced an unsaved one; any other is still refused", async () => {
      for (const now of ["todo", "progress", "review"]) {
        await at(now);
        expect((await late("review", ["progress", "todo"])).status, now).toBe(200);
        expect((await task(PLAN)).status).toBe("review");
      }
      await at("blocked");
      expect(await late("review", ["progress", "todo"])).toMatchObject({ status: 409, body: { error: "conflict" } });
      expect(await task(PLAN)).toMatchObject({ status: "blocked", name: "Now" });
      for (const from of [[], Array.from({ length: 51 }, (_, i) => `s${i}`)]) expect((await late("review", from)).status).toBe(400);
    });

    it("is refused also when the task moves on while it waits", async () => {
      await at("progress");
      let sent: ReturnType<typeof late> | undefined;
      await db().transaction(async (tx) => {
        await tx.update(schema.tasks).set({ status: "review" }).where(eq(schema.tasks.id, PLAN));
        sent = late("blocked", "progress");
        await waiting(1);
      });
      expect((await sent!).status).toBe(409);
      expect((await task(PLAN)).status).toBe("review");
    });
  });

  describe("two changes at once", () => {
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

  describe("reading a run", () => {
    const url = "https://claude.ai/code/session_1";
    const usage = { total: { usd: 1.5, input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, last: null };
    const config = { stage: { id: "progress", name: "Build" }, projectInstruction: "For the whole project", stageInstruction: "Do the work", model: "opus" };
    async function get(who: string, id: string) {
      const res = await runRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/runs/${id}`, { headers: { cookie: cookies[who] ?? "" } }), { params: Promise.resolve({ ws: SLUG, id }) });
      return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, unknown> };
    }
    async function feed(who: string, id: string, query = "") {
      const res = await runEventsRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/runs/${id}/events${query}`, { headers: { cookie: cookies[who] ?? "" } }), { params: Promise.resolve({ ws: SLUG, id }) });
      return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as { events: { seq: number }[]; more: boolean; error?: string } };
    }
    const addEvents = (runId: string, count: number, from = 1) =>
      db().insert(schema.aiRunEvents).values(Array.from({ length: count }, (_, i) => ({ runId, seq: from + i, kind: "message", payload: { text: `Line ${from + i}` } })));
    const request = (runId: string, over: Partial<typeof schema.aiRunRequests.$inferInsert> = {}) => ({ id: createId(), runId, workspaceId: WS, kind: "result", ...over });
    /** A run with every field filled in. */
    async function full(over: Partial<typeof schema.aiRuns.$inferInsert> = {}) {
      const [createdAt, startedAt, finishedAt] = [1000, 2000, 3000].map((n) => new Date(n));
      const id = await addRun(PLAN, { statusId: "progress", state: "awaiting_approval", config, usage, remoteState: "connected", remoteUrl: url, sessionId: "private-session", remoteSessionId: "private-remote", leaseToken: "private-lease", attempt: 2, createdAt, startedAt, finishedAt, ...over });
      const file = (over2: Partial<typeof schema.files.$inferInsert>) => ({ id: createId(), workspaceId: WS, key: createId(), name: "plan.md", size: 1, mime: "text/plain", ownerType: "task" as const, ownerId: PLAN, runId: id, ...over2 });
      const files = [file({ name: "b.md" }), file({ name: "a.md" }), file({ name: "gone.md", deletedAt: new Date() }), file({ name: "other.md", runId: null })];
      await db().insert(schema.files).values(files);
      await db().update(schema.aiRuns).set({ result: { summary: "All done", files: files.map((f) => f.id) }, error: { code: "network", message: "Lost", retryable: true } }).where(eq(schema.aiRuns.id, id));
      const pending = request(id);
      await db().insert(schema.aiRunRequests).values([request(id, { state: "changes" }), request(id, { state: "changes" }), request(id, { kind: "input", state: "answered" }), pending]);
      const forAll = {
        id, taskId: PLAN, stage: "Build", state: "awaiting_approval", wait: null, until: null, startedBy: OWNER,
        createdAt: 1000, startedAt: 2000, finishedAt: 3000, attempt: 2,
        result: { summary: "All done", files: [{ id: files[0].id, name: "b.md" }, { id: files[1].id, name: "a.md" }] },
        error: { code: "network", message: "Lost" },
        request: { id: pending.id, kind: "result", questions: [], changesLeft: 3 },
      };
      return { id, forAll };
    }
    const takeOff = (userId: string, placeId: string) => db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId, userId, kind: "revoke" });

    it("gives a member the whole run", async () => {
      const { id, forAll } = await full();
      const res = await get(MEMBER, id);
      expect([res.status, res.cache]).toEqual([200, "private, no-store"]);
      expect(res.body).toEqual({ run: { ...forAll, usage: usage.total, model: "opus", instruction: "Do the work", remote: { state: "connected", url } } });
    });

    it("gives a guest of the project the rest: state, result, files and the request", async () => {
      const { id, forAll } = await full();
      const res = await get(GUEST, id);
      expect([res.status, res.cache]).toEqual([200, "private, no-store"]);
      // Without the error's words: a guest sees only that the run failed.
      expect(res.body).toEqual({ run: { ...forAll, error: null } });
      expect(JSON.stringify(res.body)).not.toContain("Lost");
    });

    it.each(["usage", "model", "instruction", "remote"])("leaves %s out for a guest", async (field) => {
      const { id } = await full();
      expect((await get(MEMBER, id)).body.run).toHaveProperty(field);
      expect((await get(GUEST, id)).body.run).not.toHaveProperty(field);
    });

    it("tells a guest why a run waits, but not until when, however they read it", async () => {
      const nextAt = new Date(Date.now() + 60_000);
      await db().update(schema.tasks).set({ status: "progress" }).where(eq(schema.tasks.id, PLAN));
      const id = await addRun(PLAN, { state: "queued", waitReason: "usage_limit", nextAt });
      const until = nextAt.toISOString();
      await db().insert(schema.aiRunnerStatus).values({ state: "limit", pausedUntil: nextAt, lastSeen: new Date() });
      for (const [who, seen] of [[MEMBER, until], [GUEST, null]] as const) {
        const waits = { run: { id, state: "queued", wait: "usage_limit", until: seen } };
        expect((await get(who, id)).body.run).toMatchObject({ wait: "usage_limit", until: seen });
        const snapshot = await snapshotRoute.GET(read(who, "snapshot"), { params: Promise.resolve({ ws: SLUG }) });
        const body = (await snapshot.json()) as Snapshot;
        expect(body.tasks[PLAN], who).toMatchObject(waits);
        // The runner's state, and the time its limit lifts, is in no guest's snapshot.
        expect(body.aiRunner?.until ?? null, who).toBe(seen);
        const tasks = await tasksRoute.GET(read(who, `tasks?ids=${PLAN}`), { params: Promise.resolve({ ws: SLUG }) });
        expect(((await tasks.json()) as { tasks: Snapshot["tasks"] }).tasks[PLAN], who).toMatchObject(waits);
        // A write answers with the task too.
        const result = (await ok(who, "task.update", { id: PLAN, patch: { priority: who === GUEST ? "High" : "Urgent" } })) as unknown as { tasks: Task[] };
        expect(result.tasks[0], who).toMatchObject(waits);
      }
    });

    it("reads a run nobody claimed yet, with the stage's name in the project", async () => {
      await db().update(schema.projects).set({ statuses: DEFAULT_STATUSES }).where(eq(schema.projects.id, WEBSITE));
      const id = await addRun(PLAN, { state: "awaiting_start", startedBy: null });
      const asked = request(id, { kind: "input", payload: { questions: ["Which one?"] } });
      await db().insert(schema.aiRunRequests).values(asked);
      expect((await get(MEMBER, id)).body.run).toEqual({
        id, taskId: PLAN, stage: "In Progress", state: "awaiting_start", wait: null, until: null, startedBy: "", createdAt: expect.any(Number), startedAt: null, finishedAt: null, attempt: 0,
        result: null, error: null, request: { id: asked.id, kind: "input", questions: ["Which one?"], changesLeft: 5 },
        usage: { usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, remote: { state: "off", url: null },
      });
    });

    it("gives members the events after a number, 500 at a time", async () => {
      const id = await addRun(PLAN);
      await addEvents(id, 501);
      const first = await feed(MEMBER, id);
      expect([first.status, first.cache, first.body.more, first.body.events.length]).toEqual([200, "private, no-store", true, 500]);
      expect(first.body.events[0]).toEqual({ seq: 1, kind: "message", payload: { text: "Line 1" }, at: expect.any(Number) });
      const rest = await feed(MEMBER, id, "?after=500");
      expect([rest.body.more, rest.body.events.map((e) => e.seq)]).toEqual([false, [501]]);
      expect((await feed(MEMBER, id, "?after=1")).body).toMatchObject({ more: false, events: { length: 500 } });
      expect((await feed(MEMBER, id, "?after=501")).body).toEqual({ events: [], more: false });
      for (const after of ["-1", "1.5", "x", "2147483648", "1e3"]) expect((await feed(MEMBER, id, `?after=${after}`)).status, after).toBe(400);
    });

    it("gives a guest no events", async () => {
      const id = await addRun(PLAN);
      await addEvents(id, 1);
      expect(await feed(GUEST, id)).toMatchObject({ status: 404, body: { error: "not_found" } });
    });

    it("answers 404 without access to the project, for a deleted task and for an id that isn't a run", async () => {
      const id = await addRun(PLAN);
      const both = async (who: string, run: string) => [(await get(who, run)).status, (await feed(who, run)).status];
      expect(await both(MEMBER, id)).toEqual([200, 200]);
      await takeOff(MEMBER, WEBSITE);
      expect(await both(MEMBER, id)).toEqual([404, 404]);
      expect(await both(OWNER, id)).toEqual([200, 200]);
      const store = await task(PLAN);
      await db().update(schema.tasks).set({ projectId: STORE }).where(eq(schema.tasks.id, PLAN));
      expect(await both(GUEST, id)).toEqual([404, 404]);
      await db().update(schema.tasks).set({ projectId: store.projectId, deletedAt: new Date() }).where(eq(schema.tasks.id, PLAN));
      expect(await both(OWNER, id)).toEqual([404, 404]);
      for (const other of [createId(), "a\0b"]) expect(await both(OWNER, other)).toEqual([404, 404]);
      expect(await both("nobody", id)).toEqual([401, 401]);
    });

    it("answers 404 for a run of another workspace", async () => {
      const id = await addRun(PLAN);
      const other = "runs-test-ws";
      await db().insert(schema.workspaces).values({ id: other, slug: other, name: other, ownerId: OWNER });
      try {
        await db().insert(schema.memberships).values({ workspaceId: other, userId: OWNER, email: "o@example.com", role: "owner", status: "active" } as typeof schema.memberships.$inferInsert);
        const headers = { cookie: cookies[OWNER] };
        const params = { params: Promise.resolve({ ws: other, id }) };
        expect((await runRoute.GET(new Request(`${ORIGIN}/api/w/${other}/runs/${id}`, { headers }), params)).status).toBe(404);
        expect((await runEventsRoute.GET(new Request(`${ORIGIN}/api/w/${other}/runs/${id}/events`, { headers }), params)).status).toBe(404);
      } finally {
        await db().delete(schema.workspaces).where(eq(schema.workspaces.id, other));
      }
    });

    it("follows the task to another project: its members can read the run, the old one's can't", async () => {
      await takeOff(MEMBER, STORE);
      await takeOff(MANAGER, WEBSITE);
      const id = await working(PLAN);
      await db().update(schema.aiRuns).set({ config }).where(eq(schema.aiRuns.id, id));
      await addEvents(id, 1);
      expect((await get(MEMBER, id)).body.run).toMatchObject({ instruction: "Do the work" });
      const seen = async () => [(await get(MEMBER, id)).status, (await feed(MEMBER, id)).status, (await get(MANAGER, id)).status, (await feed(MANAGER, id)).status, (await get(GUEST, id)).status];
      expect(await seen()).toEqual([200, 200, 404, 404, 200]);
      await ok(OWNER, "task.move", { id: PLAN, projectId: STORE });
      expect(await run(id)).toMatchObject({ projectId: WEBSITE, state: "canceled" });
      expect(await seen()).toEqual([404, 404, 200, 200, 404]);
      // The instruction is a setting of the project the run started in.
      const moved = (await get(MANAGER, id)).body.run;
      expect(moved).toMatchObject({ stage: "Build", model: "opus" });
      expect(moved).not.toHaveProperty("instruction");
    });
  });

  describe("finishing a run", () => {
    // To Do, Plan, In Progress, In Review, Blocked, Complete.
    const LIST = BUILTIN_TEMPLATES.find((x) => x.name === "Workflow")!.statuses;
    const PLANNING = LIST[1].id;
    const MIN = 60_000;
    type Stage = Partial<typeof schema.workflowStages.$inferInsert>;
    const patchStage = (statusId: string, set: Stage) => db().update(schema.workflowStages).set(set).where(and(eq(schema.workflowStages.projectId, WEBSITE), eq(schema.workflowStages.statusId, statusId)));
    beforeEach(async () => {
      await db().update(schema.projects).set({ statuses: LIST }).where(eq(schema.projects.id, WEBSITE));
      await db().delete(schema.workflowStages);
      const mode = (id: string) => (id === "blocked" ? "off_path" : id === "todo" || id === "done" ? "manual" : "ai");
      await db().insert(schema.workflowStages).values(LIST.map((s) => ({ projectId: WEBSITE, workspaceId: WS, statusId: s.id, mode: mode(s.id) })));
    });

    /** The task in a stage, with a run there that the runner has. */
    async function leased(over: Partial<typeof schema.aiRuns.$inferInsert> = {}, { approveAfter = false, ...set }: Partial<typeof schema.tasks.$inferInsert> & { approveAfter?: boolean } = {}, taskId = PLAN) {
      const statusId = over.statusId ?? PLANNING;
      await db().update(schema.tasks).set({ status: statusId, ...set }).where(eq(schema.tasks.id, taskId));
      const config = { stage: { id: statusId, name: "Stage" }, approveAfter };
      return addRun(taskId, { statusId, startedBy: MEMBER, attempt: 1, leaseToken: "lease", leaseUntil: new Date(Date.now() + 10_000), startedAt: new Date(), config, ...over });
    }
    /** What a run is after S8. */
    const requeued = { state: "queued", leaseUntil: null, waitReason: "retry", nextAt: new Date(0) };
    const completed = (over: object = {}): FinishBody => ({ outcome: "completed", summary: "Secret **plan**", files: [], ...over });
    const asks: FinishBody = { outcome: "needs_input", summary: "Secret work", questions: ["Which `colour`?", "How\nmany?"] };
    const broke = (over: object = {}): FinishBody => ({ outcome: "failed", code: "network", message: "Secret error", retryable: true, ...over }) as FinishBody;
    const usage: UsageReport = { sessionId: "s1", usd: 1, input: 10, output: 20, cacheRead: 30, cacheWrite: 40 };
    const refused = (id: string, lease: string, body: FinishBody) => finishRun(id, lease, body).then((r) => r.state, (e: { status?: number; code?: string }) => [e.status, e.code]);
    const LOST = [409, "lease_lost"];
    const comments = (taskId = PLAN) => db().select().from(schema.comments).where(and(eq(schema.comments.taskId, taskId), sql`${schema.comments.runId} is not null`));
    const history = (taskId = PLAN) => db().select().from(schema.activity).where(and(eq(schema.activity.taskId, taskId), sql`${schema.activity.runId} is not null`));
    const byAi = () => db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.via, "ai")));
    const requests = (runId: string) => db().select().from(schema.aiRunRequests).where(eq(schema.aiRunRequests.runId, runId));
    const told = () => [...new Set(events.map((e) => `${e.event.type} ${e.event.id} ${e.event.op}`))].sort();
    /** Everything a finish may write, to show that a repeat writes nothing. */
    const everything = async (id: string) => ({ run: await run(id), task: await task(PLAN), runs: await runs(PLAN), comments: await comments(), history: await history(), audit: await byAi(), requests: await requests(id) });
    const claim = async () => (await claimRun({ version: "1", want: 1, login: { ok: true, endsAt: null }, usage: null })).run;
    /** In how many seconds the run is tried again. */
    const dueIn = async (id: string) => Math.round(((await run(id)).nextAt.getTime() - Date.now()) / 1000);

    /** Holds a lock while `first` runs into it and `second` waits too, then lets both go on. */
    async function inTurn<A, B>(hold: (tx: Tx) => Promise<unknown>, first: () => Promise<A>, second: () => Promise<B>, waits = true): Promise<[A, B]> {
      let a: Promise<A> | undefined;
      let b: Promise<B> | undefined;
      await db().transaction(async (tx) => {
        await hold(tx);
        a = first();
        await waiting(1);
        b = second();
        if (waits) await waiting(2);
        else await b;
      });
      return Promise.all([a!, b!]);
    }
    /** A finish stops here with everything written but the next run; so does a change that writes an audit row. */
    const atAudit = (tx: Tx) => tx.execute(sql`lock table audit_log in share mode`);
    /** A change that cancels the run stops here, with all its other locks. */
    const atRun = (tx: Tx) => tx.select({ id: schema.aiRuns.id }).from(schema.aiRuns).for("no key update");

    // Every kind of change that takes the run or its stage away, as the owner.
    const stages = (over: Record<string, string> = {}) => LIST.map((s) => ({ statusId: s.id, mode: over[s.id] ?? (s.id === "blocked" ? "off_path" : s.id === "todo" || s.id === "done" ? "manual" : "ai"), instruction: "", approveBefore: false, approveAfter: false, model: null, limits: {} }));
    const changes: [string, string, () => unknown][] = [
      ["a person moving the task on", "task.update", () => ({ id: PLAN, patch: { status: "review" } })],
      ["a person completing it", "task.update", () => ({ id: PLAN, patch: { status: "done" } })],
      ["a move to another project", "task.move", () => ({ id: PLAN, projectId: STORE })],
      ["it becoming a subtask", "task.setParent", () => ({ id: PLAN, parent: DEV })],
      ["its deletion", "task.delete", () => ({ id: PLAN })],
      ["a workflow save that makes the stages manual", "workflow.save", () => saveBody({ statuses: LIST, stages: stages({ [PLANNING]: "manual", progress: "manual" }) })],
      ["the workflow turned off", "workflow.save", () => saveBody({ enabled: false, statuses: LIST, stages: stages() })],
      ["the statuses leaving the list", "statuses.set", () => ({ placeType: "project", placeId: WEBSITE, statuses: LIST.filter((s) => s.id !== PLANNING && s.id !== "progress") })],
      ["the project's deletion", "project.delete", () => ({ id: WEBSITE })],
      ["the workspace's deletion", "workspace.delete", () => ({ confirm: SLUG })],
    ];

    describe("S13 and what comes next", () => {
      it("saves the result, comments as Claude, and starts the next stage for the same person", async () => {
        const id = await leased();
        expect(await finishRun(id, "lease", completed({ usage, sessionId: "s1" }))).toEqual({ state: "succeeded" });
        expect(await run(id)).toMatchObject({
          state: "succeeded", finishedAt: expect.any(Date), leaseUntil: null, leaseToken: "lease", error: null, sessionId: "s1",
          result: { summary: "Secret **plan**", files: [] }, usage: { total: { usd: 1, input: 10 }, last: usage },
        });
        expect(await comments()).toMatchObject([{ authorId: null, runId: id, workspaceId: WS, replyTo: null, html: "<p>Secret <strong>plan</strong></p>", text: expect.stringContaining("Secret plan") }]);
        expect((await task(PLAN)).status).toBe("progress");
        expect(await history()).toMatchObject([{ type: "status", from: PLANNING, to: "progress", actorId: null, runId: id }]);
        expect(await byAi()).toMatchObject([{ actorId: null, action: "run.advance", targetType: "task", targetId: PLAN, details: { runId: id, from: PLANNING, to: "progress" } }]);
        expect(await active(PLAN)).toMatchObject([{ statusId: "progress", state: "queued", startedBy: MEMBER, attempt: 0, sessionId: null }]);
        expect(await requests(id)).toEqual([]);
        expect(told()).toEqual([`comment ${PLAN} new`, `run ${id} upd`, `task ${PLAN} upd`]);
        for (const e of events) expect(e.to).toEqual({ places: [{ type: "project", id: WEBSITE }] });
        expect(JSON.stringify(events)).not.toContain("Secret");
      });

      it("skips Blocked: In Review goes to Complete, which starts nothing", async () => {
        const id = await leased({ statusId: "review" });
        expect(await finishRun(id, "lease", completed())).toEqual({ state: "succeeded" });
        expect(await task(PLAN)).toMatchObject({ status: "done", completedAt: expect.any(String) });
        expect(await runs(PLAN)).toEqual([["review", "succeeded"]]);
      });

      it.each(["copy", "reopen"])("runs the repeat rule on Complete (%s), as Claude, and starts nothing", async (mode) => {
        await patchStage("todo", { mode: "ai" });
        const id = await leased({ statusId: "review" }, { due: "2026-12-01", repeat: { every: 1, unit: "week", mode, when: "done", ends: "never", done: 0 } });
        const before = await db().$count(schema.tasks);
        await finishRun(id, "lease", completed());
        expect(await db().$count(schema.tasks)).toBe(before + (mode === "copy" ? 1 : 0));
        expect(await allRuns()).toHaveLength(1);
        const lines = await db().select().from(schema.activity).where(eq(schema.activity.runId, id));
        expect(lines.map((l) => l.type)).toEqual(expect.arrayContaining(["status", "repeat"]));
        expect(lines.every((l) => l.actorId === null)).toBe(true);
      });

      it("waits for approval where the next stage asks for it before, and stops at a manual one", async () => {
        await patchStage("progress", { approveBefore: true });
        await finishRun(await leased(), "lease", completed());
        const [next] = await active(PLAN);
        expect(next).toMatchObject({ statusId: "progress", state: "awaiting_start", startedBy: MEMBER });
        expect(await requests(next.id)).toMatchObject([{ kind: "start", state: "pending" }]);
        await db().delete(schema.aiRuns);
        await patchStage("progress", { mode: "manual" });
        await finishRun(await leased(), "lease", completed());
        expect((await task(PLAN)).status).toBe("progress");
        expect(await active(PLAN)).toEqual([]);
      });

      it("leaves a task alone that someone moved meanwhile, backwards or on, but keeps the result", async () => {
        for (const status of ["todo", "review"]) {
          const id = await leased();
          await db().update(schema.tasks).set({ status }).where(eq(schema.tasks.id, PLAN));
          expect(await finishRun(id, "lease", completed())).toEqual({ state: "succeeded" });
          expect((await run(id)).result).not.toBeNull();
          expect((await task(PLAN)).status).toBe(status);
        }
        expect(await active(PLAN)).toEqual([]);
        expect(await byAi()).toEqual([]);
        expect(await history()).toEqual([]);
        expect(await comments()).toHaveLength(2);
      });

      it("keeps only the files this run made, in order, once", async () => {
        const id = await leased();
        const other = await addRun(DEV, { state: "succeeded" });
        const file = (over: Partial<typeof schema.files.$inferInsert>) => ({ id: createId(), workspaceId: WS, key: createId(), name: "plan.md", size: 1, mime: "text/plain", ownerType: "task" as const, ownerId: PLAN, runId: id, ...over });
        const [a, b, gone, theirs, persons] = [file({}), file({}), file({ deletedAt: new Date() }), file({ runId: other }), file({ runId: null, uploadedBy: OWNER })];
        await db().insert(schema.files).values([a, b, gone, theirs, persons]);
        await finishRun(id, "lease", completed({ files: [b.id, theirs.id, a.id, gone.id, b.id, persons.id, "nope"] }));
        expect((await run(id)).result).toMatchObject({ files: [b.id, a.id] });
      });

      it("writes no comment without anything to say", async () => {
        await finishRun(await leased(), "lease", completed({ summary: " \n" }));
        expect(await comments()).toEqual([]);
        expect((await task(PLAN)).status).toBe("progress");
      });
    });

    describe("S12: a person decides first", () => {
      const waits = async (id: string) => {
        expect(await finishRun(id, "lease", completed())).toEqual({ state: "awaiting_approval" });
        expect(await run(id)).toMatchObject({ state: "awaiting_approval", result: { summary: "Secret **plan**", files: [] }, leaseUntil: null, leaseToken: "lease" });
        expect(await requests(id)).toMatchObject([{ kind: "result", state: "pending", workspaceId: WS }]);
        expect(await comments()).toMatchObject([{ authorId: null, runId: id }]);
        expect((await task(PLAN)).status).toBe(PLANNING);
        expect(await runs(PLAN)).toEqual([[PLANNING, "awaiting_approval"]]);
        expect(told()).toEqual([`comment ${PLAN} new`, expect.stringMatching(/^inbox \S+ new$/), `run ${id} upd`, `task ${PLAN} upd`]);
      };
      it.each([
        ["saved with the run, and the stage no longer asks", true, false],
        ["asked for by the stage since the run started", false, true],
      ])("with approval after %s", async (_what, saved, now) => {
        const id = await leased({}, { approveAfter: saved });
        await patchStage(PLANNING, { approveAfter: now });
        await waits(id);
      });
      const member = (set: Partial<typeof schema.memberships.$inferInsert>) => db().update(schema.memberships).set(set).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
      it.each<[string, () => Promise<unknown>]>([
        ["was removed", () => db().delete(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)))],
        ["is a guest now", () => member({ role: "guest" })],
        ["can't open the project any more", () => db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: WEBSITE, userId: MEMBER, kind: "revoke" })],
        ["has no account any more", () => db().update(schema.aiRuns).set({ startedBy: null })],
      ])("when the starter %s", async (_what, change) => {
        const id = await leased();
        await change();
        await waits(id);
      });
      it("when the starter is a guest the project is shared with", async () => waits(await leased({ startedBy: GUEST })));
    });

    it("S10: asks, in a comment and in the request the answer goes to", async () => {
      const id = await leased();
      expect(await finishRun(id, "lease", { ...asks, usage })).toEqual({ state: "awaiting_input" });
      expect(await run(id)).toMatchObject({ state: "awaiting_input", result: null, finishedAt: null, leaseUntil: null, leaseToken: "lease", usage: { total: { usd: 1 } } });
      expect(await requests(id)).toMatchObject([{ kind: "input", state: "pending", payload: { questions: ["Which `colour`?", "How\nmany?"] } }]);
      expect(await comments()).toMatchObject([{ authorId: null, runId: id, html: "<p>Secret work</p><ol><li>Which <code>colour</code>?</li><li>How many?</li></ol>" }]);
      expect((await task(PLAN)).status).toBe(PLANNING);
      expect(told()).toEqual([`comment ${PLAN} new`, `inbox ${MEMBER} new`, `run ${id} upd`, `task ${PLAN} upd`]);
    });

    it("S10: shows the questions also after a code block that never ends", async () => {
      await finishRun(await leased(), "lease", { outcome: "needs_input", summary: "```\ncode", questions: ["Go on?"] });
      expect((await comments())[0].html).toBe("<pre>code</pre><ol><li>Go on?</li></ol>");
    });

    it("S10: leaves blank questions out, and asks something when nothing else was said", async () => {
      const blank = ["", " \n", "\u200b", "```\n```"];
      const ask = async (summary: string, questions: string[]) => {
        await db().delete(schema.comments).where(eq(schema.comments.taskId, PLAN));
        await db().delete(schema.aiRuns);
        const id = await leased();
        expect(await finishRun(id, "lease", { outcome: "needs_input", summary, questions })).toEqual({ state: "awaiting_input" });
        return [(await requests(id))[0].payload, (await comments()).map((c) => c.html)];
      };
      expect(await ask("Look", [blank[0], "Which?", ...blank, "When?"])).toEqual([{ questions: ["Which?", "When?"] }, ["<p>Look</p><ol><li>Which?</li><li>When?</li></ol>"]]);
      expect(await ask("Look", blank)).toEqual([{ questions: [] }, ["<p>Look</p>"]]);
      expect(await ask(" ", blank)).toEqual([{ questions: ["Claude needs more information."] }, ["<ol><li>Claude needs more information.</li></ol>"]]);
    });

    it("stores a summary without its control characters", async () => {
      await finishRun(await leased(), "lease", completed({ summary: "`code`" + " \u00010\u0001".repeat(20) }));
      expect((await comments())[0].html).toBe(`<p><code>code</code>${" 0".repeat(20)}</p>`);
    });

    it("keeps nothing of Claude's text that a browser would run", async () => {
      const bad = [
        "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", '<a href="javascript:alert(1)">a</a>', "[b](javascript:alert(1))", "[c](JaVaScRiPt:alert(1))", "[d](data:text/html,x)",
        '[e](https://ok.test/"onmouseover="alert(1))', "![f](https://evil.test/pixel.png)", '<p onclick="alert(1)">g</p>', "[good](https://ok.test/)",
      ];
      // A summary of only the bad lines, one mixed with Markdown, and the questions.
      await finishRun(await leased({}, { approveAfter: true }), "lease", completed({ summary: bad.join("\n") }));
      await db().update(schema.aiRuns).set({ state: "succeeded" });
      await finishRun(await leased(), "lease", { outcome: "needs_input", summary: `# Title\n\n- ${bad.join("\n- ")}`, questions: bad });
      const made = await comments();
      expect(made).toHaveLength(2);
      for (const { html } of made) {
        const tags = html.match(/<[^>]*>/g) ?? [];
        expect(tags.filter((x) => /^<(script|img|iframe|style)/i.test(x))).toEqual([]);
        for (const x of tags) {
          expect(x).not.toMatch(/\son\w+\s*=/i);
          expect(x).not.toMatch(/javascript:|data:/i);
        }
        expect(html).toContain('<a href="https://ok.test/" target="_blank" rel="noopener noreferrer">good</a>');
        expect(html).toContain("&lt;script&gt;");
      }
    });

    // Until Tasky follows a change (P3-5), these are refused like any unknown body.
    it.each<FinishBody>([
      { outcome: "changes", number: 7, summary: "Two problems", cause: "review", feedback: "Fix them" },
      { outcome: "blocked", summary: "", reason: "Which one?", files: [] },
    ])("refuses $outcome and writes nothing", async (body) => {
      const id = await leased();
      const before = await everything(id);
      expect(await refused(id, "lease", body)).toEqual([400, "invalid"]);
      expect({ ...(await everything(id)), run: { ...(await run(id)), leaseUntil: before.run.leaseUntil } }).toEqual(before);
    });

    describe("S6, S7, S9: not done", () => {
      it.each<[string, FinishBody, number, string | null]>([
        ["waiting", { outcome: "waiting", resumesAt: new Date(Date.now() + 90 * MIN).toISOString() }, 90 * 60, "usage_limit"],
        ["paused", { outcome: "paused" }, 0, null],
        ["a login that failed", broke({ code: "login" }), 300, null],
        ["a login that failed for good, by the runner's word", broke({ code: "login", retryable: false }), 300, null],
      ])("S6: %s queues again and costs no attempt, however many there were", async (_what, body, seconds, wait) => {
        const id = await leased({ attempt: 3 });
        // From now: the table was made when the file was loaded.
        if (body.outcome === "waiting") body.resumesAt = new Date(Date.now() + seconds * 1000).toISOString();
        expect(await finishRun(id, "lease", { ...body, usage, sessionId: "s1" })).toEqual({ state: "queued" });
        expect(await run(id)).toMatchObject({ state: "queued", attempt: 2, waitReason: wait, leaseToken: null, leaseUntil: null, error: null, finishedAt: null, sessionId: "s1", usage: { total: { usd: 1 } } });
        expect(Math.abs((await dueIn(id)) - seconds)).toBeLessThan(30);
        expect(await comments()).toEqual([]);
        expect(told()).toEqual([`run ${id} upd`, `task ${PLAN} upd`]);
        expect(await refused(id, "lease", body)).toEqual(LOST);
      });

      it.each([-90 * MIN, 0, MIN / 2])("S6: a limit that lifts in %i ms is waited for at least a minute", async (ms) => {
        const id = await leased();
        expect(await finishRun(id, "lease", { outcome: "waiting", resumesAt: new Date(Date.now() + ms).toISOString() })).toEqual({ state: "queued" });
        expect(Math.abs((await dueIn(id)) - 60)).toBeLessThan(15);
        expect(await claim()).toBeNull();
      });

      it.each([[1, 60], [2, 120]])("S7: attempt %i that may be repeated is, after %i seconds", async (attempt, seconds) => {
        const id = await leased({ attempt });
        expect(await finishRun(id, "lease", broke())).toEqual({ state: "queued" });
        expect(await run(id)).toMatchObject({ state: "queued", attempt, waitReason: "retry", leaseToken: null, leaseUntil: null, error: null, finishedAt: null });
        expect(Math.abs((await dueIn(id)) - seconds)).toBeLessThan(15);
        expect(told()).toEqual([`run ${id} upd`, `task ${PLAN} upd`]);
        expect(await refused(id, "lease", broke())).toEqual(LOST);
      });

      it.each([["the third attempt", 3, true], ["an error that would come back", 1, false]])("S9: %s fails the run", async (_what, attempt, retryable) => {
        const id = await leased({ attempt });
        expect(await finishRun(id, "lease", { ...broke({ retryable }), usage })).toEqual({ state: "failed" });
        expect(await run(id)).toMatchObject({ state: "failed", attempt, error: { code: "network", message: "Secret error", retryable }, finishedAt: expect.any(Date), leaseUntil: null, leaseToken: "lease", usage: { total: { usd: 1 } } });
        expect((await task(PLAN)).status).toBe(PLANNING);
        expect(await comments()).toEqual([]);
        expect(told()).toEqual([`run ${id} upd`, `task ${PLAN} upd`]);
      });
    });

    describe("once", () => {
      it.each<[string, FinishBody, string, boolean]>([
        ["S9", broke({ retryable: false }), "failed", false],
        ["S10", asks, "awaiting_input", false],
        ["S12", completed(), "awaiting_approval", true],
        ["S13", completed(), "succeeded", false],
      ])("%s: a second finish gets the same answer and changes nothing", async (_what, body, state, approveAfter) => {
        const id = await leased({}, { approveAfter });
        expect(await finishRun(id, "lease", { ...body, usage })).toEqual({ state });
        const after = await everything(id);
        events.length = 0;
        for (const again of [{ ...body, usage }, completed({ summary: "Other", usage: { ...usage, sessionId: "s2" } }), broke(), { outcome: "canceled" } as FinishBody]) expect(await finishRun(id, "lease", again)).toEqual({ state });
        expect(await everything(id)).toEqual(after);
        expect(events).toEqual([]);
      });

      it("refuses another lease and an unknown run, and saves nothing", async () => {
        const id = await leased();
        const before = await everything(id);
        for (const lease of ["", "other"]) expect(await refused(id, lease, completed())).toEqual(LOST);
        expect(await refused(createId(), "lease", completed())).toEqual([404, "not_found"]);
        expect(await everything(id)).toEqual(before);
        expect(events).toEqual([]);
      });

      it("S8b: takes the finish of a run that was only requeued, once", async () => {
        const id = await leased({ leaseUntil: new Date(0) });
        await requeueRuns(WS, new Date(), 90);
        expect(await run(id)).toMatchObject({ state: "queued", waitReason: "retry" });
        for (let i = 0; i < 2; i++) expect(await finishRun(id, "lease", completed())).toEqual({ state: "succeeded" });
        expect(await run(id)).toMatchObject({ attempt: 1, waitReason: null, leaseUntil: null });
        expect(await comments()).toHaveLength(1);
        expect(await runs(PLAN)).toEqual([[PLANNING, "succeeded"], ["progress", "queued"]]);
      });

      it("S8b: a paused or failed finish of a requeued run counts as usual", async () => {
        const id = await leased(requeued);
        expect(await finishRun(id, "lease", broke())).toEqual({ state: "queued" });
        expect(await run(id)).toMatchObject({ attempt: 1, waitReason: "retry", leaseToken: null });
      });

      it("S8b: refuses it once the run was claimed again", async () => {
        const id = await leased(requeued);
        expect((await claim())?.id).toBe(id);
        expect(await refused(id, "lease", completed())).toEqual(LOST);
        expect(await run(id)).toMatchObject({ state: "running", attempt: 2 });
        expect(await comments()).toEqual([]);
      });

      it("ends the lease of a run that was cancelled meanwhile, and keeps its usage but not its result", async () => {
        const id = await leased();
        await setStatus(PLAN, "todo");
        for (let i = 0; i < 2; i++) expect(await finishRun(id, "lease", completed({ usage }))).toEqual({ state: "canceled" });
        expect(await run(id)).toMatchObject({ state: "canceled", leaseUntil: null, leaseToken: "lease", result: null, error: null, usage: { total: { usd: 1 } } });
        expect(await comments()).toEqual([]);
        expect((await task(PLAN)).status).toBe("todo");
      });

      it("changes nothing of a run that was given up at its third lost lease", async () => {
        const id = await leased({ attempt: 3, leaseUntil: new Date(0) });
        await requeueRuns(WS, new Date(), 90);
        const before = await everything(id);
        expect(await finishRun(id, "lease", completed())).toEqual({ state: "failed" });
        expect(await everything(id)).toEqual(before);
      });

      it("ends a run the runner stopped although nobody cancelled it", async () => {
        const id = await leased();
        expect(await finishRun(id, "lease", { outcome: "canceled" })).toEqual({ state: "canceled" });
        expect(await run(id)).toMatchObject({ state: "canceled", finishedAt: expect.any(Date), leaseUntil: null, leaseToken: "lease", error: { code: "claude_error", message: "The runner stopped this run.", retryable: true } });
        expect(told()).toEqual([`run ${id} upd`, `task ${PLAN} upd`]);
      });
    });

    describe("beside other changes", () => {
      it.each<[string, FinishBody, string, number]>([
        ["S13", completed(), "succeeded", 1],
        ["S10", asks, "awaiting_input", 1],
      ])("%s: two finishes at the same moment give one result", async (_what, body, state, said) => {
        const id = await leased();
        const finish = () => finishRun(id, "lease", { ...body, usage });
        expect(await inTurn(atRun, finish, finish)).toEqual([{ state }, { state }]);
        expect(await comments()).toHaveLength(said);
        expect((await run(id)).usage).toMatchObject({ total: { usd: 1 } });
        const advanced = state === "succeeded" ? 1 : 0;
        expect([(await history()).length, (await byAi()).length, (await allRuns()).length - 1, (await requests(id)).length]).toEqual([advanced, advanced, advanced, 1 - advanced]);
      });

      it("S7: of two at the same moment the second is refused", async () => {
        const id = await leased();
        const finish = () => refused(id, "lease", broke());
        expect(await inTurn(atRun, finish, finish)).toEqual(["queued", LOST]);
        expect((await run(id)).attempt).toBe(1);
      });

      it("S8b: a claim passes over the run while its old runner finishes it", async () => {
        const id = await leased(requeued);
        const [reply, job] = await inTurn(atAudit, () => finishRun(id, "lease", completed()), claim, false);
        expect([reply, job]).toEqual([{ state: "succeeded" }, null]);
        expect(await claim()).toMatchObject({ taskId: PLAN, attempt: 1, config: { stage: { id: "progress" } } });
      });

      it("S8b: the finish waits for a claim that has the run, then is refused", async () => {
        const id = await leased(requeued);
        const [job, reply] = await inTurn((tx) => tx.execute(sql`lock table ai_run_events in access exclusive mode`), claim, () => refused(id, "lease", completed()));
        expect([job?.id, reply]).toEqual([id, LOST]);
        expect(await comments()).toEqual([]);
      });

      it("both jobs leave a run that is being finished", async () => {
        const id = await leased({ leaseUntil: new Date(0) });
        await inTurn(atAudit, () => finishRun(id, "lease", completed()), () => requeueRuns(WS, new Date(), 90), false);
        expect(await runs(PLAN)).toEqual([[PLANNING, "succeeded"], ["progress", "queued"]]);
        await db().delete(schema.aiRuns);
        // It doesn't fit its task any more, so the sweep wants it too.
        const stale = await leased();
        await db().update(schema.tasks).set({ status: "todo" }).where(eq(schema.tasks.id, PLAN));
        expect(await inTurn(atRun, () => finishRun(stale, "lease", completed()), () => sweepRuns(WS))).toEqual([{ state: "succeeded" }, { canceled: 0 }]);
      });

      it.each(changes)("%s waits for the finish, then cancels the next run", async (_what, name, body) => {
        const id = await leased();
        const [reply, res] = await inTurn(atAudit, () => finishRun(id, "lease", completed()), () => call(OWNER, name, body()));
        expect([reply, res.status]).toEqual([{ state: "succeeded" }, 200]);
        expect((await runs(PLAN)).slice(0, 2)).toEqual([[PLANNING, "succeeded"], ["progress", "canceled"]]);
        expect((await active()).map((r) => r.statusId)).toEqual(body && (body() as { patch?: { status: string } }).patch?.status === "review" ? ["review"] : []);
        expect(await comments()).toHaveLength(1);
      });

      it.each(changes)("the finish waits for %s, then says the run is cancelled", async (_what, name, body) => {
        const id = await leased();
        const [res, reply] = await inTurn(atRun, () => call(OWNER, name, body()), () => finishRun(id, "lease", completed({ usage })));
        expect([res.status, reply]).toEqual([200, { state: "canceled" }]);
        expect(await run(id)).toMatchObject({ state: "canceled", leaseUntil: null, result: null, usage: { total: { usd: 1 } } });
        expect(await comments()).toEqual([]);
        expect(await byAi()).toEqual([]);
        // Only a person's move on starts the next one.
        expect((await active()).map((r) => [r.statusId, r.startedBy])).toEqual((body() as { patch?: { status: string } }).patch?.status === "review" ? [["review", OWNER]] : []);
      });

      it("the workspace's deletion waits for a finish that has the run but wrote nothing yet", async () => {
        const id = await leased();
        // Stopped where it reads who may continue. Its comment and audit row still need the workspace.
        const reading = (tx: Tx) => tx.execute(sql`lock table sprints in access exclusive mode`);
        const [reply, res] = await inTurn(reading, () => finishRun(id, "lease", completed()), () => call(OWNER, "workspace.delete", { confirm: SLUG }));
        expect([reply, res.status]).toEqual([{ state: "succeeded" }, 200]);
        expect(await active()).toEqual([]);
      });

      it("advances in the project the task turns out to be in once it has the task", async () => {
        const id = await leased();
        await workflow(STORE, { [PLANNING]: "ai", progress: "ai" });
        await db().insert(schema.workflowStages).values({ projectId: STORE, workspaceId: WS, statusId: PLANNING, mode: "ai" });
        await db().update(schema.projects).set({ statuses: LIST }).where(eq(schema.projects.id, STORE));
        let finishing: ReturnType<typeof finishRun> | undefined;
        await db().transaction(async (tx) => {
          // By hand: task.move would cancel the run.
          await tx.update(schema.tasks).set({ projectId: STORE }).where(eq(schema.tasks.id, PLAN));
          await tx.update(schema.aiRuns).set({ projectId: STORE }).where(eq(schema.aiRuns.id, id));
          finishing = finishRun(id, "lease", completed());
          await waiting(1);
        });
        expect(await finishing).toEqual({ state: "succeeded" });
        expect(await active(PLAN)).toMatchObject([{ projectId: STORE, statusId: "progress", state: "queued" }]);
        for (const e of events) expect(e.to).toEqual({ places: [{ type: "project", id: STORE }] });
      });

      it("goes again after a deadlock with a sprint change, and saves once", async () => {
        const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
        await db().update(schema.sprints).set({ status: "planned" }).where(eq(schema.sprints.workspaceId, WS));
        const sprint = createId();
        await db().insert(schema.sprints).values({ id: sprint, workspaceId: WS, name: "Now", status: "active", start: day(-7), end: day(7) });
        const id = await leased({}, { sprintId: null, outOfSprint: null, start: day(0), due: day(1) });
        let finishing: ReturnType<typeof finishRun> | undefined;
        await db().transaction(async (tx) => {
          // The finish looks for the deadlock first, so it is the one that is ended.
          await tx.execute(sql`set local deadlock_timeout = '20s'`);
          await tx.select().from(schema.sprints).where(eq(schema.sprints.id, sprint)).for("update");
          finishing = finishRun(id, "lease", completed({ usage }));
          finishing.catch(() => undefined);
          await waiting(1);
          await tx.update(schema.tasks).set({ name: "In the sprint change" }).where(eq(schema.tasks.id, PLAN));
        });
        expect(await finishing).toEqual({ state: "succeeded" });
        expect(await task(PLAN)).toMatchObject({ name: "In the sprint change", status: "progress", outOfSprint: sprint });
        expect([(await comments()).length, (await history()).length, (await active(PLAN)).length]).toEqual([1, 1, 1]);
        expect(events.filter((e) => e.event.type === "comment")).toHaveLength(1);
      }, 15_000);

      it("gives up after three tries, with nothing saved", async () => {
        const id = await leased();
        const before = await everything(id);
        // Fails as a deadlock does, and counts how often (a sequence keeps its count).
        await db().execute(sql`create sequence runs_test_tries`);
        await db().execute(sql`create function runs_test_fail() returns trigger language plpgsql as $$ begin perform nextval('runs_test_tries'); raise exception 'test' using errcode = '40P01'; end $$`);
        await db().execute(sql`create trigger runs_test_fail before insert on comments for each row execute function runs_test_fail()`);
        try {
          await expect(finishRun(id, "lease", completed())).rejects.toMatchObject({ cause: { code: "40P01" } });
          expect((await db().execute<{ n: number }>(sql`select last_value::int as n from runs_test_tries`)).rows[0].n).toBe(3);
        } finally {
          await db().execute(sql`drop trigger runs_test_fail on comments`);
          await db().execute(sql`drop function runs_test_fail()`);
          await db().execute(sql`drop sequence runs_test_tries`);
        }
        expect(await everything(id)).toEqual(before);
        expect(events).toEqual([]);
      });

      it("finishes, batches, claims, task changes, saves and the jobs at once: nothing fails but a lost lease", async () => {
        const tasks = [PLAN, DEV];
        for (const id of tasks) await db().update(schema.tasks).set({ parentId: null }).where(eq(schema.tasks.id, id));
        const fine = (p: Promise<unknown>) => p.catch((e: { code?: string }) => expect(e.code).toBe("lease_lost"));
        for (let round = 0; round < 6; round++) {
          const ids: string[] = [];
          await db().delete(schema.aiRuns);
          for (const id of tasks) ids.push(await leased(round % 2 ? requeued : {}, {}, id));
          const before = await db().$count(schema.comments);
          const all = await Promise.all([
            ...ids.flatMap((id) => [1, 2].map(() => fine(finishRun(id, "lease", completed())))),
            ...ids.map((id) => fine(saveEvents(id, "lease", { events: [{ seq: 1, kind: "message", payload: { text: "x" } }] }))),
            ...tasks.map((id) => call(OWNER, "task.update", { id, patch: { status: round % 3 ? "review" : "todo" } }).then((r) => expect(r.status).toBe(200))),
            call(OWNER, "workflow.save", saveBody({ statuses: LIST, stages: stages() })).then((r) => expect(r.status).toBe(200)),
            claim(),
            sweepRuns(WS),
            requeueRuns(WS, new Date(Date.now() + 5 * MIN), 90),
          ]);
          expect(all.length).toBeGreaterThan(0);
          for (const id of tasks) expect((await active(id)).length).toBeLessThanOrEqual(1);
          const done = await db().$count(schema.aiRuns, and(inArray(schema.aiRuns.id, ids), eq(schema.aiRuns.state, "succeeded")));
          expect((await db().$count(schema.comments)) - before).toBe(done);
        }
      });
    });

    describe("start, cancel and decide", () => {
      type Decision = "approve" | "changes" | "stop" | "answer";
      const LEASED = { leaseToken: "lease", leaseUntil: new Date(Date.now() + 10 * MIN) };
      const reply = (res: Awaited<ReturnType<typeof call>>) => ({ status: res.status, run: (res.body.result as { run?: { id: string; state: string } } | undefined)?.run, error: res.body.error });
      const act = async (who: string, name: string, body: unknown) => reply(await call(who, name, body));
      const start = (who = MEMBER, taskId = PLAN) => act(who, "run.start", { taskId });
      const cancel = (runId: string, who = MEMBER) => act(who, "run.cancel", { runId });
      const decide = (requestId: string, decision: Decision, text = "", who = MEMBER) => act(who, "run.decide", { requestId, decision, text });
      const no = (status: number, error: string) => ({ status, run: undefined, error });
      const pending = async (runId: string) => (await requests(runId)).find((x) => x.state === "pending")!;
      const notes = () => db().select().from(schema.notifications).where(sql`${schema.notifications.dedupeKey} like 'run-request:%'`).orderBy(schema.notifications.seq);
      const revoke = (userId: string, placeId = WEBSITE) => ({ workspaceId: WS, placeType: "project" as const, placeId, userId, kind: "revoke" as const });
      const people = (pmId: string | null, assigneeId: string | null) => db().update(schema.tasks).set({ pmId, assigneeId }).where(eq(schema.tasks.id, PLAN));

      type Kind = "start" | "result" | "input";
      const STATE = { start: "awaiting_start", result: "awaiting_approval", input: "awaiting_input" };
      /** A run in Plan that waits for a person, made the way the app makes it, with nothing told yet. `starter` is told about `result` and `input`. */
      async function asked(kind: Kind, starter = kind === "start" ? GUEST : MEMBER) {
        if (kind === "start") {
          await people(MEMBER, null);
          await setStatus(PLAN, PLANNING, starter);
        } else await finishRun(await leased({ startedBy: starter }, { approveAfter: kind === "result" }), "lease", kind === "result" ? completed() : asks);
        const [r] = await active(PLAN);
        expect(r.state).toBe(STATE[kind]);
        events.length = 0;
        return { id: r.id, request: (await pending(r.id)).id };
      }
      const toProject = { places: [{ type: "project", id: WEBSITE }] };
      /** What every change of a run sends, and nothing of what was said. */
      const toldAll = (id: string) => {
        for (const event of [{ type: "run", id, op: "upd" }, { type: "task", id: PLAN, op: "upd" }]) expect(events).toContainEqual({ event, to: toProject });
        expect(JSON.stringify(events)).not.toMatch(/secret/i);
      };

      describe("deciding", () => {
        it("S3: approving a start queues the run; it is still the member's who moved the task", async () => {
          await patchStage(PLANNING, { approveBefore: true });
          const { id, request } = await asked("start", MEMBER);
          expect(await decide(request, "approve", "", OWNER)).toEqual({ status: 200, run: { id, state: "queued" }, error: undefined });
          expect(await run(id)).toMatchObject({ state: "queued", startedBy: MEMBER, attempt: 0, finishedAt: null });
          expect(await requests(id)).toMatchObject([{ kind: "start", state: "approved", decidedBy: OWNER, decidedAt: expect.any(Date), response: null }]);
          toldAll(id);
          expect(await claim()).toMatchObject({ id, next: { kind: "start" } });
        });

        it("S3: the approver of a guest's run becomes its starter", async () => {
          const { id, request } = await asked("start");
          expect((await run(id)).startedBy).toBe(GUEST);
          await decide(request, "approve");
          expect(await run(id)).toMatchObject({ state: "queued", startedBy: MEMBER });
        });

        it("S3: so does the approver when the starter is gone or lost the project", async () => {
          await patchStage(PLANNING, { approveBefore: true });
          const { id, request } = await asked("start", MEMBER);
          await db().insert(schema.placeAccess).values(revoke(MEMBER));
          await decide(request, "approve", "", OWNER);
          expect((await run(id)).startedBy).toBe(OWNER);
        });

        it.each<Kind>(["start", "result", "input"])("S4: stopping ends a run that waits (%s)", async (kind) => {
          const { id, request } = await asked(kind);
          expect(await decide(request, "stop")).toMatchObject({ status: 200, run: { id, state: "canceled" } });
          expect(await run(id)).toMatchObject({ state: "canceled", finishedAt: expect.any(Date), leaseUntil: null });
          expect(await requests(id)).toMatchObject([{ state: "stopped", decidedBy: MEMBER }]);
          expect((await task(PLAN)).status).toBe(PLANNING);
          expect(await active(PLAN)).toEqual([]);
          toldAll(id);
        });

        it("S11: an answer goes to Claude as typed, and nowhere else", async () => {
          const lines: string[] = [];
          for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
          const { id, request } = await asked("input");
          await db().update(schema.aiRuns).set({ attempt: 3, sessionId: "s1" }).where(eq(schema.aiRuns.id, id));
          const text = "  Secret <b>blue</b>\n\n\t100 % \u{1f600} ";
          expect(await decide(request, "answer", text)).toMatchObject({ status: 200, run: { id, state: "queued" } });
          vi.restoreAllMocks();
          expect(await run(id)).toMatchObject({ state: "queued", attempt: 0, leaseToken: null, leaseUntil: null, waitReason: null });
          expect(await requests(id)).toMatchObject([{ kind: "input", state: "answered", decidedBy: MEMBER, response: text }]);
          toldAll(id);
          expect(lines.join("\n")).toContain("run.decide");
          expect(lines.join("\n")).not.toMatch(/secret/i);
          expect(JSON.stringify(await db().select().from(schema.auditLog))).not.toMatch(/secret <b>/i);
          expect(JSON.stringify(await notes())).not.toMatch(/secret/i);
          // The old runner has nothing to do with it any more.
          expect(await refused(id, "lease", completed())).toEqual(LOST);
          expect(await claim()).toMatchObject({ id, attempt: 1, next: { kind: "answer", text: `1. Which \`colour\`?\n2. How\nmany?\n\nAnswer:\n${text}` } });
        });

        it("S11: an answer given while the old runner's last events are saved still reaches Claude", async () => {
          const { id, request } = await asked("input");
          await db().update(schema.aiRuns).set({ sessionId: "s1" }).where(eq(schema.aiRuns.id, id));
          let answering: ReturnType<typeof decide> | undefined;
          await db().transaction(async (tx) => {
            await tx.select().from(schema.tasks).where(eq(schema.tasks.id, PLAN)).for("no key update");
            answering = decide(request, "answer", "Blue");
            await waiting(1);
            await saveEvents(id, "lease", { events: [{ seq: 9, kind: "message", payload: { text: "late" } }] });
          });
          expect((await answering!).status).toBe(200);
          expect(await claim()).toMatchObject({ id, next: { kind: "answer" } });
        });

        it("S14: approving a result moves the task on, for the approver from then on", async () => {
          const { id, request } = await asked("result");
          expect(await decide(request, "approve", "", OWNER)).toMatchObject({ status: 200, run: { id, state: "succeeded" } });
          expect(await run(id)).toMatchObject({ state: "succeeded", finishedAt: expect.any(Date), startedBy: MEMBER });
          expect(await requests(id)).toMatchObject([{ kind: "result", state: "approved", decidedBy: OWNER }]);
          expect((await task(PLAN)).status).toBe("progress");
          expect(await active(PLAN)).toMatchObject([{ statusId: "progress", state: "queued", startedBy: OWNER }]);
          expect(await history()).toMatchObject([{ actorId: null, runId: id }]);
          expect(await byAi()).toMatchObject([{ action: "run.advance" }]);
          toldAll(id);
        });

        it("S15: asking for changes sends the run back with the text, five times at most", async () => {
          const { id } = await asked("result");
          for (let round = 1; round <= 5; round++) {
            expect(await decide((await pending(id)).id, "changes", `Round ${round}`)).toMatchObject({ status: 200, run: { id, state: "queued" } });
            expect(await run(id)).toMatchObject({ attempt: 0, leaseToken: null, leaseUntil: null, waitReason: null });
            expect((await requests(id)).find((x) => x.response === `Round ${round}`)).toMatchObject({ kind: "result", state: "changes", decidedBy: MEMBER });
            const job = (await claim())!;
            expect(job).toMatchObject({ id, attempt: 1, next: { kind: "changes", text: `Round ${round}` } });
            await db().update(schema.aiRuns).set({ config: { stage: { id: PLANNING, name: "Stage" }, approveAfter: true } }).where(eq(schema.aiRuns.id, id));
            await finishRun(id, job.lease, completed());
          }
          const last = await pending(id);
          expect(await decide(last.id, "changes", "Round 6")).toEqual(no(409, "too_many_rounds"));
          expect(await pending(id)).toEqual(last);
          expect((await run(id)).state).toBe("awaiting_approval");
          expect((await decide(last.id, "approve")).status).toBe(200);
        });

        it("tells the runner what the run used, over all its attempts, until a person decides again", async () => {
          const id = await leased();
          const dollars = (usd: number) => ({ ...usage, usd });
          const due = () => db().update(schema.aiRuns).set({ nextAt: new Date(0) }).where(eq(schema.aiRuns.id, id));
          await saveEvents(id, "lease", { events: [], used: { turns: 4, seconds: 50 } });
          // A lost lease: only what the events said is known.
          await db().update(schema.aiRuns).set(requeued).where(eq(schema.aiRuns.id, id));
          let job = (await claim())!;
          expect(job.used).toEqual({ turns: 4, seconds: 50, usd: 0 });
          await finishRun(id, job.lease, { ...broke(), usage: dollars(1), used: { turns: 9, seconds: 70 } });
          await due();
          job = (await claim())!;
          expect(job.used).toEqual({ turns: 9, seconds: 70, usd: 1 });
          // Late or wrong: it never goes down.
          await saveEvents(id, job.lease, { events: [], used: { turns: 2, seconds: 80 } });
          await finishRun(id, job.lease, { ...asks, usage: dollars(1.5) });
          expect((await run(id)).usage).toMatchObject({ since: { turns: 9, seconds: 80 }, total: { usd: 1.5 } });
          await decide((await pending(id)).id, "answer", "Blue");
          job = (await claim())!;
          expect(job.used).toEqual({ turns: 0, seconds: 0, usd: 0 });
          await finishRun(id, job.lease, { outcome: "paused", usage: dollars(1.75), used: { turns: 1, seconds: 2 } });
          job = (await claim())!;
          expect(job.used).toEqual({ turns: 1, seconds: 2, usd: 0.25 });
        });

        it("refuses what a request doesn't take, a blank text and one that is too long or can't be stored", async () => {
          const wrong: Record<Kind, Decision[]> = { start: ["changes", "answer"], result: ["answer"], input: ["approve", "changes"] };
          for (const kind of ["start", "result", "input"] as const) {
            await db().delete(schema.aiRuns);
            await db().update(schema.tasks).set({ status: "todo" }).where(eq(schema.tasks.id, PLAN));
            const { id, request } = await asked(kind);
            const before = await everything(id);
            for (const decision of wrong[kind]) expect(await decide(request, decision, "Text"), `${kind} ${decision}`).toEqual(no(400, "invalid"));
            if (kind !== "start") for (const text of ["", " \n\t", "x".repeat(10_001), "a\0b", "\ud800"]) expect(await decide(request, kind === "result" ? "changes" : "answer", text)).toEqual(no(400, "invalid"));
            expect(await act(MEMBER, "run.decide", { requestId: request, decision: "stop", text: "", extra: 1 })).toEqual(no(400, "invalid"));
            expect(await everything(id)).toEqual(before);
            if (kind === "input") expect((await decide(request, "answer", "x".repeat(10_000))).status).toBe(200);
          }
          // "tool" comes later.
          await db().update(schema.aiRunRequests).set({ kind: "tool", state: "pending" });
          expect(await decide((await db().select().from(schema.aiRunRequests))[0].id, "approve")).toEqual(no(400, "invalid"));
        });

        it("a decided or cancelled request can't be decided again", async () => {
          const { id, request } = await asked("result");
          await decide(request, "stop");
          const before = await everything(id);
          for (const decision of ["approve", "changes", "stop"] as const) expect(await decide(request, decision, "Text", OWNER)).toEqual(no(409, "already_decided"));
          expect(await everything(id)).toEqual(before);
          const other = await asked("input");
          await cancel(other.id);
          expect(await decide(other.request, "answer", "Text")).toEqual(no(409, "already_decided"));
        });
      });

      describe("cancelling", () => {
        it.each(ACTIVE_STATES)("S16: a run that is %s, once, keeping the lease", async (state) => {
          const id = await leased({ ...LEASED, state });
          await db().insert(schema.aiRunRequests).values({ id: createId(), runId: id, workspaceId: WS, kind: "input" });
          expect(await cancel(id)).toMatchObject({ status: 200, run: { id, state: "canceled" } });
          expect(await run(id)).toMatchObject({ ...LEASED, state: "canceled", finishedAt: expect.any(Date), error: null });
          expect(await requests(id)).toMatchObject([{ state: "canceled", decidedBy: null }]);
          expect((await task(PLAN)).status).toBe(PLANNING);
          toldAll(id);
          expect(await cancel(id)).toEqual(no(409, "not_active"));
          // The runner hears it, and then the lease ends.
          expect(await saveEvents(id, "lease", { events: [] })).toEqual({ cancel: true });
          expect(await finishRun(id, "lease", { outcome: "canceled" })).toEqual({ state: "canceled" });
          expect((await run(id)).leaseUntil).toBeNull();
        });

        it("S16: leaves the task's other runs, and refuses one that ended", async () => {
          const old = await leased({ state: "succeeded" });
          const id = await leased();
          expect(await cancel(old)).toEqual(no(409, "not_active"));
          expect((await active(PLAN)).map((x) => x.id)).toEqual([id]);
        });
      });

      describe("starting", () => {
        const at = (status: string, taskId = PLAN) => db().update(schema.tasks).set({ status }).where(eq(schema.tasks.id, taskId));

        it("starts a task that is in an AI stage; pressing Start is the approval before", async () => {
          await patchStage(PLANNING, { approveBefore: true });
          await at(PLANNING);
          const res = await start();
          expect(res).toMatchObject({ status: 200, run: { state: "queued" } });
          expect(await active(PLAN)).toMatchObject([{ id: res.run!.id, workspaceId: WS, projectId: WEBSITE, statusId: PLANNING, state: "queued", startedBy: MEMBER, attempt: 0, sessionId: null, remoteState: "off", usage: {} }]);
          expect(await requests(res.run!.id)).toEqual([]);
          toldAll(res.run!.id);
          expect(await start()).toEqual(no(409, "active"));
          expect(await claim()).toMatchObject({ id: res.run!.id, next: { kind: "start", text: "" } });
        });

        it("refuses a manual stage, one off the path, a subtask, a workflow that is off and a project without one", async () => {
          for (const status of ["todo", "blocked", "done"]) {
            await at(status);
            expect(await start(), status).toEqual(no(409, "not_ai_stage"));
          }
          await at(PLANNING, PREP);
          expect(await start(MEMBER, PREP)).toEqual(no(409, "not_ai_stage"));
          await at(PLANNING);
          await db().update(schema.projectWorkflows).set({ enabled: false });
          expect(await start()).toEqual(no(409, "not_ai_stage"));
          await db().delete(schema.projectWorkflows);
          expect(await start()).toEqual(no(409, "not_ai_stage"));
          expect(await allRuns()).toEqual([]);
        });

        it("refuses without a runner", async () => {
          await at(PLANNING);
          delete process.env.RUNNER_TOKEN_HASH;
          expect(await start()).toEqual(no(409, "runner_off"));
          expect(await allRuns()).toEqual([]);
        });

        const session = { sessionId: "s1", remoteSessionId: "r1", remoteUrl: "https://claude.ai/code/r1", remoteState: "connected" };
        it.each(["failed", "canceled"])("S17: after a %s run it is a retry, which goes on in the same session", async (state) => {
          const old = await leased({ ...session, state, attempt: 3, usage: { total: { usd: 3 }, last: usage }, error: { code: "network", message: "x" }, result: { summary: "x", files: [] }, waitReason: "retry" });
          const res = await start(OWNER);
          expect(res).toMatchObject({ status: 200, run: { state: "queued" } });
          expect(res.run!.id).not.toBe(old);
          expect(await run(res.run!.id)).toMatchObject({ ...session, state: "queued", startedBy: OWNER, attempt: 0, usage: { last: usage }, config: null, error: null, result: null, waitReason: null, leaseToken: null, leaseUntil: null, startedAt: null });
          expect((await run(res.run!.id)).usage).not.toHaveProperty("total");
          expect((await run(old)).state).toBe(state);
          expect((await run(res.run!.id)).createdAt.getTime()).toBeGreaterThan((await run(old)).createdAt.getTime());
          // Not before the old runner let go of its process.
          await db().update(schema.aiRuns).set({ leaseUntil: null }).where(eq(schema.aiRuns.id, old));
          expect(await claim()).toMatchObject({ id: res.run!.id, sessionId: "s1", next: { kind: "resume" } });
        });

        it("S17: only the newest run of this stage in this project counts", async () => {
          const day = (n: number) => new Date(Date.now() - n * 86_400_000);
          await leased({ ...session, state: "failed", createdAt: day(3) });
          await leased({ state: "succeeded", createdAt: day(2) });
          await addRun(PLAN, { ...session, state: "failed", statusId: "progress", createdAt: day(1) });
          await addRun(PLAN, { ...session, state: "canceled", statusId: PLANNING, projectId: STORE, createdAt: day(1) });
          expect(await run((await start()).run!.id)).toMatchObject({ sessionId: null, remoteState: "off", usage: {} });
        });

        type Request = Partial<typeof schema.aiRunRequests.$inferInsert>;
        const HOUR = 60 * MIN;
        const ago = (ms: number) => new Date(Date.now() - ms);
        const answered: Request = { kind: "input", state: "answered", payload: { questions: ["Which?"] }, response: "Blue", decidedBy: OWNER, decidedAt: ago(HOUR) };
        const retry = async (list: Request[], heardAt?: Date) => {
          const old = await leased({ ...session, state: "failed", leaseUntil: null });
          await db().insert(schema.aiRunRequests).values(list.map((x) => ({ id: createId(), runId: old, workspaceId: WS, kind: "input", ...x })));
          if (heardAt) await db().insert(schema.aiRunEvents).values({ runId: old, seq: 1, kind: "message", payload: { text: "x" }, createdAt: heardAt });
          return (await start()).run!.id;
        };
        it.each<[string, Request, object]>([
          ["an answer", answered, { kind: "answer", text: "1. Which?\n\nAnswer:\nBlue" }],
          ["changes", { ...answered, kind: "result", state: "changes", payload: {} }, { kind: "changes", text: "Blue" }],
        ])("S17: takes along %s Claude never got, also over a second retry", async (_what, request, next) => {
          const id = await retry([request], ago(2 * HOUR));
          expect(await requests(id)).toMatchObject([{ ...request, workspaceId: WS }]);
          await db().update(schema.aiRuns).set({ state: "failed" }).where(eq(schema.aiRuns.id, id));
          const again = (await start()).run!.id;
          expect(await requests(again)).toHaveLength(1);
          expect(await claim()).toMatchObject({ id: again, next });
        });

        it.each<[string, Request[], Date | undefined]>([
          ["Claude had", [answered], ago(HOUR / 2)],
          ["from before the purge, which takes the proof that Claude had it", [{ ...answered, decidedAt: ago(30 * 24 * HOUR + MIN) }], undefined],
          ["with a later decision after it", [answered, { kind: "result", state: "stopped", decidedAt: ago(MIN) }], undefined],
          ["that only approved the start, or was cancelled", [{ kind: "start", state: "approved", decidedAt: ago(HOUR) }, { state: "canceled" }], undefined],
        ])("S17: leaves out a request %s", async (_what, list, heardAt) => {
          const id = await retry(list, heardAt);
          expect(await requests(id)).toEqual([]);
          expect(await claim()).toMatchObject({ id, next: { kind: "resume" } });
        });

        // Cancel, then Retry, while the old runner still works: its last events come after the copy.
        const said: [string, Request, object][] = [
          ["an answer", answered, { kind: "answer", text: "1. Which?\n\nAnswer:\nBlue" }],
          ["changes", { ...answered, kind: "result", state: "changes", payload: {} }, { kind: "changes", text: "Blue" }],
        ];
        /** A run that was given `request` with its claim, cancelled and retried before it saved anything. */
        const retriedEarly = async (request: Request, next: object, over: Partial<typeof schema.aiRuns.$inferInsert> = {}) => {
          const old = await leased({ ...session, state: "queued", leaseUntil: null, nextAt: new Date(0), usage: { last: usage }, ...over });
          await db().insert(schema.aiRunRequests).values({ id: createId(), runId: old, workspaceId: WS, kind: "input", ...request });
          // As a decision is saved, to the microsecond: a copy must still be known as the same one.
          await db().update(schema.aiRunRequests).set({ decidedAt: sql`date_trunc('second', now()) - interval '1 minute' + interval '123456 microseconds'` });
          const job = (await claim())!;
          expect(job).toMatchObject({ id: old, next });
          await cancel(old);
          const id = (await start()).run!.id;
          expect(await requests(id)).toHaveLength(1);
          return { old, lease: job.lease, id };
        };
        const heard = { seq: 1, kind: "message", payload: { text: "Thanks for Blue" } } as const;

        it.each(said)("S17: doesn't send %s again when the old runner shows after the retry that Claude had it", async (_what, request, next) => {
          const { old, lease, id } = await retriedEarly(request, next);
          expect(await saveEvents(old, lease, { events: [heard] })).toEqual({ cancel: true });
          // The old runner still has it, so the retry waits for the whole proof.
          expect(await claim()).toBeNull();
          await finishRun(old, lease, { outcome: "canceled" });
          expect(await claim()).toMatchObject({ id, sessionId: "s1", next: { kind: "resume" } });
          // Nor after one more retry.
          await cancel(id);
          await db().update(schema.aiRuns).set({ leaseUntil: null });
          const again = (await start()).run!.id;
          expect(await requests(again)).toEqual([]);
          expect(await claim()).toMatchObject({ id: again, next: { kind: "resume" } });
        });

        it.each(said)("S17: doesn't send %s again over two retries either", async (_what, request, next) => {
          const { old, lease, id } = await retriedEarly(request, next);
          await cancel(id);
          const again = (await start()).run!.id;
          await saveEvents(old, lease, { events: [heard] });
          await finishRun(old, lease, { outcome: "canceled" });
          expect(await claim()).toMatchObject({ id: again, next: { kind: "resume" } });
        });

        it.each(said)("S17: sends %s with the retry when the old run ended without a sign that Claude had it", async (_what, request, next) => {
          const { old, lease, id } = await retriedEarly(request, next);
          // From before the decision, and a call that brings nothing.
          await db().insert(schema.aiRunEvents).values({ runId: old, seq: 1, kind: "message", payload: { text: "x" }, createdAt: ago(HOUR) });
          await saveEvents(old, lease, { events: [], sessionId: "s1" });
          await finishRun(old, lease, { outcome: "canceled" });
          expect(await claim()).toMatchObject({ id, next });
        });

        it("S17: an event of a run that never had the answer proves nothing", async () => {
          const other = await leased({ state: "failed", leaseUntil: null, createdAt: ago(2 * HOUR) });
          const { old, lease, id } = await retriedEarly(answered, said[0][2]);
          await db().insert(schema.aiRunEvents).values({ runId: other, seq: 1, kind: "message", payload: { text: "late" } });
          await finishRun(old, lease, { outcome: "canceled" });
          expect(await claim()).toMatchObject({ id, next: said[0][2] });
        });

        it("S17: a retry that waited until the purge took the proof doesn't send the answer again", async () => {
          const { old, lease, id } = await retriedEarly(answered, said[0][2]);
          await finishRun(old, lease, { outcome: "canceled" });
          await db().update(schema.aiRunRequests).set({ decidedAt: ago(30 * 24 * HOUR + MIN) });
          expect(await claim()).toMatchObject({ id, next: { kind: "resume" } });
        });

        it("a run's own answer is sent however long the run waited", async () => {
          const id = await leased({ ...session, state: "queued", leaseUntil: null, nextAt: new Date(0), createdAt: ago(40 * 24 * HOUR) });
          await db().insert(schema.aiRunRequests).values({ id: createId(), runId: id, workspaceId: WS, ...answered, kind: "input", decidedAt: ago(31 * 24 * HOUR) });
          expect(await claim()).toMatchObject({ id, next: said[0][2] });
        });

        it("S17: the first claim takes the session the old run reported after the retry; later claims keep the retry's own", async () => {
          const { old, lease, id } = await retriedEarly(answered, said[0][2]);
          const later = { ...usage, sessionId: "s2", usd: 5 };
          await saveEvents(old, lease, { events: [heard], sessionId: "s2", usage: later, remote: { state: "connected", sessionId: "r2", url: "https://claude.ai/code/r2" } });
          await finishRun(old, lease, { outcome: "canceled" });
          const job = (await claim())!;
          expect(job).toMatchObject({ id, sessionId: "s2", remoteSessionId: "r2", next: { kind: "resume" } });
          expect(await run(id)).toMatchObject({ sessionId: "s2", remoteSessionId: "r2", remoteUrl: "https://claude.ai/code/r2", remoteState: "connected", usage: { last: later } });
          // Only what the retry itself used counts for it.
          await saveEvents(id, job.lease, { events: [], sessionId: "s3", usage: { ...later, usd: 6 } });
          expect((await run(id)).usage).toMatchObject({ total: { usd: 1 } });
          await db().update(schema.aiRuns).set({ state: "queued", leaseUntil: null, nextAt: new Date(0) }).where(eq(schema.aiRuns.id, id));
          expect(await claim()).toMatchObject({ id, sessionId: "s3" });
        });

        it("S17: after two quick retries the first claim still takes the newest session of the run that was claimed", async () => {
          const { old, lease, id } = await retriedEarly(answered, said[0][2]);
          await cancel(id);
          const again = (await start()).run!.id;
          const later = { ...usage, sessionId: "s2", usd: 5 };
          await saveEvents(old, lease, { events: [], sessionId: "s2", usage: later, remote: { state: "connected", sessionId: "r2", url: "https://claude.ai/code/r2" } });
          await finishRun(old, lease, { outcome: "canceled" });
          expect(await claim()).toMatchObject({ id: again, sessionId: "s2", remoteSessionId: "r2" });
          expect(await run(again)).toMatchObject({ sessionId: "s2", remoteUrl: "https://claude.ai/code/r2", usage: { last: later } });
        });

        it("a run that isn't a retry takes no session from an older one", async () => {
          await leased({ ...session, state: "canceled", leaseUntil: null, createdAt: ago(HOUR) });
          const id = await leased({ state: "queued", leaseUntil: null, startedAt: null, nextAt: new Date(0) });
          expect(await claim()).toMatchObject({ id, sessionId: null, remoteSessionId: null, next: { kind: "start" } });
        });
      });

      describe("who may", () => {
        /** The three calls, each on something it would work on, and what must not change. */
        const calls: [string, () => Promise<{ body: Record<string, string>; id: string }>][] = [
          ["run.start", async () => ({ id: await leased({ state: "failed", leaseUntil: null }), body: { taskId: PLAN } })],
          ["run.cancel", async () => { const id = await leased(); return { id, body: { runId: id } }; }],
          ["run.decide", async () => { const { id, request } = await asked("result"); return { id, body: { requestId: request, decision: "approve", text: "" } }; }],
        ];
        const UNKNOWN = no(404, "not_found");

        it.each(calls)("%s: refuses a guest, and looks like nothing is there to whoever can't open the project", async (name, make) => {
          const { id, body } = await make();
          const before = await everything(id);
          expect(await act(GUEST, name, body)).toEqual(no(403, "forbidden"));
          await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
          await db().insert(schema.placeAccess).values(revoke(MEMBER));
          const key = Object.keys(body)[0];
          for (const who of [GUEST, MEMBER]) {
            expect(await act(who, name, body), who).toEqual(UNKNOWN);
            expect(await act(who, name, { ...body, [key]: createId() }), who).toEqual(UNKNOWN);
          }
          expect(await act(OWNER, name, { ...body, [key]: "a\0b" })).toEqual(no(400, "invalid"));
          expect((await mutationRoute.POST(post("nobody", `/api/w/${SLUG}/m/${name}`, body), { params: Promise.resolve({ ws: SLUG, name }) })).status).toBe(401);
          expect(await everything(id)).toEqual(before);
          // And it would have worked.
          expect((await act(OWNER, name, body)).status).toBe(200);
        });

        it.each(calls)("%s: finds nothing from another workspace, or of a deleted task", async (name, make) => {
          const { id, body } = await make();
          const other = "runs-test-ws";
          await db().insert(schema.workspaces).values({ id: other, slug: other, name: other, ownerId: OWNER });
          try {
            await db().insert(schema.memberships).values({ workspaceId: other, userId: OWNER, email: "o@example.com", role: "owner", status: "active" } as typeof schema.memberships.$inferInsert);
            const res = await mutationRoute.POST(post(OWNER, `/api/w/${other}/m/${name}`, body), { params: Promise.resolve({ ws: other, name }) });
            expect([res.status, await res.json()]).toEqual([404, { error: "not_found" }]);
          } finally {
            await db().delete(schema.workspaces).where(eq(schema.workspaces.id, other));
          }
          await db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, PLAN));
          const before = await everything(id);
          expect(await act(OWNER, name, body)).toEqual(UNKNOWN);
          expect(await everything(id)).toEqual(before);
        });

        const lost: [string, (tx: Tx) => Promise<unknown>, object][] = [
          ["the project", (tx) => tx.insert(schema.placeAccess).values(revoke(MEMBER)), UNKNOWN],
          ["the workspace", (tx) => tx.delete(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER))), UNKNOWN],
          ["the role", (tx) => tx.update(schema.memberships).set({ role: "guest" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER))), UNKNOWN],
        ];
        it.each(calls.flatMap(([name, make]) => lost.map(([what, change, answer]) => [name, what, make, change, answer] as const)))("%s: refuses who lost %s while it waited", async (name, _what, make, change, answer) => {
          const { id, body } = await make();
          const before = await everything(id);
          let acting: ReturnType<typeof act> | undefined;
          await db().transaction(async (tx) => {
            await tx.select().from(schema.tasks).where(eq(schema.tasks.id, PLAN)).for("no key update");
            acting = act(MEMBER, name, body);
            await waiting(1);
            await change(tx);
          });
          expect(await acting).toEqual(answer);
          expect(await everything(id)).toEqual(before);
        });
      });

      describe("beside other changes", () => {
        it.each<[Kind, Decision, Decision, string]>([
          ["result", "approve", "approve", "succeeded"],
          ["result", "approve", "stop", "succeeded"],
          ["result", "changes", "approve", "queued"],
          ["input", "answer", "answer", "queued"],
          ["start", "approve", "stop", "queued"],
        ])("two decisions about a %s at once, %s and %s: one counts", async (kind, first, second, state) => {
          const { id, request } = await asked(kind);
          const [a, b] = await inTurn(atRun, () => decide(request, first, "First"), () => decide(request, second, "Second", OWNER));
          expect([a.status, b]).toEqual([200, no(409, "already_decided")]);
          expect((await run(id)).state).toBe(state);
          expect(await requests(id)).toMatchObject([{ decidedBy: MEMBER, response: "First" }]);
          const advanced = state === "succeeded" ? 1 : 0;
          expect([(await byAi()).length, (await history()).length, (await allRuns()).length - 1]).toEqual([advanced, advanced, advanced]);
        });

        it("two starts at once leave one run", async () => {
          await leased({ state: "failed", leaseUntil: null });
          const [a, b] = await inTurn((tx) => tx.select().from(schema.tasks).where(eq(schema.tasks.id, PLAN)).for("no key update"), () => start(), () => start(OWNER));
          expect([a.status, b]).toEqual([200, no(409, "active")]);
          expect(await active(PLAN)).toHaveLength(1);
        });

        it("a decision and a cancel at once: whichever is first counts", async () => {
          const one = await asked("result");
          expect(await inTurn(atRun, () => cancel(one.id), () => decide(one.request, "approve"))).toMatchObject([{ status: 200 }, no(409, "already_decided")]);
          expect(await byAi()).toEqual([]);
          const two = await asked("result");
          expect(await inTurn(atRun, () => decide(two.request, "approve"), () => cancel(two.id))).toMatchObject([{ status: 200 }, no(409, "not_active")]);
          expect(await active(PLAN)).toMatchObject([{ statusId: "progress", state: "queued" }]);
        });

        it("a decision and the same finish again: both are answered, and nothing is saved twice", async () => {
          const { id, request } = await asked("result");
          expect(await inTurn(atRun, () => decide(request, "approve"), () => finishRun(id, "lease", completed()))).toMatchObject([{ status: 200 }, { state: "succeeded" }]);
          expect([(await comments()).length, (await byAi()).length, (await requests(id)).length]).toEqual([1, 1, 1]);
        });

        it("a cancel and a finish at once: whichever is first counts", async () => {
          const one = await leased();
          expect(await inTurn(atRun, () => cancel(one), () => finishRun(one, "lease", completed({ usage })))).toMatchObject([{ status: 200 }, { state: "canceled" }]);
          expect(await comments()).toEqual([]);
          const two = await leased();
          expect(await inTurn(atAudit, () => finishRun(two, "lease", completed()), () => cancel(two))).toMatchObject([{ state: "succeeded" }, no(409, "not_active")]);
          expect(await active(PLAN)).toMatchObject([{ statusId: "progress" }]);
        });

        // As for a finish: every change that takes the run or its stage away.
        const status = (body: () => unknown) => (body() as { patch?: { status: string } }).patch?.status;
        it.each(changes)("%s waits for an approval, then cancels the next run", async (_what, name, body) => {
          const { request } = await asked("result");
          const [a, b] = await inTurn(atAudit, () => decide(request, "approve"), () => call(OWNER, name, body()));
          expect([a.status, b.status]).toEqual([200, 200]);
          expect((await runs(PLAN)).slice(0, 2)).toEqual([[PLANNING, "succeeded"], ["progress", "canceled"]]);
          expect((await active()).map((x) => x.statusId)).toEqual(status(body) === "review" ? ["review"] : []);
        });
        it.each(changes)("an approval waits for %s, then changes nothing", async (what, name, body) => {
          const { id, request } = await asked("result");
          const [a, b] = await inTurn(atRun, () => call(OWNER, name, body()), () => decide(request, "approve"));
          expect(a.status).toBe(200);
          expect(b).toEqual(/deletion/.test(what) ? no(404, "not_found") : no(409, "already_decided"));
          expect(await run(id)).toMatchObject({ state: "canceled" });
          expect(await requests(id)).toMatchObject([{ state: "canceled", decidedBy: null }]);
          expect(await byAi()).toEqual([]);
        });
        it.each(changes)("a start waits for %s, then finds the task as it is now", async (what, name, body) => {
          await leased({ state: "failed", leaseUntil: null });
          // Task changes write no audit row; they stop at the task.
          const hold = name.startsWith("task.") ? (tx: Tx) => tx.select().from(schema.tasks).where(eq(schema.tasks.id, PLAN)).for("no key update") : atAudit;
          const [a, b] = await inTurn(hold, () => call(OWNER, name, body()), () => start());
          expect(a.status).toBe(200);
          expect(b).toEqual(/deletion/.test(what) ? no(404, "not_found") : no(409, status(body) === "review" ? "active" : "not_ai_stage"));
          expect((await active()).map((x) => x.statusId)).toEqual(status(body) === "review" ? ["review"] : []);
        });

        it("follows a task that changed project while it waited, for someone who can't open the new one", async () => {
          await db().insert(schema.placeAccess).values(revoke(MEMBER, STORE));
          const { id, request } = await asked("result");
          const [a, b] = await inTurn(atRun, () => call(OWNER, "task.move", { id: PLAN, projectId: STORE }), () => decide(request, "approve"));
          expect([a.status, b]).toEqual([200, no(404, "not_found")]);
          expect(await run(id)).toMatchObject({ state: "canceled" });
        });

        it("holds the workflow of the project the task turns out to be in", async () => {
          await workflow(STORE, { [PLANNING]: "ai", progress: "ai" });
          await db().insert(schema.workflowStages).values({ projectId: STORE, workspaceId: WS, statusId: PLANNING, mode: "ai" });
          await db().update(schema.projects).set({ statuses: LIST }).where(eq(schema.projects.id, STORE));
          const { id, request } = await asked("result");
          let deciding: ReturnType<typeof decide> | undefined;
          await db().transaction(async (stop) => {
            await atAudit(stop);
            await db().transaction(async (tx) => {
              // By hand: task.move would cancel the run.
              await tx.update(schema.tasks).set({ projectId: STORE }).where(eq(schema.tasks.id, PLAN));
              await tx.update(schema.aiRuns).set({ projectId: STORE }).where(eq(schema.aiRuns.id, id));
              deciding = decide(request, "approve");
              await waiting(1);
            });
            // It is about to write the audit row now. A save of that workflow would have to wait.
            await vi.waitFor(async () => {
              const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like 'insert into "audit_log"%'`);
              expect(rows[0].n).toBe(1);
            }, { timeout: 10_000 });
            await expect(db().select().from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, STORE)).for("update", { noWait: true })).rejects.toMatchObject({ cause: { code: "55P03" } });
          });
          expect(await deciding).toMatchObject({ status: 200, run: { state: "succeeded" } });
          expect(await active(PLAN)).toMatchObject([{ projectId: STORE, statusId: "progress" }]);
          for (const x of events.filter((x) => x.event.type !== "inbox")) expect(x.to).toEqual({ places: [{ type: "project", id: STORE }] });
        });

        it("a retry is newer than the run that ended while it waited", async () => {
          await db().update(schema.tasks).set({ status: PLANNING }).where(eq(schema.tasks.id, PLAN));
          let starting: ReturnType<typeof start> | undefined;
          let old = "";
          await db().transaction(async (tx) => {
            await tx.select().from(schema.tasks).where(eq(schema.tasks.id, PLAN)).for("no key update");
            starting = start();
            await waiting(1);
            old = await addRun(PLAN, { statusId: PLANNING, state: "failed", sessionId: "s1" });
          });
          const made = await run((await starting!).run!.id);
          expect(made.sessionId).toBe("s1");
          expect(made.createdAt.getTime()).toBeGreaterThan((await run(old)).createdAt.getTime());
        });

        it("goes again after a deadlock with a sprint change, and decides once", async () => {
          const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
          await db().update(schema.sprints).set({ status: "planned" }).where(eq(schema.sprints.workspaceId, WS));
          const sprint = createId();
          await db().insert(schema.sprints).values({ id: sprint, workspaceId: WS, name: "Now", status: "active", start: day(-7), end: day(7) });
          const { id, request } = await asked("result");
          await db().update(schema.tasks).set({ sprintId: null, outOfSprint: null, start: day(0), due: day(1) }).where(eq(schema.tasks.id, PLAN));
          let deciding: ReturnType<typeof decide> | undefined;
          await db().transaction(async (tx) => {
            await tx.execute(sql`set local deadlock_timeout = '20s'`);
            await tx.select().from(schema.sprints).where(eq(schema.sprints.id, sprint)).for("update");
            deciding = decide(request, "approve");
            await waiting(1);
            await tx.update(schema.tasks).set({ name: "In the sprint change" }).where(eq(schema.tasks.id, PLAN));
          });
          expect(await deciding).toMatchObject({ status: 200, run: { id, state: "succeeded" } });
          expect(await task(PLAN)).toMatchObject({ name: "In the sprint change", status: "progress", outOfSprint: sprint });
          expect([(await history()).length, (await byAi()).length, (await active(PLAN)).length]).toEqual([1, 1, 1]);
          // What the first try would have sent isn't sent.
          expect(events.filter((x) => x.event.type === "run" && x.event.id === id)).toHaveLength(1);
        }, 15_000);

        it("decisions, cancels, starts, finishes, moves, notes and the jobs at once: nothing fails", async () => {
          for (let round = 0; round < 6; round++) {
            await db().delete(schema.aiRuns);
            const { id, request } = await asked("result");
            const fine = (p: Promise<{ status: number }>) => p.then((x) => expect([200, 409]).toContain(x.status));
            await Promise.all([
              ...[MEMBER, OWNER].map((who) => fine(decide(request, round % 2 ? "approve" : "changes", "Text", who))),
              fine(cancel(id)),
              fine(start()),
              finishRun(id, "lease", completed()).catch((x: { code?: string }) => expect(x.code).toBe("lease_lost")),
              fine(call(OWNER, "task.update", { id: PLAN, patch: { status: round % 3 ? "review" : PLANNING } })),
              fine(call(OWNER, "workflow.save", saveBody({ statuses: LIST, stages: stages() }))),
              ...[MEMBER, OWNER].map((who) => fine(call(who, "inbox.markAllRead", {}))),
              claim(),
              sweepRuns(WS),
            ]);
            expect((await active(PLAN)).length).toBeLessThanOrEqual(1);
            expect(await requests(id)).toMatchObject([{ state: expect.not.stringMatching("pending") }]);
          }
        });
      });

      describe("who is told", () => {
        const note = (recipientId: string, text: string) => ({ recipientId, actorId: null, workspaceId: WS, kind: "task", taskId: PLAN, readAt: null, parts: { pre: text, hl: "", post: "", ai: "1" } });
        const TEXT = { start: "needs your approval to start Plan", result: "finished Stage and needs your approval", input: "has a question about Stage" };

        it.each<[Kind, string]>([["start", MEMBER], ["result", MEMBER], ["input", MEMBER]])("%s: one person, once, with the stage and nothing Claude said", async (kind, who) => {
          await people(MANAGER, OWNER);
          if (kind === "start") {
            await people(MEMBER, OWNER);
            await setStatus(PLAN, PLANNING, GUEST);
          } else {
            const id = await leased({}, { approveAfter: kind === "result" });
            for (let i = 0; i < 3; i++) await finishRun(id, "lease", kind === "result" ? completed() : asks);
          }
          const [r] = await active(PLAN);
          expect(await notes()).toMatchObject([{ ...note(who, TEXT[kind]), dedupeKey: `run-request:${(await pending(r.id)).id}` }]);
          expect((await notes())[0].parts).toEqual(note(who, TEXT[kind]).parts);
          expect(events.filter((x) => x.event.type === "inbox" && x.event.id === who)).toContainEqual({ event: { type: "inbox", id: who, op: "new" }, to: { userId: who } });
        });

        it("two finishes at the same moment tell once", async () => {
          const id = await leased();
          const finish = () => finishRun(id, "lease", asks);
          await inTurn(atRun, finish, finish);
          expect(await notes()).toHaveLength(1);
        });

        const guest = () => db().update(schema.memberships).set({ role: "guest" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
        it.each<[string, string, () => Promise<unknown>]>([
          ["the task's manager for a guest's run", MANAGER, () => people(MANAGER, MEMBER)],
          ["the assignee when there is no manager", MEMBER, () => people(null, MEMBER)],
          ["the assignee when the manager can't open the project", MEMBER, async () => { await people(MANAGER, MEMBER); await db().insert(schema.placeAccess).values(revoke(MANAGER)); }],
          ["the owner when both can't decide", OWNER, async () => { await people(GUEST, MEMBER); await guest(); }],
          ["the owner when there is neither", OWNER, () => people(null, null)],
        ])("tells %s", async (_what, who, prepare) => {
          await prepare();
          await finishRun(await leased({ startedBy: GUEST }), "lease", completed());
          expect(await notes()).toMatchObject([note(who, TEXT.result)]);
        });

        it("doesn't tell the person who moved the task, but tells them when Claude did", async () => {
          for (const id of [PLANNING, "progress"]) await patchStage(id, { approveBefore: true });
          await setStatus(PLAN, PLANNING, MEMBER);
          expect(await notes()).toEqual([]);
          await db().delete(schema.aiRuns);
          await finishRun(await leased(), "lease", completed());
          expect(await notes()).toMatchObject([note(MEMBER, "needs your approval to start In Progress")]);
        });

        it("keeps a stage name whole that reads like a sentence", async () => {
          await db().update(schema.projects).set({ statuses: LIST.map((x) => (x.id === PLANNING ? { ...x, name: "Ready to ship" } : x)) }).where(eq(schema.projects.id, WEBSITE));
          await asked("start");
          expect((await notes())[0].parts).toEqual({ pre: "needs your approval to start Ready to ship", hl: "", post: "", ai: "1" });
        });

        it("tells nobody who turned the kind off", async () => {
          await db().update(schema.memberships).set({ profile: { notif: { approval: false } } }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
          const { id } = await asked("input");
          expect(await notes()).toEqual([]);
          expect(await requests(id)).toHaveLength(1);
        });

        const isRead = async () => {
          expect(await notes()).toMatchObject([{ recipientId: MEMBER, readAt: expect.any(Date) }]);
          expect(events).toContainEqual({ event: { type: "inbox", id: MEMBER, op: "upd" }, to: { userId: MEMBER } });
        };
        it.each<[Kind, Decision]>([["start", "approve"], ["start", "stop"], ["result", "approve"], ["result", "changes"], ["result", "stop"], ["input", "answer"], ["input", "stop"]])("a %s decided with %s marks its note read, whoever decided", async (kind, decision) => {
          const { request } = await asked(kind);
          expect((await notes())[0].readAt).toBeNull();
          await decide(request, decision, "Text", OWNER);
          await isRead();
        });
        it("so does cancelling the run", async () => {
          await cancel((await asked("result")).id, OWNER);
          await isRead();
        });
        it.each(changes)("so does %s", async (_what, name, body) => {
          await asked("result");
          await ok(OWNER, name, body());
          await isRead();
        });
        it("so does a move of the project to a place without the status, and the sweep", async () => {
          await asked("result");
          await db().update(schema.projects).set({ statuses: null }).where(eq(schema.projects.id, WEBSITE));
          await ok(OWNER, "project.move", { id: WEBSITE, spaceId: INTERNAL, folderId: null });
          await isRead();
          await db().delete(schema.notifications).where(eq(schema.notifications.workspaceId, WS));
          await db().update(schema.projects).set({ statuses: LIST }).where(eq(schema.projects.id, WEBSITE));
          await asked("result");
          await db().update(schema.projectWorkflows).set({ enabled: false });
          await sweepRuns(WS);
          await isRead();
        });
        it("leaves other notes unread, and sends nothing for one that was read", async () => {
          const { request } = await asked("result");
          await db().insert(schema.notifications).values({ id: createId(), workspaceId: WS, recipientId: MEMBER, kind: "task", taskId: PLAN, parts: {}, dedupeKey: "run-request:other" });
          await call(MEMBER, "inbox.mark", { ids: [(await notes())[0].id], read: true });
          events.length = 0;
          await decide(request, "stop");
          expect((await notes()).map((x) => !!x.readAt)).toEqual([true, false]);
          expect(events.filter((x) => x.event.type === "inbox")).toEqual([]);
        });
      });
    });

    describe("POST /api/runner/runs/:id/finish", () => {
      const token = `tskr_${"x".repeat(43)}`;
      beforeEach(() => {
        process.env.RUNNER_TOKEN_HASH = createHash("sha256").update(token).digest("hex");
        resetTokenLimits();
      });
      const auth = { authorization: `Bearer ${token}`, "x-lease-token": "lease" };
      const send = async (id: string, body: unknown, headers: Record<string, string> = auth) => {
        const res = await finishRoute.POST(new Request(`${ORIGIN}/api/runner/runs/${id}/finish`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
        return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as unknown };
      };

      it("answers the runner that holds the lease only", async () => {
        const id = await leased();
        expect(await send(id, completed(), { "x-lease-token": "lease" })).toMatchObject({ status: 401, body: { error: "invalid_token" } });
        expect(await send(id, completed(), { cookie: cookies[OWNER], "x-lease-token": "lease" })).toMatchObject({ status: 401 });
        for (const headers of [{ authorization: auth.authorization }, { ...auth, "x-lease-token": "other" }]) expect(await send(id, completed(), headers as Record<string, string>)).toMatchObject({ status: 409, body: { error: "lease_lost" } });
        for (const unknown of [createId(), "a\0b"]) expect(await send(unknown, completed())).toMatchObject({ status: 404, body: { error: "not_found" } });
        expect(await run(id)).toMatchObject({ state: "running" });
        expect(await send(id, completed())).toEqual({ status: 200, cache: "private, no-store", body: { state: "succeeded" } });
        delete process.env.RUNNER_TOKEN_HASH;
        expect((await send(id, completed())).status).toBe(404);
      });

      it("answers 400 to a body that doesn't match or is over 1 MiB, and saves nothing of it", async () => {
        const id = await leased();
        const sized = (bytes: number) => JSON.stringify(completed({ summary: "" })).replace('""', `"${"x".repeat(bytes - JSON.stringify(completed({ summary: "" })).length)}"`);
        expect(sized(1024 * 1024)).toHaveLength(1024 * 1024);
        for (const body of ["{", "null", { outcome: "nope" }, { outcome: "needs_input", summary: "", questions: [] }, sized(1024 * 1024 + 1)]) expect(await send(id, body)).toMatchObject({ status: 400, body: { error: "invalid" } });
        expect(await run(id)).toMatchObject({ state: "running" });
        // The cap cuts the text afterwards; NUL is dropped.
        expect((await send(id, sized(1024 * 1024))).status).toBe(200);
        expect(((await run(id)).result as { summary: string }).summary).toHaveLength(20_000);
        await db().delete(schema.aiRuns);
        const nul = await leased();
        expect((await send(nul, { ...asks, summary: "a\0b", questions: ["c\0d"] })).status).toBe(200);
        expect((await requests(nul))[0].payload).toEqual({ questions: ["cd"] });
      });

      it("logs ids and the state, neither text nor lease, also when it fails", async () => {
        const lines: string[] = [];
        for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
        const headers = { ...auth, "x-lease-token": "private-lease" };
        const id = await leased({ leaseToken: "private-lease" });
        await db().execute(sql`alter table comments add constraint runs_test_fail check (run_id is null) not valid`);
        try {
          expect(await send(id, completed(), headers)).toMatchObject({ status: 500, body: { error: "server_error" } });
        } finally {
          await db().execute(sql`alter table comments drop constraint runs_test_fail`);
        }
        // Nothing of the failed one stays, so the runner can send it again.
        expect(await run(id)).toMatchObject({ state: "running", result: null });
        expect((await send(id, completed(), headers)).status).toBe(200);
        vi.restoreAllMocks();
        expect(lines.join("\n")).toContain("23514");
        expect(lines.join("\n")).toContain('"succeeded"');
        expect(lines.join("\n")).toContain(id);
        expect(lines.join("\n")).not.toMatch(/secret|private-lease/i);
      });
    });
  });

  // P3-4: who can start, and which runner gets a repository run.
  describe("a project with a repository", () => {
    const URL = "https://github.com/acme/site";
    const repoStages = (over: Record<string, object> = {}) =>
      DEFAULT_STATUSES.map((s) => ({
        statusId: s.id,
        mode: s.id === "progress" || s.id === "review" ? "ai" : s.id === "blocked" ? "off_path" : "manual",
        instruction: "", approveBefore: false, approveAfter: false, model: null, limits: {},
        repoStep: s.id === "progress" ? "code" : s.id === "review" ? "review" : null,
        ...over[s.id],
      }));
    const repoBody = (project: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
      saveBody({ project: { ...saveBody().project, repoUrl: URL, ...project }, stages: repoStages(), ...over });
    const save = (project: Record<string, unknown> = {}, who = OWNER) => ok(who, "workflow.save", repoBody(project));
    const refused = async (who: string, name: string, body: unknown) => {
      const res = await call(who, name, body);
      return [res.status, res.body.error];
    };
    /** `null` is a runner that lists no repositories. */
    const claim = async (repos: string[] | null = ["Acme/Site"]) => (await claimRun({ version: "1", want: 1, login: { ok: true, endsAt: null }, usage: null, ...(repos && { repos }) })).run;
    const settings = async () => (await db().select().from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, WEBSITE)))[0];
    const one = async (taskId: string) => (await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.taskId, taskId)))[0];
    const guestIn = () => db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: WEBSITE, userId: GUEST, kind: "grant" });
    const change = (taskId: string, state: string) => db().update(schema.tasks).set({ repo: { state, url: `${URL}/pull/1` } }).where(eq(schema.tasks.id, taskId));
    /** A new task, moved by `who` into `status`. */
    async function moved(status: string, who = OWNER, over: Record<string, unknown> = {}) {
      const x = newTask({ status: "todo", ...over });
      await ok(OWNER, "task.create", x);
      await setStatus(x.id, status, who);
      return x.id;
    }

    beforeEach(async () => {
      await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
      await save();
      await db().delete(schema.aiRuns);
    });

    it.each([[OWNER, "queued"], [MANAGER, "queued"], [MEMBER, "awaiting_start"]])("a move by %s makes a run that is %s", async (who, state) => {
      const id = await moved("progress", who);
      expect(await one(id)).toMatchObject({ state, startedBy: who });
    });

    it("asks a manager or the owner to approve a member's start, and only they can", async () => {
      const id = await moved("progress", MEMBER, { pm: MEMBER, assignee: MEMBER });
      const [request] = await db().select().from(schema.aiRunRequests);
      expect(request).toMatchObject({ kind: "start", state: "pending" });
      const told = await db().select().from(schema.notifications).where(eq(schema.notifications.dedupeKey, `run-request:${request.id}`));
      expect(told.map((x) => x.recipientId)).toEqual([OWNER]);
      const decide = { requestId: request.id, decision: "approve", text: "" };
      expect(await refused(MEMBER, "run.decide", decide)).toEqual([403, "forbidden"]);
      await ok(MANAGER, "run.decide", decide);
      expect(await one(id)).toMatchObject({ state: "queued", startedBy: MANAGER });
    });

    it("a member's run.start and AI app wait too; a manager's don't", async () => {
      const id = await moved("progress");
      await db().delete(schema.aiRuns);
      await ok(MEMBER, "run.start", { taskId: id });
      expect(await one(id)).toMatchObject({ state: "awaiting_start", startedBy: MEMBER });
      expect((await db().select().from(schema.aiRunRequests)).map((x) => x.kind)).toEqual(["start"]);
      await db().delete(schema.aiRuns);
      await ok(MANAGER, "run.start", { taskId: id });
      expect(await one(id)).toMatchObject({ state: "queued", startedBy: MANAGER });

      const member = (await membershipFor(MEMBER, SLUG))!;
      const other = await moved("todo");
      await executeMutation(MUTATIONS["task.update"], { user: { id: MEMBER, email: "", name: "", image: null }, member: { ...member, via: "token" }, headers: new Headers() }, { id: other, patch: { status: "progress" } });
      expect(await one(other)).toMatchObject({ state: "awaiting_start", startedBy: MEMBER });
    });

    it("lets no member save the repository or the shell, or resume", async () => {
      expect(await refused(MEMBER, "workflow.save", repoBody({ shell: true }))).toEqual([403, "forbidden"]);
      expect(await refused(MEMBER, "workflow.resume", { projectId: WEBSITE })).toEqual([403, "forbidden"]);
      await save({ shell: true }, MANAGER);
      expect(await settings()).toMatchObject({ shell: true, repoUrl: URL });
    });

    it("wants one code stage, one review stage after it, Complete next and Blocked off the path", async () => {
      const bad: Record<string, object>[] = [
        { progress: { repoStep: null } },
        { review: { repoStep: null } },
        { progress: { repoStep: "review" }, review: { repoStep: "code" } },
        { review: { repoStep: "code" } },
        { progress: { mode: "manual" } },
        { blocked: { mode: "manual" } },
        { blocked: { mode: "ai" } },
      ];
      for (const over of bad) expect(await refused(OWNER, "workflow.save", repoBody({}, { stages: repoStages(over) })), JSON.stringify(over)).toEqual([409, "repo_stages"]);
      const late = [...DEFAULT_STATUSES.slice(0, -1), { id: "extra", name: "Extra", color: "#9CA3AF", group: "active" }, DEFAULT_STATUSES.at(-1)!];
      const stages = [...repoStages(), { ...repoStages()[0], statusId: "extra" }];
      expect(await refused(OWNER, "workflow.save", repoBody({}, { statuses: late, stages }))).toEqual([409, "repo_stages"]);
    });

    it("refuses an address that another project uses, in any case", async () => {
      expect(await refused(OWNER, "workflow.save", repoBody({ repoUrl: "https://github.com/ACME/Site" }, { projectId: STORE }))).toEqual([409, "repo_in_use"]);
    });

    it("cancels the project's runs when the repository changes, but not while a change is merging", async () => {
      const id = await moved("progress");
      await save({ shell: true });
      expect((await one(id)).state).toBe("queued");
      await change(id, "merging");
      expect(await refused(OWNER, "workflow.save", repoBody({ repoUrl: "https://github.com/acme/other" }))).toEqual([409, "repo_merging"]);
      expect((await one(id)).state).toBe("queued");
      await change(id, "open");
      await save({ repoUrl: "https://github.com/acme/other" });
      expect((await one(id)).state).toBe("canceled");
    });

    it("closes to guests: no start and no save while one can open it, and no run handed out", async () => {
      const id = await moved("progress");
      await guestIn();
      expect(await claim()).toBeNull();
      expect((await one(id)).state).toBe("queued");
      const later = await moved("progress");
      expect(await one(later)).toBeUndefined();
      expect(await refused(OWNER, "run.start", { taskId: later })).toEqual([409, "guest_access"]);
      expect(await refused(OWNER, "workflow.save", repoBody())).toEqual([409, "guest_access"]);
      await ok(OWNER, "workflow.save", repoBody({}, { enabled: false }));
      await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
      await save();
      await ok(OWNER, "run.start", { taskId: later });
      expect(await claim()).toMatchObject({ taskId: later });
    });

    it("can't approve a waiting start while a guest can open it", async () => {
      await moved("progress", MEMBER);
      await guestIn();
      const [request] = await db().select().from(schema.aiRunRequests);
      expect(await refused(OWNER, "run.decide", { requestId: request.id, decision: "approve", text: "" })).toEqual([409, "guest_access"]);
      await ok(OWNER, "run.decide", { requestId: request.id, decision: "stop", text: "" });
    });

    it("leaves what guests wrote and attached out of what Claude gets", async () => {
      const id = await moved("progress");
      for (const [authorId, text] of [[GUEST, "From outside"], [MEMBER, "From inside"]]) {
        await db().insert(schema.comments).values({ id: createId(), workspaceId: WS, taskId: id, authorId, html: `<p>${text}</p>`, text });
        const file = createId();
        await db().insert(schema.files).values({ id: file, workspaceId: WS, key: `ws/${file}`, name: `${text}.txt`, size: 1, mime: "text/plain", ownerType: "task", ownerId: id, uploadedBy: authorId });
      }
      const run = (await claim())!;
      // A removed guest has no membership left: only what a known person or Claude wrote counts.
      await db().delete(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, GUEST)));
      const file = createId();
      await db().insert(schema.files).values({ id: file, workspaceId: WS, key: `ws/${file}`, name: "Claude.txt", size: 1, mime: "text/plain", ownerType: "task", ownerId: id, runId: run.id });
      await db().insert(schema.comments).values({ id: createId(), workspaceId: WS, taskId: id, runId: run.id, html: "<p>From Claude</p>", text: "From Claude" });
      const got = await loadTaskForRun(run.id);
      expect(got.comments.map((x) => x.text)).toEqual(["From inside", "From Claude"]);
      expect(got.files.map((x) => x.name)).toEqual(["From inside.txt", "Claude.txt"]);
    });

    it.each(["changes", "answer"])("lets no member send a manager's run on with %s; stop stays open to them", async (decision) => {
      const id = await moved("progress");
      const old = await one(id);
      const [state, kind] = decision === "answer" ? ["awaiting_input", "input"] : ["awaiting_approval", "result"];
      await db().update(schema.aiRuns).set({ state }).where(eq(schema.aiRuns.id, old.id));
      const requestId = createId();
      await db().insert(schema.aiRunRequests).values({ id: requestId, runId: old.id, workspaceId: WS, kind });
      expect(await refused(MEMBER, "run.decide", { requestId, decision, text: "Do this instead" })).toEqual([403, "forbidden"]);
      expect(await one(id)).toMatchObject({ state });
      await ok(MEMBER, "run.decide", { requestId, decision: "stop", text: "" });
      expect(await one(id)).toMatchObject({ state: "canceled" });
    });

    it("lets a member approve a result, and the next stage waits for a manager", async () => {
      const id = await moved("progress");
      const old = await one(id);
      await db().update(schema.aiRuns).set({ state: "awaiting_approval" }).where(eq(schema.aiRuns.id, old.id));
      const requestId = createId();
      await db().insert(schema.aiRunRequests).values({ id: requestId, runId: old.id, workspaceId: WS, kind: "result" });
      await ok(MEMBER, "run.decide", { requestId, decision: "approve", text: "" });
      expect(await runs(id)).toEqual([["progress", "succeeded"], ["review", "awaiting_start"]]);
    });

    it("ends a demoted starter's run and makes the next one wait", async () => {
      const id = await moved("progress", MANAGER);
      const run = (await claim())!;
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      await db().update(schema.tasks).set({ repo: { state: "open", n: 1, number: 1, url: `${URL}/pull/1`, runId: run.id } }).where(eq(schema.tasks.id, id));
      await finishRun(run.id, run.lease, { outcome: "completed", summary: "Done", files: [] });
      expect((await runs(id)).at(-1)).toEqual(["review", "awaiting_start"]);
    });

    it.each(["demoted", "removed"])("hands no queued run out once its starter is %s", async (how) => {
      const id = await moved("progress", MANAGER);
      const theirs = and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER));
      if (how === "removed") await db().delete(schema.memberships).where(theirs);
      else await db().update(schema.memberships).set({ role: "member" }).where(theirs);
      expect(await claim()).toBeNull();
      expect((await one(id)).state).toBe("queued");
    });

    it("starts afresh on a retry once the repository is another", async () => {
      const id = await moved("progress");
      const first = (await claim())!;
      await saveEvents(first.id, first.lease, { events: [], sessionId: "old-session" });
      await save({ repoUrl: "https://github.com/acme/other" });
      // The canceled run's lease would keep its task from the next claim until it ends.
      await db().update(schema.aiRuns).set({ leaseUntil: null }).where(eq(schema.aiRuns.id, first.id));
      await ok(OWNER, "run.start", { taskId: id });
      expect(await claim(["acme/other"])).toMatchObject({ taskId: id, sessionId: null, next: { kind: "start" } });
    });

    it("lets statuses.set neither drop the review stage nor put a status before Complete", async () => {
      const set = (statuses: unknown) => ({ placeType: "project", placeId: WEBSITE, statuses });
      expect(await refused(OWNER, "statuses.set", set(without("review")))).toEqual([409, "repo_stages"]);
      const qa = [...DEFAULT_STATUSES.slice(0, -1), { id: "qa", name: "QA", color: "#9CA3AF", group: "active" }, DEFAULT_STATUSES.at(-1)!];
      expect(await refused(OWNER, "statuses.set", set(qa))).toEqual([409, "repo_stages"]);
      await ok(OWNER, "statuses.set", set(DEFAULT_STATUSES));
    });

    it("keeps a second review from a run whose lease ran out and may come back", async () => {
      const first = await moved("review");
      await moved("review");
      expect(await claim()).toMatchObject({ taskId: first });
      await db().update(schema.aiRuns).set({ state: "queued", leaseUntil: null, nextAt: new Date(Date.now() + 60_000) }).where(eq(schema.aiRuns.taskId, first));
      expect(await claim()).toBeNull();
    });

    it("hands one of two review runs to claims made at the same time", async () => {
      await moved("review");
      await moved("review");
      const got = await Promise.all([claim(), claim()]);
      expect(got.filter(Boolean)).toHaveLength(1);
    });

    it("lets one of two projects take an address saved at the same time", async () => {
      await workflow(STORE);
      const to = (projectId: string) => call(OWNER, "workflow.save", repoBody({ repoUrl: "https://github.com/acme/new" }, { projectId }));
      const got = await Promise.all([to(WEBSITE), to(STORE)]);
      expect(got.map((x) => x.status).sort()).toEqual([200, 409]);
      expect(got.find((x) => x.status === 409)!.body.error).toBe("repo_in_use");
    });

    it("refuses an address that a project of another workspace has", async () => {
      const other = "repo-ws-other";
      await db().insert(schema.workspaces).values({ id: other, slug: other, name: other, ownerId: OWNER });
      try {
        await db().insert(schema.spaces).values({ id: `${other}-s`, workspaceId: other, name: "S", position: 0 });
        await db().insert(schema.projects).values({ id: `${other}-p`, workspaceId: other, spaceId: `${other}-s`, name: "P", position: 0 });
        await db().insert(schema.projectWorkflows).values({ projectId: `${other}-p`, workspaceId: other, repoUrl: "https://github.com/acme/theirs" });
        expect(await refused(OWNER, "workflow.save", repoBody({ repoUrl: "https://github.com/Acme/Theirs" }))).toEqual([409, "repo_in_use"]);
      } finally {
        await deleteWorkspace(db(), other);
      }
    });

    it("leaves out a guest's comment on a task that was moved in", async () => {
      await workflow(STORE);
      const x = newTask({ status: "todo", projectId: STORE });
      await ok(OWNER, "task.create", x);
      await db().insert(schema.comments).values({ id: createId(), workspaceId: WS, taskId: x.id, authorId: GUEST, html: "<p>From outside</p>", text: "From outside" });
      await ok(OWNER, "task.move", { id: x.id, projectId: WEBSITE });
      await setStatus(x.id, "progress");
      expect((await loadTaskForRun((await claim())!.id)).comments).toEqual([]);
    });

    it("keeps what a person said for a member's retry, past the approval of its start", async () => {
      const id = await moved("progress");
      const old = await one(id);
      await db().update(schema.aiRuns).set({ state: "failed", startedAt: new Date(), config: { repo: { url: URL, step: "code" } } }).where(eq(schema.aiRuns.id, old.id));
      await db().insert(schema.aiRunRequests).values({ id: createId(), runId: old.id, workspaceId: WS, kind: "result", state: "changes", decidedBy: OWNER, decidedAt: new Date(), response: "Shorter" });
      await ok(MEMBER, "run.start", { taskId: id });
      const [request] = await db().select().from(schema.aiRunRequests).where(eq(schema.aiRunRequests.state, "pending"));
      await ok(OWNER, "run.decide", { requestId: request.id, decision: "approve", text: "" });
      expect((await claim())!.next).toEqual({ kind: "changes", text: "Shorter" });
    });

    it("gives a repository run only to a runner that lists the repository, and other runs to any", async () => {
      await workflow(STORE);
      const repo = await moved("progress");
      const plain = await moved("progress", OWNER, { projectId: STORE });
      expect(await claim(null)).toMatchObject({ taskId: plain, config: { shell: false } });
      expect(await claim(["acme/other"])).toBeNull();
      expect(await claim(null)).toBeNull();
      await save({ shell: true });
      expect(await claim()).toMatchObject({ taskId: repo, config: { shell: true, repo: { url: URL, step: "code" } } });
    });

    it("sets the repository, without a step, for a stage that has none", async () => {
      await ok(OWNER, "workflow.save", repoBody({}, { stages: repoStages({ todo: {}, done: {} }) }));
      await db().update(schema.workflowStages).set({ repoStep: null }).where(and(eq(schema.workflowStages.projectId, WEBSITE), eq(schema.workflowStages.statusId, "progress")));
      await moved("progress");
      expect((await claim())!.config.repo).toEqual({ url: URL, step: null });
    });

    it("hands out one review run of a repository at a time, and code runs meanwhile", async () => {
      const first = await moved("review");
      await moved("review");
      expect(await claim()).toMatchObject({ taskId: first });
      expect(await claim()).toBeNull();
      const code = await moved("progress");
      expect(await claim()).toMatchObject({ taskId: code });
      await db().update(schema.aiRuns).set({ state: "succeeded", leaseUntil: null }).where(eq(schema.aiRuns.taskId, first));
      expect(await claim()).toMatchObject({ config: { repo: { step: "review" } } });
    });

    it("starts no review while a change is merging, and no run of that task", async () => {
      const merging = await moved("progress");
      await change(merging, "merging");
      await moved("review");
      const code = await moved("progress");
      expect(await claim()).toMatchObject({ taskId: code });
      expect(await claim()).toBeNull();
      await change(merging, "live");
      expect(await claim()).toMatchObject({ taskId: merging });
    });

    it("hands nothing out while the queue is stopped, until it is resumed", async () => {
      await db().update(schema.projectWorkflows).set({ repoStopped: "A deploy failed", updatedAt: new Date(0) }).where(eq(schema.projectWorkflows.projectId, WEBSITE));
      const id = await moved("progress");
      expect(await claim()).toBeNull();
      await save();
      expect((await settings()).repoStopped).toBe("A deploy failed");
      await db().update(schema.projectWorkflows).set({ updatedAt: new Date(0) }).where(eq(schema.projectWorkflows.projectId, WEBSITE));
      await ok(MANAGER, "workflow.resume", { projectId: WEBSITE });
      expect(await settings()).toMatchObject({ repoStopped: null });
      expect((await settings()).updatedAt.getTime()).toBeGreaterThan(0);
      expect(await claim()).toMatchObject({ taskId: id });
    });

    it("takes the shell from a run when it was turned off between two claims", async () => {
      await save({ shell: true });
      await moved("progress");
      const first = (await claim())!;
      expect(first.config.shell).toBe(true);
      await finishRun(first.id, first.lease, { outcome: "paused" });
      await save({ shell: false });
      expect(await claim()).toMatchObject({ id: first.id, config: { shell: false, repo: { url: URL, step: "code" } } });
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
