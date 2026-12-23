// What Tasky and the AI runner share: the run states, and the runner API's
// bodies and answers (docs/ai-workflow-implementation-plan.md §6.2). It may
// import zod only, because the runner's type check reads it. A body's unknown
// fields are dropped, not refused: the runner may be one version ahead.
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

const usageWindow = z.object({ window: word(64), percent: z.number().min(0).max(100).nullable(), resetsAt: time.nullable() });
/** `percent` is 0-100, `resetsAt` an ISO time. */
export type UsageWindow = z.infer<typeof usageWindow>;

/** POST /api/runner/claim */
export const claimBody = z
  .object({
    version: word(64),
    /** Free places. 0 only reports health. */
    want: z.number().int().min(0).max(10),
    login: z.object({ ok: z.boolean(), endsAt: time.nullable() }),
    /** Null: unknown, keep the last value. */
    usage: z.array(usageWindow).max(20).nullable(),
    /** The task ids that have a folder, once an hour. */
    folders: z.array(word(64)).max(1000).optional(),
    /** The repositories the runner may work on, as "owner/name". */
    repos: z.array(word(140)).max(20).optional(),
  });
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
  shell: boolean;
  /** Only what stays as it is for the whole run. What changes is in TaskForRun. No step: a stage that only reads the repository. */
  repo?: { url: string; step: RepoStep | null };
};

/** What a stage does in a project with a repository. */
export const REPO_STEPS = ["code", "review"] as const;
export type RepoStep = (typeof REPO_STEPS)[number];
/** "owner/name" in lower case, as GitHub compares it, or null for any other address. Both sides compare this. */
export const repoName = (url: string) => /^https:\/\/github\.com\/([a-z0-9-]+\/(?!\.\.?$)[\w.-]+)(?<!\.git)$/i.exec(url)?.[1].toLowerCase() ?? null;
/** The states of a task's change. `none`: no open pull request. */
export const CHANGE_STATES = ["none", "open", "waiting", "merging", "live", "reverted", "stopped"] as const;
export type ChangeState = (typeof CHANGE_STATES)[number];
/** Of the text that tells the next code run what to fix. */
export const FEEDBACK_MAX = 20_000;

/** A task's change as a run and the runner see it. */
export type TaskChange = {
  state: ChangeState;
  /** Which pull request of the task: 1, then 2 and so on. */
  n: number;
  number: number | null;
  url: string | null;
  /** The newest commit that was reported. */
  commit: string | null;
  /** The commit a review called ready. */
  ready: string | null;
  /** Data for the next code run, not an instruction. "" for none. */
  feedback: string;
};

const count = z.number().int().nonnegative();
const positive = z.number().int().min(1).max(2_147_483_647);
/** Totals of the session. */
const usageReport = z.object({ sessionId: word(200), usd: z.number().nonnegative(), input: count, output: count, cacheRead: count, cacheWrite: count });
export type UsageReport = z.infer<typeof usageReport>;

/** As the job's `used`, this attempt included. Tasky works out the cost itself, from `usage`. */
const used = z.object({ turns: count, seconds: count });
export type UsedReport = z.infer<typeof used>;

const runEvent = z.discriminatedUnion("kind", [
  z.object({ seq: positive, kind: z.enum(["message", "thinking", "note", "human", "progress"]), payload: z.object({ text: text(20_000) }) }),
  z
    .object({
      seq: positive,
      kind: z.literal("tool"),
      payload: z.object({ toolId: word(200), label: text(200), detail: text(2_000), state: z.enum(["started", "done", "failed"]) }),
    }),
  z.object({ seq: positive, kind: z.literal("file"), payload: z.object({ name: text(500), fileId: word(64).nullable(), reason: text(500).optional() }) }),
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
      .optional(),
    usage: usageReport.optional(),
    used: used.optional(),
  });
export type EventsBody = z.infer<typeof eventsBody>;
export type EventsReply = { cancel: boolean };

export const FAIL_CODES = ["turn_limit", "time_limit", "size_limit", "memory", "stalled", "start_failed", "login", "network", "claude_error", "bad_result", "runner_lost"] as const;
export type FailCode = (typeof FAIL_CODES)[number];

const ending = { usage: usageReport.optional(), used: used.optional(), sessionId: word(200).optional() };
/** POST /api/runner/runs/:id/finish */
export const finishBody = z.discriminatedUnion("outcome", [
  // `files`: ids from the files endpoint.
  z.object({ ...ending, outcome: z.literal("completed"), summary: text(20_000), files: z.array(word(64)).max(50) }),
  z.object({ ...ending, outcome: z.literal("needs_input"), summary: text(20_000), questions: z.array(text(2_000)).min(1).max(10) }),
  z.object({ ...ending, outcome: z.literal("failed"), code: z.enum(FAIL_CODES), message: text(2_000), retryable: z.boolean() }),
  z.object({ ...ending, outcome: z.literal("waiting"), resumesAt: time }),
  z.object({ ...ending, outcome: z.literal("paused") }),
  z.object({ ...ending, outcome: z.literal("canceled") }),
  // Repository runs only. `changes`: back to the code stage. `number`: the pull request.
  z.object({ ...ending, outcome: z.literal("changes"), number: positive, summary: text(20_000), cause: z.enum(["review", "ci", "conflict"]), feedback: text(FEEDBACK_MAX) }),
  // A person has to act. There may be no pull request yet.
  z.object({ ...ending, outcome: z.literal("blocked"), summary: text(20_000), reason: text(2_000), files: z.array(word(64)).max(50) }),
]);
export type FinishBody = z.infer<typeof finishBody>;
export type FinishReply = { state: RunState };

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const pullUrl = z.string().max(200).regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/);
/** Why a change is risky, by file. */
const riskReason = z.object({ file: text(500), reason: text(500) });
export type RiskReason = z.infer<typeof riskReason>;

/** What every report names. `number`: the pull request. */
const change = { taskId: word(64), runId: word(64), number: positive };
/** POST /api/runner/repo: the new state of a change. */
export const repoReport = z.discriminatedUnion("state", [
  // `ready`: a review called this commit ready. Absent: what is saved stays. `feedback`, also "": a person asked for changes.
  z.object({ ...change, state: z.literal("open"), url: pullUrl, n: positive, commit: sha, ready: sha.optional(), feedback: text(FEEDBACK_MAX).optional() }),
  z.object({ ...change, state: z.literal("waiting"), commit: sha, reasons: z.array(riskReason).overwrite((list) => list.slice(0, 100)) }),
  // Asks "may I merge?". `byPerson`: a person did already. `commit`: the pull request's newest, not the merge's.
  z.object({ ...change, state: z.literal("merging"), commit: sha, byPerson: z.boolean().optional() }),
  z.object({ ...change, state: z.literal("live") }),
  // `feedback`: the reverted change as a patch, for the next code run.
  z.object({ ...change, state: z.literal("reverted"), reason: text(2_000), feedback: text(FEEDBACK_MAX).optional() }),
  z.object({ ...change, state: z.enum(["stopped", "none"]), reason: text(2_000) }),
]);
export type RepoReport = z.infer<typeof repoReport>;
/**
 * The answer to a report. Only `go` allows a merge. A question about an earlier pull request gets `taken`.
 * `byPerson` gets `taken` once it is saved, or `no`, `later` while another change is merging: report it again.
 */
export const repoReply = z.discriminatedUnion("answer", [
  z.object({ answer: z.literal("taken") }),
  z.object({ answer: z.literal("go") }),
  z.object({ answer: z.literal("no"), when: z.enum(["later", "never"]), reason: text(2_000) }),
]);
export type RepoReply = z.infer<typeof repoReply>;
/** A change the runner looks at. */
export type RepoChange = { taskId: string; runId: string; number: number; url: string } & Pick<TaskChange, "state" | "n" | "commit" | "ready">;
/** GET /api/runner/repo. `watch`: waiting for a person or without a run. `close`: pull requests nobody wants. */
export type RepoList = { watch: RepoChange[]; close: RepoChange[] };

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
  /** As it is at the time of the call. */
  repo?: TaskChange;
};
