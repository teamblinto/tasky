// The task detail read (lib/taskDetail.ts TaskDetail): the lazy task fields,
// comments with their likes, the newest 200 history lines, logged time and
// the subtask flags. Null for a task the caller can't open, so the route
// answers 404 and never confirms the id (security.md §6.5). Read-only.
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { MAX_TASK_ACTIVITY, type TaskDetail } from "../lib/taskDetail.ts";
import { canTask, loadAccessData, type MemberCtx } from "./policy.ts";

type Db = Pick<ReturnType<typeof getDb>, "select">;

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
      createdBy: schema.tasks.createdBy,
      createdAt: schema.tasks.createdAt,
    })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.workspaceId, ctx.workspaceId), isNull(schema.tasks.deletedAt)));
  if (!t) return null;
  const data = await loadAccessData(ctx.workspaceId, db);
  if (!canTask({ role: ctx.role, userId: ctx.userId }, "view", t.projectId, data)) return null;

  const comments = await db
    .select({ id: schema.comments.id, authorId: schema.comments.authorId, replyTo: schema.comments.replyTo, html: schema.comments.html, createdAt: schema.comments.createdAt, editedAt: schema.comments.editedAt })
    .from(schema.comments)
    .where(and(eq(schema.comments.taskId, t.id), isNull(schema.comments.deletedAt)))
    .orderBy(asc(schema.comments.createdAt), asc(schema.comments.seq));
  const likes = comments.length
    ? await db
        .select({ commentId: schema.commentLikes.commentId, userId: schema.commentLikes.userId })
        .from(schema.commentLikes)
        .where(inArray(schema.commentLikes.commentId, comments.map((c) => c.id)))
        .orderBy(asc(schema.commentLikes.createdAt))
    : [];
  const activity = (
    await db
      .select()
      .from(schema.activity)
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

  return {
    id: t.id,
    desc: t.descHtml,
    blockNote: t.blockNoteHtml ?? "",
    links: Array.isArray(t.links) ? (t.links as { url: string; title: string }[]) : [],
    pmEstimate: t.pmEstimate ?? "",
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
    })),
    activity: activity.map((a) => ({ id: a.id, actor: a.actorId ?? "", type: a.type, from: a.from, to: a.to, sub: a.subId ?? "", at: ms(a.at) })),
    subFlags: Object.fromEntries(kids.map((k) => [k.id, { desc: !!k.desc, links: !!k.links }])),
  };
}
