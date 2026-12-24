// "Duplicate task" (docs/differences.md #117). Apart from server/tasks.ts
// because it copies files, and files.ts already imports tasks.ts (by runs.ts).
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { docName } from "../lib/docNames.ts";
import { TASK_SCHEMAS, type TaskResult } from "../lib/taskMutations.ts";
import { duplicateOf } from "../lib/tasks.ts";
import { flushDoc } from "./collab/docs.ts";
import { copyPictures, picturesToCopy } from "./files.ts";
import { defineMutation } from "./mutation.ts";
import { notifier } from "./notify.ts";
import { canTask, HttpError, isProjectMember } from "./policy.ts";
import { actorOf, columns, loadTask, loadWorld, notifyTaskChange, record, rowsOf } from "./tasks.ts";

/**
 * A copy of the task under `newId`, in To Do, with its description as it is
 * now, its links, and the description's pictures as files of its own. Sent
 * again, it answers with the copy already made. Never starts an AI run.
 * Emits: task new; task upd for the parent.
 */
const taskDuplicate = defineMutation({
  name: "task.duplicate",
  scope: "workspace",
  schema: TASK_SCHEMAS["task.duplicate"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    const { id, newId } = input;
    const w = await loadWorld(tx, ctx);
    /** The answer when this person already has a task under `newId`: gone or hidden, it is `removed`. */
    const madeBefore = async (): Promise<TaskResult | null> => {
      const [made] = await tx
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.id, newId), eq(schema.tasks.workspaceId, ctx.workspaceId), eq(schema.tasks.createdBy, ctx.userId)));
      if (!made) return null;
      const tasks = await rowsOf(tx, ctx, w, [newId]);
      return { tasks, removed: tasks.length ? [] : [newId] };
    };
    const before = await madeBefore();
    if (before) return before;

    // 404 before anything else when they can't open it.
    await loadTask(tx, ctx, w, id);
    // Text not stored yet goes into the copy. No lock on the task here: this stores it on another connection.
    await flushDoc(docName(ctx.workspaceId, "task", id));
    const source = await loadTask(tx, ctx, w, id);
    if (!canTask(actorOf(ctx), "create", source.projectId, w.data)) throw new HttpError(403, "forbidden");
    const [text] = await tx.select({ descHtml: schema.tasks.descHtml, descText: schema.tasks.descText, links: schema.tasks.links }).from(schema.tasks).where(eq(schema.tasks.id, id));

    const [parent] = source.parent ? await rowsOf(tx, ctx, w, [source.parent]) : [];
    const copy = duplicateOf(source, newId, parent, w.sprints, (uid) => isProjectMember(w.roles.get(uid), uid, source.projectId, w.data));
    const { html, pictures } = await picturesToCopy(tx, ctx, w.data, text.descHtml, source.projectId);
    // No descYdoc: the editor builds it from the HTML, so the two texts share no history.
    const [made] = await tx
      .insert(schema.tasks)
      .values({ ...(columns(copy) as typeof schema.tasks.$inferInsert), id: newId, workspaceId: ctx.workspaceId, descHtml: html, descText: text.descText, links: text.links, createdBy: ctx.userId })
      .onConflictDoNothing({ target: schema.tasks.id })
      .returning({ id: schema.tasks.id });
    if (!made) {
      // The same request at the same moment made it, or the id is someone else's.
      const other = await madeBefore();
      if (other) return other;
      throw new HttpError(409, "id_conflict");
    }
    if (parent) await record(tx, ctx, [{ taskId: parent.id, type: "subtask", to: copy.name, subId: newId, at: new Date() }]);
    await notifyTaskChange(await notifier(tx, ctx, w.data, emit), w, null, copy);
    const to = { places: [{ type: "project" as const, id: copy.projectId }] };
    emit({ type: "task", id: newId, op: "new" }, to);
    if (parent) emit({ type: "task", id: parent.id, op: "upd" }, to);
    const tasks = await rowsOf(tx, ctx, w, [newId]);
    // Last: what fails before it leaves nothing in the bucket.
    await copyPictures(tx, ctx.workspaceId, newId, pictures);
    return { tasks, removed: [] };
  },
});

export const TASK_DUPLICATE_MUTATIONS = [taskDuplicate];
