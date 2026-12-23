// A project's AI workflow: the one save of its status list, project settings
// and stages (owners and managers), and the read behind the workflow route.
// docs/ai-workflow-implementation-plan.md.
import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { validStatusList } from "../lib/taskMutations.ts";
import { normalizeStatusList, type Status } from "../lib/tasks.ts";
import type { RepoStep } from "../lib/runner.ts";
import { nextStage, repoName, WORKFLOW_SCHEMAS, type StageMode, type Workflow, type WorkflowStage } from "../lib/workflow.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { canPlace, HttpError } from "./policy.ts";
import { runnerConfigured } from "./runnerConfig.ts";
import { cancelRuns, mergingIn, openToGuest } from "./runState.ts";
import { actorOf, applyStatuses, loadWorld } from "./tasks.ts";

/** The project's saved workflow, or null when it never had one. The caller checks access. */
export async function loadWorkflow(db: Pick<Tx, "select">, projectId: string): Promise<Workflow | null> {
  const [w] = await db.select().from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, projectId));
  if (!w) return null;
  const stages = await db.select().from(schema.workflowStages).where(eq(schema.workflowStages.projectId, projectId));
  return {
    enabled: w.enabled,
    project: { instruction: w.instruction, model: w.model, dailyRunLimit: w.dailyRunLimit, shell: w.shell, network: w.network as "restricted" | "open", repoUrl: w.repoUrl },
    stages: stages.map((s) => ({ statusId: s.statusId, mode: s.mode as StageMode, instruction: s.instruction, approveBefore: s.approveBefore, approveAfter: s.approveAfter, model: s.model, limits: s.limits as WorkflowStage["limits"], ...(s.repoStep && { repoStep: s.repoStep as RepoStep }) })),
    ...(w.repoStopped !== null && { repoStopped: w.repoStopped }),
  };
}

/** One code stage, one review stage after it, Complete next, and Blocked off the path. */
function validRepoStages(list: readonly Status[], stages: readonly WorkflowStage[]): boolean {
  const modes = Object.fromEntries(stages.map((s) => [s.statusId, s.mode]));
  const [code, ...moreCode] = stages.filter((s) => s.repoStep === "code");
  const [review, ...moreReview] = stages.filter((s) => s.repoStep === "review");
  if (!code || !review || moreCode.length || moreReview.length || code.mode !== "ai" || review.mode !== "ai" || modes.blocked !== "off_path") return false;
  const at = (id: string) => list.findIndex((s) => s.id === id);
  return at(code.statusId) < at(review.statusId) && nextStage(list, modes, review.statusId) === "done";
}

/**
 * Refuses a repository a guest could reach, one that another project has (so
 * "stopped" holds for the whole repository), and stages that don't fit one.
 */
async function checkRepo(tx: Tx, w: Awaited<ReturnType<typeof loadWorld>>, projectId: string, repoUrl: string, list: readonly Status[], stages: readonly WorkflowStage[], enabled: boolean, changed: boolean): Promise<void> {
  // Turning the workflow off stays possible.
  if ((enabled || changed) && openToGuest(w.roles, w.data, projectId)) throw new HttpError(409, "guest_access");
  if (enabled && !validRepoStages(list, stages)) throw new HttpError(409, "repo_stages");
  const p = schema.projectWorkflows;
  // Two projects saving one address at once: the second waits, then sees the first.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"repo-url:" + repoName(repoUrl)}))`);
  if (await tx.$count(p, and(ne(p.projectId, projectId), sql`lower(${p.repoUrl}) = lower(${repoUrl})`))) throw new HttpError(409, "repo_in_use");
}

/** Saves the whole workflow of one project. Emits: project upd, task upd for each task reset or whose run is cancelled or no longer waits for the daily limit, and run upd for those runs. */
const workflowSave = defineMutation({
  name: "workflow.save",
  scope: "workspace",
  schema: WORKFLOW_SCHEMAS["workflow.save"],
  run: async ({ ctx, input, tx, emit }) => {
    const { projectId, enabled, project, stages } = input;
    const place = { type: "project" as const, id: projectId };
    const w = await loadWorld(tx, ctx);
    if (!canPlace(actorOf(ctx), "statuses", place, w.data)) throw new HttpError(403, "forbidden");
    // Never `for update`: a new run takes a key lock on this row.
    await tx.select({ id: schema.projects.id }).from(schema.projects).where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId))).for("no key update");

    const list = normalizeStatusList(input.statuses as Status[]);
    const ids = new Set(list.map((s) => s.id));
    const staged = new Set(stages.map((s) => s.statusId));
    if (
      !validStatusList(list) ||
      staged.size !== stages.length ||
      stages.some((s) => !ids.has(s.statusId) || ((s.statusId === "todo" || s.statusId === "done") && s.mode !== "manual"))
    )
      throw new HttpError(400, "invalid");
    if (!runnerConfigured()) {
      const ai = new Set((await loadWorkflow(tx, projectId))?.stages.filter((s) => s.mode === "ai").map((s) => s.statusId));
      if (stages.some((s) => s.mode === "ai" && !ai.has(s.statusId))) throw new HttpError(409, "runner_off");
    }

    const [old] = await tx.select({ repoUrl: schema.projectWorkflows.repoUrl }).from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, projectId));
    const oldSteps = await tx.select({ statusId: schema.workflowStages.statusId, repoStep: schema.workflowStages.repoStep }).from(schema.workflowStages).where(eq(schema.workflowStages.projectId, projectId));
    const changed = (old?.repoUrl?.toLowerCase() ?? null) !== (project.repoUrl?.toLowerCase() ?? null);
    if (project.repoUrl) await checkRepo(tx, w, projectId, project.repoUrl, list, stages, enabled, changed);

    const reset = await applyStatuses(tx, ctx, w, place, list, emit, projectId);
    // After applyStatuses, which holds the workflow: no change starts to merge meanwhile.
    if (changed && old?.repoUrl && (await tx.$count(schema.tasks, mergingIn(old.repoUrl)))) throw new HttpError(409, "repo_merging");
    const row = { ...project, enabled, updatedBy: ctx.userId, updatedAt: new Date() };
    await tx
      .insert(schema.projectWorkflows)
      .values({ projectId, workspaceId: ctx.workspaceId, ...row })
      .onConflictDoUpdate({ target: schema.projectWorkflows.projectId, set: row });
    await tx.delete(schema.workflowStages).where(eq(schema.workflowStages.projectId, projectId));
    if (stages.length) await tx.insert(schema.workflowStages).values(stages.map((s) => ({ ...s, projectId, workspaceId: ctx.workspaceId })));

    const modes: Partial<Record<StageMode, number>> = {};
    for (const s of stages) modes[s.mode] = (modes[s.mode] ?? 0) + 1;
    await tx.insert(schema.auditLog).values({
      id: createId(),
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId,
      via: ctx.via,
      action: "workflow.save",
      targetType: "project",
      targetId: projectId,
      details: { enabled, statuses: list.length, modes, reset: reset.length },
    });
    // The runs of stages that aren't AI any more: nobody would continue them. A run
    // keeps the repository and step it started with, so a changed one cancels it too.
    const ai = stages.filter((s) => enabled && s.mode === "ai" && !changed && (oldSteps.find((o) => o.statusId === s.statusId)?.repoStep ?? null) === (s.repoStep ?? null)).map((s) => s.statusId);
    await cancelRuns(tx, emit, and(eq(schema.aiRuns.projectId, projectId), notInArray(schema.aiRuns.statusId, ai)));
    // The daily limit may have been raised: runs waiting for tomorrow are looked at again.
    const r = schema.aiRuns;
    const waiting = tx
      .select({ id: r.id })
      .from(r)
      .innerJoin(schema.tasks, eq(schema.tasks.id, r.taskId))
      .where(and(eq(r.projectId, projectId), eq(r.state, "queued"), eq(r.waitReason, "daily_limit")))
      .orderBy(schema.tasks.seq)
      .for("no key update", { of: r });
    const released = await tx.update(r).set({ nextAt: new Date(), waitReason: null }).where(inArray(r.id, waiting)).returning({ id: r.id, taskId: r.taskId });
    for (const { id, taskId } of released) {
      emit({ type: "task", id: taskId, op: "upd" }, { places: [place] });
      // An open run panel reads the run again.
      emit({ type: "run", id, op: "upd" }, { places: [place] });
    }
    emit({ type: "project", id: projectId, op: "upd" }, { places: [place] });
    return {};
  },
});

/** Lets a stopped repository queue go on: owners and managers. Emits: project upd. */
const workflowResume = defineMutation({
  name: "workflow.resume",
  scope: "workspace",
  schema: WORKFLOW_SCHEMAS["workflow.resume"],
  run: async ({ ctx, input: { projectId }, tx, emit }) => {
    const place = { type: "project" as const, id: projectId };
    const w = await loadWorld(tx, ctx);
    if (!canPlace(actorOf(ctx), "statuses", place, w.data)) throw new HttpError(403, "forbidden");
    const p = schema.projectWorkflows;
    // `updatedAt`: the time a queued run has waited counts from here.
    const done = await tx.update(p).set({ repoStopped: null, updatedBy: ctx.userId, updatedAt: new Date() }).where(and(eq(p.projectId, projectId), eq(p.workspaceId, ctx.workspaceId))).returning({ id: p.projectId });
    if (!done.length) throw new HttpError(404, "not_found");
    await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: ctx.via, action: "workflow.resume", targetType: "project", targetId: projectId, details: {} });
    emit({ type: "project", id: projectId, op: "upd" }, { places: [place] });
    return {};
  },
});

export const WORKFLOW_MUTATIONS = [workflowSave, workflowResume];
