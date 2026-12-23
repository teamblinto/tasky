// What a task card says about its AI run, and what its run panel shows.
import { formatDateTime, formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import type { RunState } from "@/lib/runner";
import type { DetailRepo, TaskDetail } from "@/lib/taskDetail";
import type { Task } from "@/lib/tasks";
import { ACTIVE_STATES, type AiRunner, type RunEventsPage, type RunView, type TaskRun } from "@/lib/workflow";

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

/** When a limit lifts: the time, with the date on another day. */
function resetTime(at: Date, now: Date, prefs: DateFormatPrefs): string {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return at.toDateString() === now.toDateString() ? formatTime(at, prefs) : formatDateTime(at, prefs, { style: "short", weekday: false, today });
}

/** "Waiting for Claude limit", with when it goes on if that is known and still ahead. */
function limitText(until: string | null, now: Date, prefs: DateFormatPrefs): string {
  const at = until ? new Date(until) : null;
  if (!at || at <= now) return "Waiting for Claude limit";
  return `Waiting for Claude limit, resumes at ${resetTime(at, now, prefs)}`;
}

export function runLabel(run: TaskRun, runner: AiRunner | null, now: Date, prefs?: DateFormatPrefs): RunLabel {
  if (run.outcome) return { text: run.outcome === "changes" ? "Asked for changes" : "Needs a person", tone: "amber" };
  if (run.state !== "queued") return LABELS[run.state];
  const grey = (text: string): RunLabel => ({ text, tone: "grey" });
  if (run.wait === "daily_limit") return grey("Daily limit reached, starts tomorrow");
  if (run.wait === "usage_limit") return grey(limitText(run.until, now, prefs));
  if (runner?.state === "limit") return grey(limitText(runner.until, now, prefs));
  if (run.wait === "retry") return grey("Trying again soon");
  return grey(runner?.state === "offline" || runner?.state === "login" ? "Waiting for the AI runner" : "Queued");
}

const CHANGE_LINES: Record<DetailRepo["state"], string> = {
  none: "Closed without going live",
  open: "Not live yet",
  waiting: "Waiting for someone to approve it, or ask for changes, on GitHub",
  merging: "Going to the live site now",
  live: "Live",
  reverted: "Taken back from the live site. Nothing else is merged until the owner or a manager has pressed Resume in the project’s workflow.",
  stopped: "It may not be live. Look at the pull request on GitHub. Nothing else is merged until the owner or a manager has pressed Resume in the project’s workflow.",
};

/** What a task says about its pull request. `risky`: it waits for a review; `permanent`: it changes the database. */
export type ChangeView = { link: { href: string; text: string } | null; line: string; reason: string; risky: { reasons: DetailRepo["reasons"]; permanent: boolean } | null };

export function changeView({ state, number, url, reason, reasons }: DetailRepo, status: string): ChangeView {
  return {
    link: url.startsWith("https://github.com/") ? { href: url, text: `Pull request #${number}` } : null,
    line: CHANGE_LINES[state],
    // In Blocked the task's Blocked reason already says it.
    reason: status === "blocked" ? "" : reason,
    risky: state === "waiting" ? { reasons, permanent: reasons.some((r) => r.file.startsWith("db/")) } : null,
  };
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

/** The person's own change of where the task is, which the server hasn't answered yet. `saved` is the server's task. */
export function movingTask(saved: Task | undefined, shown: Task): boolean {
  return !saved || saved.status !== shown.status || saved.parent !== shown.parent || saved.projectId !== shown.projectId;
}

type ToolState = "started" | "done" | "failed";
type TextKind = "message" | "thinking" | "note" | "human" | "progress";
/** One row of the feed; `key` is the `seq` of its first event. `stopped`: its end never came. */
export type FeedItem = { key: number } & (
  | { kind: TextKind; text: string }
  | { kind: "tool"; label: string; detail: string; state: ToolState | "stopped" }
  | { kind: "file"; name: string; fileId: string | null; reason?: string }
);
type ToolRow = Extract<FeedItem, { kind: "tool" }>;
/** `count`: the events taken in. `tools`: where each tool id's newest row is. `open`: the rows still at it. */
export type Feed = { count: number; items: FeedItem[]; tools: ReadonlyMap<string, number>; open: ReadonlySet<number> };
export const EMPTY_FEED: Feed = { count: 0, items: [], tools: new Map(), open: new Set() };
const TEXT_KINDS: ReadonlySet<string> = new Set<TextKind>(["message", "thinking", "note", "human", "progress"]);

/**
 * The feed with what is new of `events` (all of a run's, in `seq` order). A
 * tool call has one row, where it first appears. Claude says nothing while a
 * call runs, so one still open when it does was cut off (a lost runner, a
 * restart). A kind this tab doesn't know gives no row. Rows that don't change
 * stay the same objects, so only new and changed ones are drawn again.
 */
export function addToFeed(feed: Feed, events: RunEventsPage["events"]): Feed {
  const from = events.length < feed.count ? EMPTY_FEED : feed;
  const items = [...from.items];
  const tools = new Map(from.tools);
  const open = new Set(from.open);
  for (const event of events.slice(from.count)) {
    const key = event.seq;
    if (event.kind === "file") {
      items.push({ key, kind: event.kind, ...(event.payload as { name: string; fileId: string | null; reason?: string }) });
    } else if (event.kind === "tool") {
      const { toolId, label, detail, state } = event.payload as { toolId: string; label: string; detail: string; state: ToolState };
      let at = tools.get(toolId);
      let row = at === undefined ? undefined : (items[at] as ToolRow);
      // The id again after its call ended: another call.
      if (state === "started" && (row?.state === "done" || row?.state === "failed")) row = undefined;
      if (!row) {
        at = items.length;
        tools.set(toolId, at);
        items.push({ key, kind: "tool", label, detail, state });
      } else {
        // An empty label or detail keeps the one there is.
        items[at!] = { ...row, label: label || row.label, detail: detail || row.detail, state };
      }
      if (state === "started") open.add(at!);
      else open.delete(at!);
    } else if (TEXT_KINDS.has(event.kind)) {
      if (event.kind === "message" || event.kind === "thinking") {
        for (const at of open) items[at] = { ...(items[at] as ToolRow), state: "stopped" };
        open.clear();
      }
      items.push({ key, kind: event.kind, text: (event.payload as { text: string }).text });
    }
  }
  return { count: events.length, items, tools, open };
}

/** How many rows show at first, and how many more each "Show earlier" adds. */
export const FEED_ROWS = 50;

/** The first row shown: `from` is the key of the one held there, null for the newest ones. */
export function feedStart(items: FeedItem[], from: number | null): number {
  if (from === null) return Math.max(0, items.length - FEED_ROWS);
  return Math.max(0, items.findIndex((item) => item.key >= from));
}

/**
 * Where the task was when the person moved it with something typed for its
 * run: it ends what was asked, so nobody else decided. A move that fails leaves
 * the task where it was, and is forgotten.
 */
export function ownMove(from: string | undefined, moving: boolean, place: string): string | undefined {
  if (moving) return from ?? place;
  return from === place ? undefined : from;
}

/** What a run used, or null without numbers. Tokens are all of them, cached ones too. */
export function usageLine(usage: RunView["usage"]): string | null {
  if (!usage) return null;
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  const parts = [
    tokens > 0 && `${tokens.toLocaleString("en-US")} tokens`,
    usage.usd >= 0.005 && `about $${usage.usd.toFixed(2)} of work (an estimate)`,
  ].filter(Boolean);
  return parts.join(" · ") || null;
}

/** Claude's limit, of the fullest window. A window that has reset since it was read says nothing. */
export function limitLine(runner: AiRunner | null, now: Date, prefs?: DateFormatPrefs): string | null {
  const [window] = (runner?.usage ?? [])
    .map((w) => ({ percent: w.percent, at: w.resetsAt ? new Date(w.resetsAt) : null }))
    .filter((w) => (w.percent !== null || w.at) && (!w.at || w.at > now))
    .sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1));
  if (!window) return null;
  const parts = [window.percent !== null && `${Math.round(window.percent)}% used`, window.at && `resets at ${resetTime(window.at, now, prefs)}`];
  return `Claude limit: ${parts.filter(Boolean).join(", ")}`;
}
