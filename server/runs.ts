// What the AI runner does with runs (docs/ai-workflow-implementation-plan.md
// P2-2 to P2-5): it claims the next one under a lease, saves what the run
// does and how it ends, which may move the task to its next stage, and a run
// whose lease ran out comes back to the queue. Also what Tasky knows about the
// runner itself, what people read of a run, and how they start, cancel and
// decide about one. And the task and files a run reads over the runner's API.
//
// Lock order: server/runState.ts. A claim takes a workflow and a run, and the
// `run-requeue` job a run, all with SKIP LOCKED: neither ever waits for a lock
// another change holds, so neither can be part of a deadlock. The third loss of
// a repository's run is a transaction of its own, in the whole order
// (server/repo.ts). Saving events
// waits for the run while it holds nothing, and takes nothing after it.
// Finishing, and what people do, takes the whole order: workspace, workflow,
// task, run, then its requests and the notifications about them. Saving a
// run's file takes workspace, task, run. A claim's note about the runner's
// login is a transaction of its own that holds nothing else: it takes only the
// workspace, through the notification's foreign key.
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, exists, gt, gte, inArray, isNotNull, isNull, lt, lte, max, ne, notExists, notInArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId, isValidId } from "../lib/ids.ts";
import { isRichTextEmpty, markdownToHtml, onlyRepoLinks, richTextToPlain } from "../lib/richText.ts";
import type { ClaimBody, ClaimReply, EventsBody, EventsReply, FinishBody, FinishReply, RepoStep, RunConfig, RunEvent, RunJob, RunState, TaskForRun, UsageWindow } from "../lib/runner.ts";
import { formatDate } from "../lib/dateFormat.ts";
import { personalOf } from "../lib/settings.ts";
import { AI_NAME } from "../lib/taskDetail.ts";
import { ACTIVE_STATES, addUsage, DEFAULT_LIMITS, DEFAULT_MODEL, MAX_CHANGES, nextStage, NO_CHANGE, NO_USAGE, WORKFLOW_SCHEMAS, type AiRunner, type Decision, type RunEventsPage, type RunResult, type RunUsage, type RunView, type TaskRepo, type StageMode, type TaskRun, type RunOutcome } from "../lib/workflow.ts";
import { projectStatuses, taskFromRow, withOutOfSprint, type Task } from "../lib/tasks.ts";
import { cleanHtml } from "./comments.ts";
import { publish, type Routed } from "./events.ts";
import { logLine } from "./log.ts";
import { defineMutation, type Emit, type Tx } from "./mutation.ts";
import { notifyRunner, readRequestNotes } from "./notify.ts";
import { canRun, HttpError, loadAccessData, type MemberCtx, type RunAction } from "./policy.ts";
import { isOf, loseRepoRun, repoRun } from "./repo.ts";
import { requireRunner } from "./runnerAuth.ts";
import { runnerConfigured } from "./runnerConfig.ts";
import { aiStage, askPerson, cancelRuns, holdWorkflow, holdWorkspace, isDeadlock, isManager, mergingIn, openToGuest, runsAfterStatus, stageName, starterMayContinue } from "./runState.ts";
import { runText } from "./runText.ts";
import { TASK_COLUMNS } from "./snapshot.ts";
import { actorOf, dayStart, loadWorld, lockTasks, todayIn, writeTaskChange, type World } from "./tasks.ts";

const r = schema.aiRuns;
const t = schema.tasks;
const p = schema.projectWorkflows;
const g = schema.workflowStages;
const s = schema.aiRunnerStatus;
const e = schema.aiRunEvents;
const q = schema.aiRunRequests;

const DAY = 86_400_000;
const LEASE_MS = 60_000;
/** A run lost or failed this many times isn't tried again. */
const MAX_ATTEMPTS = 3;
/** How long a run waits after Claude refused the login. */
const LOGIN_WAIT_MS = 5 * 60_000;
/** How often one finish, or what one person does with a run, is tried. */
const TRIES = 3;
/** How long what a run did is kept (the `run-events-purge` job). */
export const EVENT_DAYS = 30;
/** How full a usage window may get before no run starts. */
const FULL_PERCENT = 85;
/** Without a call for this long, the runner is offline. */
const OFFLINE_MS = 2 * 60_000;

/** Tells the card and an open run panel. */
function runChanged(workspaceId: string, { runId, taskId, projectId }: { runId: string; taskId: string; projectId: string }) {
  const to = { places: [{ type: "project" as const, id: projectId }] };
  publish(workspaceId, [{ event: { type: "task", id: taskId, op: "upd" }, to }, { event: { type: "run", id: runId, op: "upd" }, to }], null);
}

type RunnerStatus = typeof s.$inferSelect;
type StatusChange = Partial<RunnerStatus> & { state: AiRunner["state"] };

/**
 * Saves what `next` makes of the runner's status, if anything, and returns it.
 * Emits, when the state changed: settings upd to every workspace with a
 * workflow that is on.
 */
async function setRunnerState(next: (old: RunnerStatus | undefined) => StatusChange | null): Promise<StatusChange | null> {
  const db = getDb();
  const { set, changed } = await db.transaction(async (tx) => {
    const [old] = await tx.select().from(s).for("no key update");
    const set = next(old);
    if (set) await tx.insert(s).values({ lastSeen: new Date(), ...set }).onConflictDoUpdate({ target: s.id, set });
    // Never heard of is offline too, as the snapshot says.
    return { set, changed: !!set && set.state !== (old?.state ?? "offline") };
  });
  if (changed) {
    const workspaces = await db
      .selectDistinct({ id: p.workspaceId })
      .from(p)
      .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, p.workspaceId), isNull(schema.workspaces.deletedAt)))
      .where(eq(p.enabled, true));
    for (const { id } of workspaces) publish(id, [{ event: { type: "settings", id, op: "upd" }, to: "workspace" }], null);
  }
  return set;
}

/** How long before the login ends its owners are told. */
const LOGIN_NOTICE_MS = 7 * DAY;
/** While there is something to say and the login stays the same, how often the owners are looked up again. */
const NOTE_EVERY_MS = 60 * 60_000;
const NOTE_RETRY_MS = 60_000;
/** The login last looked at. Kept in memory: after a restart it is looked at again, and the dedupe keys keep that quiet. */
let noted: { login: string; next: number } | null = null;
/** For tests: what a restart of the app does. */
export const resetLoginNotes = () => void (noted = null);

/**
 * Tells the owner of each workspace with a workflow that is on when the
 * runner's login is lost, or ends within 7 days: when that changes, else once
 * an hour, for a new day, owner or first workflow. Never fails the claim.
 * Emits: inbox new to each owner who got a note.
 */
async function tellAboutLogin({ ok, endsAt }: ClaimBody["login"], now: Date): Promise<void> {
  const left = endsAt ? Date.parse(endsAt) - now.getTime() : null;
  // An end that passed says nothing: the runner reports a login that works.
  if (ok && !(left !== null && left > 0 && left <= LOGIN_NOTICE_MS)) {
    noted = null;
    return;
  }
  // What the notes depend on: the day the login ends, and nothing about it once it is lost.
  const login = ok ? new Date(endsAt!).toISOString().slice(0, 10) : "lost";
  if (noted?.login === login && now.getTime() < noted.next) return;
  // Before the work, so claims beside this one don't do it too.
  const mine = (noted = { login, next: now.getTime() + NOTE_EVERY_MS });
  const failedWith = (error: unknown) => {
    mine.next = now.getTime() + NOTE_RETRY_MS;
    logLine({ level: "error", msg: "runner note failed", error: (error as Error)?.name ?? "Error", code: (error as { cause?: { code?: string } })?.cause?.code ?? null });
  };
  try {
    const w = schema.workspaces;
    const m = schema.memberships;
    const on = getDb()
      .select({ id: p.projectId })
      .from(p)
      .innerJoin(schema.projects, and(eq(schema.projects.id, p.projectId), isNull(schema.projects.deletedAt)))
      .where(and(eq(p.workspaceId, w.id), eq(p.enabled, true)));
    const owners = await getDb()
      .select({ workspaceId: w.id, ownerId: w.ownerId, timezone: w.timezone, profile: m.profile })
      .from(w)
      .innerJoin(m, and(eq(m.workspaceId, w.id), eq(m.userId, w.ownerId), eq(m.status, "active")))
      .where(and(isNull(w.deletedAt), exists(on)));
    for (const { workspaceId, ownerId, timezone, profile } of owners) {
      try {
        const today = todayIn(timezone, now);
        const last = ok ? todayIn(timezone, new Date(endsAt!)) : null;
        const text = last
          ? `Claude's sign-in on the runner ends on ${formatDate(last, personalOf(profile), { today })}. Sign in again before then.`
          : "Claude needs to be signed in again on the runner. Runs are waiting.";
        const key = last ? `runner-login:${workspaceId}:${last}` : `runner-login-lost:${workspaceId}:${today}`;
        const events: Routed[] = [];
        await getDb().transaction((tx) => notifyRunner(tx, workspaceId, ownerId, text, key, (event, to) => void events.push({ event, to })));
        if (events.length) publish(workspaceId, events, null);
      } catch (error) {
        // One workspace's trouble isn't the others'.
        failedWith(error);
      }
    }
  } catch (error) {
    failedWith(error);
  }
}

/** The runner's call for work: saves its report, and gives it the next run unless it can't take one. */
export async function claimRun(body: ClaimBody, now = new Date()): Promise<ClaimReply> {
  const status = (await setRunnerState((old) => {
    const usage = body.usage ?? ((old?.usage ?? []) as UsageWindow[]);
    const resets = usage.filter((w) => (w.percent ?? 0) >= FULL_PERCENT && w.resetsAt && Date.parse(w.resetsAt) > now.getTime()).map((w) => Date.parse(w.resetsAt!));
    const state = !body.login.ok ? "login" : resets.length ? "limit" : "ok";
    return { state, pausedUntil: state === "limit" ? new Date(Math.max(...resets)) : null, usage, lastSeen: now, version: body.version, login: body.login };
  }))!;
  // Before a run is taken: nothing is held while this waits.
  await tellAboutLogin(body.login, now);
  return {
    run: body.want > 0 && status.state === "ok" ? await nextRun(now, (body.repos ?? []).map((x) => x.toLowerCase())) : null,
    pausedUntil: status.pausedUntil?.toISOString() ?? null,
    // After the claim, so the claimed task's folder stays.
    remove: body.folders?.length ? await unusedFolders(body.folders, now) : [],
  };
}

async function nextRun(now: Date, repos: string[]): Promise<RunJob | null> {
  for (;;) {
    const took = await getDb().transaction((tx) => takeRun(tx, now, repos));
    if (!took) return null;
    // Emits: task upd and run upd, for the claimed run and for each one the daily limit holds back.
    runChanged(took.workspaceId, took);
    if (took.job) return took.job;
  }
}

/** The projects with a repository and a waiting run that a guest can open. */
async function closedToRuns(tx: Tx): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ projectId: r.projectId, workspaceId: r.workspaceId })
    .from(r)
    .innerJoin(p, and(eq(p.projectId, r.projectId), isNotNull(p.repoUrl)))
    .where(eq(r.state, "queued"));
  const closed: string[] = [];
  for (const { projectId, workspaceId } of rows) {
    const w = await loadWorld(tx, { workspaceId });
    if (openToGuest(w.roles, w.data, projectId)) closed.push(projectId);
  }
  return closed;
}

/** Takes the next due run: claims it, or puts it off when its project is at its daily limit (`job` null). Null when none is due. */
async function takeRun(tx: Tx, now: Date, repos: string[]): Promise<{ runId: string; workspaceId: string; projectId: string; taskId: string; job: RunJob | null } | null> {
  const at = sql`${now.toISOString()}::timestamptz`;
  // One claim for a repository at a time, so two review runs are never handed out together. Only claims take this, and before anything else.
  if (repos.length) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('repo-claim'))`);
  // A runner that lists no repository (an older one too) gets no repository run.
  const listed = and(
    inArray(sql`lower(substr(p.repo_url, 20))`, repos),
    sql`p.repo_stopped is null`,
    // Whoever it runs for is still the owner or a manager.
    sql`exists (select 1 from memberships m where m.workspace_id = r.workspace_id and m.user_id = r.started_by and m.status = 'active' and m.role in ('owner', 'manager'))`,
    repos.length ? notInArray(sql`r.project_id`, await closedToRuns(tx)) : undefined,
    or(
      sql`g.repo_step is distinct from 'review'`,
      and(
        sql`not exists (select 1 from ai_runs o join workflow_stages og on og.project_id = o.project_id and og.status_id = o.status_id and og.repo_step = 'review'
          where o.project_id = r.project_id and o.id <> r.id and (o.state = 'running' or (o.state = 'queued' and o.lease_token is not null)))`,
        notExists(tx.select({ id: t.id }).from(t).where(mergingIn(sql`p.repo_url`))),
      ),
    ),
  );
  // The workflow is held too: the settings read below stay as they are, and a
  // save that raises the limit doesn't miss a run that is just being put off.
  const { rows } = await tx.execute<{ id: string }>(sql`
    select r.id from ai_runs r
      join tasks t on t.id = r.task_id and t.deleted_at is null and t.status = r.status_id
      join workspaces w on w.id = r.workspace_id and w.deleted_at is null
      join project_workflows p on p.project_id = r.project_id and p.enabled
      join workflow_stages g on g.project_id = r.project_id and g.status_id = r.status_id and g.mode = 'ai'
    where r.state = 'queued' and r.next_at <= ${at}
      and not exists (select 1 from ai_runs o where o.task_id = r.task_id and o.id <> r.id and o.lease_until > ${at})
      and t.repo->>'state' is distinct from 'merging'
      and (p.repo_url is null or ${listed})
    order by array_position(array['Urgent','High','Medium','Normal','Low'], t.priority) nulls last, r.created_at
    limit 1 for no key update of r skip locked for key share of p skip locked`);
  if (!rows.length) return null;
  const [{ run: due, task, timezone, workflow, stage, statuses }] = await tx
    .select({ run: r, task: { name: t.name, projectId: t.projectId }, timezone: schema.workspaces.timezone, workflow: p, stage: g, statuses: schema.projects.statuses })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, r.workspaceId))
    .innerJoin(schema.projects, eq(schema.projects.id, r.projectId))
    .innerJoin(p, eq(p.projectId, r.projectId))
    .innerJoin(g, and(eq(g.projectId, r.projectId), eq(g.statusId, r.statusId)))
    .where(eq(r.id, rows[0].id));
  const ids = { workspaceId: due.workspaceId, projectId: task.projectId, taskId: due.taskId };
  const took = { runId: due.id, ...ids };

  if (!due.startedAt) {
    // shortcut: two claims at the same moment may pass the limit by one. Lock the workflow `for no key update` if it must be exact.
    const today = todayIn(timezone, now);
    const started = await tx.$count(r, and(eq(r.projectId, due.projectId), gte(r.startedAt, dayStart(today, timezone))));
    if (started >= workflow.dailyRunLimit) {
      const tomorrow = dayStart(new Date(Date.parse(today) + DAY).toISOString().slice(0, 10), timezone).getTime();
      // At least a minute ahead, whatever the time zone does: a run due now would be picked again at once.
      await tx.update(r).set({ waitReason: "daily_limit", nextAt: new Date(Math.max(tomorrow, now.getTime() + 60_000)) }).where(eq(r.id, due.id));
      return { ...took, job: null };
    }
  }

  // The old run of a retry may have reported a newer session since (S17). It is over now: nobody holds a lease on it.
  // The one that was claimed: retries in between never ran, so they have the session it had then.
  const resumed = !due.startedAt && due.sessionId ? sessionOf(await retried(tx, due, { claimed: true })) : {};
  const run = { ...due, ...resumed };
  const saved = run.config as RunConfig | null;
  // A run keeps what it started with, but a permission tightened since then holds for it too.
  const config: RunConfig = saved
    ? { ...saved, ...(workflow.network === "restricted" && { network: "restricted" as const }), ...(!workflow.shell && { shell: false }) }
    : {
        stage: { id: run.statusId, name: stageName(statuses, run.statusId) },
        projectInstruction: workflow.instruction,
        stageInstruction: stage.instruction,
        model: stage.model ?? workflow.model ?? DEFAULT_MODEL,
        limits: { ...DEFAULT_LIMITS, ...(stage.limits as Partial<RunConfig["limits"]>) },
        approveAfter: stage.approveAfter,
        network: workflow.network as RunConfig["network"],
        shell: !!workflow.repoUrl && workflow.shell,
        ...(workflow.repoUrl && { repo: { url: workflow.repoUrl, step: stage.repoStep as RepoStep | null } }),
      };
  const lease = randomBytes(32).toString("base64url");
  const attempt = run.attempt + 1;
  await tx
    .update(r)
    .set({ ...resumed, state: "running", attempt, leaseToken: lease, leaseUntil: new Date(now.getTime() + LEASE_MS), startedAt: run.startedAt ?? now, config, waitReason: null })
    .where(eq(r.id, run.id));
  const [{ seq }] = await tx.select({ seq: max(e.seq) }).from(e).where(eq(e.runId, run.id));
  const job: RunJob = {
    id: run.id,
    lease,
    attempt,
    nextSeq: (seq ?? 0) + 1,
    ...ids,
    name: `${task.name} · ${config.stage.name}`,
    sessionId: run.sessionId,
    remoteSessionId: run.remoteSessionId,
    config,
    used: usedOf(run),
    next: await nextMessage(tx, run),
  };
  return { ...took, job };
}

/** The run that a new one retries (S17): the newest before it of this stage in this project, if that one failed or was cancelled. `claimed`: the newest that was. */
async function retried(tx: Tx, run: Pick<typeof r.$inferSelect, "taskId" | "projectId" | "statusId"> & { createdAt?: Date }, { claimed = false } = {}): Promise<typeof r.$inferSelect | null> {
  const [last] = await tx
    .select()
    .from(r)
    .where(and(eq(r.taskId, run.taskId), eq(r.projectId, run.projectId), eq(r.statusId, run.statusId), run.createdAt && lt(r.createdAt, run.createdAt), claimed ? isNotNull(r.startedAt) : undefined))
    .orderBy(desc(r.createdAt))
    .limit(1);
  if (last?.state !== "failed" && last?.state !== "canceled") return null;
  // Its session holds what that run read and knew: nothing for another repository, or for a first one.
  const [now] = await tx.select({ repoUrl: p.repoUrl }).from(p).where(eq(p.projectId, run.projectId));
  const was = (last.config as RunConfig | null)?.repo?.url;
  return (was?.toLowerCase() ?? null) === (now?.repoUrl?.toLowerCase() ?? null) ? last : null;
}

/** What a retry goes on with. `usage.last` too: the session's cost so far isn't the new run's. */
function sessionOf(old: typeof r.$inferSelect | null): Partial<typeof r.$inferSelect> {
  if (!old) return {};
  const { last } = usageOf(old);
  return { sessionId: old.sessionId, remoteSessionId: old.remoteSessionId, remoteUrl: old.remoteUrl, remoteState: old.remoteState, ...(last && { usage: { last } }) };
}

/**
 * The answer or the changes a run was given last, unless Claude had them: an
 * attempt that saved something since then has. That may be an attempt of an
 * older run, from which a retry took the request along (S17); such a copy has
 * the very same `decidedAt`. A run that never had the request proves nothing.
 */
async function unheard(tx: Tx, run: typeof r.$inferSelect): Promise<typeof q.$inferSelect | null> {
  const given = alias(q, "given");
  const by = alias(r, "by");
  const [last] = await tx
    .select({
      request: q,
      heard: sql<boolean>`${exists(
        tx
          .select({ seq: e.seq })
          .from(by)
          .innerJoin(given, and(eq(given.runId, by.id), eq(given.decidedAt, q.decidedAt)))
          .innerJoin(e, and(eq(e.runId, by.id), gt(e.createdAt, q.decidedAt)))
          .where(eq(by.taskId, run.taskId)),
      )}`,
    })
    .from(q)
    // A start's approval says nothing to Claude, and may come after what a retry took along.
    .where(and(eq(q.runId, run.id), isNotNull(q.decidedAt), ne(q.kind, "start")))
    .orderBy(desc(q.decidedAt))
    .limit(1);
  return last && !last.heard && ["changes", "answered"].includes(last.request.state) ? last.request : null;
}

/** The purge has taken the events that would show whether Claude had it. */
const isPastProof = (request: typeof q.$inferSelect) => request.decidedAt!.getTime() <= Date.now() - EVENT_DAYS * DAY;

/** What Claude is told first: a person's decision it hasn't had yet, else to go on or to start. */
async function nextMessage(tx: Tx, run: typeof r.$inferSelect): Promise<RunJob["next"]> {
  const said = await unheard(tx, run);
  // Taken along by a retry (decided before the run was made), which then waited too long.
  const last = said && said.decidedAt! < run.createdAt && isPastProof(said) ? null : said;
  if (last?.state === "changes") return { kind: "changes", text: last.response ?? "" };
  if (last) {
    const questions = ((last.payload as { questions?: string[] }).questions ?? []).map((x, i) => `${i + 1}. ${x}`).join("\n");
    return { kind: "answer", text: `${questions}\n\nAnswer:\n${last.response ?? ""}` };
  }
  return run.sessionId ? { kind: "resume", text: "Continue from where you left off." } : { kind: "start", text: "" };
}

/** Of these task ids, the ones whose folder nobody needs: no such task, or deleted or completed over 30 days ago without an active run. */
async function unusedFolders(ids: string[], now: Date): Promise<string[]> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - 30 * DAY);
  const over = or(lt(t.deletedAt, cutoff), and(eq(t.status, "done"), isNotNull(t.completedAt), lt(t.completedAt, cutoff.toISOString().slice(0, 10))));
  const active = exists(db.select({ id: r.id }).from(r).where(and(eq(r.taskId, t.id), inArray(r.state, [...ACTIVE_STATES]))));
  const kept = await db.select({ id: t.id }).from(t).where(and(inArray(t.id, ids), or(sql`${over} is not true`, active)));
  const keep = new Set(kept.map((x) => x.id));
  return ids.filter((id) => !keep.has(id));
}

/**
 * Takes a run until commit for the runner that calls with `lease`, and renews
 * the lease. A run that was only requeued goes back to it (S8b, `tookBack`:
 * the card changes, so tell it). A lease that has ended stays ended. Throws
 * 404 for no such run, 409 when the lease isn't the run's current one.
 * Whoever needs the task's row too locks it first.
 */
export async function holdLease(tx: Tx, runId: string, lease: string): Promise<{ run: typeof r.$inferSelect; tookBack: boolean }> {
  const [run] = await tx.select().from(r).where(eq(r.id, runId)).for("no key update");
  if (!run) throw new HttpError(404, "not_found");
  if (run.leaseToken !== lease) throw new HttpError(409, "lease_lost");
  const tookBack = run.state === "queued";
  if (!tookBack && !(run.leaseUntil && (run.state === "running" || run.state === "canceled"))) return { run, tookBack };
  const set = { leaseUntil: new Date(Date.now() + LEASE_MS), ...(tookBack ? { state: "running", waitReason: null } : {}) };
  await tx.update(r).set(set).where(eq(r.id, runId));
  return { run: { ...run, ...set }, tookBack };
}

// ---------------------------------------------------------------------------
// The task and files of a run
// ---------------------------------------------------------------------------

type Db = Pick<ReturnType<typeof getDb>, "select">;

/** A run the caller holds, and the task it may reach. */
export type HeldRun = { id: string; lease: string; workspaceId: string; taskId: string };

/**
 * The run, while the runner with `lease` works on it. Throws 404 for no such
 * run or a deleted task or workspace, 409 for another lease, a lease that has
 * ended (also by the requeue job) and a run that isn't running: a cancelled
 * one keeps its lease, but may read and save nothing.
 */
async function checkLease(db: Db, runId: string, lease: string): Promise<HeldRun> {
  if (!isValidId(runId)) throw new HttpError(404, "not_found");
  const [run] = await db
    .select({ workspaceId: r.workspaceId, taskId: r.taskId, state: r.state, leaseToken: r.leaseToken, leaseUntil: r.leaseUntil, taskGone: t.deletedAt, workspaceGone: schema.workspaces.deletedAt })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, r.workspaceId))
    .where(eq(r.id, runId));
  if (!run) throw new HttpError(404, "not_found");
  if (run.leaseToken !== lease || !run.leaseUntil || run.state !== "running") throw new HttpError(409, "lease_lost");
  if (run.taskGone || run.workspaceGone) throw new HttpError(404, "not_found");
  return { id: runId, lease, workspaceId: run.workspaceId, taskId: run.taskId };
}

/** The runner's sign-in, then its lease on the run. */
export async function runForLease(request: Request, runId: string): Promise<HeldRun> {
  requireRunner(request);
  return checkLease(getDb(), runId, request.headers.get("x-lease-token") ?? "");
}

/**
 * Checks the lease again and keeps the run until commit, for a write on its
 * task. Changes that cancel it, take its task away or claim it wait, and so do
 * the run's other writes.
 */
export async function holdRun(tx: Tx, { id, lease, workspaceId, taskId }: HeldRun): Promise<void> {
  await holdWorkspace(tx, workspaceId);
  await tx.select({ id: t.id }).from(t).where(eq(t.id, taskId)).for("key share");
  await tx.select({ id: r.id }).from(r).where(eq(r.id, id)).for("no key update");
  // A statement of its own: it sees what was committed while this waited.
  await checkLease(tx, id, lease);
}

/**
 * The files a run may read: its task's, its description's and its live
 * comments'. Nothing of another task or workspace. A picture in a text only
 * while the description or a live comment still shows it: one that was taken
 * out again (pasted by mistake, say) stays in the bucket, but not for a run.
 */
export function filesOfTask({ workspaceId, taskId }: Pick<HeldRun, "workspaceId" | "taskId">): SQL {
  const f = schema.files;
  const c = schema.comments;
  const db = getDb();
  const live = and(eq(c.taskId, taskId), isNull(c.deletedAt));
  const comments = db.select({ id: c.id }).from(c).where(live);
  const url = sql`'/api/files/' || ${f.id}`;
  const m = schema.memberships;
  // In a project with a repository only what Claude or a known member or above attached: a removed guest leaves no trace to refuse.
  const repo = db.select({ id: t.id }).from(t).innerJoin(p, and(eq(p.projectId, t.projectId), isNotNull(p.repoUrl))).where(eq(t.id, taskId));
  const member = db.select({ id: m.userId }).from(m).where(and(eq(m.workspaceId, workspaceId), eq(m.userId, f.uploadedBy), eq(m.status, "active"), ne(m.role, "guest")));
  return and(
    eq(f.workspaceId, workspaceId),
    isNull(f.deletedAt),
    or(notExists(repo), isNotNull(f.runId), exists(member)),
    or(and(inArray(f.ownerType, ["task", "taskdesc"]), eq(f.ownerId, taskId)), and(eq(f.ownerType, "comment"), inArray(f.ownerId, comments))),
    or(
      // An attachment. A description's file is a picture in its text, whatever `inline` says.
      and(eq(f.inline, false), ne(f.ownerType, "taskdesc")),
      exists(db.select({ id: t.id }).from(t).where(and(eq(t.id, taskId), sql`strpos(${t.descHtml}, ${url}) > 0`))),
      exists(db.select({ id: c.id }).from(c).where(and(live, sql`strpos(${c.html}, ${url}) > 0`))),
    ),
  )!;
}

const MAX_COMMENTS = 100;

/**
 * What a run is told about its task: text only, people by name. No email and
 * no id of a person, and nothing of another task. Call `runForLease` first.
 */
export async function loadTaskForRun(runId: string): Promise<TaskForRun> {
  const db = getDb();
  const [task] = await db
    .select({
      workspaceId: t.workspaceId,
      taskId: t.id,
      name: t.name,
      descHtml: t.descHtml,
      blockNoteHtml: t.blockNoteHtml,
      priority: t.priority,
      due: t.due,
      links: t.links,
      repo: t.repo,
      repoUrl: p.repoUrl,
      project: schema.projects.name,
      statuses: schema.projects.statuses,
    })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .innerJoin(schema.projects, eq(schema.projects.id, t.projectId))
    .leftJoin(p, eq(p.projectId, t.projectId))
    .where(eq(r.id, runId));
  const c = schema.comments;
  const m = schema.memberships;
  const comments = await db
    .select({ html: c.html, createdAt: c.createdAt, runId: c.runId, role: m.role, status: m.status, profile: m.profile, name: schema.user.name })
    .from(c)
    .leftJoin(schema.user, eq(schema.user.id, c.authorId))
    .leftJoin(m, and(eq(m.workspaceId, c.workspaceId), eq(m.userId, c.authorId)))
    // In a project with a repository only what Claude or a known member or above wrote, as for files.
    .where(and(eq(c.taskId, task.taskId), isNull(c.deletedAt), task.repoUrl ? or(isNotNull(c.runId), and(eq(m.status, "active"), ne(m.role, "guest"))) : undefined))
    .orderBy(desc(c.createdAt), desc(c.seq))
    .limit(MAX_COMMENTS);
  const author = (x: (typeof comments)[number]) => {
    if (x.runId) return AI_NAME;
    if (x.status !== "active") return "Former member";
    const { name } = personalOf(x.profile, { name: x.name! });
    // Someone who goes by an address is not named at all.
    return name && !name.includes("@") ? name : "Someone";
  };
  const subtasks = await db.select({ name: t.name, status: t.status }).from(t).where(and(eq(t.parentId, task.taskId), isNull(t.deletedAt))).orderBy(asc(t.seq));
  const finished = await db
    .select({ id: r.id, statusId: r.statusId, config: r.config, result: r.result, finishedAt: r.finishedAt, statuses: schema.projects.statuses })
    .from(r)
    .innerJoin(schema.projects, eq(schema.projects.id, r.projectId))
    .where(and(eq(r.taskId, task.taskId), ne(r.id, runId), isNotNull(r.finishedAt)))
    .orderBy(asc(r.finishedAt), asc(r.createdAt));
  const changes = finished.length
    ? await db
        .select({ runId: q.runId, text: q.response })
        .from(q)
        .where(and(inArray(q.runId, finished.map((x) => x.id)), eq(q.state, "changes")))
        .orderBy(asc(q.decidedAt))
    : [];
  const f = schema.files;
  const files = await db.select({ id: f.id, name: f.name, size: f.size, type: f.mime }).from(f).where(filesOfTask(task)).orderBy(asc(f.createdAt), asc(f.id));
  const saved = task.repo as TaskRepo | null;
  // Of another repository's change only the count is of use here: the next pull request's n is higher.
  const change = saved && (saved.url === null || isOf(saved.url, task.repoUrl) ? saved : { ...NO_CHANGE, n: saved.n });
  return {
    name: task.name,
    description: runText(task.descHtml),
    blockedReason: runText(task.blockNoteHtml ?? ""),
    priority: task.priority,
    due: task.due ?? "",
    project: task.project,
    links: (task.links as TaskForRun["links"]).map(({ url, title }) => ({ url, title })),
    comments: comments.reverse().map((x) => ({
      author: author(x),
      at: x.createdAt.toISOString(),
      text: runText(x.html),
      // A guest is someone from outside: Claude can weigh what they say accordingly.
      ...(!x.runId && x.role === "guest" ? { guest: true as const } : {}),
    })),
    subtasks: subtasks.map((x) => ({ name: x.name, status: stageName(task.statuses, x.status) })),
    earlier: finished.map((x) => ({
      stage: (x.config as RunConfig | null)?.stage.name ?? stageName(x.statuses, x.statusId),
      at: x.finishedAt!.toISOString(),
      summary: (x.result as { summary: string } | null)?.summary ?? "",
      feedback: changes.filter((y) => y.runId === x.id).map((y) => y.text ?? ""),
    })),
    files,
    ...(change && { repo: { state: change.state, n: change.n, number: change.number, url: change.url, commit: change.commit, ready: change.ready, feedback: change.feedback } }),
  };
}

/** The link to the session in the Claude app, or null for any other address. */
function claudeUrl(url: string | undefined): string | null {
  const href = url ? new URL(url).href : "";
  return href.startsWith("https://claude.ai/") ? href : null;
}

/** The run's usage; the column starts as {}, and a retry's with `last` only. */
const usageOf = (run: { usage: unknown }): RunUsage => ({ ...NO_USAGE, ...(run.usage as Partial<RunUsage>) });
const NOTHING_SINCE = { turns: 0, seconds: 0, usd: 0 };

/** The run's `usage` with what the runner reports, or nothing to save. */
function countUsage(run: { usage: unknown }, { usage, used }: Pick<EventsBody, "usage" | "used">): { usage?: RunUsage } {
  if (!usage && !used) return {};
  const now = usage ? addUsage(usageOf(run), usage) : usageOf(run);
  if (!used) return { usage: now };
  const { turns, seconds, usd } = now.since ?? NOTHING_SINCE;
  return { usage: { ...now, since: { turns: Math.max(turns, used.turns), seconds: Math.max(seconds, used.seconds), usd } } };
}

/** What a run may not use again (RunJob). */
function usedOf(run: { usage: unknown }): RunJob["used"] {
  const { total, since = NOTHING_SINCE } = usageOf(run);
  return { ...since, usd: Math.max(0, total.usd - since.usd) };
}

/**
 * Saves what a run did since the last call, each event once, and renews its
 * lease. Says whether the runner must stop.
 * Emits, to the project the task is in now: run upd for something new, task
 * upd when the card changes.
 */
export async function saveEvents(runId: string, lease: string, body: EventsBody): Promise<EventsReply> {
  const { run, projectId, forRun, forTask } = await getDb().transaction(async (tx) => {
    const { run, tookBack } = await holdLease(tx, runId, lease);
    const added = body.events.length
      ? await tx.insert(e).values(body.events.map(({ seq, kind, payload }) => ({ runId, seq, kind, payload }))).onConflictDoNothing().returning({ seq: e.seq })
      : [];
    const { remote } = body;
    const set = {
      ...(body.sessionId ? { sessionId: body.sessionId } : {}),
      // What the runner leaves out stays: a session can still be read once it is off.
      ...(remote ? { remoteState: remote.state, remoteSessionId: remote.sessionId ?? run.remoteSessionId, remoteUrl: claudeUrl(remote.url) ?? run.remoteUrl } : {}),
      ...countUsage(run, body),
    };
    if (Object.keys(set).length) await tx.update(r).set(set).where(eq(r.id, runId));
    const now = { ...run, ...set };
    const connection = now.remoteState !== run.remoteState;
    const [task] = await tx.select({ projectId: t.projectId }).from(t).where(eq(t.id, run.taskId));
    return {
      run,
      projectId: task.projectId,
      forRun: tookBack || added.length > 0 || connection || now.remoteSessionId !== run.remoteSessionId || now.remoteUrl !== run.remoteUrl,
      forTask: tookBack || connection,
    };
  });
  const to = { places: [{ type: "project" as const, id: projectId }] };
  const events: Routed[] = [];
  if (forRun) events.push({ event: { type: "run", id: runId, op: "upd" }, to });
  if (forTask) events.push({ event: { type: "task", id: run.taskId, op: "upd" }, to });
  if (events.length) publish(run.workspaceId, events, null);
  // A run given up at its third lost lease has no use for the work either.
  return { cancel: run.state === "canceled" || (run.state === "failed" && (run.error as { code?: string } | null)?.code === "runner_lost") };
}

/** The run, if `ctx` may do `action` to it: by the project its task is in now, never for a deleted task. */
async function openRun(ctx: MemberCtx, runId: string, action: "view" | "events") {
  if (!isValidId(runId)) return null;
  const db = getDb();
  const [row] = await db
    .select({ run: r, projectId: t.projectId })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .where(and(eq(r.id, runId), eq(r.workspaceId, ctx.workspaceId), isNull(t.deletedAt)));
  return row && canRun(actorOf(ctx), action, row.projectId, await loadAccessData(ctx.workspaceId, db)) ? row : null;
}

/** One run for the run panel, or null when `ctx` can't read it. */
export async function loadRun(ctx: MemberCtx, runId: string): Promise<RunView | null> {
  const open = await openRun(ctx, runId, "view");
  if (!open) return null;
  const { run, projectId } = open;
  const db = getDb();
  const config = run.config as RunConfig | null;
  const result = run.result as { summary: string; files: string[]; outcome?: RunOutcome } | null;
  const error = run.error as { code: string; message: string } | null;
  const wait = run.state === "queued" ? (run.waitReason as TaskRun["wait"]) : null;
  // The stage is one of the project the run started in.
  const [project] = await db.select({ statuses: schema.projects.statuses }).from(schema.projects).where(eq(schema.projects.id, run.projectId));
  const [request] = await db.select({ id: q.id, kind: q.kind, payload: q.payload }).from(q).where(and(eq(q.runId, run.id), eq(q.state, "pending")));
  const changes = await db.$count(q, and(eq(q.runId, run.id), eq(q.state, "changes")));
  const [own] = request && !isManager(ctx.role) ? await db.select({ repoUrl: p.repoUrl }).from(p).where(eq(p.projectId, projectId)) : [];
  const files = result?.files.length
    ? await db
        .select({ id: schema.files.id, name: schema.files.name })
        .from(schema.files)
        .where(and(inArray(schema.files.id, result.files), eq(schema.files.runId, run.id), isNull(schema.files.deletedAt)))
    : [];
  return {
    id: run.id,
    taskId: run.taskId,
    stage: config?.stage.name ?? stageName(project?.statuses, run.statusId),
    state: run.state as RunState,
    wait,
    // When the Claude usage limit resets isn't for guests (loadTasks).
    until: wait && ctx.role !== "guest" ? run.nextAt.toISOString() : null,
    startedBy: run.startedBy ?? "",
    createdAt: run.createdAt.getTime(),
    startedAt: run.startedAt?.getTime() ?? null,
    finishedAt: run.finishedAt?.getTime() ?? null,
    attempt: run.attempt,
    result: result && { summary: result.summary, files: result.files.flatMap((id) => files.find((f) => f.id === id) ?? []), ...(result.outcome && { outcome: result.outcome }), ...(config?.repo && { repoUrl: ctx.role === "guest" ? "" : config.repo.url }) },
    // The words of an error aren't for guests: they see that the run failed.
    error: ctx.role === "guest" ? null : error && { code: error.code, message: error.message },
    request: request
      ? {
          id: request.id,
          kind: request.kind as NonNullable<RunView["request"]>["kind"],
          questions: (request.payload as { questions?: string[] }).questions ?? [],
          changesLeft: Math.max(0, MAX_CHANGES - changes),
          ...(own?.repoUrl ? { managersOnly: true as const } : {}),
        }
      : null,
    ...(ctx.role === "guest"
      ? {}
      : {
          usage: usageOf(run).total,
          ...(config ? { model: config.model } : {}),
          // A setting of the project the run started in, so not for the people of one the task moved to.
          ...(config && run.projectId === projectId ? { instruction: config.stageInstruction } : {}),
          remote: { state: run.remoteState, url: run.remoteUrl },
        }),
  };
}

const EVENTS_PAGE = 500;

/** What a run did after event `after`, in order, or null when `ctx` can't read it. */
export async function loadRunEvents(ctx: MemberCtx, runId: string, after: number): Promise<RunEventsPage | null> {
  if (!(await openRun(ctx, runId, "events"))) return null;
  const rows = await getDb()
    .select()
    .from(e)
    .where(and(eq(e.runId, runId), gt(e.seq, after)))
    .orderBy(asc(e.seq))
    .limit(EVENTS_PAGE + 1);
  return {
    events: rows.slice(0, EVENTS_PAGE).map(({ seq, kind, payload, createdAt }) => ({ ...({ seq, kind, payload } as RunEvent), at: createdAt.getTime() })),
    more: rows.length > EVENTS_PAGE,
  };
}

/**
 * The `run-requeue` job: queues a run whose lease ran out again, or ends it at
 * its third loss (in a project with a repository its task goes to Blocked
 * then), and ends the lease of a run that is over. The token stays, so the old
 * runner can still go on with it until someone else claims it.
 * Emits: task upd and run upd.
 *
 * Nothing until the app has been up for 90 seconds: a deploy can outlast the
 * leases, and the runner needs a moment to renew them.
 */
export async function requeueRuns(workspaceId: string, now: Date, uptime = process.uptime()): Promise<{ requeued: number; lost: number }> {
  const counts = { requeued: 0, lost: 0 };
  if (uptime < 90) return counts;
  const db = getDb();
  const expired = and(eq(r.workspaceId, workspaceId), lte(r.leaseUntil, now));
  const runs = await db.select({ id: r.id }).from(r).where(expired);
  for (const { id } of runs) {
    const changed = await db.transaction(async (tx) => {
      // Checked again with the row held: it may have been renewed, claimed or cancelled meanwhile.
      const [run] = await tx.select({ state: r.state, attempt: r.attempt, taskId: r.taskId, config: r.config }).from(r).where(and(eq(r.id, id), expired)).for("no key update", { skipLocked: true });
      if (!run) return null;
      const lost = run.attempt >= MAX_ATTEMPTS;
      const error = { code: "runner_lost", message: "The AI runner stopped responding.", retryable: true };
      const repo = (run.config as RunConfig | null)?.repo;
      // Its task goes to Blocked, so it needs more locks, in their order: below, without this one.
      if (run.state === "running" && lost && repo) return { last: repo, error, taskId: run.taskId };
      await tx
        .update(r)
        .set({
          leaseUntil: null,
          ...(run.state !== "running"
            ? {}
            : lost
              ? { state: "failed", finishedAt: now, error }
              : { state: "queued", waitReason: "retry", nextAt: new Date(now.getTime() + 30_000 * 2 ** run.attempt) }),
        })
        .where(eq(r.id, id));
      if (run.state !== "running") return null;
      const [task] = await tx.select({ projectId: t.projectId }).from(t).where(eq(t.id, run.taskId));
      return { lost, runId: id, taskId: run.taskId, projectId: task.projectId };
    });
    if (!changed) continue;
    if (changed.last) {
      if (await loseRepoRun({ id, workspaceId, taskId: changed.taskId }, changed.last, now, changed.error)) counts.lost++;
      continue;
    }
    counts[changed.lost ? "lost" : "requeued"]++;
    runChanged(workspaceId, changed);
  }
  return counts;
}

/** The `runner-status` job: a runner that went quiet is offline. One row for all workspaces, so only the first one's turn changes it. */
export async function markRunnerOffline(now: Date): Promise<{ offline: number }> {
  const set = await setRunnerState((old) => (old && old.state !== "offline" && old.lastSeen.getTime() < now.getTime() - OFFLINE_MS ? { state: "offline", pausedUntil: null } : null));
  return { offline: set ? 1 : 0 };
}

/**
 * Moves the task of a run that just succeeded to its next stage, as Claude,
 * and starts that stage's run for `startedBy`. Nothing when the task isn't in
 * the run's stage any more, or no stage follows. Emits: as writeTaskChange,
 * and run events as runsAfterStatus.
 *
 * The caller holds the workspace and the workflow of the task's project
 * (`holdWorkspace`, `holdWorkflow`), then the task, and has saved the run as
 * `succeeded`: a task has one active run at most.
 */
export async function advance(tx: Tx, emit: Emit, run: Pick<typeof r.$inferSelect, "id" | "workspaceId" | "taskId" | "statusId">, startedBy: string): Promise<void> {
  const { workspaceId, id: runId, statusId } = run;
  const [row] = await tx.select(TASK_COLUMNS).from(t).where(and(eq(t.id, run.taskId), eq(t.status, statusId), isNull(t.deletedAt)));
  if (!row) return;
  const before = taskFromRow(row);
  const w = await loadWorld(tx, { workspaceId });
  const stages = await tx
    .select({ id: g.statusId, mode: g.mode, repoStep: g.repoStep, repoUrl: p.repoUrl })
    .from(g)
    .innerJoin(p, and(eq(p.projectId, g.projectId), eq(p.enabled, true)))
    .where(eq(g.projectId, before.projectId));
  // The workflow was turned off, or the task is in a project without one.
  if (!stages.length) return;
  const status = nextStage(projectStatuses(w.places, before.projectId), Object.fromEntries(stages.map((x) => [x.id, x.mode as StageMode])), statusId);
  if (!status) return;
  // Only a change that is live completes a task of a repository (server/repo.ts), and only its merge follows a review.
  if (stages[0].repoUrl && (status === "done" || stages.find((x) => x.id === statusId)?.repoStep === "review")) return;
  const { after } = await writeTaskChange(tx, w, emit, before, withOutOfSprint({ ...before, status }, before, w.sprints), { workspaceId, userId: "", runId });
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId, actorId: null, via: "ai", action: "run.advance", targetType: "task", targetId: before.id, details: { runId, from: statusId, to: status } });
  // Completing never starts a run, also when the task repeats and reopens. Someone without a role can't start one alone.
  await runsAfterStatus(tx, emit, w, { workspaceId, before, after, by: { userId: startedBy, role: w.roles.get(startedBy) ?? "guest" }, start: status !== "done", ai: true });
}

/** Claude's words as a comment: the summary, then the questions as a list. */
type Said = { html: string; text: string; questions: string[] };

/** Null when the outcome says nothing on the task. */
function wordsOf(body: FinishBody): Said | null {
  if (!("summary" in body)) return null;
  const summary = markdownToHtml(body.summary);
  let questions = body.outcome === "needs_input" ? body.questions.filter((x) => !isRichTextEmpty(markdownToHtml(x))) : [];
  // Someone has to answer, so there must be something to read.
  if (body.outcome === "needs_input" && !questions.length && isRichTextEmpty(summary)) questions = ["Claude needs more information."];
  // The list by itself: an open code block in the summary doesn't swallow it.
  const html = cleanHtml(summary + markdownToHtml(questions.map((x, i) => `${i + 1}. ${x.replace(/\s+/g, " ").trim()}`).join("\n")));
  return { html, text: richTextToPlain(html), questions };
}

/**
 * Ends the runner's turn with a run: saves the outcome once, and moves the
 * task on when the workflow lets it. The same lease calling again gets the
 * run's state and changes nothing; after a run went back to the queue its
 * lease is gone (409).
 * Emits, to the task's project: run upd and task upd, comment new, and what
 * `advance` emits. Inbox new to the person a run now waits for.
 */
export async function finishRun(runId: string, lease: string, body: FinishBody): Promise<FinishReply> {
  // Before the transaction: nobody waits for a lock meanwhile.
  const said = wordsOf(body);
  // Again, with nothing written, when the task changed project while this waited for it, or after a deadlock (a sprint change locks sprints before tasks).
  for (let tries = 1; ; tries++) {
    const events: Routed[] = [];
    const done = await getDb()
      .transaction((tx) => finishIn(tx, (event, to) => void events.push({ event, to }), runId, lease, body, said))
      .catch((error: unknown) => {
        if (tries < TRIES && isDeadlock(error)) return null;
        throw error;
      });
    if (done) {
      if (events.length) publish(done.workspaceId, events, null);
      return { state: done.state };
    }
    // The runner sends it again.
    if (tries >= TRIES) throw new Error("the task kept changing project");
  }
}

async function finishIn(tx: Tx, emit: Emit, runId: string, lease: string, body: FinishBody, said: Said | null): Promise<{ workspaceId: string; state: RunState } | null> {
  const [found] = await tx.select({ workspaceId: r.workspaceId, taskId: r.taskId, projectId: t.projectId }).from(r).innerJoin(t, eq(t.id, r.taskId)).where(eq(r.id, runId));
  if (!found) throw new HttpError(404, "not_found");
  const { workspaceId, taskId, projectId } = found;
  // Lock order: server/runState.ts. Whatever the outcome, since a run can only be cancelled in this order.
  await holdWorkspace(tx, workspaceId);
  await holdWorkflow(tx, workspaceId, projectId);
  await lockTasks(tx, eq(t.id, taskId));
  const [task] = await tx.select({ projectId: t.projectId, pm: t.pmId, assignee: t.assigneeId }).from(t).where(eq(t.id, taskId));
  if (task && task.projectId !== projectId) return null;
  const { run } = await holdLease(tx, runId, lease);

  const now = new Date();
  const kept = {
    ...(body.sessionId ? { sessionId: body.sessionId } : {}),
    ...countUsage(run, body),
  };
  if (run.state === "canceled") {
    await tx.update(r).set({ ...kept, leaseUntil: null }).where(eq(r.id, runId));
    return { workspaceId, state: "canceled" };
  }
  // Finished before, or given up at its third lost lease.
  if (run.state !== "running") return { workspaceId, state: run.state as RunState };

  const save = async (state: RunState, set: Partial<typeof r.$inferInsert> = {}) => {
    // The token stays, so the same finish is recognised when it comes again.
    await tx.update(r).set({ ...kept, leaseUntil: null, ...set, state }).where(eq(r.id, runId));
    const to = { places: [{ type: "project" as const, id: projectId }] };
    emit({ type: "run", id: runId, op: "upd" }, to);
    emit({ type: "task", id: taskId, op: "upd" }, to);
    return { workspaceId, state };
  };
  /** Back to the queue, out of this runner's hands. */
  const requeue = (inMs: number, set: Partial<typeof r.$inferInsert>) => save("queued", { nextAt: new Date(now.getTime() + inMs), leaseToken: null, ...set });
  // Not the run's fault, so it costs no attempt.
  const spared = { attempt: Math.max(0, run.attempt - 1) };
  const repo = (run.config as RunConfig | null)?.repo;
  // In a project with a repository an end may also move the task to Blocked or back, unless its change is merging.
  const change = repo && (await repoRun(tx, emit, run, repo));
  const ask = (w: World, kind: "result" | "input", payload?: object) =>
    askPerson(tx, emit, w, { run, task: { id: taskId, projectId, pm: task?.pm ?? "", assignee: task?.assignee ?? "" }, kind, payload, stage: (run.config as RunConfig).stage.name, managers: !!repo });

  /** By nobody but the run. No notification: the one about the request covers it. */
  const comment = async () => {
    if (!said?.html) return;
    const html = repo ? onlyRepoLinks(said.html, repo.url) : said.html;
    await tx.insert(schema.comments).values({ id: createId(), workspaceId, taskId, authorId: null, runId, html, text: repo ? richTextToPlain(html) : said.text });
    emit({ type: "comment", id: taskId, op: "new" }, { places: [{ type: "project", id: projectId }] });
  };

  /** The result as it is saved, with those of the files that this run made. */
  const resultOf = async ({ summary, files }: { summary: string; files: string[] }) => {
    const own = files.length
      ? await tx.select({ id: schema.files.id }).from(schema.files).where(and(inArray(schema.files.id, files), eq(schema.files.runId, runId), isNull(schema.files.deletedAt)))
      : [];
    return { summary, files: [...new Set(files)].filter((id) => own.some((f) => f.id === id)) };
  };
  const fail = async (error: { code: string; message: string; retryable: boolean }, set: Partial<typeof r.$inferInsert> = {}) => {
    const saved = await save("failed", { ...set, finishedAt: now, error });
    await change?.block(error.message);
    return saved;
  };

  switch (body.outcome) {
    case "changes": {
      // Only a repository's run can say so.
      if (!change) throw new HttpError(400, "invalid");
      const result = { summary: body.summary, files: [] };
      // From another stage it would lead nowhere: a code run's task is in the code stage already.
      if (repo!.step !== "review") return fail({ code: "bad_result", message: "Only a review may ask for changes.", retryable: false }, { result });
      if (!change.merging && !change.isOpen(body.number)) return fail({ code: "bad_result", message: "The run asked for changes to a pull request that isn't this task's.", retryable: false }, { result });
      const saved = await save("succeeded", { result: { ...result, outcome: "changes" }, finishedAt: now });
      await comment();
      await change.sendBack(body.cause, body.feedback);
      return saved;
    }
    case "blocked": {
      if (!change) throw new HttpError(400, "invalid");
      // The run did what it could: a person has to act now.
      const saved = await save("succeeded", { result: { ...(await resultOf(body)), outcome: "blocked" }, finishedAt: now });
      await comment();
      await change.block(body.reason || "Claude can't go on with this alone.", true);
      return saved;
    }
    case "waiting":
      // Never at once: it costs no attempt, so a wrong time would start it again and again.
      return requeue(Math.max(Date.parse(body.resumesAt) - now.getTime(), 60_000), { ...spared, waitReason: "usage_limit" });
    case "paused":
      return requeue(0, spared);
    case "failed": {
      // The wait keeps a login that Claude refuses from being tried in a tight loop.
      if (body.code === "login") return requeue(LOGIN_WAIT_MS, spared);
      if (body.retryable && run.attempt < MAX_ATTEMPTS) return requeue(30_000 * 2 ** run.attempt, { waitReason: "retry" });
      const { code, message, retryable } = body;
      return fail({ code, message, retryable });
    }
    case "canceled":
      // Nobody asked for it here, so say who did.
      return save("canceled", { finishedAt: now, error: { code: "claude_error", message: "The runner stopped this run.", retryable: true } });
    case "needs_input": {
      const saved = await save("awaiting_input");
      await ask(await loadWorld(tx, { workspaceId }), "input", { questions: said!.questions });
      await comment();
      return saved;
    }
    case "completed": {
      const result = await resultOf(body);
      if (change) {
        if (!change.didIt()) return fail({ code: "bad_result", message: "The run said it was done, but there is no pull request or merge of it.", retryable: false }, { result });
        // The change moves the task from here on.
        if (repo!.step === "review" || change.merging) {
          const saved = await save("succeeded", { result, finishedAt: now });
          await comment();
          return saved;
        }
        if (repo!.step === "code") await change.clearFeedback();
      }
      const w = await loadWorld(tx, { workspaceId });
      // The stage may have been told to ask since the run started.
      const asksNow = await tx.$count(g, and(eq(g.projectId, projectId), eq(g.statusId, run.statusId), eq(g.approveAfter, true)));
      const approve = (run.config as RunConfig).approveAfter || asksNow > 0 || !starterMayContinue(w.roles, w.data, { startedBy: run.startedBy, projectId });
      const saved = await save(approve ? "awaiting_approval" : "succeeded", { result, ...(approve ? {} : { finishedAt: now }) });
      await comment();
      if (approve) await ask(w, "result");
      else await advance(tx, emit, run, run.startedBy!);
      return saved;
    }
  }
}

/** Thrown to start again with other locks. */
class TaskMoved extends Error {}

type OnTask = { tx: Tx; emit: Emit; w: World; task: Task };

/**
 * Lets a person change a run of the live task `where` finds, with everything
 * held that the change may need (lock order: server/runState.ts), and with
 * their role and access as they are then. 404 for whoever can't open the
 * task's project, as if nothing were there; 403 for a guest who can.
 *
 * Each try is a savepoint, since the workflow to hold is the one of the
 * task's project: when the task changed project meanwhile, or after a deadlock
 * (a sprint change locks sprints before tasks), going back lets the locks go.
 */
async function onTask<T>(outer: Tx, ctx: MemberCtx, send: Emit, action: RunAction, where: SQL, change: (on: OnTask) => Promise<T>): Promise<T> {
  const { workspaceId } = ctx;
  const notFound = () => new HttpError(404, "not_found");
  for (let tries = 1; ; tries++) {
    const events: Parameters<Emit>[] = [];
    try {
      const done = await outer.transaction(async (tx) => {
        const [found] = await tx.select({ id: t.id, projectId: t.projectId }).from(t).where(and(eq(t.workspaceId, workspaceId), where));
        if (!found) throw notFound();
        await holdWorkspace(tx, workspaceId);
        await holdWorkflow(tx, workspaceId, found.projectId);
        await lockTasks(tx, eq(t.id, found.id));
        const w = await loadWorld(tx, ctx);
        const [row] = await tx
          .select(TASK_COLUMNS)
          .from(t)
          .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, t.workspaceId), isNull(schema.workspaces.deletedAt)))
          .where(and(eq(t.id, found.id), isNull(t.deletedAt)));
        if (!row) throw notFound();
        const task = taskFromRow(row);
        if (task.projectId !== found.projectId) throw new TaskMoved();
        const role = w.roles.get(ctx.userId);
        const actor = role ? { role, userId: ctx.userId } : null;
        if (!canRun(actor, "view", task.projectId, w.data)) throw notFound();
        if (!canRun(actor, action, task.projectId, w.data)) throw new HttpError(403, "forbidden");
        return change({ tx, emit: (...event) => void events.push(event), w, task });
      });
      for (const event of events) send(...event);
      return done;
    } catch (error) {
      if (tries >= TRIES || !(error instanceof TaskMoved || isDeadlock(error))) throw error;
    }
  }
}

/** Tells the card and an open run panel, after commit. */
function emitRun(emit: Emit, task: Task, runId: string) {
  const to = { places: [{ type: "project" as const, id: task.projectId }] };
  emit({ type: "run", id: runId, op: "upd" }, to);
  emit({ type: "task", id: task.id, op: "upd" }, to);
}

/**
 * Starts a run for a task that is in an AI stage. After a failed or cancelled
 * one it is a retry (S17): the same session, with what a person said that
 * Claude never got. Emits: run upd, task upd.
 */
const runStart = defineMutation({
  name: "run.start",
  scope: "workspace",
  schema: WORKFLOW_SCHEMAS["run.start"],
  run: ({ ctx, input, tx, emit }): Promise<RunResult> =>
    onTask(tx, ctx, emit, "start", eq(t.id, input.taskId), async ({ tx, emit, w, task }) => {
      if (!runnerConfigured()) throw new HttpError(409, "runner_off");
      const stage = task.parent ? undefined : await aiStage(tx, task.projectId, task.status);
      if (!stage) throw new HttpError(409, "not_ai_stage");
      const repo = !!stage.repoUrl;
      if (repo && openToGuest(w.roles, w.data, task.projectId)) throw new HttpError(409, "guest_access");
      // In a project with a repository anyone else's start waits for a manager or the owner.
      const state = repo && !isManager(w.roles.get(ctx.userId)) ? "awaiting_start" : "queued";
      const old = await retried(tx, { taskId: task.id, projectId: task.projectId, statusId: task.status });
      const id = createId();
      const made = await tx
        .insert(r)
        .values({
          id,
          workspaceId: ctx.workspaceId,
          projectId: task.projectId,
          taskId: task.id,
          statusId: task.status,
          state,
          startedBy: ctx.userId,
          // Not when this began: a run that ended while it waited for the task is older.
          createdAt: sql`clock_timestamp()`,
          ...sessionOf(old),
        })
        .onConflictDoNothing()
        .returning({ id: r.id });
      if (!made.length) throw new HttpError(409, "active");
      const said = old && (await unheard(tx, old));
      // The first claim checks again: the old runner may still show that Claude had it. The time as Postgres has it, to the microsecond (`unheard`).
      if (said && !isPastProof(said)) await tx.insert(q).values({ ...said, id: createId(), runId: id, decidedAt: sql`(select ${q.decidedAt} from ${q} where ${q.id} = ${said.id})` });
      if (state === "awaiting_start")
        await askPerson(tx, emit, w, { run: { id, workspaceId: ctx.workspaceId, startedBy: ctx.userId }, task, kind: "start", stage: stageName(projectStatuses(w.places, task.projectId), task.status), mover: ctx.userId, managers: true });
      emitRun(emit, task, id);
      return { run: { id, state } };
    }),
});

/** Cancels an active run; the runner hears of it at its next call. Emits: as cancelRuns. */
const runCancel = defineMutation({
  name: "run.cancel",
  scope: "workspace",
  schema: WORKFLOW_SCHEMAS["run.cancel"],
  run: ({ ctx, input, tx, emit }): Promise<RunResult> =>
    onTask(tx, ctx, emit, "cancel", eq(t.id, sql`(select ${r.taskId} from ${r} where ${r.id} = ${input.runId})`), async ({ tx, emit }) => {
      if (!(await cancelRuns(tx, emit, eq(r.id, input.runId))).length) throw new HttpError(409, "not_active");
      return { run: { id: input.runId, state: "canceled" } };
    }),
});

/** What a request becomes, by its kind. A decision that isn't here doesn't fit it. */
const DECIDED: Record<string, Partial<Record<Decision, string>>> = {
  start: { approve: "approved", stop: "stopped" },
  result: { approve: "approved", changes: "changes", stop: "stopped" },
  input: { answer: "answered", stop: "stopped" },
};

/**
 * A person's word on what a run waits for (S3, S4, S11, S14, S15). The first
 * one counts. The `text` of an answer or of changes goes to Claude with the
 * next claim; with any other decision it is only stored.
 * Emits: run upd, task upd, inbox upd to who was told of the request, and
 * after an approved result what `advance` emits.
 */
const runDecide = defineMutation({
  name: "run.decide",
  scope: "workspace",
  schema: WORKFLOW_SCHEMAS["run.decide"],
  run: ({ ctx, input, tx, emit }): Promise<RunResult> =>
    onTask(tx, ctx, emit, "decide", eq(t.id, sql`(select ${r.taskId} from ${r} join ${q} on ${q.runId} = ${r.id} where ${q.id} = ${input.requestId})`), async ({ tx, emit, w, task }) => {
      const { requestId, decision } = input;
      const [run] = await tx.select().from(r).where(eq(r.id, sql`(select ${q.runId} from ${q} where ${q.id} = ${requestId})`)).for("no key update");
      const [{ kind }] = await tx.select({ kind: q.kind }).from(q).where(eq(q.id, requestId));
      const state = DECIDED[kind]?.[decision];
      if (!state) throw new HttpError(400, "invalid");
      const repo = !!(await aiStage(tx, task.projectId, task.status))?.repoUrl;
      // In a project with a repository only the owner and managers set Claude to work. Anyone may stop it, or approve a result.
      const works = kind === "start" ? decision === "approve" : decision === "changes" || decision === "answer";
      if (repo && works) {
        if (!isManager(w.roles.get(ctx.userId))) throw new HttpError(403, "forbidden");
        if (openToGuest(w.roles, w.data, task.projectId)) throw new HttpError(409, "guest_access");
      }
      // The time now, with the run held: events saved while this waited came before it, so they don't count as proof that Claude had the text.
      const decided = await tx
        .update(q)
        .set({ state, decidedBy: ctx.userId, decidedAt: sql`clock_timestamp()`, response: input.text || null })
        .where(and(eq(q.id, requestId), eq(q.state, "pending")))
        .returning({ id: q.id });
      if (!decided.length) throw new HttpError(409, "already_decided");
      if (state === "changes" && (await tx.$count(q, and(eq(q.runId, run.id), eq(q.state, "changes")))) > MAX_CHANGES) throw new HttpError(409, "too_many_rounds");
      await readRequestNotes(tx, emit, ctx.workspaceId, [requestId]);

      const now = new Date();
      const save = async (state: RunState, set: Partial<typeof r.$inferInsert>): Promise<RunResult> => {
        await tx.update(r).set({ ...set, state }).where(eq(r.id, run.id));
        emitRun(emit, task, run.id);
        return { run: { id: run.id, state } };
      };
      if (decision === "stop") return save("canceled", { finishedAt: now });
      if (kind === "start") {
        // Whoever approves the start stands for the run from then on.
        if (repo) return save("queued", { startedBy: ctx.userId });
        // Someone has to stand for the run: a guest can't, nor who left since.
        const stays = starterMayContinue(w.roles, w.data, { startedBy: run.startedBy, projectId: task.projectId });
        return save("queued", stays ? {} : { startedBy: ctx.userId });
      }
      if (decision === "approve") {
        const saved = await save("succeeded", { finishedAt: now });
        await advance(tx, emit, run, ctx.userId);
        return saved;
      }
      // From here the run may use its limits once more: a person asked for the work.
      const usage = usageOf(run);
      // Without its token the old runner can't touch the run again.
      // A starter who is no manager any more would leave it in the queue for good: whoever sends it on stands for it.
      const stands = repo && !isManager(w.roles.get(run.startedBy ?? "")) ? { startedBy: ctx.userId } : {};
      return save("queued", { ...stands, usage: { ...usage, since: { ...NOTHING_SINCE, usd: usage.total.usd } }, attempt: 0, nextAt: now, leaseToken: null, leaseUntil: null, waitReason: null });
    }),
});

export const RUN_MUTATIONS = [runStart, runCancel, runDecide];
