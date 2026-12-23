// Tasks, subtasks, comments and attachments.
import { z } from "zod";
import { createId } from "../../../lib/ids.ts";
import { buildEstimate, parseEstimateInput } from "../../../lib/estimates.ts";
import { INLINE_TYPES } from "../../../lib/files.ts";
import { linkUrl } from "../../../lib/links.ts";
import { PRIORITIES } from "../../../lib/tasks.ts";
import { getObject } from "../../bucket.ts";
import { docEdit } from "../../collab/editDoc.ts";
import { applyToLiveDoc, flushDoc } from "../../collab/docs.ts";
import { docName } from "../../../lib/docNames.ts";
import { readableFile, storeUpload } from "../../files.ts";
import { appOrigin, type MutationDef } from "../../mutation.ts";
import type { Snapshot } from "../../snapshot.ts";
import { clockArg, dateArg, findPerson, findProject, findSprint, findStatus, findTask, idArg, needUnit, personArg, projectArg, rich, richComment, richTextArg, sprintArg, taskArg } from "../find.ts";
import { RawContent, tool, ToolError, wsTool, type ToolDef, type Workspace } from "../tool.ts";
import { taskView } from "../views.ts";

const nameArg = z.string().trim().min(1).max(500);
const estimateArg = z.string().max(40).describe('Working time, such as "2h 30m", "45m" or "1.5h"');
const linkArg = z.object({ url: z.string().min(1).max(2000), title: z.string().max(500).optional() }).strict();
const orNone = (arg: z.ZodString) => z.union([arg, z.literal("")]).describe(`${arg.description ?? ""}; "" clears it`);
const repeatArg = z
  .object({
    every: z.number().int().min(1).max(99).describe("Every how many units"),
    unit: z.enum(["day", "week", "month", "year"]),
    skip_weekends: z.boolean().optional(),
    after_completion: z.boolean().optional().describe("Count from the day it is completed (default), or false: from its due date"),
    reopen: z.boolean().optional().describe("Reopen the same task instead of making a copy"),
    until: dateArg.optional(),
    times: z.number().int().min(1).max(99).optional().describe("Stop after this many"),
  })
  .strict();

const repeatOf = (r: z.infer<typeof repeatArg>) => ({
  every: r.every,
  unit: r.unit,
  skipWk: !!r.skip_weekends,
  when: r.after_completion === false ? "schedule" : "done",
  mode: r.reopen ? "reopen" : "copy",
  done: 0,
  ...(r.until ? { ends: "date", endDate: r.until } : r.times ? { ends: "count", count: r.times } : { ends: "never" }),
});

/** The estimate as the app's editor saves it: break time added from the work schedule. */
function estimateOf(s: Snapshot, text: string, day: string): Record<string, unknown> {
  const mins = parseEstimateInput(needUnit(text));
  if (mins === null) throw new ToolError('Write an estimate like "2h 30m", "45m" or "1.5h".');
  if (!mins) return { estimate: "" };
  const e = buildEstimate(undefined, mins, s.settings.work, day);
  return { estimate: e.estimate, estimateWork: e.estimateWork };
}

function checkDates(start: string, due: string) {
  if (start && due && start > due) throw new ToolError("The start date is after the due date.");
}

const linksOf = (links: z.infer<typeof linkArg>[]) =>
  links.map((l) => {
    const url = linkUrl(l.url);
    if (!url) throw new ToolError(`"${l.url.slice(0, 80)}" isn't a web address.`);
    return { url, title: l.title ?? "" };
  });

const taskNow = async (ws: Workspace, id: string) => {
  const s = await ws.snapshot();
  return s.tasks[id] ? taskView(ws, s, s.tasks[id]) : { id };
};

/** Writes a task's description or a note's body, and shows it to whoever has it open (server/collab/editDoc.ts). */
export async function editDocument(ws: Workspace, type: "task" | "note", id: string, text: string, mode: "replace" | "append") {
  // What people are typing right now is stored first (D.3 #7), so the edit is on top of it. Outside the
  // transaction: storing takes its own connection. What is typed in between merges below.
  await flushDoc(docName(ws.ctx.workspaceId, type, id));
  const { document, state } = (await ws.run(docEdit as unknown as MutationDef, { type, id, html: rich(text), mode })) as { document: string; state: Uint8Array };
  applyToLiveDoc(document, state);
}

/** Base64 of about 3 MB; the request limit (http.ts) is a little above it. */
const MAX_BASE64 = 4_000_000;
/** The most text or image bytes get_attachment sends back. */
const MAX_READ = 1_500_000;

export const TASK_TOOLS: ToolDef[] = [
  wsTool({
    name: "create_task",
    title: "Create task",
    description: "Creates a task, or a subtask with `parent_id`. Without them: the person is assignee and manager, the status is To Do and the priority the workspace's default.",
    kind: "write",
    input: {
      name: nameArg,
      project: projectArg.optional().describe("The project's id or exact name. Not needed for a subtask."),
      parent_id: idArg.optional().describe("Makes it a subtask of this task"),
      description: richTextArg.optional(),
      status: z.string().max(100).optional().describe("One of the project's statuses"),
      priority: z.enum(PRIORITIES).optional(),
      assignee: personArg.optional(),
      manager: personArg.optional(),
      department: z.string().max(100).optional(),
      start: dateArg.optional(),
      start_time: clockArg.optional(),
      due: dateArg.optional(),
      due_time: clockArg.optional(),
      estimate: estimateArg.optional(),
      sprint: sprintArg.optional(),
      repeat: repeatArg.optional(),
      links: z.array(linkArg).max(50).optional(),
      blocked_reason: richTextArg.optional().describe("Only with the status Blocked"),
    },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const parent = a.parent_id ? findTask(s, a.parent_id) : null;
      if (!parent && !a.project) throw new ToolError("Say which project the task goes in.");
      const projectId = a.project ? findProject(s, a.project).id : parent!.projectId;
      if (parent && parent.projectId !== projectId) throw new ToolError("A subtask is in the same project as its parent.");
      checkDates(a.start ?? "", a.due ?? "");
      const id = createId();
      await ws.mutate("task.create", {
        id,
        projectId,
        parent: parent?.id ?? "",
        name: a.name,
        status: a.status ? findStatus(s, projectId, a.status).id : "todo",
        priority: a.priority ?? s.settings.defPrio,
        assignee: findPerson(s, a.assignee ?? "me").id,
        pm: findPerson(s, a.manager ?? "me").id,
        dept: departmentOf(s, a.department),
        due: a.due ?? "",
        start: a.start ?? "",
        startTime: a.start_time ?? "",
        time: a.due_time ?? "",
        estimate: a.estimate ? estimateOf(s, a.estimate, a.due || (await ws.now()).date) : {},
        repeat: a.repeat ? repeatOf(a.repeat) : null,
        descHtml: a.description ? rich(a.description) : "",
        links: linksOf(a.links ?? []),
        ...(a.blocked_reason ? { blockNoteHtml: rich(a.blocked_reason) } : {}),
        ...(a.sprint ? { sprintId: findSprint(s, a.sprint).id } : {}),
      });
      return taskNow(ws, id);
    },
  }),
  wsTool({
    name: "update_task",
    title: "Update task",
    description: 'Changes only the fields given: name, status, priority, people, department, dates, estimate, repeat. Set the status "Complete" to finish a task. The description, links, sprint, parent and project have their own tools. In a project with an AI workflow, this can start Claude\'s work or cancel it.',
    kind: "write",
    input: {
      task_id: taskArg,
      name: nameArg.optional(),
      status: z.string().max(100).optional().describe("One of the project's statuses"),
      priority: z.enum(PRIORITIES).optional(),
      assignee: personArg.optional(),
      manager: personArg.optional(),
      department: z.string().max(100).optional().describe('"" clears it'),
      start: orNone(dateArg).optional(),
      start_time: orNone(clockArg).optional(),
      due: orNone(dateArg).optional(),
      due_time: orNone(clockArg).optional(),
      estimate: estimateArg.optional().describe('Working time, such as "2h 30m"; "" clears it'),
      repeat: repeatArg.nullable().optional().describe("null stops it repeating"),
      is_outcome: z.boolean().nullable().optional().describe("Whether it counts as an outcome of its sprint; null: decided by the app"),
    },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const t = findTask(s, a.task_id);
      const due = a.due ?? t.due;
      if (a.start !== undefined || a.due !== undefined) checkDates(a.start ?? t.start, due);
      const patch: Record<string, unknown> = {
        name: a.name,
        status: a.status === undefined ? undefined : findStatus(s, t.projectId, a.status).id,
        priority: a.priority,
        assignee: a.assignee === undefined ? undefined : findPerson(s, a.assignee).id,
        pm: a.manager === undefined ? undefined : findPerson(s, a.manager).id,
        dept: a.department === undefined ? undefined : departmentOf(s, a.department),
        start: a.start,
        startTime: a.start_time,
        due: a.due,
        time: a.due_time,
        estimate: a.estimate === undefined ? undefined : estimateOf(s, a.estimate, due || (await ws.now()).date),
        repeat: a.repeat === undefined ? undefined : a.repeat && repeatOf(a.repeat),
        outcome: a.is_outcome,
      };
      for (const k of Object.keys(patch)) if (patch[k] === undefined) delete patch[k];
      if (!Object.keys(patch).length) throw new ToolError("Nothing to change.");
      const copyId = createId();
      await ws.mutate("task.update", { id: t.id, patch, copyId });
      const after = await ws.snapshot();
      return { task: await taskNow(ws, t.id), ...(after.tasks[copyId] ? { next_repeat: taskView(ws, after, after.tasks[copyId]) } : {}) };
    },
  }),
  wsTool({
    name: "edit_task_description",
    title: "Edit task description",
    description: "Replaces a task's description, or adds to the end of it. Read it first with get_task before replacing.",
    kind: "danger",
    input: { task_id: taskArg, text: richTextArg, mode: z.enum(["replace", "append"]) },
    run: async (ws, a) => {
      await editDocument(ws, "task", a.task_id, a.text, a.mode);
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_blocked_reason",
    title: "Set blocked reason",
    description: "Says why a blocked task is blocked. The task's status must be Blocked.",
    kind: "write",
    input: { task_id: taskArg, reason: richTextArg },
    run: async (ws, a) => {
      await ws.mutate("task.setText", { id: a.task_id, field: "blockNote", html: rich(a.reason) });
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_task_links",
    title: "Set task links",
    description: "Sets a task's whole list of links. Include the ones to keep (get_task shows them).",
    kind: "write",
    input: { task_id: taskArg, links: z.array(linkArg).max(50) },
    run: async (ws, a) => {
      await ws.mutate("task.setLinks", { id: a.task_id, links: linksOf(a.links) });
      return { ok: true };
    },
  }),
  wsTool({
    name: "move_task",
    title: "Move task",
    description: "Moves a task and its subtasks to another project. In a project with an AI workflow, this can start Claude's work or cancel it.",
    kind: "write",
    input: { task_id: taskArg, project: projectArg },
    run: async (ws, a) => {
      await ws.mutate("task.move", { id: a.task_id, projectId: findProject(await ws.snapshot(), a.project).id });
      return taskNow(ws, a.task_id);
    },
  }),
  wsTool({
    name: "set_task_parent",
    title: "Set parent task",
    description: 'Makes a task a subtask of another task in the same project, or a top-level task with parent_id "".',
    kind: "write",
    input: { task_id: taskArg, parent_id: z.string().max(64) },
    run: async (ws, a) => {
      await ws.mutate("task.setParent", { id: a.task_id, parent: a.parent_id });
      return taskNow(ws, a.task_id);
    },
  }),
  wsTool({
    name: "delete_task",
    title: "Delete task",
    description: "Moves a task and all its subtasks to Trash. The answer has an undo_id for undo_delete. In a project with an AI workflow, this can start Claude's work or cancel it.",
    kind: "danger",
    input: { task_id: taskArg },
    run: async (ws, a) => {
      const r = (await ws.mutate("task.delete", { id: a.task_id })) as { removed: string[]; batch?: string };
      return { deleted: r.removed.length, undo_id: r.batch };
    },
  }),
  wsTool({
    name: "follow_task",
    title: "Follow task",
    description: "Adds or removes a follower, who is notified about the task.",
    kind: "write",
    input: { task_id: taskArg, person: personArg.optional().describe('Default: "me"'), following: z.boolean() },
    run: async (ws, a) => {
      await ws.mutate("task.follow", { taskId: a.task_id, userId: findPerson(await ws.snapshot(), a.person ?? "me").id, on: a.following });
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_manager_estimate",
    title: "Set manager's estimate",
    description: "The manager's own planned time on a task, separate from the assignee's estimate. Replaces the one before with its split over days: with `days`, their sum is the estimate; without, it has no split.",
    kind: "write",
    input: { task_id: taskArg, estimate: z.string().max(40).describe('Such as "1h"; "" clears it'), days: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.number().int().positive().max(1440)).optional().describe("Minutes per date, such as {\"2026-01-05\": 30}") },
    run: async (ws, a) => {
      if (parseEstimateInput(needUnit(a.estimate)) === null) throw new ToolError('Write an estimate like "2h 30m", "45m" or "1.5h".');
      await ws.mutate("task.setPmEstimate", { id: a.task_id, pmEstimate: a.estimate, ...(a.days ? { pmEstimateDays: a.days } : {}) });
      return taskNow(ws, a.task_id);
    },
  }),
  wsTool({
    name: "set_priority_list",
    title: "Set Priority List",
    description: "Sets the person's own Priority List to these tasks, in this order. Tasks left out come off the list (get_priority_list shows it).",
    kind: "write",
    input: { task_ids: z.array(idArg).max(500) },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      for (const id of a.task_ids) findTask(s, id);
      const gone = (s.membership.prefs as { removed?: unknown } | null)?.removed;
      const keep = new Set(a.task_ids);
      const removed = [...new Set([...(Array.isArray(gone) ? (gone as string[]) : []), ...s.membership.priorityOrder])].filter((id) => !keep.has(id));
      await ws.mutate("priority.set", { order: a.task_ids, removed: removed.slice(0, 5000) });
      return { ok: true };
    },
  }),
  wsTool({
    name: "add_comment",
    title: "Add comment",
    description: "Comments on a task as the person. Write @Full Name (or @ and the id) to mention someone; they are notified.",
    kind: "write",
    input: { task_id: taskArg, text: richTextArg, reply_to: idArg.optional().describe("The comment id this answers") },
    run: async (ws, a) => {
      const id = createId();
      await ws.mutate("comment.create", { id, taskId: a.task_id, html: richComment(await ws.snapshot(), a.text), ...(a.reply_to ? { replyTo: a.reply_to } : {}) });
      return { id };
    },
  }),
  wsTool({
    name: "edit_comment",
    title: "Edit comment",
    description: "Changes the text of one of the person's own comments.",
    kind: "write",
    input: { comment_id: idArg, text: richTextArg },
    run: async (ws, a) => {
      await ws.mutate("comment.edit", { id: a.comment_id, html: richComment(await ws.snapshot(), a.text) });
      return { ok: true };
    },
  }),
  wsTool({
    name: "delete_comment",
    title: "Delete comment",
    description: "Deletes a comment: the person's own, or anyone's for owners and managers.",
    kind: "danger",
    input: { comment_id: idArg },
    run: async (ws, a) => {
      const r = (await ws.mutate("comment.delete", { id: a.comment_id })) as { batch?: string } | null;
      return { ok: true, undo_id: r?.batch };
    },
  }),
  wsTool({
    name: "like_comment",
    title: "Like comment",
    description: "Likes a comment as the person, or takes the like back.",
    kind: "write",
    input: { comment_id: idArg, liked: z.boolean() },
    run: async (ws, a) => {
      await ws.mutate("comment.like", { id: a.comment_id, liked: a.liked });
      return { ok: true };
    },
  }),
  wsTool({
    name: "add_attachment",
    title: "Add attachment",
    description: "Attaches a file to a task, from its text or its base64 bytes (up to 3 MB). Images, PDF, Office and zip files and plain text are accepted.",
    kind: "write",
    input: { task_id: taskArg, file_name: z.string().trim().min(1).max(200), text: z.string().max(1_000_000).optional(), base64: z.string().max(MAX_BASE64).optional() },
    run: async (ws, a) => {
      if ((a.text === undefined) === (a.base64 === undefined)) throw new ToolError("Pass either text or base64.");
      if (a.base64 !== undefined && !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(a.base64)) throw new ToolError("That isn't base64.");
      const task = findTask(await ws.snapshot(), a.task_id);
      const bytes = new Uint8Array(a.text !== undefined ? Buffer.from(a.text, "utf8") : Buffer.from(a.base64!, "base64"));
      const id = createId();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          if (bytes.length) c.enqueue(bytes);
          c.close();
        },
      });
      await storeUpload(ws.ctx, { ownerType: "task", ownerId: task.id, id, name: a.file_name, inline: false, size: bytes.length, body }, null, ws.session.audit(ws.ctx.workspaceId, "file", id));
      return { id, url: `${appOrigin()}/api/files/${id}` };
    },
  }),
  wsTool({
    name: "remove_attachment",
    title: "Remove attachment",
    description: "Removes a file from a task or comment.",
    kind: "danger",
    input: { file_id: idArg },
    run: async (ws, a) => {
      const r = (await ws.mutate("file.remove", { id: a.file_id })) as { batch?: string } | null;
      return { ok: true, undo_id: r?.batch };
    },
  }),
  tool({
    name: "get_attachment",
    title: "Get attachment",
    description: "Opens a file by its id: images and text come back as content, other types as a link the person can open while signed in to Tasky.",
    kind: "read",
    input: { file_id: idArg },
    run: async (session, a) => {
      const file = await readableFile(session.user.id, a.file_id);
      const about = { id: file.id, name: file.name, type: file.mime, size: file.size, url: `${appOrigin()}/api/files/${file.id}` };
      const image = INLINE_TYPES.has(file.mime);
      if ((!image && file.mime !== "text/plain") || file.size > MAX_READ) return about;
      const object = await getObject(file.key);
      if (!object) throw new ToolError("The file isn't in storage any more.");
      const bytes = Buffer.from(await object.arrayBuffer());
      return new RawContent([
        { type: "text", text: JSON.stringify(about) },
        image ? { type: "image", data: bytes.toString("base64"), mimeType: file.mime } : { type: "text", text: bytes.toString("utf8").slice(0, 200_000) },
      ]);
    },
  }),
];

/** A department as Settings spells it, or "". */
function departmentOf(s: Snapshot, wanted: string | undefined): string {
  const w = wanted?.trim();
  if (!w) return "";
  const d = s.settings.depts.find((x) => x.name.toLowerCase() === w.toLowerCase());
  if (!d) throw new ToolError(`No department "${w}". There are: ${s.settings.depts.map((x) => x.name).join(", ") || "none"}.`);
  return d.name;
}
