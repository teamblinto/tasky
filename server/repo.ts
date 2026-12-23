// A task's change in the project's repository (docs/ai-workflow-phase3-plan.md
// §2): the states the AI runner reports, "may I merge?", which pull requests
// the runner looks at, and what moves the task because of them. From "go" on a
// change belongs to the task and the runner, not to a run or its lease.
//
// Lock order: server/runState.ts. A report takes the workspace, then `for
// update` the workflows of the repository's project and of the task's (by
// project id), the task, its runs, then requests and notifications. The
// workflow row makes "go" exclusive: a second one waits, then sees the first.
// A finish holds the same row `for key share` and in the same order, a save
// `for update`, and a claim passes over a row it can't have, so none of them
// can wait in a circle with a report. The jobs below go the same way, one task
// per transaction.
import { and, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId, isValidId } from "../lib/ids.ts";
import { escapeHtml, sanitizeRichHtml } from "../lib/richText.ts";
import type { RepoChange, RepoList, RepoReply, RepoReport, RepoStep, RunConfig } from "../lib/runner.ts";
import { projectStatuses, taskFromRow, withOutOfSprint, type Task } from "../lib/tasks.ts";
import { ACTIVE_STATES, MAX_ROUNDS, NO_CHANGE, type TaskRepo } from "../lib/workflow.ts";
import { publish, type Routed } from "./events.ts";
import type { Emit, Tx } from "./mutation.ts";
import { notifier, notifyRunner } from "./notify.ts";
import { HttpError } from "./policy.ts";
import { deciders, isDeadlock, isManager, lockWorkflows, mergingIn, openToGuest, runsAfterStatus } from "./runState.ts";
import { TASK_COLUMNS } from "./snapshot.ts";
import { loadWorld, lockTasks, writeTaskChange, type World } from "./tasks.ts";

const r = schema.aiRuns;
const t = schema.tasks;
const p = schema.projectWorkflows;
const g = schema.workflowStages;
const e = schema.aiRunEvents;

const HOUR = 3_600_000;
const TRIES = 3;
/** Without a word this long, nobody knows what became of a merge. */
const SILENT_MS = 6 * HOUR;
/** How long a repository run may wait without a known end. */
const STUCK_MS = 48 * HOUR;

const GUEST = "A guest can open this project. Remove their access, then move the task to go on.";
const NO_MANAGER = "Whoever started this may no longer start runs in this project. A manager or the owner has to move the task to go on.";
const NOT_ON = "Someone answered on GitHub, but this project's workflow is off or has no stage for it. Turn the workflow on, or move the task, to go on.";

const isOver = (state: string) => state === "live" || state === "reverted" || state === "stopped";
const pullUrl = (repoUrl: string, number: number) => `${repoUrl}/pull/${number}`;
const isThis = (change: TaskRepo | null, url: string) => change?.url?.toLowerCase() === url.toLowerCase();

/** Whether a change's link is of this repository: its task or the address may have changed since. */
export const isOf = (url: string | null, repoUrl: string | null) => !!url && !!repoUrl && url.toLowerCase().startsWith(`${repoUrl.toLowerCase()}/pull/`);

/** A saved change, whole. */
const changeFrom = (saved: unknown): TaskRepo | null => (saved ? { ...NO_CHANGE, ...(saved as Partial<TaskRepo>) } : null);

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

/**
 * What a report means for the saved change. `url`: the reported pull
 * request's. "new": the task's next pull request. "old": about one that isn't
 * the task's current one. "same": nothing new. "again": a question about a
 * change that is merging. "refused": no such step.
 */
export function stepOf(change: TaskRepo | null, report: RepoReport, url: string): "new" | "step" | "same" | "again" | "old" | "refused" {
  if (!change || !isThis(change, url)) {
    if (report.state !== "open" || report.n <= (change?.n ?? 0)) return "old";
    return change && ["open", "waiting", "merging"].includes(change.state) ? "refused" : "new";
  }
  const from = change.state;
  const when = (...states: string[]) => (states.includes(from) ? "step" : "refused");
  switch (report.state) {
    case "none":
      return from === "none" ? "same" : from === "merging" ? "refused" : "step";
    case "open":
      if (from === "open" && change.commit === report.commit && change.runId === report.runId && (!report.ready || report.ready === change.ready) && (report.feedback === undefined || report.feedback === change.feedback)) return "same";
      // Tasky says `stopped` by itself after 6 hours, also when nothing was merged.
      return when("open", "waiting", "merging", "stopped");
    case "waiting":
      if (from === "waiting" && change.commit === report.commit && change.runId === report.runId) return "same";
      return when("open", "waiting");
    case "merging":
      return from === "merging" ? "again" : report.byPerson ? when("open", "waiting") : when("open");
    case "live":
      return from === "live" ? "same" : when("merging", "stopped");
    case "reverted":
      return from === "reverted" ? "same" : when("merging", "stopped");
    case "stopped":
      // Tasky may have said so itself: then the runner's reason is the better one.
      return from === "stopped" && change.reason === (report.reason || DEFAULT_REASONS.stopped) ? "same" : when("merging", "stopped");
  }
}

// ---------------------------------------------------------------------------
// Moving the task, as Claude
// ---------------------------------------------------------------------------

type Mover = { workspaceId: string; task: Task; runId: string; startedBy: string | null };

async function setStatus(tx: Tx, emit: Emit, w: World, { workspaceId, task, runId, startedBy }: Mover, status: string, start: boolean): Promise<void> {
  const { after } = await writeTaskChange(tx, w, emit, task, withOutOfSprint({ ...task, status }, task, w.sprints), { workspaceId, userId: "", runId });
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId, actorId: null, via: "ai", action: "run.advance", targetType: "task", targetId: task.id, details: { runId, from: task.status, to: status } });
  // Without a manager the run waits for one; without anybody it is the owner's.
  const owner = [...w.roles].find(([, role]) => role === "owner")?.[0] ?? "";
  const by = { userId: startedBy ?? owner, role: w.roles.get(startedBy ?? "") ?? ("guest" as const) };
  await runsAfterStatus(tx, emit, w, { workspaceId, before: task, after, by, start, ai: true });
}

/** Adds a reason to a Blocked task's own. Plain text: it may be the runner's or Claude's, so nothing in it becomes a link. `fresh`: the task is just being blocked, and an older reason is out of date. False: it says so already. */
async function addReason(tx: Tx, taskId: string, reason: string, fresh = false): Promise<boolean> {
  const html = sanitizeRichHtml(`<p>${escapeHtml(reason).replace(/\n/g, "<br>")}</p>`);
  const [{ note }] = await tx.select({ note: t.blockNoteHtml }).from(t).where(eq(t.id, taskId));
  const old = fresh ? "" : (note ?? "");
  if (old.includes(html)) return false;
  await tx.update(t).set({ blockNoteHtml: old + html }).where(eq(t.id, taskId));
  return true;
}

/**
 * Puts a task in Blocked with the reason and tells whoever started it and the
 * owner, or only one of them when it waits for a review on GitHub. Save the
 * run's own end first: what is still active is cancelled. Emits: as
 * writeTaskChange and runsAfterStatus, and inbox new.
 */
export async function blockTask(tx: Tx, emit: Emit, w: World, by: Mover, reason: string, review = false): Promise<void> {
  const { workspaceId, task } = by;
  const already = task.status === "blocked";
  if (!already && projectStatuses(w.places, task.projectId).some((s) => s.id === "blocked")) await setStatus(tx, emit, w, by, "blocked", false);
  await addReason(tx, task.id, reason, !already);
  emit({ type: "task", id: task.id, op: "upd" }, { places: [{ type: "project", id: task.projectId }] });
  const people = new Set(deciders(w.roles, w.data, by, { projectId: task.projectId, pm: "", assignee: "" }));
  if (!review) for (const [id, role] of w.roles) if (role === "owner") people.add(id);
  const notify = await notifier(tx, { workspaceId, userId: "" }, w.data, emit, { ai: true });
  // Never the reason: it may hold Claude's words.
  const text = review ? "is waiting for a review on GitHub" : "is blocked and needs you";
  for (const to of people) await notify({ to, kind: "approval", taskId: task.id, projectId: task.projectId, text, parts: { pre: text, hl: "", post: "" } });
}

/** The project's stage with this step, while its workflow is on. */
async function stageWith(tx: Tx, projectId: string, step: RepoStep): Promise<string | null> {
  const [stage] = await tx
    .select({ id: g.statusId })
    .from(g)
    .innerJoin(p, and(eq(p.projectId, g.projectId), eq(p.enabled, true)))
    .where(and(eq(g.projectId, projectId), eq(g.repoStep, step), eq(g.mode, "ai")));
  return stage?.id ?? null;
}

const activeRuns = (tx: Tx, taskId: string) => tx.$count(r, and(eq(r.taskId, taskId), inArray(r.state, [...ACTIVE_STATES])));

// ---------------------------------------------------------------------------
// How a repository run ends (server/runs.ts, finishRun)
// ---------------------------------------------------------------------------

/**
 * For the end of a run in a project with a repository. The caller holds
 * everything down to the run, and saves the run's own end before `block` or
 * `sendBack`. Neither moves the task while its change is merging (the change's
 * end does), nor when it left the run's stage.
 */
export async function repoRun(tx: Tx, emit: Emit, run: Pick<typeof r.$inferSelect, "id" | "workspaceId" | "taskId" | "statusId" | "startedBy">, repo: NonNullable<RunConfig["repo"]>) {
  const [row] = await tx.select({ ...TASK_COLUMNS, repo: t.repo }).from(t).where(and(eq(t.id, run.taskId), eq(t.status, run.statusId), isNull(t.deletedAt)));
  const change = changeFrom(row?.repo);
  const merging = change?.state === "merging";
  const by = row && { workspaceId: run.workspaceId, task: taskFromRow(row), runId: run.id, startedBy: run.startedBy };
  const save = async (set: Partial<TaskRepo>) => void (change && (await tx.update(t).set({ repo: { ...change, ...set } }).where(eq(t.id, run.taskId))));

  /** `review`: the run ended as `blocked`, so a change that is `waiting` needs a review and nothing else. */
  const block = async (reason: string, review = false) => {
    if (by && !merging) await blockTask(tx, emit, await loadWorld(tx, run), by, reason, review && change?.state === "waiting");
  };
  return {
    merging,
    block,
    /** Whether `completed` is true: a pull request of this run, or a merge. */
    didIt: () => {
      if (repo.step === "code") return merging || (change?.state === "open" && change.runId === run.id);
      if (repo.step === "review") return merging || (!!change && isOver(change.state) && change.runId === run.id);
      return true;
    },
    /** What the last review or person asked for is done. */
    clearFeedback: () => save({ feedback: "" }),
    /** Whether `number` is the task's open pull request. */
    isOpen: (number: number) => isThis(change, pullUrl(repo.url, number)) && (change!.state === "open" || change!.state === "waiting"),
    /** Back to the code stage with what to fix, or Blocked after too many rounds of a kind. */
    sendBack: async (cause: "review" | "ci" | "conflict", feedback: string) => {
      if (!by || !change || merging) return;
      const kind = cause === "review" ? "review" : "failed";
      const rounds = { ...change.rounds, [kind]: change.rounds[kind] + 1 };
      await save({ state: "open", feedback, rounds });
      const w = await loadWorld(tx, run);
      const code = await stageWith(tx, by.task.projectId, "code");
      const why =
        rounds[kind] > MAX_ROUNDS
          ? kind === "review"
            ? `The review asked for changes ${rounds.review} times.`
            : `CI or the merge with main failed ${rounds.failed} times.`
          : openToGuest(w.roles, w.data, by.task.projectId)
            ? GUEST
            : !code
              ? "The project has no stage that changes the code."
              : null;
      if (why || !code) await blockTask(tx, emit, w, by, why ?? "");
      else await setStatus(tx, emit, w, by, code, true);
    },
  };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

type On = {
  tx: Tx;
  emit: Emit;
  w: World;
  workspaceId: string;
  repoUrl: string;
  task: Task;
  /** In the Trash. */
  gone: boolean;
  change: TaskRepo | null;
  /** The workflow of the repository's project. */
  queue: typeof p.$inferSelect | undefined;
};

/**
 * Runs `change` with everything held that a report may need, in one
 * transaction, and publishes its events. Again, with nothing written, when the
 * task or the repository changed project meanwhile, or after a deadlock.
 */
async function onChange<T>({ workspaceId, taskId, repoUrl }: { workspaceId: string; taskId: string; repoUrl: string }, change: (on: On) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    const events: Routed[] = [];
    const emit: Emit = (event, to) => void events.push({ event, to });
    const done = await getDb()
      .transaction(async (tx) => {
        const projectOf = async () => (await tx.select({ id: t.projectId }).from(t).where(and(eq(t.id, taskId), eq(t.workspaceId, workspaceId))))[0]?.id;
        const queueOf = async () => (await tx.select().from(p).where(and(eq(p.workspaceId, workspaceId), sql`lower(${p.repoUrl}) = lower(${repoUrl})`)))[0];
        const projectId = await projectOf();
        if (!projectId) throw new HttpError(404, "not_found");
        const held = (await queueOf())?.projectId;
        await lockWorkflows(tx, workspaceId, [...new Set([projectId, ...(held ? [held] : [])])]);
        await lockTasks(tx, eq(t.id, taskId));
        const queue = await queueOf();
        if ((await projectOf()) !== projectId || queue?.projectId !== held) return null;
        const w = await loadWorld(tx, { workspaceId });
        const [row] = await tx.select({ ...TASK_COLUMNS, repo: t.repo, deletedAt: t.deletedAt }).from(t).where(eq(t.id, taskId));
        return { value: await change({ tx, emit, w, workspaceId, repoUrl, task: taskFromRow(row), gone: !!row.deletedAt, change: changeFrom(row.repo), queue }) };
      })
      .catch((error: unknown) => {
        if (tries < TRIES && isDeadlock(error)) return null;
        throw error;
      });
    if (done) {
      if (events.length) publish(workspaceId, events, null);
      return done.value;
    }
    // The runner sends it again.
    if (tries >= TRIES) throw new Error("the task kept changing project");
  }
}

/** The task is there, in the repository's own project. */
const isHere = (on: On) => !on.gone && on.task.projectId === on.queue?.projectId;

async function saveChange(on: On, set: Partial<TaskRepo>): Promise<void> {
  on.change = { ...(on.change ?? NO_CHANGE), ...set, at: new Date().toISOString() };
  await on.tx.update(t).set({ repo: on.change }).where(eq(t.id, on.task.id));
  if (!on.gone) on.emit({ type: "task", id: on.task.id, op: "upd" }, { places: [{ type: "project", id: on.task.projectId }] });
}

const audit = (on: On, runId: string, number: number | null, state: string) =>
  on.tx.insert(schema.auditLog).values({ id: createId(), workspaceId: on.workspaceId, actorId: null, via: "ai", action: "repo.change", targetType: "task", targetId: on.task.id, details: { runId, number, state } });

/**
 * Nothing starts and nothing merges in this repository until a Resume. `tell`:
 * no task is blocked by it, so the owner and whoever started the run hear of it
 * here, unless it was stopped already. Emits: project upd, inbox new.
 */
async function stopQueue(on: On, reason: string, tell?: { startedBy: string | null }): Promise<void> {
  if (!on.queue) return;
  await on.tx.update(p).set({ repoStopped: reason }).where(eq(p.projectId, on.queue.projectId));
  if (tell && on.queue.repoStopped === null) {
    const [{ name }] = await on.tx.select({ name: schema.projects.name }).from(schema.projects).where(eq(schema.projects.id, on.queue.projectId));
    // Without the task: it may be in the Trash, and the Inbox shows nothing about those.
    for (const [id, role] of on.w.roles)
      if (role === "owner" || (id === tell.startedBy && isManager(role)))
        await notifyRunner(on.tx, on.workspaceId, id, `No change is merged in ${name} any more, because the last one was taken back or may not be live. Look at it on GitHub, then press Resume in the project's workflow.`, `repo-stopped:${createId()}`, on.emit);
  }
  on.emit({ type: "project", id: on.queue.projectId, op: "upd" }, { places: [{ type: "project", id: on.queue.projectId }] });
}

const DEFAULT_REASONS = { reverted: "The change was taken back after its deploy failed.", stopped: "The change was merged, but it isn't known whether it is live.", none: "The pull request was closed on GitHub." };

/** The end of a change that merged: the task follows, unless a person moved it meanwhile. */
async function endChange(on: On, state: "live" | "reverted" | "stopped", reason: string, feedback?: string): Promise<void> {
  const { tx, emit, w, workspaceId, task } = on;
  const { runId, number, status } = on.change!;
  const follows = isHere(on) && task.status === status;
  await saveChange(on, { state, reason, ...(feedback !== undefined && { feedback }), ...(follows && { status: state === "live" ? "done" : "blocked" }) });
  await audit(on, runId, number, state);
  const [last] = await tx.select({ startedBy: r.startedBy }).from(r).where(eq(r.id, runId));
  const startedBy = last?.startedBy ?? null;
  if (state !== "live") await stopQueue(on, reason, follows ? undefined : { startedBy });
  if (!follows) return;
  // The run that merged did its work, also if it was lost before it could say so.
  const closed = await tx.update(r).set({ state: "succeeded", finishedAt: new Date(), waitReason: null }).where(and(eq(r.id, runId), inArray(r.state, ["queued", "running"]))).returning({ id: r.id });
  if (closed.length) emit({ type: "run", id: runId, op: "upd" }, { places: [{ type: "project", id: task.projectId }] });
  const by = { workspaceId, task, runId, startedBy };
  if (state === "live") await setStatus(tx, emit, w, by, "done", false);
  else await blockTask(tx, emit, w, by, reason);
}

/** Keeps a report about an earlier pull request with its run, once. Its bad end still stops the queue. */
async function noteOld(on: On, report: RepoReport, run: { id: string; state: string; startedBy: string | null }): Promise<void> {
  const { tx } = on;
  const a = schema.auditLog;
  const known = await tx.$count(a, and(eq(a.workspaceId, on.workspaceId), eq(a.targetId, on.task.id), eq(a.action, "repo.change"), sql`${a.details} @> ${JSON.stringify({ runId: run.id, number: report.number, state: report.state, old: true })}::jsonb`));
  if (known) return;
  await tx.insert(a).values({ id: createId(), workspaceId: on.workspaceId, actorId: null, via: "ai", action: "repo.change", targetType: "task", targetId: on.task.id, details: { runId: run.id, number: report.number, state: report.state, old: true } });
  const reason = "reason" in report ? report.reason : "";
  // A run at work numbers its events itself, so nothing is put between them.
  if (!(ACTIVE_STATES as string[]).includes(run.state)) {
    const text = `Pull request #${report.number}, no longer this task's current one: ${report.state}. ${reason}`.trim();
    await tx.insert(e).values({ runId: run.id, seq: sql`(select coalesce(max(${e.seq}), 0) + 1 from ${e} where ${e.runId} = ${run.id})`, kind: "note", payload: { text } });
    on.emit({ type: "run", id: run.id, op: "upd" }, { places: [{ type: "project", id: on.task.projectId }] });
  }
  if (report.state === "reverted" || report.state === "stopped") await stopQueue(on, reason || DEFAULT_REASONS[report.state], run);
}

const no = (when: "later" | "never", reason: string): RepoReply => ({ answer: "no", when, reason });
const TAKEN: RepoReply = { answer: "taken" };

/** Whether another change of this repository is between "go" and its end. */
const otherMerging = (on: On) => on.tx.$count(t, and(ne(t.id, on.task.id), mergingIn(on.repoUrl)));

/** Rule 8 of the merge gate: why this run may not merge now, or null. */
async function refusal(on: On, run: typeof r.$inferSelect): Promise<RepoReply | null> {
  const { w, task, queue } = on;
  if ((run.config as RunConfig).repo?.step !== "review") return no("never", "Only a review may merge.");
  if (run.state !== "running" || !isHere(on) || task.status !== run.statusId) return no("later", "The run is over, or its task is in another stage.");
  if (!isManager(w.roles.get(run.startedBy ?? ""))) return no("never", NO_MANAGER);
  if (openToGuest(w.roles, w.data, task.projectId)) return no("never", GUEST);
  if (!queue!.enabled) return no("later", "The workflow is off.");
  if (queue!.repoStopped !== null) return no("later", "The repository's queue is stopped.");
  if (await otherMerging(on)) return no("later", "Another change is being merged.");
  return null;
}

/** A person's review on GitHub: the task goes on, for whoever started its last run. False: not now, so the change keeps waiting and the runner reports it again. */
async function goOn(on: On, report: Extract<RepoReport, { state: "open" }>): Promise<boolean> {
  const { tx, emit, w, task } = on;
  const asked = report.feedback !== undefined;
  const set = {
    state: "open" as const, commit: report.commit, ready: report.ready ?? on.change!.ready, runId: report.runId, reasons: [],
    // Only what a person asks for on GitHub starts the rounds again, not an approval.
    ...(asked && { feedback: report.feedback, rounds: NO_CHANGE.rounds }),
  };
  if (!isHere(on) || task.status !== "blocked") {
    await saveChange(on, set);
    return true;
  }
  const status = await stageWith(tx, task.projectId, asked ? "code" : "review");
  const why = openToGuest(w.roles, w.data, task.projectId) ? GUEST : !status ? NOT_ON : null;
  if (why || !status) {
    if (await addReason(tx, task.id, why ?? NOT_ON)) emit({ type: "task", id: task.id, op: "upd" }, { places: [{ type: "project", id: task.projectId }] });
    return false;
  }
  await saveChange(on, set);
  const [last] = await tx.select({ startedBy: r.startedBy }).from(r).where(eq(r.taskId, task.id)).orderBy(desc(r.createdAt)).limit(1);
  await setStatus(tx, emit, w, { workspaceId: on.workspaceId, task, runId: report.runId, startedBy: last?.startedBy ?? null }, status, true);
  return true;
}

/**
 * Saves what the runner says about a change, once, and moves the task when
 * that follows from it. `merging` asks whether the run may merge, unless a
 * person did already. Throws 404 for no such run of this task, 400 for a run
 * without a repository or a link that isn't the pull request's, 409
 * `bad_state` for a step that doesn't exist and `not_active` for `waiting`
 * from a run that is over. All of these are definite.
 * Emits: task upd, run upd and project upd, and what moving the task emits.
 */
export async function reportChange(report: RepoReport): Promise<RepoReply> {
  const { taskId, runId, number } = report;
  if (!isValidId(taskId) || !isValidId(runId)) throw new HttpError(404, "not_found");
  const [found] = await getDb()
    .select({ workspaceId: r.workspaceId, config: r.config })
    .from(r)
    .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, r.workspaceId), isNull(schema.workspaces.deletedAt)))
    .where(and(eq(r.id, runId), eq(r.taskId, taskId)));
  if (!found) throw new HttpError(404, "not_found");
  // The project's address when the run started, which it keeps. A link is made from it, never taken from the report.
  const repoUrl = (found.config as RunConfig | null)?.repo?.url;
  if (!repoUrl) throw new HttpError(400, "invalid");
  const url = pullUrl(repoUrl, number);
  if (report.state === "open" && report.url.toLowerCase() !== url.toLowerCase()) throw new HttpError(400, "invalid");

  return onChange({ workspaceId: found.workspaceId, taskId, repoUrl }, async (on) => {
    const { tx, emit, w, task } = on;
    const [run] = await tx.select().from(r).where(eq(r.id, runId)).for("no key update");
    const step = stepOf(on.change, report, url);
    if (step === "refused") throw new HttpError(409, "bad_state");
    if (step === "same") return TAKEN;
    if (step === "old") {
      await noteOld(on, report, run);
      return TAKEN;
    }
    const from = on.change?.state;
    switch (report.state) {
      case "open": {
        if (step === "new") {
          const { n, commit, ready = null } = report;
          // What the next code run must know, and the rounds, are the task's: they stay.
          await saveChange(on, { state: "open", n, number, url, commit, ready, runId, reasons: [], reason: "", status: null });
          return TAKEN;
        }
        if (from === "waiting") {
          await goOn(on, report);
          return TAKEN;
        }
        const follows = isHere(on) && task.status === on.change!.status;
        await saveChange(on, { state: "open", commit: report.commit, ready: report.ready ?? on.change!.ready, runId, reason: "", status: null, ...(report.feedback !== undefined && { feedback: report.feedback, rounds: NO_CHANGE.rounds }) });
        // GitHub didn't merge, and no run is left to try again.
        if (from === "merging" && follows && !(await activeRuns(tx, taskId))) {
          const why = (run.error as { message?: string } | null)?.message ?? "";
          await blockTask(tx, emit, w, { workspaceId: on.workspaceId, task, runId, startedBy: run.startedBy }, `GitHub did not merge the change. ${why}`.trim());
        }
        return TAKEN;
      }
      case "waiting":
        // A person who took the task away meanwhile ended the waiting before it began.
        if (!["queued", "running"].includes(run.state) || !isHere(on) || task.status !== run.statusId) throw new HttpError(409, "not_active");
        await saveChange(on, { state: "waiting", commit: report.commit, reasons: report.reasons, runId });
        return TAKEN;
      case "merging": {
        const { commit, byPerson } = report;
        if (step === "again") {
          if (byPerson) {
            // Still at it: the 6 hours start again.
            await saveChange(on, {});
            return TAKEN;
          }
          // Whatever happened to the run since: it may have merged on the first "go".
          if (on.change!.runId !== runId || on.change!.commit !== commit) return no("later", "This change is already being merged.");
          await saveChange(on, {});
          return { answer: "go" };
        }
        const refused = byPerson ? ((await otherMerging(on)) ? no("later", "Another change is being merged.") : null) : await refusal(on, run);
        if (refused) return refused;
        await saveChange(on, { state: "merging", commit, runId, status: task.status });
        await audit(on, runId, number, "merging");
        return byPerson ? TAKEN : { answer: "go" };
      }
      case "live":
        await endChange(on, "live", "");
        return TAKEN;
      case "reverted":
        await endChange(on, "reverted", report.reason || DEFAULT_REASONS.reverted, report.feedback);
        return TAKEN;
      case "stopped":
        await endChange(on, "stopped", report.reason || DEFAULT_REASONS.stopped);
        return TAKEN;
      case "none": {
        const reason = report.reason || DEFAULT_REASONS.none;
        await saveChange(on, { state: "none", ...(!isOver(from!) && { reason }), runId });
        if (isOver(from!) || !isHere(on) || (await activeRuns(tx, taskId))) return TAKEN;
        // A task a person put elsewhere stays there. A run that is at work sees for itself.
        const stages = await tx.select({ id: g.statusId }).from(g).where(and(eq(g.projectId, task.projectId), inArray(g.repoStep, ["code", "review"])));
        if (task.status === "blocked" || stages.some((s) => s.id === task.status)) await blockTask(tx, emit, w, { workspaceId: on.workspaceId, task, runId, startedBy: run.startedBy }, reason);
        return TAKEN;
      }
    }
  });
}

/** The pull requests the runner looks at once a minute: those that wait for a person or have no run, and those to close: of deleted and completed tasks, and of a repository that isn't their project's (any more). */
export async function listChanges(): Promise<RepoList> {
  const db = getDb();
  const rows = await db
    .select({ taskId: t.id, status: t.status, deletedAt: t.deletedAt, repo: t.repo, repoUrl: p.repoUrl, active: sql<boolean>`exists (select 1 from ${r} where ${r.taskId} = ${t.id} and ${inArray(r.state, [...ACTIVE_STATES])})` })
    .from(t)
    .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, t.workspaceId), isNull(schema.workspaces.deletedAt)))
    .leftJoin(p, eq(p.projectId, t.projectId))
    .where(sql`${t.repo}->>'state' in ('open', 'waiting')`)
    .orderBy(t.seq);
  const list: RepoList = { watch: [], close: [] };
  for (const { taskId, status, deletedAt, repo, repoUrl, active } of rows) {
    const { state, n, number, url, commit, ready, runId } = changeFrom(repo)!;
    const change: RepoChange = { taskId, runId, number: number!, url: url!, state, n, commit, ready };
    if (deletedAt || status === "done" || !isOf(url, repoUrl)) list.close.push(change);
    else if (!active) list.watch.push(change);
  }
  return list;
}

// ---------------------------------------------------------------------------
// When nobody reports (the `repo-watch` job)
// ---------------------------------------------------------------------------

type RunError = { code: string; message: string; retryable: boolean };

/**
 * Ends a repository run at its third lost lease, which moves its task to
 * Blocked. False when it came back meanwhile. Emits: run upd and task upd,
 * and what `blockTask` emits.
 */
export async function loseRepoRun(run: Pick<typeof r.$inferSelect, "id" | "workspaceId" | "taskId">, repo: NonNullable<RunConfig["repo"]>, now: Date, error: RunError): Promise<boolean> {
  return onChange({ ...run, repoUrl: repo.url }, ({ tx, emit }) => failRun(tx, emit, run.id, repo, sql`${r.state} = 'running' and ${r.leaseUntil} <= ${now.toISOString()}::timestamptz`, error));
}

/** Fails a run if `still` holds for it, and blocks its task. */
async function failRun(tx: Tx, emit: Emit, runId: string, repo: NonNullable<RunConfig["repo"]>, still: SQL, error: RunError): Promise<boolean> {
  await tx.select({ id: r.id }).from(r).where(eq(r.id, runId)).for("no key update");
  const [run] = await tx.update(r).set({ state: "failed", finishedAt: new Date(), leaseUntil: null, waitReason: null, error }).where(and(eq(r.id, runId), still)).returning();
  if (!run) return false;
  const [{ projectId }] = await tx.select({ projectId: t.projectId }).from(t).where(eq(t.id, run.taskId));
  const to = { places: [{ type: "project" as const, id: projectId }] };
  emit({ type: "run", id: runId, op: "upd" }, to);
  emit({ type: "task", id: run.taskId, op: "upd" }, to);
  await (await repoRun(tx, emit, run, repo)).block(error.message);
  return true;
}

/**
 * The `repo-watch` job: a change that merges without a word for 6 hours is
 * `stopped`, and a repository run that waited 48 hours without a known end is
 * given up, its task Blocked. Nothing until the app has been up for 90
 * seconds, as `requeueRuns`: the runner needs a moment to report.
 */
export async function watchChanges(workspaceId: string, now: Date, uptime = process.uptime()): Promise<{ silent: number; stuck: number }> {
  const counts = { silent: 0, stuck: 0 };
  if (uptime < 90) return counts;
  const db = getDb();
  const at = (ms: number) => sql`${new Date(now.getTime() - ms).toISOString()}::timestamptz`;

  const silent = and(eq(t.workspaceId, workspaceId), sql`${t.repo}->>'state' = 'merging'`, sql`(${t.repo}->>'at')::timestamptz <= ${at(SILENT_MS)}`);
  for (const { id, repo } of await db.select({ id: t.id, repo: t.repo }).from(t).where(silent)) {
    const repoUrl = (repo as TaskRepo).url!.replace(/\/pull\/\d+$/, "");
    const ended = await onChange({ workspaceId, taskId: id, repoUrl }, async (on) => {
      // Checked again with the task held: the runner may have reported meanwhile.
      if (!(await on.tx.$count(t, and(eq(t.id, id), silent)))) return false;
      await endChange(on, "stopped", "The runner has said nothing about this change for 6 hours. Look on GitHub whether it was merged and is live.");
      return true;
    });
    if (ended) counts.silent++;
  }

  const [runner] = await db.select({ state: schema.aiRunnerStatus.state }).from(schema.aiRunnerStatus);
  if (runner?.state === "limit") return counts;
  const starter = sql`exists (select 1 from memberships m where m.workspace_id = r.workspace_id and m.user_id = r.started_by and m.status = 'active' and m.role in ('owner', 'manager'))`;
  // Other changes' reports show that the queue moves, but never for a run whose starter may not start any: no claim takes it, and a review run that was lost holds back all others.
  const stuck = (only?: string) => sql`
    select r.id, r.task_id as "taskId", p.repo_url as "repoUrl", g.repo_step as step, ${starter} as allowed from ai_runs r
      join tasks t on t.id = r.task_id and t.deleted_at is null and t.status = r.status_id
      join project_workflows p on p.project_id = r.project_id and p.project_id = t.project_id and p.enabled and p.repo_url is not null and p.repo_stopped is null
      join workflow_stages g on g.project_id = r.project_id and g.status_id = r.status_id
    where r.workspace_id = ${workspaceId} and r.state = 'queued' ${only ? sql`and r.id = ${only}` : sql``}
      and greatest(r.next_at, p.updated_at) <= ${at(STUCK_MS)}
      and not exists (select 1 from tasks o where starts_with(lower(o.repo->>'url'), lower(p.repo_url) || '/pull/')
        and (o.repo->>'state' = 'merging' or (${starter} and (o.repo->>'at')::timestamptz > ${at(STUCK_MS)})))`;
  type Stuck = { id: string; taskId: string; repoUrl: string; step: RepoStep | null; allowed: boolean };
  for (const { id, taskId, repoUrl } of (await db.execute<Stuck>(stuck())).rows) {
    const given = await onChange({ workspaceId, taskId, repoUrl }, async ({ tx, emit, w, task }) => {
      const [run] = (await tx.execute<Stuck>(stuck(id))).rows;
      if (!run) return false;
      const message = !run.allowed ? NO_MANAGER : openToGuest(w.roles, w.data, task.projectId) ? GUEST : "The AI runner did not take this for 48 hours. Check that it is running and signed in, then move the task to go on.";
      return failRun(tx, emit, id, { url: run.repoUrl, step: run.step }, sql`${r.state} = 'queued'`, { code: "runner_lost", message, retryable: true });
    });
    if (given) counts.stuck++;
  }
  return counts;
}
