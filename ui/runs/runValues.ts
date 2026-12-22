// What a task card says about its AI run.
import { formatDateTime, formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { ACTIVE_STATES, type AiRunner, type TaskRun } from "@/lib/workflow";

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
