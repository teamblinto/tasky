// When a task's AI run starts and is cancelled, as the task's stage or the
// project's workflow changes (docs/ai-workflow-implementation-plan.md P1-9).
//
// Lock order: the place rows a change writes (space, folder, project), the
// workspace, the projects' workflows, the task rows in `seq` order, then the
// runs in their tasks' order. Whatever may start a run holds the workflow
// first (`holdWorkflow`), and whatever takes a stage away locks it
// (`lockWorkflows`), so neither misses what the other is about to commit.
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import type { Task } from "../lib/tasks.ts";
import { ACTIVE_STATES } from "../lib/workflow.ts";
import { publish, type Routed } from "./events.ts";
import type { Emit, Tx } from "./mutation.ts";
import type { Role } from "./policy.ts";
import { runnerConfigured } from "./runnerConfig.ts";

const r = schema.aiRuns;
const t = schema.tasks;
const p = schema.projectWorkflows;
const g = schema.workflowStages;

/**
 * Keeps a project's workflow, and its workspace, as they are until commit.
 * For a change that may start a run: call it before anything is read, so the
 * change sees what was committed while it waited.
 *
 * It locks the workflow before the workspace, the reverse of the order above.
 * That is harmless while nobody who holds the workspace `for update` (deleting
 * it, settings saves) waits for a workflow.
 */
export async function holdWorkflow(tx: Tx, workspaceId: string, projectId: string | SQL): Promise<void> {
  if (!runnerConfigured()) return;
  await tx
    .select({ id: p.projectId })
    .from(p)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, p.workspaceId))
    .where(and(eq(p.projectId, projectId), eq(p.workspaceId, workspaceId)))
    .for("key share");
}

/** Keeps the workspace from being deleted until commit. Deleting it waits for runs, so whoever takes a run needs this first. */
export async function holdWorkspace(tx: Tx, workspaceId: string): Promise<void> {
  await tx.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)).for("key share");
}

/** Waits for whoever holds these projects' workflows, and keeps others out until commit. Call it after writing place rows and before locking tasks. */
export async function lockWorkflows(tx: Tx, workspaceId: string, projectIds: string[]): Promise<void> {
  await holdWorkspace(tx, workspaceId);
  await tx.select({ id: p.projectId }).from(p).where(inArray(p.projectId, projectIds)).orderBy(asc(p.projectId)).for("update");
}

/**
 * Cancels the active runs that match `where` (it may name the run's task too)
 * and their pending requests. The lease stays: the runner still has to stop
 * its process. Emits: task upd and run upd. Returns the cancelled runs.
 */
export async function cancelRuns(tx: Tx, emit: Emit, where: SQL | undefined): Promise<{ id: string; taskId: string }[]> {
  const runs = await tx
    .select({ id: r.id, taskId: r.taskId, projectId: t.projectId })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .where(and(inArray(r.state, [...ACTIVE_STATES]), where))
    .orderBy(asc(t.seq))
    .for("no key update", { of: r });
  if (!runs.length) return [];
  const ids = runs.map((x) => x.id);
  await tx.update(r).set({ state: "canceled", finishedAt: new Date() }).where(inArray(r.id, ids));
  await tx.update(schema.aiRunRequests).set({ state: "canceled" }).where(and(inArray(schema.aiRunRequests.runId, ids), eq(schema.aiRunRequests.state, "pending")));
  for (const x of runs) {
    const to = { places: [{ type: "project" as const, id: x.projectId }] };
    emit({ type: "task", id: x.taskId, op: "upd" }, to);
    emit({ type: "run", id: x.id, op: "upd" }, to);
  }
  return runs.map(({ id, taskId }) => ({ id, taskId }));
}

/**
 * Call after a task's status, project or parent was written, with the task row
 * locked: cancels the run of the stage it left, then starts one when it just
 * entered an AI stage (`start` false: never). The caller emits the task's event.
 */
export async function runsAfterStatus(
  tx: Tx,
  emit: Emit,
  { workspaceId, before, after, by, start }: { workspaceId: string; before: Task | null; after: Task; by: { userId: string; role: Role }; start: boolean },
): Promise<void> {
  if (before && before.status === after.status && before.projectId === after.projectId && before.parent === after.parent) return;
  if (before) await cancelRuns(tx, emit, eq(r.taskId, after.id));
  // A subtask's work is covered by its parent's run.
  if (!start || after.parent || !runnerConfigured()) return;
  // Already held, unless the task changed project while this change waited for it.
  await holdWorkflow(tx, workspaceId, after.projectId);
  const [stage] = await tx
    .select({ approveBefore: g.approveBefore })
    .from(g)
    .innerJoin(p, and(eq(p.projectId, g.projectId), eq(p.enabled, true)))
    .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, p.workspaceId), isNull(schema.workspaces.deletedAt)))
    .where(and(eq(g.projectId, after.projectId), eq(g.statusId, after.status), eq(g.mode, "ai")));
  if (!stage) return;
  const wait = stage.approveBefore || by.role === "guest";
  const [run] = await tx
    .insert(r)
    .values({ id: createId(), workspaceId, projectId: after.projectId, taskId: after.id, statusId: after.status, state: wait ? "awaiting_start" : "queued", startedBy: by.userId })
    .onConflictDoNothing()
    .returning({ id: r.id });
  if (run && wait) await tx.insert(schema.aiRunRequests).values({ id: createId(), runId: run.id, workspaceId, kind: "start" });
}

/**
 * The `run-sweep` job: cancels active runs that no longer fit their task or
 * its project's workflow, all of them without a runner. Repairs what a
 * rollback or switching the runner off leaves behind.
 */
export async function sweepRuns(workspaceId: string): Promise<{ canceled: number }> {
  const db = getDb();
  const stale = and(
    eq(r.workspaceId, workspaceId),
    runnerConfigured()
      ? sql`not exists (select 1 from ${t} k
          join ${schema.projects} j on j.id = k.project_id and j.deleted_at is null
          join ${p} w on w.project_id = k.project_id and w.enabled
          join ${g} s on s.project_id = k.project_id and s.status_id = k.status and s.mode = 'ai'
          where k.id = ${r.taskId} and k.deleted_at is null and k.parent_id is null and k.status = ${r.statusId} and k.project_id = ${r.projectId})`
      : undefined,
  );
  const runs = await db.select({ id: r.id }).from(r).where(and(inArray(r.state, [...ACTIVE_STATES]), stale));
  let canceled = 0;
  // One transaction per run, so the job never holds one run while it waits for another.
  for (const { id } of runs) {
    const events: Routed[] = [];
    canceled += (await db.transaction((tx) => cancelRuns(tx, (event, to) => void events.push({ event, to }), and(eq(r.id, id), stale)))).length;
    if (events.length) publish(workspaceId, events, null);
  }
  return { canceled };
}
