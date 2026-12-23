// The task detail read (lib/taskDetail.ts TaskDetail): the lazy task fields,
// comments with their likes and files, the task's attachments (metadata
// only), the newest 200 history lines, logged time, the newest 50 AI runs and the subtask flags. Null for a task the caller can't open, so the route
// answers 404 and never confirms the id (security.md §6.5). Read-only.
import { and, asc, desc, eq, getTableColumns, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { pmDaysOf } from "../lib/estimates.ts";
import type { RunState } from "../lib/runner.ts";
import type { RunOutcome, TaskRepo } from "../lib/workflow.ts";
import { MAX_TASK_ACTIVITY, MAX_TASK_RUNS, type DetailFile, type DetailRun, type TaskDetail } from "../lib/taskDetail.ts";
import { canTask, loadAccessData, type MemberCtx } from "./policy.ts";
import { isOf } from "./repo.ts";

type Db = Pick<ReturnType<typeof getDb>, "select">;

/** Live attachments (not images inside text) of these owners, oldest first: metadata only. */
async function filesOf(db: Db, ownerType: "task" | "comment", ownerIds: string[]): Promise<(DetailFile & { ownerId: string })[]> {
  if (!ownerIds.length) return [];
  const rows = await db
    .select({ runId: schema.files.runId, startedBy: schema.aiRuns.startedBy, id: schema.files.id, name: schema.files.name, size: schema.files.size, type: schema.files.mime, addedBy: schema.files.uploadedBy, createdAt: schema.files.createdAt, ownerId: schema.files.ownerId })
    .from(schema.files)
    .leftJoin(schema.aiRuns, eq(schema.aiRuns.id, schema.files.runId))
    .where(and(eq(schema.files.ownerType, ownerType), inArray(schema.files.ownerId, ownerIds), eq(schema.files.inline, false), isNull(schema.files.deletedAt)))
    .orderBy(asc(schema.files.createdAt), asc(schema.files.id));
  return rows.map((r) => ({ id: r.id, name: r.name, size: r.size, type: r.type, addedBy: r.addedBy ?? "", addedOn: ms(r.createdAt), ...runOf(r), ownerId: r.ownerId }));
}
const fileOut = (f: DetailFile & { ownerId: string }): DetailFile => ({ id: f.id, name: f.name, size: f.size, type: f.type, addedBy: f.addedBy, addedOn: f.addedOn, ...(f.run ? { run: f.run } : {}) });
/** `{ run }` for a row a run made, else nothing: the key is left out. */
const runOf = (r: { runId: string | null; startedBy: string | null }): { run?: DetailRun } => (r.runId ? { run: { id: r.runId, startedBy: r.startedBy ?? "" } } : {});

const ms = (d: Date | string | null) => (d ? new Date(d).getTime() : 0);

export async function loadTaskDetail(db: Db = getDb(), ctx: MemberCtx, taskId: string): Promise<TaskDetail | null> {
  const [t] = await db
    .select({
      id: schema.tasks.id,
      projectId: schema.tasks.projectId,
      pmId: schema.tasks.pmId,
      descHtml: schema.tasks.descHtml,
      blockNoteHtml: schema.tasks.blockNoteHtml,
      links: schema.tasks.links,
      pmEstimate: schema.tasks.pmEstimate,
      pmEstimateDays: schema.tasks.pmEstimateDays,
      createdBy: schema.tasks.createdBy,
      createdAt: schema.tasks.createdAt,
      repo: schema.tasks.repo,
    })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.workspaceId, ctx.workspaceId), isNull(schema.tasks.deletedAt)));
  if (!t) return null;
  const data = await loadAccessData(ctx.workspaceId, db);
  if (!canTask({ role: ctx.role, userId: ctx.userId }, "view", t.projectId, data)) return null;

  const comments = await db
    .select({ id: schema.comments.id, authorId: schema.comments.authorId, replyTo: schema.comments.replyTo, html: schema.comments.html, createdAt: schema.comments.createdAt, editedAt: schema.comments.editedAt, runId: schema.comments.runId, startedBy: schema.aiRuns.startedBy })
    .from(schema.comments)
    .leftJoin(schema.aiRuns, eq(schema.aiRuns.id, schema.comments.runId))
    .where(and(eq(schema.comments.taskId, t.id), isNull(schema.comments.deletedAt)))
    .orderBy(asc(schema.comments.createdAt), asc(schema.comments.seq));
  const likes = comments.length
    ? await db
        .select({ commentId: schema.commentLikes.commentId, userId: schema.commentLikes.userId })
        .from(schema.commentLikes)
        .where(inArray(schema.commentLikes.commentId, comments.map((c) => c.id)))
        .orderBy(asc(schema.commentLikes.createdAt))
    : [];
  const attachments = await filesOf(db, "task", [t.id]);
  const commentFiles = await filesOf(db, "comment", comments.map((c) => c.id));
  const activity = (
    await db
      .select({ ...getTableColumns(schema.activity), startedBy: schema.aiRuns.startedBy })
      .from(schema.activity)
      .leftJoin(schema.aiRuns, eq(schema.aiRuns.id, schema.activity.runId))
      .where(eq(schema.activity.taskId, t.id))
      .orderBy(desc(schema.activity.at), desc(schema.activity.seq))
      .limit(MAX_TASK_ACTIVITY)
  ).reverse();
  const [logs] = await db
    .select({
      mins: sql<number>`coalesce(sum(${schema.timeEntries.mins}), 0)::int`,
      count: sql<number>`count(*)::int`,
      pmMins: sql<number>`coalesce(sum(${schema.timeEntries.mins}) filter (where ${schema.timeEntries.userId} = ${t.pmId}), 0)::int`,
    })
    .from(schema.timeEntries)
    .where(and(eq(schema.timeEntries.taskId, t.id), isNull(schema.timeEntries.deletedAt)));
  const kids = await db
    .select({ id: schema.tasks.id, desc: sql<boolean>`${schema.tasks.descHtml} <> ''`, links: sql<boolean>`jsonb_array_length(${schema.tasks.links}) > 0` })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.parentId, t.id), isNull(schema.tasks.deletedAt)));
  const followers = await db
    .select({ userId: schema.taskFollowers.userId })
    .from(schema.taskFollowers)
    .where(eq(schema.taskFollowers.taskId, t.id))
    .orderBy(asc(schema.taskFollowers.createdAt));

  const runs = await db
    .select({ id: schema.aiRuns.id, statusId: schema.aiRuns.statusId, state: schema.aiRuns.state, startedBy: schema.aiRuns.startedBy, createdAt: schema.aiRuns.createdAt, outcome: sql<RunOutcome | null>`${schema.aiRuns.result}->>'outcome'` })
    .from(schema.aiRuns)
    .where(eq(schema.aiRuns.taskId, t.id))
    .orderBy(desc(schema.aiRuns.createdAt))
    .limit(MAX_TASK_RUNS);
  // A link only of the project's repository: the task or the address may have changed since.
  const change = ctx.role === "guest" ? null : (t.repo as TaskRepo | null);
  const [workflow] = change?.url ? await db.select({ repoUrl: schema.projectWorkflows.repoUrl }).from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, t.projectId)) : [];
  const repo = change && isOf(change.url, workflow?.repoUrl ?? null)
    ? { state: change.state, number: change.number!, url: change.url!, reason: change.reason ?? "", reasons: change.state === "waiting" ? (change.reasons ?? []) : [] }
    : null;

  return {
    id: t.id,
    desc: t.descHtml,
    blockNote: t.blockNoteHtml ?? "",
    links: Array.isArray(t.links) ? (t.links as { url: string; title: string }[]) : [],
    pmEstimate: t.pmEstimate ?? "",
    ...(t.pmEstimate && pmDaysOf(t.pmEstimateDays) ? { pmEstimateDays: pmDaysOf(t.pmEstimateDays) } : {}),
    createdBy: t.createdBy ?? "",
    createdAt: ms(t.createdAt),
    logged: { mins: logs?.mins ?? 0, count: logs?.count ?? 0, pmMins: logs?.pmMins ?? 0 },
    comments: comments.map((c) => ({
      id: c.id,
      author: c.authorId ?? "",
      replyTo: c.replyTo ?? "",
      html: c.html,
      createdAt: ms(c.createdAt),
      edited: !!c.editedAt,
      likes: likes.filter((l) => l.commentId === c.id).map((l) => l.userId),
      files: commentFiles.filter((f) => f.ownerId === c.id).map(fileOut),
      ...runOf(c),
    })),
    attachments: attachments.map(fileOut),
    activity: activity.map((a) => ({ id: a.id, actor: a.actorId ?? "", type: a.type, from: a.from, to: a.to, sub: a.subId ?? "", at: ms(a.at), ...runOf(a) })),
    subFlags: Object.fromEntries(kids.map((k) => [k.id, { desc: !!k.desc, links: !!k.links }])),
    followers: followers.map((f) => f.userId),
    runs: runs.map((r) => ({ id: r.id, statusId: r.statusId, state: r.state as RunState, startedBy: r.startedBy ?? "", createdAt: ms(r.createdAt), ...(r.outcome && { outcome: r.outcome }) })),
    ...(repo && { repo }),
  };
}
