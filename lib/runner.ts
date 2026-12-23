// What Tasky and the AI runner share: the run states, and the runner API's
// bodies and answers (docs/ai-workflow-implementation-plan.md §6.2). It may
// import zod only, because the runner's type check reads it.
import { z } from "zod";

export const RUN_STATES = ["awaiting_start", "queued", "running", "awaiting_input", "awaiting_approval", "succeeded", "failed", "canceled"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** Ids and short names: printable ASCII only, since Postgres refuses some other characters. */
const word = (max: number) => z.string().min(1).max(max).regex(/^[\x20-\x7e]+$/);
const time = z.iso.datetime({ offset: true });
/**
 * Text written by Claude or a program. Too long is cut, never refused: a
 * refused finish loses the result, and the run is done and paid for again.
 * Dropped too: control characters but tab and newline, and half a surrogate
 * pair. Postgres refuses that and NUL.
 */
const text = (max: number) => z.string().overwrite((s) => s.slice(0, max).replace(/[^\P{Cc}\t\n]|\p{Surrogate}/gu, ""));

const usageWindow = z.object({ window: word(64), percent: z.number().min(0).max(100).nullable(), resetsAt: time.nullable() }).strict();
/** `percent` is 0-100, `resetsAt` an ISO time. */
export type UsageWindow = z.infer<typeof usageWindow>;

/** POST /api/runner/claim */
export const claimBody = z
  .object({
    version: word(64),
    /** Free places. 0 only reports health. */
    want: z.number().int().min(0).max(10),
    login: z.object({ ok: z.boolean(), endsAt: time.nullable() }).strict(),
    /** Null: unknown, keep the last value. */
    usage: z.array(usageWindow).max(20).nullable(),
    /** The task ids that have a folder, once an hour. */
    folders: z.array(word(64)).max(1000).optional(),
  })
  .strict();
export type ClaimBody = z.infer<typeof claimBody>;
/** `remove`: the `folders` that may go. */
export type ClaimReply = { run: RunJob | null; pausedUntil: string | null; remove: string[] };
export type RunJob = {
  id: string;
  lease: string;
  attempt: number;
  nextSeq: number;
  workspaceId: string;
  projectId: string;
  taskId: string;
  /** "Homepage copy · Plan" */
  name: string;
  sessionId: string | null;
  remoteSessionId: string | null;
  config: RunConfig;
  /**
   * What the run's attempts used since it started, or since a person last
   * answered it or asked for changes. Its limits hold for all of it together.
   */
  used: { turns: number; seconds: number; usd: number };
  next: { kind: "start" | "resume" | "answer" | "changes"; text: string };
};
export type RunConfig = {
  stage: { id: string; name: string };
  projectInstruction: string;
  stageInstruction: string;
  model: string;
  limits: { turns: number; minutes: number; usd: number };
  approveAfter: boolean;
  network: "restricted" | "open";
  shell: false;
};

const count = z.number().int().nonnegative();
/** Totals of the session. */
const usageReport = z.object({ sessionId: word(200), usd: z.number().nonnegative(), input: count, output: count, cacheRead: count, cacheWrite: count }).strict();
export type UsageReport = z.infer<typeof usageReport>;

/** As the job's `used`, this attempt included. Tasky works out the cost itself, from `usage`. */
const used = z.object({ turns: count, seconds: count }).strict();
export type UsedReport = z.infer<typeof used>;

const seq = z.number().int().min(1).max(2_147_483_647);
const runEvent = z.discriminatedUnion("kind", [
  z.object({ seq, kind: z.enum(["message", "thinking", "note", "human", "progress"]), payload: z.object({ text: text(20_000) }).strict() }).strict(),
  z
    .object({
      seq,
      kind: z.literal("tool"),
      payload: z.object({ toolId: word(200), label: text(200), detail: text(2_000), state: z.enum(["started", "done", "failed"]) }).strict(),
    })
    .strict(),
  z.object({ seq, kind: z.literal("file"), payload: z.object({ name: text(500), fileId: word(64).nullable(), reason: text(500).optional() }).strict() }).strict(),
]);
export type RunEvent = z.infer<typeof runEvent>;
export type EventPayload = RunEvent["payload"];

/** POST /api/runner/runs/:id/events. An empty list only renews the lease. */
export const eventsBody = z
  .object({
    events: z.array(runEvent).max(64),
    sessionId: word(200).optional(),
    remote: z
      .object({ state: z.enum(["off", "connected", "unavailable"]), sessionId: word(200).optional(), url: z.url({ protocol: /^https$/ }).max(2_000).optional() })
      .strict()
      .optional(),
    usage: usageReport.optional(),
    used: used.optional(),
  })
  .strict();
export type EventsBody = z.infer<typeof eventsBody>;
export type EventsReply = { cancel: boolean };

export const FAIL_CODES = ["turn_limit", "time_limit", "size_limit", "memory", "stalled", "start_failed", "login", "network", "claude_error", "bad_result", "runner_lost"] as const;
export type FailCode = (typeof FAIL_CODES)[number];

const ending = { usage: usageReport.optional(), used: used.optional(), sessionId: word(200).optional() };
/** POST /api/runner/runs/:id/finish */
export const finishBody = z.discriminatedUnion("outcome", [
  // `files`: ids from the files endpoint.
  z.object({ ...ending, outcome: z.literal("completed"), summary: text(20_000), files: z.array(word(64)).max(50) }).strict(),
  z.object({ ...ending, outcome: z.literal("needs_input"), summary: text(20_000), questions: z.array(text(2_000)).min(1).max(10) }).strict(),
  z.object({ ...ending, outcome: z.literal("failed"), code: z.enum(FAIL_CODES), message: text(2_000), retryable: z.boolean() }).strict(),
  z.object({ ...ending, outcome: z.literal("waiting"), resumesAt: time }).strict(),
  z.object({ ...ending, outcome: z.literal("paused") }).strict(),
  z.object({ ...ending, outcome: z.literal("canceled") }).strict(),
]);
export type FinishBody = z.infer<typeof finishBody>;
export type FinishReply = { state: RunState };

/** GET /api/runner/runs/:id/task */
export type TaskForRun = {
  name: string;
  description: string;
  blockedReason: string;
  priority: string;
  due: string;
  project: string;
  links: { url: string; title: string }[];
  /** The newest 100. `guest`: written by a guest of the workspace. */
  comments: { author: string; at: string; text: string; guest?: true }[];
  subtasks: { name: string; status: string }[];
  earlier: { stage: string; at: string; summary: string; feedback: string[] }[];
  files: { id: string; name: string; size: number; type: string }[];
};
