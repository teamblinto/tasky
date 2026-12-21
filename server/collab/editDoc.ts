// Writing a collaborative document from the server (MCP tools): a task's
// description or a note's body. People edit these through /api/collab; this
// is the one other writer. It stores a normal Yjs edit on top of the stored
// state, in the mutation's transaction, then hands the same state to the
// document people may have open, so both merge (server.ts `store` merges the
// stored state in before it writes).
//
// The caller stores what is being typed first (flushDoc).
//
// Not in MUTATIONS: the app's own clients never call it over HTTP.
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "../../db/schema.ts";
import { docName } from "../../lib/docNames.ts";
import { defineMutation } from "../mutation.ts";
import { docAccess, HttpError, loadAccessData, type DocTarget } from "../policy.ts";
import type { Route } from "../events.ts";
import { deriveFromUpdate, editState, htmlToYUpdate } from "./richdoc.ts";
import { LIMITS } from "./limits.ts";

export const docEdit = defineMutation({
  name: "doc.edit",
  scope: "workspace",
  schema: z
    .object({
      type: z.enum(["task", "note"]),
      id: z.string().min(1).max(64),
      html: z.string().max(200_000),
      mode: z.enum(["replace", "append"]),
    })
    .strict(),
  /** Emits: task or note upd, to whoever can read it. Returns the new state, for the open document. */
  run: async ({ ctx, input, tx, emit }): Promise<{ document: string; state: Uint8Array }> => {
    const isNote = input.type === "note";
    const document = docName(ctx.workspaceId, input.type, input.id);
    let target: DocTarget;
    let stored: Buffer | null;
    let html: string;
    if (isNote) {
      const [n] = await tx
        .select({ kind: schema.notes.kind, ownerId: schema.notes.ownerId, projectId: schema.notes.projectId, shared: schema.notes.sharedWithWorkspace, ydoc: schema.notes.bodyYdoc, html: schema.notes.bodyHtml })
        .from(schema.notes)
        .where(and(eq(schema.notes.id, input.id), eq(schema.notes.workspaceId, ctx.workspaceId), isNull(schema.notes.deletedAt)))
        .for("update");
      if (!n) throw new HttpError(404, "not_found");
      target = { type: "note", kind: n.kind, ownerId: n.ownerId, projectId: n.projectId, shared: n.shared };
      stored = n.ydoc;
      html = n.html;
    } else {
      const [t] = await tx
        .select({ projectId: schema.tasks.projectId, ydoc: schema.tasks.descYdoc, html: schema.tasks.descHtml })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.id, input.id), eq(schema.tasks.workspaceId, ctx.workspaceId), isNull(schema.tasks.deletedAt)))
        .for("update");
      if (!t) throw new HttpError(404, "not_found");
      target = { type: "task", projectId: t.projectId };
      stored = t.ydoc;
      html = t.html;
    }
    const access = docAccess({ role: ctx.role, userId: ctx.userId }, target, await loadAccessData(ctx.workspaceId, tx));
    // As for one that doesn't exist: a hidden document's id is never confirmed (security.md §6.5).
    if (access === "none") throw new HttpError(404, "not_found");
    if (access !== "write" || process.env.COLLAB_READONLY === "1") throw new HttpError(403, "forbidden");

    const state = editState(stored ?? htmlToYUpdate(html), input.html, input.mode);
    if (state.length > LIMITS.maxDoc) throw new HttpError(413, "too_large");
    const derived = deriveFromUpdate(state);
    const ydoc = Buffer.from(state);
    let route: Route;
    if (isNote) {
      await tx
        .update(schema.notes)
        .set({ bodyYdoc: ydoc, bodyHtml: derived.html, bodyText: derived.text, updatedAt: sql`now()`, updatedBy: ctx.userId })
        .where(eq(schema.notes.id, input.id));
      const n = target as Extract<DocTarget, { type: "note" }>;
      route = n.kind === "project" ? { places: [{ type: "project", id: n.projectId! }] } : n.shared ? "workspace" : { userId: ctx.userId };
    } else {
      await tx.update(schema.tasks).set({ descYdoc: ydoc, descHtml: derived.html, descText: derived.text }).where(eq(schema.tasks.id, input.id));
      route = { places: [{ type: "project", id: (target as Extract<DocTarget, { type: "task" }>).projectId }] };
    }
    emit({ type: input.type, id: input.id, op: "upd" }, route);
    return { document, state };
  },
});
