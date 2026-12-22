// AI workflow: a project's stages (one per status), the request that saves
// them, which stage comes next, and the default stages of the "Workflow"
// status template. Pure; docs/ai-workflow-implementation-plan.md.
import { z } from "zod";
import { RUN_STATES, type RunState, type UsageWindow } from "./runner.ts";
import { statusSchema } from "./taskMutations.ts";
import type { Status } from "./tasks.ts";

export const STAGE_MODES = ["ai", "manual", "off_path"] as const;
export type StageMode = (typeof STAGE_MODES)[number];
/** Names Claude Code accepts. */
export const MODELS = ["opus", "sonnet", "haiku"] as const;
export const DEFAULT_MODEL = "sonnet";
export type StageLimits = { turns?: number; minutes?: number; usd?: number };
export const DEFAULT_LIMITS = { turns: 60, minutes: 30, usd: 5 };
export type WorkflowStage = { statusId: string; mode: StageMode; instruction: string; approveBefore: boolean; approveAfter: boolean; model: string | null; limits: StageLimits };
export type WorkflowProject = { instruction: string; model: string | null; dailyRunLimit: number; shell: boolean; network: "restricted" | "open"; repoUrl: string | null };
export type Workflow = { enabled: boolean; project: WorkflowProject; stages: WorkflowStage[] };

/** The states of a run that hasn't ended. */
export const ACTIVE_STATES: readonly RunState[] = RUN_STATES.slice(0, 5);
/** `until`: when a waiting run is tried again, set with `wait`. */
export type TaskRun = { id: string; state: RunState; wait: "usage_limit" | "daily_limit" | "retry" | null; until: string | null };

/** The runner as the snapshot reports it; `until` is when a usage limit lifts. */
export type AiRunner = { state: "ok" | "offline" | "login" | "limit"; until: string | null; usage: UsageWindow[] };

const instruction = z.string().max(20_000);
const model = z.enum(MODELS).nullable();

export const WORKFLOW_SCHEMAS = {
  "workflow.save": z
    .object({
      projectId: z.string().min(1).max(64),
      enabled: z.boolean(),
      statuses: z.array(statusSchema).min(2).max(50),
      project: z
        .object({
          instruction,
          model,
          dailyRunLimit: z.number().int().min(1).max(500),
          // No shell and no repository yet (Phase 3).
          shell: z.literal(false),
          network: z.enum(["restricted", "open"]),
          repoUrl: z.literal(null),
        })
        .strict(),
      stages: z
        .array(
          z
            .object({
              statusId: z.string().min(1).max(40),
              mode: z.enum(STAGE_MODES),
              instruction,
              approveBefore: z.boolean(),
              approveAfter: z.boolean(),
              model,
              limits: z
                .object({ turns: z.number().int().min(1).max(500), minutes: z.number().int().min(1).max(240), usd: z.number().min(0.1).max(100) })
                .partial()
                .strict(),
            })
            .strict(),
        )
        .max(50),
    })
    .strict(),
} as const;

/** The "Workflow" template's stages, in its order. */
const DEFAULT_STAGES: { mode: StageMode; instruction: string; approveAfter: boolean }[] = [
  { mode: "manual", instruction: "", approveAfter: false }, // To Do
  { mode: "ai", instruction: 'Restate the goal. List the steps, assumptions and what "finished" means', approveAfter: true }, // Plan
  { mode: "ai", instruction: "Do the work in the approved plan. Save the outputs", approveAfter: false }, // In Progress
  { mode: "ai", instruction: "Check the outputs against the goal. Fix small problems and list the rest", approveAfter: true }, // In Review
  { mode: "off_path", instruction: "", approveAfter: false }, // Blocked
  { mode: "manual", instruction: "", approveAfter: false }, // Complete
];

/**
 * The stages for `list`, what applyTemplate returned for the "Workflow"
 * template. By position, since a status the project already had keeps its id.
 * Without a runner (`aiReady` false) AI stages are manual.
 */
export function defaultStages(list: readonly Status[], aiReady: boolean): WorkflowStage[] {
  return list.map((s, i) => {
    const d = DEFAULT_STAGES[i];
    return { statusId: s.id, ...d, mode: d.mode === "ai" && !aiReady ? "manual" : d.mode, approveBefore: false, model: null, limits: {} };
  });
}

/** The first status after `from` that isn't off the path; null after Complete, and when `from` is unknown or off the path. */
export function nextStage(list: readonly { id: string }[], modes: Record<string, StageMode>, from: string): string | null {
  const at = list.findIndex((s) => s.id === from);
  if (at < 0 || from === "done" || modes[from] === "off_path") return null;
  return list.slice(at + 1).find((s) => modes[s.id] !== "off_path")?.id ?? null;
}
