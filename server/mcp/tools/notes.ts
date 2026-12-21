// Notes, notifications and Trash.
import { z } from "zod";
import { createId } from "../../../lib/ids.ts";
import { NOTE_COLORS } from "../../../lib/notes.ts";
import { htmlToYUpdate } from "../../collab/richdoc.ts";
import { findProject, idArg, projectArg, rich, richTextArg } from "../find.ts";
import { ToolError, wsTool, type ToolDef, type Workspace } from "../tool.ts";
import { noteView } from "../views.ts";
import { editDocument } from "./tasks.ts";

const titleArg = z.string().max(1000);
const colorArg = z.enum(NOTE_COLORS.map(([name]) => name) as [string, ...string[]]);
const colorOf = (name: string) => NOTE_COLORS.find(([n]) => n === name)![1];

const noteNow = async (ws: Workspace, id: string) => {
  const s = await ws.snapshot();
  return s.notes[id] ? noteView(ws, s, s.notes[id]) : { id };
};

export const NOTE_TOOLS: ToolDef[] = [
  wsTool({
    name: "create_note",
    title: "Create note",
    description: "Writes a note. kind personal (default): only the person sees it, and `project` is just a tag. kind project: everyone who can open the project sees it.",
    kind: "write",
    input: { title: titleArg, body: richTextArg.optional(), kind: z.enum(["personal", "project"]).optional(), project: projectArg.optional(), color: colorArg.optional(), pinned: z.boolean().optional() },
    run: async (ws, a) => {
      const kind = a.kind ?? "personal";
      if (kind === "project" && !a.project) throw new ToolError("Say which project the note is for.");
      const projectId = a.project ? findProject(await ws.snapshot(), a.project).id : "";
      const id = createId();
      await ws.mutate("note.create", { id, kind, projectId, title: a.title, color: colorOf(a.color ?? "Default"), pinned: a.pinned ?? false, body: Buffer.from(htmlToYUpdate(rich(a.body ?? ""))).toString("base64") });
      return noteNow(ws, id);
    },
  }),
  wsTool({
    name: "update_note",
    title: "Update note",
    description: "Changes a note's title, colour, pin, or (personal notes) its project tag. The text has its own tool, edit_note_text.",
    kind: "write",
    input: { note_id: idArg, title: titleArg.optional(), color: colorArg.optional(), pinned: z.boolean().optional(), project: z.string().max(200).optional().describe('A project\'s id or name; "" removes the tag') },
    run: async (ws, a) => {
      const patch = {
        ...(a.title !== undefined ? { title: a.title } : {}),
        ...(a.color !== undefined ? { color: colorOf(a.color) } : {}),
        ...(a.pinned !== undefined ? { pinned: a.pinned } : {}),
        ...(a.project !== undefined ? { projectId: a.project ? findProject(await ws.snapshot(), a.project).id : "" } : {}),
      };
      await ws.mutate("note.update", { id: a.note_id, patch });
      return noteNow(ws, a.note_id);
    },
  }),
  wsTool({
    name: "edit_note_text",
    title: "Edit note text",
    description: "Replaces a note's text, or adds to the end of it. Read it first with get_note before replacing.",
    kind: "danger",
    input: { note_id: idArg, text: richTextArg, mode: z.enum(["replace", "append"]) },
    run: async (ws, a) => {
      await editDocument(ws, "note", a.note_id, a.text, a.mode);
      return { ok: true };
    },
  }),
  wsTool({
    name: "duplicate_note",
    title: "Duplicate note",
    description: "Makes a copy of a note.",
    kind: "write",
    input: { note_id: idArg },
    run: async (ws, a) => {
      const newId = createId();
      await ws.mutate("note.duplicate", { id: a.note_id, newId });
      return noteNow(ws, newId);
    },
  }),
  wsTool({
    name: "share_note",
    title: "Share note",
    description: "Lets anyone in the workspace read a personal note by its link, or stops that with shared: false.",
    kind: "danger",
    input: { note_id: idArg, shared: z.boolean() },
    run: async (ws, a) => {
      await ws.mutate("note.share", { id: a.note_id, shared: a.shared });
      return { ok: true };
    },
  }),
  wsTool({
    name: "delete_note",
    title: "Delete note",
    description: "Moves a note to Trash. The answer has an undo_id for undo_delete.",
    kind: "danger",
    input: { note_id: idArg },
    run: async (ws, a) => {
      const r = (await ws.mutate("note.delete", { id: a.note_id })) as { batch?: string };
      return { ok: true, undo_id: r.batch };
    },
  }),
  wsTool({
    name: "mark_notifications",
    title: "Mark notifications",
    description: "Marks notifications read or unread, or clears them (moves them to Cleared) and back. Pass ids, or all: true to mark every notification read.",
    kind: "write",
    input: { ids: z.array(idArg).min(1).max(500).optional(), all: z.boolean().optional(), read: z.boolean().optional(), cleared: z.boolean().optional() },
    run: async (ws, a) => {
      if (a.all) {
        if (a.ids || a.cleared !== undefined || a.read === false) throw new ToolError("all: true only marks everything read. Pass ids for anything else.");
        await ws.mutate("inbox.markAllRead", {});
      } else {
        if (!a.ids) throw new ToolError("Pass ids, or all: true.");
        if (a.read === undefined && a.cleared === undefined) throw new ToolError("Say read or cleared.");
        await ws.mutate("inbox.mark", { ids: a.ids, ...(a.read !== undefined ? { read: a.read } : {}), ...(a.cleared !== undefined ? { cleared: a.cleared } : {}) });
      }
      return { ok: true };
    },
  }),
  wsTool({
    name: "delete_cleared_notifications",
    title: "Delete cleared notifications",
    description: "Deletes the person's cleared notifications for good.",
    kind: "danger",
    input: {},
    run: async (ws) => {
      await ws.mutate("inbox.deleteCleared", {});
      return { ok: true };
    },
  }),
  wsTool({
    name: "undo_delete",
    title: "Undo delete",
    description: "Brings back what a delete tool just removed, by the undo_id it gave.",
    kind: "write",
    input: { undo_id: idArg },
    run: async (ws, a) => {
      await ws.mutate("undo", { batchId: a.undo_id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "restore_from_trash",
    title: "Restore from Trash",
    description: "Restores a deleted task (with its subtasks) or note, by its Trash id (list_trash).",
    kind: "write",
    input: { trash_id: idArg },
    run: async (ws, a) => {
      await ws.mutate("trash.restore", { id: a.trash_id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "delete_forever",
    title: "Delete forever",
    description: "Deletes one item in Trash for good. Nobody can bring it back. Do this only when the person asked for exactly this.",
    kind: "danger",
    input: { trash_id: idArg },
    run: async (ws, a) => {
      await ws.mutate("trash.delete", { id: a.trash_id });
      return { ok: true };
    },
  }),
];
