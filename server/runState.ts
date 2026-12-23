// When a task's AI run starts and is cancelled, as the task's stage or the
// project's workflow changes (docs/ai-workflow-implementation-plan.md P1-9),
// and who is asked when it waits for a person (P2-5).
//
// Lock order: the place rows a change writes (space, folder, project), the
// workspace, the projects' workflows, the task rows in `seq` order, then the
// runs in their tasks' order, then their requests and the notifications about
// them. Whatever may start a run holds the workflow
// first (`holdWorkflow`), and whatever takes a stage away locks it
// (`lockWorkflows`), so neither misses what the other is about to commit.
import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { projectStatuses, type Task } from "../lib/tasks.ts";
import { ACTIVE_STATES } from "../lib/workflow.ts";
import { publish, type Routed } from "./events.ts";
import type { Emit, Tx } from "./mutation.ts";
import { notifier, readRequestNotes, requestKey } from "./notify.ts";
import { isProjectMember, type PlaceData, type Role } from "./policy.ts";
import { runnerConfigured } from "./runnerConfig.ts";
import type { World } from "./tasks.ts";

const r = schema.aiRuns;
const t = schema.tasks;
const p = schema.projectWorkflows;
const g = schema.workflowStages;
const q = schema.aiRunRequests;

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

/** Try again: a sprint change locks sprints before tasks, for one. */
export const isDeadlock = (error: unknown) => (error as { cause?: { code?: string } })?.cause?.code === "40P01";

/** A stage's name in its project's list: a project with a workflow has one of its own. */
export const stageName = (statuses: unknown, id: string) => ((statuses ?? []) as { id: string; name: string }[]).find((x) => x.id === id)?.name ?? id;

/**
 * Cancels the active runs that match `where` (it may name the run's task too)
 * and their pending requests, whose notifications become read. The lease
 * stays: the runner still has to stop its process. Emits: task upd and run
 * upd, and inbox upd to who had such a notification. Returns the cancelled
 * runs. All of one workspace.
 */
export async function cancelRuns(tx: Tx, emit: Emit, where: SQL | undefined): Promise<{ id: string; taskId: string }[]> {
  const runs = await tx
    .select({ id: r.id, workspaceId: r.workspaceId, taskId: r.taskId, projectId: t.projectId })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .where(and(inArray(r.state, [...ACTIVE_STATES]), where))
    .orderBy(asc(t.seq))
    .for("no key update", { of: r });
  if (!runs.length) return [];
  const ids = runs.map((x) => x.id);
  await tx.update(r).set({ state: "canceled", finishedAt: new Date() }).where(inArray(r.id, ids));
  const requests = await tx.update(q).set({ state: "canceled" }).where(and(inArray(q.runId, ids), eq(q.state, "pending"))).returning({ id: q.id });
  await readRequestNotes(tx, emit, runs[0].workspaceId, requests.map((x) => x.id));
  for (const x of runs) {
    const to = { places: [{ type: "project" as const, id: x.projectId }] };
    emit({ type: "task", id: x.taskId, op: "upd" }, to);
    emit({ type: "run", id: x.id, op: "upd" }, to);
  }
  return runs.map(({ id, taskId }) => ({ id, taskId }));
}

/** Whether a run may move its task on by itself: whoever started it is still a member or above who can open its project. */
export function starterMayContinue(roles: Map<string, Role>, data: PlaceData, run: { startedBy: string | null; projectId: string }): boolean {
  const role = roles.get(run.startedBy ?? "");
  return role !== "guest" && isProjectMember(role, run.startedBy ?? "", run.projectId, data);
}

/** Who decides about a run: its starter, else the task's manager, else its assignee, if they may; otherwise the workspace's owner. One person, or none without an owner. */
export function deciders(roles: Map<string, Role>, data: PlaceData, run: { startedBy: string | null }, task: Pick<Task, "projectId" | "pm" | "assignee">): string[] {
  const owner = [...roles].find(([, role]) => role === "owner")?.[0];
  const one = [run.startedBy, task.pm, task.assignee].find((id) => starterMayContinue(roles, data, { startedBy: id, projectId: task.projectId })) ?? owner;
  return one ? [one] : [];
}

const ASKS = {
  start: (stage: string) => `needs your approval to start ${stage}`,
  result: (stage: string) => `finished ${stage} and needs your approval`,
  input: (stage: string) => `has a question about ${stage}`,
};

/** A project with a repository is closed to guests: whether one can open it. */
export function openToGuest(roles: Map<string, Role>, data: PlaceData, projectId: string): boolean {
  return [...roles].some(([id, role]) => role === "guest" && isProjectMember(role, id, projectId, data));
}

/** Runs of a project with a repository start for these. */
export const isManager = (role: Role | undefined) => role === "owner" || role === "manager";

/** A change of this repository that is between "go" and its end. */
export const mergingIn = (repoUrl: string | SQL) => sql`${t.repo}->>'state' = 'merging' and starts_with(lower(${t.repo}->>'url'), lower(${repoUrl}) || '/pull/')`;

/**
 * Makes the request a run waits with, and tells the person who decides, as
 * Claude: the stage's name only, never what Claude wrote. `mover` moved the
 * task here and sees the request already. Emits: inbox new.
 */
export async function askPerson(
  tx: Tx,
  emit: Emit,
  w: Pick<World, "roles" | "data">,
  { run, task, kind, payload = {}, stage, mover, managers }: { run: { id: string; workspaceId: string; startedBy: string | null }; task: Pick<Task, "id" | "projectId" | "pm" | "assignee">; kind: keyof typeof ASKS; payload?: object; stage: string; mover?: string; managers?: boolean },
): Promise<void> {
  const { workspaceId } = run;
  const id = createId();
  await tx.insert(q).values({ id, runId: run.id, workspaceId, kind, payload });
  const notify = await notifier(tx, { workspaceId, userId: "" }, w.data, emit, { ai: true });
  const text = ASKS[kind](stage);
  // `managers`: only they can decide, so the starter's, the task's manager's or the owner's turn.
  const roles = managers ? new Map([...w.roles].filter(([, role]) => isManager(role))) : w.roles;
  for (const to of deciders(roles, w.data, run, managers ? { ...task, assignee: "" } : task))
    if (to !== mover) await notify({ to, kind: "approval", taskId: task.id, projectId: task.projectId, text, parts: { pre: text, hl: "", post: "" }, dedupeKey: requestKey(id) });
}

/** The stage of a project's status if AI works in it: the workflow is on and the workspace is there. */
export async function aiStage(tx: Tx, projectId: string, statusId: string): Promise<{ approveBefore: boolean; repoUrl: string | null } | undefined> {
  const [stage] = await tx
    .select({ approveBefore: g.approveBefore, repoUrl: p.repoUrl })
    .from(g)
    .innerJoin(p, and(eq(p.projectId, g.projectId), eq(p.enabled, true)))
    .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, p.workspaceId), isNull(schema.workspaces.deletedAt)))
    .where(and(eq(g.projectId, projectId), eq(g.statusId, statusId), eq(g.mode, "ai")));
  return stage;
}

/**
 * Call after a task's status, project or parent was written, with the task row
 * locked: cancels the run of the stage it left, then starts one when it just
 * entered an AI stage (`start` false: never). `by` is who the run is for, and
 * moved the task themselves unless `ai`. A person's move also ends a change's
 * waiting for a review and starts its rounds again. The caller emits the
 * task's event.
 */
export async function runsAfterStatus(
  tx: Tx,
  emit: Emit,
  w: World,
  { workspaceId, before, after, by, start, ai }: { workspaceId: string; before: Task | null; after: Task; by: { userId: string; role: Role }; start: boolean; ai?: boolean },
): Promise<void> {
  if (before && before.status === after.status && before.projectId === after.projectId && before.parent === after.parent) return;
  if (before) await cancelRuns(tx, emit, eq(r.taskId, after.id));
  if (!ai)
    await tx
      .update(t)
      .set({ repo: sql`${t.repo} || '{"rounds":{"review":0,"failed":0}}'::jsonb || case when ${t.repo}->>'state' = 'waiting' then '{"state":"open"}'::jsonb else '{}'::jsonb end` })
      .where(and(eq(t.id, after.id), isNotNull(t.repo)));
  // A subtask's work is covered by its parent's run.
  if (!start || after.parent || !runnerConfigured()) return;
  // Already held, unless the task changed project while this change waited for it.
  await holdWorkflow(tx, workspaceId, after.projectId);
  const stage = await aiStage(tx, after.projectId, after.status);
  if (!stage) return;
  const repo = !!stage.repoUrl;
  if (repo && openToGuest(w.roles, w.data, after.projectId)) return;
  const wait = stage.approveBefore || by.role === "guest" || (repo && !isManager(by.role));
  const [run] = await tx
    .insert(r)
    .values({ id: createId(), workspaceId, projectId: after.projectId, taskId: after.id, statusId: after.status, state: wait ? "awaiting_start" : "queued", startedBy: by.userId })
    .onConflictDoNothing()
    .returning({ id: r.id, workspaceId: r.workspaceId, startedBy: r.startedBy });
  if (run && wait) await askPerson(tx, emit, w, { run, task: after, kind: "start", stage: stageName(projectStatuses(w.places, after.projectId), after.status), mover: ai ? undefined : by.userId, managers: repo });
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
