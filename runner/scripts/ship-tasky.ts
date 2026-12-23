// The stand-in for Tasky in check-ship.ts: it hands out the runs of a few tasks
// and moves them as Tasky does (docs/ai-workflow-phase3-plan.md §2), without a
// person ever moving one. One change is between its review and its end at a time.
import { createId } from "../../lib/ids.ts";
import { claimBody, finishBody, repoReport, type ClaimReply, type EventsReply, type FinishBody, type RepoList, type RepoReply, type RepoReport, type RunJob, type TaskChange, type TaskForRun } from "../../lib/runner.ts";
import { fakeTasky } from "../test/fake-tasky.ts";

/** What Claude's stand-in writes in each code run of a task. */
export type Files = Record<string, string>;
export type Task = {
  id: string;
  title: string;
  code: Files[];
  change: TaskChange;
  /** The stage whose run comes next, or goes on. */
  next: "code" | "review" | null;
  running: boolean;
  /** How many code runs were given out. */
  codes: number;
  run: { id: string; attempt: number; sessionId: string | null; seq: number };
  reports: RepoReport[];
  finishes: FinishBody[];
};

/** Who may move `main` or follow a deploy now. Those who ask with `hold` come before a review. */
export function turns() {
  let holder: string | undefined;
  const waiting: { name: string; go: () => void }[] = [];
  return {
    take(name: string): boolean {
      if (holder === undefined && !waiting.length) holder = name;
      return holder === name;
    },
    hold: (name: string) =>
      new Promise<void>((go) => {
        if (holder !== undefined) return void waiting.push({ name, go });
        holder = name;
        go();
      }),
    release(name: string): void {
      if (holder !== name) return;
      const next = waiting.shift();
      holder = next?.name;
      next?.go();
    },
  };
}
export type Turns = ReturnType<typeof turns>;

export async function standIn(repo: string, main: Turns) {
  const tasks: Task[] = [];
  const url = `https://github.com/${repo}`;
  const of = (runId: string) => tasks.find((task) => task.run.id === runId);

  /** The review and what follows it are over, one way or the other. */
  function settle(task: Task): void {
    if (!task.running && task.change.state !== "merging") main.release(task.id);
  }

  function give(): RunJob | null {
    const task = tasks.find((t) => t.next && !t.running && t.change.state !== "merging" && (t.next === "code" || main.take(t.id)));
    if (!task) return null;
    const step = task.next!;
    const resumed = task.run.attempt > 0;
    task.running = true;
    task.run.attempt++;
    if (step === "code" && !resumed) task.codes++;
    return {
      ...{ id: task.run.id, lease: createId(), attempt: task.run.attempt, nextSeq: task.run.seq + 1, workspaceId: "space12345", projectId: "project123", taskId: task.id, name: `${task.title} · ${step}` },
      ...{ sessionId: task.run.sessionId, remoteSessionId: null },
      config: { stage: { id: "stage12345", name: step }, projectInstruction: "", stageInstruction: "", model: "haiku", limits: { turns: 60, minutes: 30, usd: 5 }, approveAfter: false, network: "restricted", shell: step === "review", repo: { url, step } },
      used: { turns: 0, seconds: 0, usd: 0 },
      next: { kind: resumed ? "resume" : "start", text: "" },
    };
  }

  function start(task: Task, step: Task["next"]): void {
    task.next = step;
    task.run = { id: createId(), attempt: 0, sessionId: null, seq: 0 };
  }

  function finish(task: Task, body: FinishBody): void {
    const step = task.next;
    task.finishes.push(body);
    task.running = false;
    task.run.sessionId = body.sessionId ?? task.run.sessionId;
    if (body.outcome === "completed" && step === "code") start(task, "review");
    else if (body.outcome === "changes") {
      task.change.feedback = body.feedback;
      start(task, "code");
      // The same run goes on. Three tries, as in Tasky.
    } else if (body.outcome !== "paused" && !(body.outcome === "failed" && body.retryable && task.run.attempt < 3)) task.next = null;
    settle(task);
  }

  function report(r: RepoReport): RepoReply {
    const task = tasks.find((t) => t.id === r.taskId);
    if (!task) return { answer: "taken" };
    const { change } = task;
    const was = change.state;
    task.reports.push(r);
    change.state = r.state;
    if (r.state === "merging") {
      change.commit = r.commit;
      return { answer: r.byPerson ? "taken" : "go" };
    }
    if (r.state === "open") {
      Object.assign(change, { n: r.n, number: r.number, url: r.url, commit: r.commit, ready: r.ready ?? change.ready });
      // From the runner's look at GitHub: a person has reviewed it.
      if (was === "waiting" && !task.running) {
        change.feedback = r.feedback ?? "";
        start(task, r.feedback === undefined ? "review" : "code");
      }
    }
    if (r.state === "reverted") change.feedback = r.feedback ?? "";
    settle(task);
    return { answer: "taken" };
  }

  const server = await fakeTasky(({ method, url: path, body }) => {
    const json = () => JSON.parse(body.toString()) as unknown;
    const [, runId = "", what] = /^\/api\/runner\/runs\/([^/]+)\/(\w+)/.exec(path) ?? [];
    if (path === "/api/runner/claim") return { json: { run: claimBody.parse(json()).want > 0 ? give() : null, pausedUntil: null, remove: [] } satisfies ClaimReply };
    if (path === "/api/runner/repo" && method === "POST") return { json: report(repoReport.parse(json())) };
    if (path === "/api/runner/repo") {
      const watch = tasks.flatMap(({ id, run, running, next, change: { number, url: at, state, n, commit, ready } }) =>
        number && at && !running && !next && (state === "waiting" || state === "open") ? [{ taskId: id, runId: run.id, number, url: at, state, n, commit, ready }] : [],
      );
      return { json: { watch, close: [] } satisfies RepoList };
    }
    const task = of(runId);
    // Of a run that is over: nothing of it counts any more.
    if (!task?.running) return { status: 409, json: { error: { code: "lease_lost" } } };
    if (what === "events") {
      const { events = [], sessionId } = json() as { events?: { seq: number }[]; sessionId?: string };
      task.run.seq = Math.max(task.run.seq, ...events.map((event) => event.seq));
      task.run.sessionId = sessionId ?? task.run.sessionId;
      return { json: { cancel: false } satisfies EventsReply };
    }
    if (what === "task") {
      const none = { description: "", blockedReason: "", priority: "", due: "", links: [], comments: [], subtasks: [], earlier: [], files: [] };
      return { json: { name: task.title, project: "Rehearsal", ...none, repo: { ...task.change } } satisfies TaskForRun };
    }
    if (what === "files") return { json: { id: createId() } };
    finish(task, finishBody.parse(json()));
    return { json: { state: "succeeded" } };
  });

  return {
    url: server.url,
    close: server.close,
    add(id: string, title: string, code: Files[]): Task {
      const task = { id, title, code, change: { state: "none", n: 0, number: null, url: null, commit: null, ready: null, feedback: "" }, running: false, codes: 0, reports: [], finishes: [] } as unknown as Task;
      start(task, "code");
      tasks.push(task);
      return task;
    },
    /** What Claude's stand-in does in this run, in the words of test/fake-claude.mjs. */
    steps(runId: string): unknown[] {
      const task = of(runId);
      if (task?.next === "review") return [["say", "Looking"], ["done", { review: "ready", summary: "It looks right." }]];
      const files = task?.code[Math.min(task.codes, task.code.length) - 1] ?? {};
      return [["say", "Working"], ...Object.entries(files).map(([name, text]) => ["write", name, text]), ["done", { title: `feat: ${task?.title ?? "nothing"}`, summary: "A rehearsed change." }]];
    },
  };
}
export type StandIn = Awaited<ReturnType<typeof standIn>>;
