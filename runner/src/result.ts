// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its ClaudeAdapterV2.ts, UsageLimitRecoveryWorker.ts and
// ClaudeTurnTokenUsage.ts, at 2d4fe89052.
//
// What the end of a Claude session means for the run. Guests can come to see
// every text here: none holds a path, the time a usage limit resets or the
// words of an internal error.
import type { SDKAssistantMessageError, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { FailCode, FinishBody, RepoStep, RunConfig, UsageReport } from "../../lib/runner.ts";

/** Why the runner ended a session itself. */
export type Stopped = "canceled" | "paused" | "time_limit" | "stalled" | "no_start" | "no_tools" | "stuck_command" | "disk_full";

/** All that is known when a session is over. */
export type Ended = {
  /** The run's, if it has a repository: Claude answers something else then. */
  repo?: RunConfig["repo"];
  result?: SDKResultMessage;
  stopped?: Stopped;
  /** Whether it ran out of memory. Null: systemd didn't say. */
  memory: boolean | null;
  /** Whether any message came. */
  began: boolean;
  /** Why the API refused Claude's last request, unless Claude spoke after that. */
  refused?: SDKAssistantMessageError;
  /** When the usage limit that stopped it resets, in seconds, if one did. */
  resetsAt?: number;
  /** The last sign of life was a lost connection. */
  retrying?: boolean;
  /** The end of stderr and what the SDK threw. For `isSessionGone` only. */
  errors?: string;
  now: number;
};

/** Without what every finish may carry. */
export type Outcome = FinishBody;

const UNKNOWN_RESET = 15 * 60_000;
/** The longest window is a week. */
const MAX_RESET = 8 * 86_400_000;

export const fail = (code: FailCode, message: string, retryable = false): Outcome => ({ outcome: "failed", code, message, retryable });

const STOPPED: Record<Stopped, Outcome> = {
  canceled: { outcome: "canceled" },
  paused: { outcome: "paused" },
  time_limit: fail("time_limit", "Claude reached the time limit of this stage."),
  stalled: fail("stalled", "Claude stopped responding.", true),
  no_start: fail("start_failed", "Claude did not start in time.", true),
  no_tools: fail("start_failed", "Claude could not reach Tasky's tools.", true),
  stuck_command: fail("claude_error", "A command of this run could not be ended.", true),
  disk_full: fail("size_limit", "The disk of the runner's server is nearly full, so this run was stopped."),
};

/** The ending of a run that the runner stopped before it had a session. */
export const stoppedOutcome = (why: Stopped): Outcome => STOPPED[why];

const gaveUp = (summary: string) => fail("claude_error", summary.trim() || "Claude could not do this stage.");

const answer = z.object({ outcome: z.enum(["completed", "needs_input", "failed"]), summary: z.string(), questions: z.array(z.string()), files: z.array(z.string()) });

/** What Claude said itself, or null without a valid result. `files` are as Claude listed them, not ids yet. */
function ownOutcome(result: SDKResultMessage | undefined): Outcome | null {
  if (result?.subtype !== "success" || result.is_error) return null;
  const { success, data } = answer.safeParse(result.structured_output);
  if (!success) return null;
  const { outcome, summary, questions, files } = data;
  if (outcome === "completed") return { outcome, summary, files };
  if (outcome === "needs_input") return { outcome, summary, questions };
  return gaveUp(summary);
}

const repoAnswers = z.object({
  outcome: z.enum(["completed", "blocked", "failed"]),
  /** Of a `blocked` one: what a person has to answer or do. Of a review that wants changes: what to change. */
  summary: z.string(),
  files: z.array(z.string()),
  /** Of a code run: for the pull request. Claude's words, not cleaned. */
  title: z.string().optional(),
  /** Of a review. */
  review: z.enum(["ready", "changes"]).optional(),
});
/** What Claude answers in a run with a repository. The step's own field is there: `title` for code, `review` for a review. */
export type RepoAnswer = z.infer<typeof repoAnswers>;

/** Null without a valid answer. `classify` gives the end of the run; what it leaves out is only here. */
export function repoAnswer(result: SDKResultMessage | undefined, step: RepoStep | null): RepoAnswer | null {
  if (result?.subtype !== "success" || result.is_error) return null;
  const { data } = repoAnswers.safeParse(result.structured_output);
  if (!data || (step === "code" && data.title === undefined) || (step === "review" && !data.review)) return null;
  return data;
}

function repoOutcome(answer: RepoAnswer | null): Outcome | null {
  if (!answer) return null;
  const { outcome, summary, files } = answer;
  if (outcome === "completed") return { outcome, summary, files };
  if (outcome === "blocked") return { outcome, summary, reason: summary, files };
  return gaveUp(summary);
}

export function classify(ended: Ended): Outcome {
  const { result, stopped, memory } = ended;
  if (stopped === "canceled") return STOPPED.canceled;
  if (memory) return fail("memory", "The run needed more memory than it may use.");
  // Never `completed` then: it may have been cut off.
  if (memory === null && !stopped) return fail("claude_error", "The runner could not tell how this run ended.", true);
  const own = memory === null ? null : ended.repo ? repoOutcome(repoAnswer(result, ended.repo.step)) : ownOutcome(result);
  // Also when the runner was just stopping it: the work is done.
  if (own) return own;
  if (stopped) return STOPPED[stopped];
  return failure(ended);
}

function failure({ result, refused, resetsAt, retrying, began, now }: Ended): Outcome {
  const reason = result?.terminal_reason;
  const subtype = result?.subtype;
  // Only an interrupt ends it so. The runner's own were seen to above, so a person did it. First here: it must not start again by itself, also at a limit.
  if (reason === "aborted_streaming" || reason === "aborted_tools") return fail("claude_error", "Claude was stopped in the Claude app.");
  if (subtype === "error_max_turns" || reason === "max_turns") return fail("turn_limit", "Claude reached the turn limit of this stage.");
  if (subtype === "error_max_budget_usd" || reason === "budget_exhausted") return fail("size_limit", "Claude reached the cost limit of this stage.");
  if (subtype === "error_max_structured_output_retries" || reason === "structured_output_retry_exhausted") return fail("bad_result", "Claude did not give a valid result.");

  const status = result?.subtype === "success" ? (result.api_error_status ?? null) : null;
  if (status === 429 || refused === "rate_limit" || reason === "five_hour_line_reached" || resetsAt !== undefined) return { outcome: "waiting", resumesAt: resetTime(resetsAt, now) };
  const startup = result && "startup_failure_reason" in result ? result.startup_failure_reason : undefined;
  if (status === 401 || refused === "authentication_failed" || startup === "org_signin_ended") return fail("login", "Claude needs to be signed in again on the runner.", true);
  if ((status ?? 0) >= 500 || refused === "overloaded" || refused === "server_error" || retrying || (reason === "api_error" && status === null && !refused)) {
    return fail("network", "Claude could not be reached or was overloaded.", true);
  }
  if (startup || !began) return fail("start_failed", "Claude could not start.", true);
  // Its process ended without a word.
  if (!result) return fail("claude_error", "Claude ended unexpectedly.", true);
  if (result.subtype === "success" && !result.is_error) return fail("bad_result", "Claude did not give a valid result.");
  return fail("claude_error", explained(reason));
}

function explained(reason: SDKResultMessage["terminal_reason"]): string {
  switch (reason) {
    case "blocking_limit":
    case "prompt_too_long":
    case "rapid_refill_breaker":
      return "The work became too large for Claude to keep in mind.";
    case "malformed_tool_use_exhausted":
      return "Claude gave up after repeated wrong tool calls.";
    case "image_error":
      return "Claude could not read an image.";
    default:
      return "Claude stopped with an error.";
  }
}

/** A time that isn't ahead would start the run again and again, so it counts as unknown. */
function resetTime(seconds: number | undefined, now: number): string {
  const at = (seconds ?? 0) * 1000;
  return new Date(at > now && at - now < MAX_RESET ? at : now + UNKNOWN_RESET).toISOString();
}

const SESSION_GONE = "No conversation found with session ID:";

/** Whether the session to go on with isn't on this disk any more. */
export function isSessionGone({ result, errors }: Pick<Ended, "result" | "errors">): boolean {
  if (result && result.subtype !== "success") {
    return result.startup_failure_reason === "resume_target_not_found" || result.errors.some((error) => error.startsWith(SESSION_GONE));
  }
  return !result && !!errors?.includes(SESSION_GONE);
}

/**
 * The session's totals, also of its earlier attempts. Undefined without
 * numbers: a failed start has zeros, and Tasky would count from them.
 */
export function usageReport(result: SDKResultMessage): UsageReport | undefined {
  const models = Object.values(result.modelUsage ?? {});
  const sum = (of: (m: (typeof models)[number]) => number) => models.reduce((all, m) => all + of(m), 0);
  const report = {
    sessionId: result.session_id,
    usd: result.total_cost_usd,
    input: sum((m) => m.inputTokens),
    output: sum((m) => m.outputTokens),
    cacheRead: sum((m) => m.cacheReadInputTokens),
    cacheWrite: sum((m) => m.cacheCreationInputTokens),
  };
  const { sessionId, usd, ...tokens } = report;
  const valid = models.length > 0 && !!sessionId && Number.isFinite(usd) && usd >= 0 && Object.values(tokens).every((n) => Number.isSafeInteger(n) && n >= 0);
  return valid ? report : undefined;
}
