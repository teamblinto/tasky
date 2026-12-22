// Comment mutations (Phase 6; feature-inventory §3.1-3.6): write, reply,
// edit, delete and like. The server sets the author and timestamps
// (security.md F4, §8.3), sanitises the HTML (§6.6, SEC-17), checks
// server/policy.ts canComment against the task's project, and notifies as
// the prototype did (TaskyModel.js:1390-1425): each person at most once per
// comment, a mention first, then a reply's author, then the task's assignee
// and manager, only people who can open the task (§6.7, SEC-18).
//
// Events are `{type: "comment", id: <task id>}`, routed to the task's
// project: the client refetches that task's detail (lib/live.ts). Comments
// write no history lines: history.js has no comment event, and the
// Activity feed shows the comments themselves.
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { mentionedPeople } from "../lib/mentions.ts";
import { isRichTextEmpty, richTextToPlain, sanitizeRichHtml, toRichHtml } from "../lib/richText.ts";
import { commentNoteText, DETAIL_SCHEMAS, type DetailResult } from "../lib/taskDetail.ts";
import type { Task } from "../lib/tasks.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { notifier } from "./notify.ts";
import { canComment, HttpError, type CommentAction, type MemberCtx } from "./policy.ts";
import { loadTaskDetail } from "./taskDetail.ts";
import { actorOf, loadTask, loadWorld, type World } from "./tasks.ts";

const atProject = (projectId: string) => ({ places: [{ type: "project" as const, id: projectId }] });

/** Comment HTML as stored: Markdown or HTML in, the allow-listed HTML out ("" when nothing visible is left). */
export const cleanHtml = (html: string) => {
  const out = sanitizeRichHtml(toRichHtml(html));
  return isRichTextEmpty(out) ? "" : out;
};

function allow(ctx: MemberCtx, w: World, action: CommentAction, projectId: string, authorId?: string | null) {
  if (!canComment(actorOf(ctx), action, projectId, w.data, authorId)) throw new HttpError(403, "forbidden");
}

/** A live comment of this workspace on a task the caller can open, or 404. */
async function loadComment(tx: Tx, ctx: MemberCtx, w: World, id: string): Promise<{ comment: typeof schema.comments.$inferSelect; task: Task }> {
  const [comment] = await tx
    .select()
    .from(schema.comments)
    .where(and(eq(schema.comments.id, id), eq(schema.comments.workspaceId, ctx.workspaceId), isNull(schema.comments.deletedAt)));
  if (!comment) throw new HttpError(404, "not_found");
  return { comment, task: await loadTask(tx, ctx, w, comment.taskId) };
}

const result = async (tx: Tx, ctx: MemberCtx, taskId: string, batch?: string): Promise<DetailResult> => ({ taskId, detail: await loadTaskDetail(tx, ctx, taskId), ...(batch ? { batch } : {}) });

/** Write a comment or a reply. Emits: comment (the task's id) new; inbox new to each person notified. */
const commentCreate = defineMutation({
  name: "comment.create",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["comment.create"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const task = await loadTask(tx, ctx, w, input.taskId);
    allow(ctx, w, "create", task.projectId);
    const html = cleanHtml(input.html);
    // Its attachments were uploaded first, under this id (server/files.ts: a
    // pending owner is the uploader's alone). A comment may be files only.
    const files = await tx
      .select({ name: schema.files.name })
      .from(schema.files)
      .where(and(eq(schema.files.ownerType, "comment"), eq(schema.files.ownerId, input.id), eq(schema.files.uploadedBy, ctx.userId), eq(schema.files.inline, false), isNull(schema.files.deletedAt)))
      .orderBy(schema.files.createdAt);
    if (!html && !files.length) throw new HttpError(400, "empty");
    let replyTo: { id: string; authorId: string | null } | undefined;
    if (input.replyTo) {
      [replyTo] = await tx
        .select({ id: schema.comments.id, authorId: schema.comments.authorId })
        .from(schema.comments)
        .where(and(eq(schema.comments.id, input.replyTo), eq(schema.comments.taskId, task.id), isNull(schema.comments.deletedAt)));
    }
    await tx.insert(schema.comments).values({
      id: input.id,
      workspaceId: ctx.workspaceId,
      taskId: task.id,
      authorId: ctx.userId,
      replyTo: replyTo?.id ?? null,
      html,
      text: richTextToPlain(html),
    });

    // Notifications (TaskyModel.js:1390-1425), one per person at most.
    const notify = await notifier(tx, ctx, w.data, emit);
    const text = commentNoteText(html, files);
    const base = { taskId: task.id, projectId: task.projectId, text, commentId: input.id };
    const active = [...w.roles.keys()];
    const people = active.length ? await tx.select({ uid: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, active)) : [];
    const notified = new Set<string>();
    for (const uid of mentionedPeople(html, people)) if (await notify({ ...base, to: uid, kind: "mention", source: "comment" })) notified.add(uid);
    const replied = replyTo?.authorId;
    if (replied && !notified.has(replied) && (await notify({ ...base, to: replied, kind: "comment", source: "reply" }))) notified.add(replied);
    for (const to of new Set([task.assignee, task.pm])) if (to && !notified.has(to) && (await notify({ ...base, to, kind: "comment", source: "comment" }))) notified.add(to);

    emit({ type: "comment", id: task.id, op: "new" }, atProject(task.projectId));
    return result(tx, ctx, task.id);
  },
});

/** Edit: the author only. No notifications (only new comments notify). Emits: comment upd. */
const commentEdit = defineMutation({
  name: "comment.edit",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["comment.edit"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const { comment, task } = await loadComment(tx, ctx, w, input.id);
    allow(ctx, w, "edit", task.projectId, comment.authorId);
    const html = cleanHtml(input.html);
    if (!html) throw new HttpError(400, "empty");
    await tx.update(schema.comments).set({ html, text: richTextToPlain(html), editedAt: new Date() }).where(eq(schema.comments.id, comment.id));
    emit({ type: "comment", id: task.id, op: "upd" }, atProject(task.projectId));
    return result(tx, ctx, task.id);
  },
});

/** Delete: the author, or an owner or manager who can open the task. Soft, in one batch (Undo, Phase 13). Emits: comment del. */
const commentDelete = defineMutation({
  name: "comment.delete",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["comment.delete"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const { comment, task } = await loadComment(tx, ctx, w, input.id);
    allow(ctx, w, "delete", task.projectId, comment.authorId);
    const batch = createId();
    await tx.update(schema.comments).set({ deletedAt: new Date(), deletedBatch: batch }).where(eq(schema.comments.id, comment.id));
    emit({ type: "comment", id: task.id, op: "del" }, atProject(task.projectId));
    return result(tx, ctx, task.id, batch);
  },
});

/** Like or unlike, as the caller (no other person's like can be changed). No notification (decision 2). Emits: comment upd. */
const commentLike = defineMutation({
  name: "comment.like",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["comment.like"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const { comment, task } = await loadComment(tx, ctx, w, input.id);
    allow(ctx, w, "like", task.projectId, comment.authorId);
    const mine = and(eq(schema.commentLikes.commentId, comment.id), eq(schema.commentLikes.userId, ctx.userId));
    if (input.liked) await tx.insert(schema.commentLikes).values({ workspaceId: ctx.workspaceId, commentId: comment.id, userId: ctx.userId }).onConflictDoNothing();
    else await tx.delete(schema.commentLikes).where(mine);
    emit({ type: "comment", id: task.id, op: "upd" }, atProject(task.projectId));
    return result(tx, ctx, task.id);
  },
});

export const COMMENT_MUTATIONS = [commentCreate, commentEdit, commentDelete, commentLike];
