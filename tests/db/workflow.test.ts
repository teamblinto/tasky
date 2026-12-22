// The AI workflow tables (migration 0008) against real Postgres: the rules
// the database itself keeps, whatever the code above it does.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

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
  afterAll(() => closePool());

  it.each(ACTIVE)("refuses a second active run for a task while one is %s", async (state) => {
    await addRun({ state });
    await expect(addRun()).rejects.toMatchObject(violates("ai_runs_one_active_per_task"));
  });

  it.each(["succeeded", "failed", "canceled"])("allows a new run once the last one %s", async (state) => {
    await addRun({ state });
    await addRun();
    expect(await db().select().from(schema.aiRuns)).toHaveLength(2);
  });

  it("refuses shell together with open network, and allows each alone", async () => {
    const save = (shell: boolean, network: string) =>
      db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: SEED_WORKSPACE_ID, shell, network }).onConflictDoUpdate({ target: schema.projectWorkflows.projectId, set: { shell, network } });
    await save(true, "restricted");
    await save(false, "open");
    await expect(save(true, "open")).rejects.toMatchObject(violates("project_workflows_check"));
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
