// The AI workflow tables (migration 0008) against real Postgres: the rules
// the database itself keeps, whatever the code above it does.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import { DEFAULT_STATUSES } from "@/lib/tasks";
import { defaultStages, type Workflow } from "@/lib/workflow";
import type { Routed } from "@/server/events";
import type { Snapshot } from "@/server/snapshot";
import type { TaskDetail } from "@/lib/taskDetail";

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
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const workflowRoute = await import("@/app/api/w/[ws]/projects/[id]/workflow/route");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const taskRoute = await import("@/app/api/w/[ws]/tasks/[id]/route");
const tasksRoute = await import("@/app/api/w/[ws]/tasks/route");

const db = () => getDb();
const WEBSITE = "r4x8b3nf6a";
const OWNER = "demo-omar";
const PLAN = "k3m9x2qa7d";
const ACTIVE = ["awaiting_start", "queued", "running", "awaiting_input", "awaiting_approval"];

async function addRun(over: Partial<typeof schema.aiRuns.$inferInsert> = {}): Promise<string> {
  const id = createId();
  await db().insert(schema.aiRuns).values({ id, workspaceId: SEED_WORKSPACE_ID, projectId: WEBSITE, taskId: PLAN, statusId: "progress", state: "queued", startedBy: OWNER, ...over });
  return id;
}
const addRequest = (runId: string, over: Partial<typeof schema.aiRunRequests.$inferInsert> = {}) =>
  db().insert(schema.aiRunRequests).values({ id: createId(), runId, workspaceId: SEED_WORKSPACE_ID, kind: "result", ...over });
const violates = (constraint: string) => ({ cause: { constraint } });

describe.skipIf(!hasDb)("AI workflow tables", () => {
  const seedWorkspace = async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
  };
  beforeAll(seedWorkspace, 60_000);
  beforeEach(async () => {
    await db().delete(schema.aiRuns);
    await db().delete(schema.projectWorkflows);
  });

  it.each(ACTIVE)("refuses a second active run for a task while one is %s", async (state) => {
    await addRun({ state });
    await expect(addRun()).rejects.toMatchObject(violates("ai_runs_one_active_per_task"));
  });

  it.each(["succeeded", "failed", "canceled"])("allows a new run once the last one %s", async (state) => {
    await addRun({ state });
    await addRun();
    expect(await db().select().from(schema.aiRuns)).toHaveLength(2);
  });

  it("allows a shell with open network, and keeps a repository's step, stop and change", async () => {
    await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: SEED_WORKSPACE_ID, shell: true, network: "open", repoStopped: "Reverted" });
    await db().insert(schema.workflowStages).values({ projectId: WEBSITE, statusId: "progress", workspaceId: SEED_WORKSPACE_ID, mode: "ai", repoStep: "code" });
    await db().update(schema.tasks).set({ repo: { state: "open", n: 1 } }).where(eq(schema.tasks.id, PLAN));
    expect(await db().select().from(schema.projectWorkflows)).toMatchObject([{ repoStopped: "Reverted" }]);
    expect(await db().select().from(schema.workflowStages)).toMatchObject([{ repoStep: "code" }]);
    expect((await db().select().from(schema.tasks).where(eq(schema.tasks.id, PLAN)))[0].repo).toEqual({ state: "open", n: 1 });
    await db().update(schema.tasks).set({ repo: null }).where(eq(schema.tasks.id, PLAN));
  });

  it("refuses a second pending request for a run, and allows one after a decision", async () => {
    const run = await addRun({ state: "awaiting_approval" });
    await addRequest(run);
    await expect(addRequest(run)).rejects.toMatchObject(violates("ai_run_requests_one_pending"));
    await db().update(schema.aiRunRequests).set({ state: "changes", decidedBy: OWNER, decidedAt: new Date() });
    await addRequest(run);
    expect(await db().select().from(schema.aiRunRequests)).toHaveLength(2);
  });

  it("removes a project's workflow, stages, runs, events and requests with its row", async () => {
    const [website] = await db().select().from(schema.projects).where(eq(schema.projects.id, WEBSITE));
    const projectId = createId();
    await db().insert(schema.projects).values({ ...website, id: projectId, name: "Short-lived" });
    await db().insert(schema.projectWorkflows).values({ projectId, workspaceId: SEED_WORKSPACE_ID });
    await db().insert(schema.workflowStages).values({ projectId, statusId: "progress", workspaceId: SEED_WORKSPACE_ID, mode: "ai" });
    // The task has moved to Website since: tasks block deleting their project, a run left behind must not.
    const run = await addRun({ projectId });
    await db().insert(schema.aiRunEvents).values({ runId: run, seq: 1, kind: "text", payload: {} });
    await addRequest(run);

    await db().delete(schema.projects).where(eq(schema.projects.id, projectId));
    for (const table of [schema.projectWorkflows, schema.workflowStages, schema.aiRuns, schema.aiRunEvents, schema.aiRunRequests]) expect(await db().select().from(table)).toEqual([]);
  });

  it("removes a task's runs with it, then a workspace's, and keeps the task's file row for the purge job", async () => {
    const fill = async (taskId: string) => {
      const run = await addRun({ taskId });
      const at = { workspaceId: SEED_WORKSPACE_ID, taskId, runId: run };
      await db().insert(schema.aiRunEvents).values({ runId: run, seq: 1, kind: "text", payload: {} });
      await addRequest(run);
      await db().insert(schema.comments).values({ ...at, id: createId(), html: "Done" });
      await db().insert(schema.activity).values({ ...at, id: createId(), type: "status", at: new Date() });
      const file = createId();
      await db().insert(schema.files).values({ id: file, workspaceId: SEED_WORKSPACE_ID, key: `ws/${file}`, name: "a.txt", size: 1, mime: "text/plain", ownerType: "task", ownerId: taskId, runId: run });
      return file;
    };
    const taskId = createId();
    await db().insert(schema.tasks).values({ id: taskId, workspaceId: SEED_WORKSPACE_ID, projectId: WEBSITE, name: "Short-lived", status: "progress", priority: "Normal" });
    const file = await fill(taskId);

    await db().delete(schema.tasks).where(eq(schema.tasks.id, taskId));
    for (const table of [schema.aiRuns, schema.aiRunEvents, schema.aiRunRequests]) expect(await db().select().from(table)).toEqual([]);
    for (const table of [schema.comments, schema.activity]) expect(await db().select().from(table).where(eq(table.taskId, taskId))).toEqual([]);
    expect(await db().select().from(schema.files).where(eq(schema.files.id, file))).toMatchObject([{ ownerId: taskId, runId: null }]);

    await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: SEED_WORKSPACE_ID });
    await db().insert(schema.workflowStages).values({ projectId: WEBSITE, statusId: "progress", workspaceId: SEED_WORKSPACE_ID });
    await fill(PLAN);
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    for (const table of [schema.projectWorkflows, schema.workflowStages, schema.aiRuns, schema.aiRunEvents, schema.aiRunRequests]) expect(await db().select().from(table)).toEqual([]);
    await seedWorkspace();
  }, 60_000);

  it("keeps a run's comment when the run goes", async () => {
    const run = await addRun({ state: "succeeded" });
    const id = createId();
    await db().insert(schema.comments).values({ id, workspaceId: SEED_WORKSPACE_ID, taskId: PLAN, authorId: OWNER, html: "Done", runId: run });
    await db().delete(schema.aiRuns).where(eq(schema.aiRuns.id, run));
    expect((await db().select().from(schema.comments).where(eq(schema.comments.id, id)))[0]).toMatchObject({ html: "Done", runId: null });
  });
});

const SLUG = "noor-studio";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const OUTSIDER = "wf-outsider";
const OTHER_WS = "wf-other-ws";

describe.skipIf(!hasDb)("workflow.save and the workflow read", () => {
  const events: Routed[] = [];
  const cookies: Record<string, string> = {};

  async function cookieFor(userId: string): Promise<string> {
    const ctx = await getAuth().$context;
    const session = await ctx.internalAdapter.createSession(userId);
    if (!session) throw new Error(`no session for ${userId}`);
    return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
  }
  async function call(who: string, name: string, body: unknown, ws = SLUG) {
    const res = await mutationRoute.POST(
      new Request(`${ORIGIN}/api/w/${ws}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ ws, name }) },
    );
    return { status: res.status, body: (await res.json()) as { ok?: boolean; result?: unknown; error?: string } };
  }
  const read = (who: string | null, id = WEBSITE, ws = SLUG) =>
    workflowRoute.GET(new Request(`${ORIGIN}/api/w/${ws}/projects/${id}/workflow`, { headers: who ? { cookie: cookies[who] } : {} }), { params: Promise.resolve({ ws, id }) });
  const workflow = async () => ((await (await read(OWNER)).json()) as { workflow: Workflow | null }).workflow;

  const PLANNING = { id: "plan", name: "Plan", color: "#9CA3AF", group: "active" as const };
  const statuses = [DEFAULT_STATUSES[0], PLANNING, ...DEFAULT_STATUSES.slice(1)];
  const stages = (ai = false) => defaultStages(statuses, ai);
  const body = (over: Record<string, unknown> = {}) => ({
    projectId: WEBSITE,
    enabled: true,
    statuses,
    project: { instruction: "Secret brief", model: null, dailyRunLimit: 20, shell: false, network: "restricted", repoUrl: null },
    stages: stages(),
    ...over,
  });
  const save = (over: Record<string, unknown> = {}, who = OWNER) => call(who, "workflow.save", body(over));
  const setStatuses = (list: unknown) => call(OWNER, "statuses.set", { placeType: "project", placeId: WEBSITE, statuses: list });
  const stageIds = async () => (await db().select().from(schema.workflowStages).orderBy(asc(schema.workflowStages.statusId))).map((s) => s.statusId);
  const task = async (id = PLAN) => (await db().select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0];
  const listsAround = async () => {
    const [p] = await db().select().from(schema.projects).where(eq(schema.projects.id, WEBSITE));
    const [space] = await db().select({ s: schema.spaces.statuses }).from(schema.spaces).where(eq(schema.spaces.id, p.spaceId));
    const [ws] = await db().select({ s: schema.workspaces.statuses }).from(schema.workspaces).where(eq(schema.workspaces.id, SEED_WORKSPACE_ID));
    return { space: space.s, workspace: ws.s };
  };

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await db().delete(schema.workspaces).where(eq(schema.workspaces.id, OTHER_WS));
    await db().delete(schema.user).where(eq(schema.user.id, OUTSIDER));
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
    await db().insert(schema.user).values({ id: OUTSIDER, name: "Out Sider", email: "outsider@example.com", emailVerified: true });
    await db().insert(schema.workspaces).values({ id: OTHER_WS, slug: OTHER_WS, name: "Other", ownerId: OUTSIDER, timezone: "UTC" });
    await db().insert(schema.memberships).values({ workspaceId: OTHER_WS, email: "outsider@example.com", userId: OUTSIDER, role: "owner", status: "active" });
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST, OUTSIDER]) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  });
  afterAll(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    setPublisher(undefined);
    await db().delete(schema.workspaces).where(eq(schema.workspaces.id, OTHER_WS));
    await db().delete(schema.user).where(eq(schema.user.id, OUTSIDER));
    await closePool();
  });

  it.each([OWNER, MANAGER])("lets %s save and read it back, without touching the parents' lists", async (who) => {
    const before = await listsAround();
    expect(await (await read(who)).json()).toEqual({ workflow: null });
    expect(await save({}, who)).toMatchObject({ status: 200, body: { ok: true, result: {} } });
    const res = await read(who);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const { workflow: saved } = (await res.json()) as { workflow: Workflow };
    expect(saved.enabled).toBe(true);
    expect(saved.project).toEqual(body().project);
    const byId = (a: { statusId: string }, b: { statusId: string }) => a.statusId.localeCompare(b.statusId);
    expect([...saved.stages].sort(byId)).toEqual([...stages()].sort(byId));
    const [p] = await db().select().from(schema.projects).where(eq(schema.projects.id, WEBSITE));
    expect((p.statuses as { id: string }[]).map((s) => s.id)).toEqual(statuses.map((s) => s.id));
    expect(await listsAround()).toEqual(before);
    expect(events.map((e) => [e.event.type, e.event.id, e.event.op])).toContainEqual(["project", WEBSITE, "upd"]);
  });

  it.each([MEMBER, GUEST])("refuses %s the save with 403 and the read with 404", async (who) => {
    await save();
    expect((await save({ enabled: false }, who)).status).toBe(403);
    expect((await read(who)).status).toBe(404);
    expect((await workflow())?.enabled).toBe(true);
  });

  it("refuses people outside the workspace, a manager taken off the project, and no session", async () => {
    await save();
    expect((await save({}, OUTSIDER)).status).toBe(403);
    expect((await read(OUTSIDER)).status).toBe(403);
    // Another workspace's owner, naming this project through their own workspace.
    expect((await call(OUTSIDER, "workflow.save", body(), OTHER_WS)).status).toBe(403);
    expect((await read(OUTSIDER, WEBSITE, OTHER_WS)).status).toBe(404);
    expect((await read(null)).status).toBe(401);
    await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: WEBSITE, userId: MANAGER, kind: "revoke" });
    expect((await save({}, MANAGER)).status).toBe(403);
    expect((await read(MANAGER)).status).toBe(404);
  });

  it("sends a removed status's tasks to To Do and drops its row; renaming and reordering keep tasks", async () => {
    await save();
    await db().update(schema.tasks).set({ status: "plan" }).where(eq(schema.tasks.id, PLAN));
    const renamed = [statuses[0], ...statuses.slice(2, -1), { ...PLANNING, name: "Thinking" }, statuses.at(-1)!];
    expect((await save({ statuses: renamed })).status).toBe(200);
    expect((await task()).status).toBe("plan");
    events.length = 0;
    const without = statuses.filter((s) => s.id !== "plan");
    expect((await save({ statuses: without, stages: stages().filter((s) => s.statusId !== "plan") })).status).toBe(200);
    expect((await task()).status).toBe("todo");
    expect(await stageIds()).not.toContain("plan");
    expect(events.map((e) => [e.event.type, e.event.id])).toContainEqual(["task", PLAN]);
  });

  it("keeps everything when turned off", async () => {
    await save();
    await save({ enabled: false });
    expect(await workflow()).toMatchObject({ enabled: false, project: { instruction: "Secret brief" } });
    expect(await stageIds()).toHaveLength(statuses.length);
  });

  it("refuses a bad list or stages with 400, and writes nothing", async () => {
    const stage = stages()[1];
    const ai = (id: string) => stages().map((s) => (s.statusId === id ? { ...s, mode: "ai" } : s));
    for (const bad of [
      { statuses: statuses.filter((s) => s.id !== "todo"), stages: [] },
      { statuses: [...statuses, PLANNING] },
      { stages: [{ ...stage, statusId: "nope" }] },
      { stages: [stage, stage] },
      { stages: ai("todo") },
      { stages: ai("done") },
      { stages: stages().map((s) => (s.statusId === "todo" ? { ...s, mode: "off_path" } : s)) },
    ]) {
      expect(await save(bad), JSON.stringify(bad)).toMatchObject({ status: 400, body: { error: "invalid" } });
    }
    expect(await workflow()).toBeNull();
  });

  it("gives a body over the limit its normal error", async () => {
    const big = stages().map((s) => ({ ...s, instruction: "x".repeat(20_000) }));
    const many = Array.from({ length: 14 }, (_, i) => ({ ...big[0], statusId: `s${i}` }));
    expect(await save({ stages: many })).toMatchObject({ status: 413, body: { error: "too_large" } });
  });

  it("refuses a new AI stage with 409 while the runner isn't set up, and keeps the ones already there", async () => {
    expect(await save({ stages: stages(true) })).toMatchObject({ status: 409, body: { error: "runner_off" } });
    expect(await workflow()).toBeNull();
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    expect((await save({ stages: stages(true) })).status).toBe(200);
    delete process.env.RUNNER_TOKEN_HASH;
    expect((await save({ stages: stages(true), enabled: false })).status).toBe(200);
    const more = stages(true).map((s) => (s.statusId === "blocked" ? { ...s, mode: "ai" } : s));
    expect(await save({ stages: more })).toMatchObject({ status: 409, body: { error: "runner_off" } });
  });

  it("audits the save with modes and counts, never the instructions", async () => {
    await save();
    const [row] = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "workflow.save"), eq(schema.auditLog.workspaceId, SEED_WORKSPACE_ID)));
    expect(row).toMatchObject({ actorId: OWNER, targetType: "project", targetId: WEBSITE, details: { enabled: true, statuses: statuses.length, modes: { manual: 5, off_path: 1 }, reset: 0 } });
    expect(JSON.stringify(row)).not.toMatch(/Secret brief|Restate the goal/);
  });

  it("refuses statuses.set null only while the workflow is on, and drops the rows of removed statuses", async () => {
    await save();
    expect(await setStatuses(null)).toMatchObject({ status: 409, body: { error: "workflow_on" } });
    expect((await setStatuses(statuses.filter((s) => s.id !== "plan"))).status).toBe(200);
    expect(await stageIds()).toEqual(["blocked", "done", "progress", "review", "todo"]);
    await save({ enabled: false });
    expect((await setStatuses(null)).status).toBe(200);
  });

  // A status that goes takes its stage with it, on or off: a stale row would
  // come back in the read and give its settings to a later status of that id.
  const readBack = async () => (await workflow())!.stages.map((s) => s.statusId).sort();
  const without = (id: string) => statuses.filter((s) => s.id !== id);
  const offWithOwnList = async () => {
    expect((await save()).status).toBe(200);
    expect((await save({ enabled: false })).status).toBe(200);
  };

  it("drops the row of a status removed while off, so what it reads saves again", async () => {
    await offWithOwnList();
    expect((await setStatuses(without("plan"))).status).toBe(200);
    expect(await readBack()).not.toContain("plan");
    expect((await save({ statuses: without("plan"), stages: (await workflow())!.stages })).status).toBe(200);
  });

  it("drops rows when an inherited list loses a status", async () => {
    await offWithOwnList();
    expect((await setStatuses(null)).status).toBe(200);
    expect(await readBack()).toEqual(["blocked", "done", "progress", "review", "todo"]);
    const [p] = await db().select().from(schema.projects).where(eq(schema.projects.id, WEBSITE));
    expect((await call(OWNER, "statuses.set", { placeType: "space", placeId: p.spaceId, statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") })).status).toBe(200);
    expect(await readBack()).toEqual(["blocked", "done", "progress", "todo"]);
  });

  it("drops rows when a project moves to a folder whose list lacks them", async () => {
    await offWithOwnList();
    expect((await setStatuses(null)).status).toBe(200);
    const folderId = "f5c2j8wn3b";
    const [folder] = await db().select().from(schema.folders).where(eq(schema.folders.id, folderId));
    await db().update(schema.folders).set({ statuses: DEFAULT_STATUSES.filter((s) => s.id !== "review") }).where(eq(schema.folders.id, folderId));
    await db().update(schema.projects).set({ folderId: null }).where(eq(schema.projects.id, WEBSITE));
    expect((await call(OWNER, "project.move", { id: WEBSITE, spaceId: folder.spaceId, folderId })).status).toBe(200);
    expect(await readBack()).toEqual(["blocked", "done", "progress", "todo"]);
  });

  it("gives a re-added status id none of its old settings", async () => {
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    expect((await save({ stages: stages(true) })).status).toBe(200);
    expect((await save({ stages: stages(true), enabled: false })).status).toBe(200);
    delete process.env.RUNNER_TOKEN_HASH;
    await setStatuses(without("plan"));
    await setStatuses(statuses);
    expect(await readBack()).not.toContain("plan");
    expect(await save({ stages: stages(true) })).toMatchObject({ status: 409, body: { error: "runner_off" } });
  });

  it("resets no task outside the saved project", async () => {
    const [other] = await db().select().from(schema.tasks).where(and(eq(schema.tasks.projectId, "10r4763hh0"), eq(schema.tasks.workspaceId, SEED_WORKSPACE_ID)));
    await db().update(schema.tasks).set({ status: "elsewhere" }).where(eq(schema.tasks.id, other.id));
    expect((await save()).status).toBe(200);
    expect((await task(other.id)).status).toBe("elsewhere");
  });

  const get = async <T,>(who: string, route: { GET: (r: Request, c: never) => Promise<Response> }, path: string, params: Record<string, string> = {}) => {
    const res = await route.GET(new Request(`${ORIGIN}/api/w/${SLUG}/${path}`, { headers: { cookie: cookies[who] } }), { params: Promise.resolve({ ws: SLUG, ...params }) } as never);
    return { status: res.status, text: await res.clone().text(), body: (await res.json()) as T };
  };
  const snapshot = (who: string, query = "") => get<Snapshot>(who, snapshotRoute, `snapshot${query}`);
  const detail = (who: string, id = PLAN) => get<{ detail?: TaskDetail }>(who, taskRoute, `tasks/${id}`, { id });
  const websiteOf = (s: Snapshot) => s.projects.find((p) => p.id === WEBSITE)!;
  const runnerOn = () => (process.env.RUNNER_TOKEN_HASH = "a".repeat(64));
  const secretStages = () => stages(true).map((s) => ({ ...s, instruction: s.mode === "manual" ? "" : "Secret step" }));

  it("sends stage modes but never instructions; a project without a workflow gets null", async () => {
    const before = (await snapshot(OWNER)).body;
    expect(before.projects.map((p) => p.workflow)).toEqual(before.projects.map(() => null));
    expect(before.aiRunner).toBeNull();
    runnerOn();
    expect((await save({ stages: secretStages() })).status).toBe(200);
    for (const who of [OWNER, MANAGER, MEMBER, GUEST]) {
      const s = await snapshot(who);
      expect(websiteOf(s.body).workflow).toEqual({ enabled: true, stages: { plan: "ai", progress: "ai", review: "ai", blocked: "off_path" } });
      expect(s.text).not.toContain("Secret");
      const places = await snapshot(who, "?only=places");
      expect(websiteOf(places.body).workflow).toEqual(websiteOf(s.body).workflow);
      expect(places.text).not.toContain("Secret");
    }
    await save({ enabled: false, stages: stages(true).map((s) => ({ ...s, mode: "manual" as const })) });
    expect(websiteOf((await snapshot(OWNER)).body).workflow).toEqual({ enabled: false, stages: {} });
  });

  it("reports the runner: offline until it reports, null for guests and without a runner", async () => {
    runnerOn();
    expect((await snapshot(MEMBER)).body.aiRunner).toEqual({ state: "offline", until: null, usage: [] });
    const usage = [{ window: "five_hour", percent: 90, resetsAt: "2030-01-01T14:00:00.000Z" }];
    await db().insert(schema.aiRunnerStatus).values({ lastSeen: new Date(), state: "limit", usage, pausedUntil: new Date("2030-01-01T14:00:00Z") });
    try {
      expect((await snapshot(MEMBER)).body.aiRunner).toEqual({ state: "limit", until: "2030-01-01T14:00:00.000Z", usage });
      expect((await snapshot(GUEST)).body.aiRunner).toBeNull();
      delete process.env.RUNNER_TOKEN_HASH;
      expect((await snapshot(OWNER)).body.aiRunner).toBeNull();
    } finally {
      await db().delete(schema.aiRunnerStatus);
    }
  });

  it("gives a task the newest run of its current stage only, and no key once that one succeeded", async () => {
    const run = async () => (await snapshot(OWNER)).body.tasks[PLAN].run;
    const at = (m: number) => new Date(Date.UTC(2030, 0, 1, 0, m));
    await db().update(schema.tasks).set({ status: "progress" }).where(eq(schema.tasks.id, PLAN));
    await addRun({ statusId: "review", createdAt: at(9) });
    expect(Object.keys((await snapshot(OWNER)).body.tasks[PLAN])).not.toContain("run");
    await db().delete(schema.aiRuns);
    await addRun({ state: "failed", createdAt: at(1) });
    const queued = await addRun({ state: "queued", waitReason: "retry", nextAt: at(30), createdAt: at(2) });
    expect(await run()).toEqual({ id: queued, state: "queued", wait: "retry", until: at(30).toISOString() });
    const byIds = await get<{ tasks: Snapshot["tasks"] }>(OWNER, tasksRoute, `tasks?ids=${PLAN}`);
    expect(byIds.body.tasks[PLAN].run?.id).toBe(queued);
    // Cancelling leaves wait_reason on the row; only a queued run is waiting.
    await db().update(schema.aiRuns).set({ state: "canceled" }).where(eq(schema.aiRuns.id, queued));
    expect(await run()).toEqual({ id: queued, state: "canceled", wait: null, until: null });
    await db().update(schema.aiRuns).set({ state: "running", waitReason: null }).where(eq(schema.aiRuns.id, queued));
    expect(await run()).toEqual({ id: queued, state: "running", wait: null, until: null });
    await db().update(schema.aiRuns).set({ state: "succeeded" }).where(eq(schema.aiRuns.id, queued));
    expect(await run()).toBeUndefined();
  });

  it("lists a task's runs newest first, at most 50", async () => {
    expect((await detail(OWNER)).body.detail!.runs).toEqual([]);
    const ids: string[] = [];
    for (let i = 0; i < 51; i++) ids.push(await addRun({ state: "canceled", createdAt: new Date(Date.UTC(2030, 0, 1, 0, i)) }));
    const runs = (await detail(GUEST)).body.detail!.runs;
    expect(runs).toHaveLength(50);
    expect(runs[0]).toEqual({ id: ids[50], statusId: "progress", state: "canceled", startedBy: OWNER, createdAt: Date.UTC(2030, 0, 1, 0, 50) });
    expect(runs.at(-1)!.id).toBe(ids[1]);
  });

  it("sends nothing of a project's workflow or runs to people who can't open it", async () => {
    runnerOn();
    await save({ stages: secretStages() });
    const run = await addRun();
    await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: WEBSITE, userId: MEMBER, kind: "revoke" });
    await db().delete(schema.placeAccess).where(and(eq(schema.placeAccess.placeId, WEBSITE), eq(schema.placeAccess.userId, GUEST)));
    for (const who of [MEMBER, GUEST]) {
      const s = await snapshot(who);
      expect(s.body.projects.some((p) => p.id === WEBSITE)).toBe(false);
      expect(s.body.projects.filter((p) => p.workflow)).toEqual([]);
      expect(s.text).not.toContain(run);
      expect((await get<{ tasks: Snapshot["tasks"] }>(who, tasksRoute, `tasks?ids=${PLAN}`)).body.tasks).toEqual({});
      expect((await detail(who)).status).toBe(404);
    }
  });
});
