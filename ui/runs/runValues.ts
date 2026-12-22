// What a task card says about its AI run, and what its run panel shows.
import { formatDateTime, formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import type { RunState } from "@/lib/runner";
import type { TaskDetail } from "@/lib/taskDetail";
import { ACTIVE_STATES, type AiRunner, type RunView, type TaskRun } from "@/lib/workflow";

export type RunTone = "blue" | "amber" | "red" | "grey";
export type RunLabel = { text: string; tone: RunTone };

/** Claude's work on this run isn't over, so changing its task would cancel it. */
export const isActiveRun = (run: TaskRun | undefined): boolean => !!run && ACTIVE_STATES.includes(run.state);

const LABELS: Record<Exclude<TaskRun["state"], "queued">, RunLabel> = {
  awaiting_start: { text: "Waiting for approval to start", tone: "amber" },
  running: { text: "Claude is working", tone: "blue" },
  awaiting_input: { text: "Claude has a question", tone: "amber" },
  awaiting_approval: { text: "Needs approval", tone: "amber" },
  // The server leaves a run that succeeded off its task.
  succeeded: { text: "Done", tone: "grey" },
  failed: { text: "Failed", tone: "red" },
  canceled: { text: "Cancelled", tone: "grey" },
};

/** "Waiting for Claude limit", with when it goes on if that is known and still ahead. */
function limitText(until: string | null, now: Date, prefs: DateFormatPrefs): string {
  const at = until ? new Date(until) : null;
  if (!at || at <= now) return "Waiting for Claude limit";
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const time = at.toDateString() === now.toDateString() ? formatTime(at, prefs) : formatDateTime(at, prefs, { style: "short", weekday: false, today });
  return `Waiting for Claude limit, resumes at ${time}`;
}

export function runLabel(run: TaskRun, runner: AiRunner | null, now: Date, prefs?: DateFormatPrefs): RunLabel {
  if (run.state !== "queued") return LABELS[run.state];
  const grey = (text: string): RunLabel => ({ text, tone: "grey" });
  if (run.wait === "daily_limit") return grey("Daily limit reached, starts tomorrow");
  if (run.wait === "usage_limit") return grey(limitText(run.until, now, prefs));
  if (runner?.state === "limit") return grey(limitText(runner.until, now, prefs));
  if (run.wait === "retry") return grey("Trying again soon");
  return grey(runner?.state === "offline" || runner?.state === "login" ? "Waiting for the AI runner" : "Queued");
}

/**
 * The run the task's panel shows, and all of the task's runs; null for no
 * panel. `run` is the card's (the snapshot's), of the status the task is in;
 * `runs` the detail's, newest first, null while it loads. In an AI stage it is
 * that stage's newest run (`runId` null: none yet), else the newest of all.
 */
export function panelTarget({ topLevel, aiStage, status, run, runs }: { topLevel: boolean; aiStage: boolean; status: string; run: TaskRun | undefined; runs: TaskDetail["runs"] | null }): { runId: string | null; runs: TaskDetail["runs"] } | null {
  if (!topLevel) return null;
  if (!runs) return run ? { runId: run.id, runs: [] } : null;
  if (aiStage) return { runId: run?.id ?? runs.find((r) => r.statusId === status)?.id ?? null, runs };
  // The card's run counts as newest only while the detail hasn't heard of it.
  const runId = run && !runs.some((r) => r.id === run.id) ? run.id : (runs[0]?.id ?? run?.id);
  return runId ? { runId, runs } : null;
}

/**
 * The buttons a run's state gives. `member`: a member or above, who alone may
 * press any. `retry`: the task is in the AI stage this run was for.
 */
export function runOffers({ state, request }: Pick<RunView, "state" | "request">, { member, retry }: { member: boolean; retry: boolean }): { decide: "start" | "result" | "input" | null; cancel: boolean; retry: boolean } {
  const decide = member && request && request.kind !== "tool" ? request.kind : null;
  return {
    decide,
    // While it waits for a person, Stop does this.
    cancel: member && !decide && ACTIVE_STATES.includes(state),
    retry: member && retry && (state === "failed" || state === "canceled"),
  };
}

/** What the panel says about the runner while a run, or one not started yet (null), waits for it. */
export function runnerNotice(runner: AiRunner | null, state: RunState | null): string | null {
  if (state !== null && state !== "queued" && state !== "running") return null;
  if (runner?.state === "offline") return "The AI runner is offline";
  if (runner?.state === "login") return "Claude needs to be signed in again. Runs will continue after that.";
  return null;
}
