// A project's AI workflow: the one save of its status list, project settings
// and stages (owners and managers), and the read behind the workflow route.
// docs/ai-workflow-implementation-plan.md.
import { and, eq, inArray, notInArray } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { validStatusList } from "../lib/taskMutations.ts";
import { normalizeStatusList, type Status } from "../lib/tasks.ts";
import { WORKFLOW_SCHEMAS, type StageMode, type Workflow, type WorkflowStage } from "../lib/workflow.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { canPlace, HttpError } from "./policy.ts";
import { runnerConfigured } from "./runnerConfig.ts";
import { cancelRuns } from "./runState.ts";
import { actorOf, applyStatuses, loadWorld } from "./tasks.ts";

/** The project's saved workflow, or null when it never had one. The caller checks access. */
export async function loadWorkflow(db: Pick<Tx, "select">, projectId: string): Promise<Workflow | null> {
  const [w] = await db.select().from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, projectId));
  if (!w) return null;
  const stages = await db.select().from(schema.workflowStages).where(eq(schema.workflowStages.projectId, projectId));
  return {
    enabled: w.enabled,
    project: { instruction: w.instruction, model: w.model, dailyRunLimit: w.dailyRunLimit, shell: w.shell, network: w.network as "restricted" | "open", repoUrl: w.repoUrl },
    stages: stages.map((s) => ({ statusId: s.statusId, mode: s.mode as StageMode, instruction: s.instruction, approveBefore: s.approveBefore, approveAfter: s.approveAfter, model: s.model, limits: s.limits as WorkflowStage["limits"] })),
  };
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

    const reset = await applyStatuses(tx, ctx, w, place, list, emit, projectId);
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
    // The runs of stages that aren't AI any more: nobody would continue them.
    const ai = stages.filter((s) => enabled && s.mode === "ai").map((s) => s.statusId);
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

export const WORKFLOW_MUTATIONS = [workflowSave];
