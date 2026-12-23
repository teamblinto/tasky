// AI workflow: a project's stages (one per status), the request that saves
// them, which stage comes next, and the default stages of the "Workflow"
// status template. Pure; docs/ai-workflow-implementation-plan.md.
import { z } from "zod";
import { ID_PATTERN } from "./ids.ts";
import { REPO_STEPS, RUN_STATES, type RepoStep, type RiskReason, type RunEvent, type RunState, type TaskChange, type UsageReport, type UsageWindow } from "./runner.ts";
import { statusSchema } from "./taskMutations.ts";
import type { Status } from "./tasks.ts";

export const STAGE_MODES = ["ai", "manual", "off_path"] as const;
export type StageMode = (typeof STAGE_MODES)[number];
/** Names Claude Code accepts. */
export const MODELS = ["opus", "sonnet", "haiku"] as const;
export const DEFAULT_MODEL = "sonnet";
export type StageLimits = { turns?: number; minutes?: number; usd?: number };
export const DEFAULT_LIMITS = { turns: 60, minutes: 30, usd: 5 };
export type WorkflowStage = { statusId: string; mode: StageMode; instruction: string; approveBefore: boolean; approveAfter: boolean; model: string | null; limits: StageLimits; repoStep?: RepoStep | null };
export type WorkflowProject = { instruction: string; model: string | null; dailyRunLimit: number; shell: boolean; network: "restricted" | "open"; repoUrl: string | null };
/** `repoStopped`: why the repository's queue is stopped, until a Resume. */
export type Workflow = { enabled: boolean; project: WorkflowProject; stages: WorkflowStage[]; repoStopped?: string };

/** Only this form. No `.git` and no `.` or `..` as a name. */
export const REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]+\/(?!\.{1,2}$)(?![\w.-]*\.git$)[\w.-]+$/i;
/** "owner/name" in lower case, as a runner's `repos` are compared with it. */
export const repoName = (url: string) => url.slice("https://github.com/".length).toLowerCase();

/**
 * `tasks.repo`. `at` and `runId`: the last report and its run. `reasons`: why
 * it is risky. `reason`: why it is `reverted`, `stopped` or closed (`none`),
 * else "". `status`: the task's while it merges, or where the end put it; a
 * person moved the task when it has another one by now.
 */
export type TaskRepo = TaskChange & { at: string; runId: string; reasons: RiskReason[]; reason: string; status: string | null; rounds: { review: number; failed: number } };
/** Before the first pull request. */
export const NO_CHANGE: TaskRepo = { state: "none", n: 0, number: null, url: null, commit: null, ready: null, feedback: "", at: "", runId: "", reasons: [], reason: "", status: null, rounds: { review: 0, failed: 0 } };
/** How many reviews may ask for changes, and how often CI or a merge may fail, before a person has to act. */
export const MAX_ROUNDS = 3;

/** The states of a run that hasn't ended. */
export const ACTIVE_STATES: readonly RunState[] = RUN_STATES.slice(0, 5);
/** `until`: when a waiting run is tried again, set with `wait`. */
export type TaskRun = { id: string; state: RunState; wait: "usage_limit" | "daily_limit" | "retry" | null; until: string | null; outcome?: RunOutcome };
/** Saved in the result of a repository's run that `succeeded` without finishing the work. */
export type RunOutcome = "changes" | "blocked";

/**
 * `total`: what the run used. `last`: the last report, which holds a session's
 * totals. `since`: what its limits count, from the start or a person's last
 * answer or request for changes. `usd` is what `total` was then.
 */
export type RunUsage = { total: Omit<UsageReport, "sessionId">; last: UsageReport | null; since?: { turns: number; seconds: number; usd: number } };
export const NO_USAGE: RunUsage = { total: { usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, last: null };
/** How often changes can be asked for in one run. */
export const MAX_CHANGES = 5;

/** What a person can say to a run's request. */
export const DECISIONS = ["approve", "changes", "stop", "answer"] as const;
export type Decision = (typeof DECISIONS)[number];

/** GET /api/w/:ws/runs/:id */
export type RunView = {
  id: string;
  taskId: string;
  /** The stage's name. */
  stage: string;
  state: RunState;
  wait: TaskRun["wait"];
  until: string | null;
  startedBy: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  attempt: number;
  result: { summary: string; files: { id: string; name: string }[]; outcome?: RunOutcome; repoUrl?: string } | null; // `repoUrl` is "" for a guest: nothing is linked.
  error: { code: string; message: string } | null;
  /** The one that waits for a person. */
  request: { id: string; kind: "start" | "result" | "input" | "tool"; questions: string[]; changesLeft: number; managersOnly?: true } | null;
  // Left out for guests. `model` and `instruction` (the stage's) are missing until the first claim
  // too, and `instruction` once the task is in another project.
  usage?: RunUsage["total"];
  model?: string;
  instruction?: string;
  remote?: { state: string; url: string | null };
};
/** GET /api/w/:ws/runs/:id/events. `more`: ask again after the last one. */
export type RunEventsPage = { events: (RunEvent & { at: number })[]; more: boolean };

/** The runner as the snapshot reports it; `until` is when a usage limit lifts. */
export type AiRunner = { state: "ok" | "offline" | "login" | "limit"; until: string | null; usage: UsageWindow[] };

const instruction = z.string().max(20_000);
const model = z.enum(MODELS).nullable();
const id = z.string().regex(ID_PATTERN);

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
          shell: z.boolean(),
          network: z.enum(["restricted", "open"]),
          repoUrl: z.string().max(200).regex(REPO_URL).nullable(),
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
              repoStep: z.enum(REPO_STEPS).nullable().optional(),
            })
            .strict(),
        )
        .max(50),
    })
    .strict()
    // Both need a repository.
    .refine((x) => !!x.project.repoUrl || (!x.project.shell && !x.stages.some((s) => s.repoStep))),
  /** Lets a stopped repository queue go on. */
  "workflow.resume": z.object({ projectId: z.string().min(1).max(64) }).strict(),
  /** 409 `active`, `not_ai_stage`, `runner_off` or `guest_access`. */
  "run.start": z.object({ taskId: id }).strict(),
  /** 409 `not_active`. */
  "run.cancel": z.object({ runId: id }).strict(),
  /** `text`: the changes or the answer, as typed. 409 `already_decided` or `too_many_rounds`. */
  "run.decide": z
    .object({
      requestId: id,
      decision: z.enum(DECISIONS),
      // Postgres can't store NUL, and would change half a surrogate pair.
      text: z.string().max(10_000).refine((x) => !/\0|\p{Surrogate}/u.test(x)),
    })
    .strict()
    .refine((a) => !!a.text.trim() || (a.decision !== "changes" && a.decision !== "answer")),
} as const;

/** What `run.start`, `run.cancel` and `run.decide` answer. */
export type RunResult = { run: { id: string; state: RunState } };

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

/** A repository's layout: one code stage, one review stage after it, Complete next, and Blocked off the path. */
export function validRepoStages(list: readonly { id: string }[], stages: readonly Pick<WorkflowStage, "statusId" | "mode" | "repoStep">[]): boolean {
  const modes = Object.fromEntries(stages.map((s) => [s.statusId, s.mode]));
  const [code, ...moreCode] = stages.filter((s) => s.repoStep === "code");
  const [review, ...moreReview] = stages.filter((s) => s.repoStep === "review");
  if (!code || !review || moreCode.length || moreReview.length || code.mode !== "ai" || review.mode !== "ai" || modes.blocked !== "off_path") return false;
  const at = (id: string) => list.findIndex((s) => s.id === id);
  return at(code.statusId) >= 0 && at(code.statusId) < at(review.statusId) && nextStage(list, modes, review.statusId) === "done";
}

/**
 * Adds a report to a run's usage: the difference to the last one of the same
 * session, all of it for a new session. A session's totals only grow, so a
 * lower number is an old report: it counts as zero and `last` keeps the higher.
 */
export function addUsage(prev: RunUsage, r: UsageReport): RunUsage {
  const same = prev.last?.sessionId === r.sessionId ? prev.last : null;
  const total = { ...prev.total };
  const last = { ...r };
  for (const key of ["usd", "input", "output", "cacheRead", "cacheWrite"] as const) {
    last[key] = Math.max(r[key], same?.[key] ?? 0);
    total[key] += last[key] - (same?.[key] ?? 0);
  }
  return { ...prev, total, last };
}
