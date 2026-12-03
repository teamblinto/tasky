// Note mutations (Phase 8; feature-inventory A §3.14–3.16, architecture.md
// §7.2–7.4, security.md §5 note rows). Each checks the policy inside the
// transaction (personal notes: the owner; project notes: whoever can open
// the project, and for deletes the author, owners and managers), sets the
// server-owned fields itself (owner, author, timestamps, derived HTML and
// text; security.md §8.3), and emits {type,id,op} events: a personal note
// to its owner, and to the whole workspace while it is (or was) shared; a
// project note to whoever can open the project. Input schemas and the
// client's applies: lib/notes.ts.
import { and, eq, gt, isNull, lt, max, min, sql } from "drizzle-orm";
import * as Y from "yjs";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { docName } from "../lib/docNames.ts";
import { closeEmptyDecision, NOTE_SCHEMAS, type NoteArgs, type NoteResult, type NoteView } from "../lib/notes.ts";
import { isRichTextEmpty } from "../lib/richText.ts";
import { LIMITS } from "./collab/limits.ts";
import { flushDoc, liveDoc } from "./collab/docs.ts";
import { deriveFromYDoc, dropUnsafeImages } from "./collab/richdoc.ts";
import type { AppEvent, Route } from "./events.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { canTask, HttpError, loadAccessData, type MemberCtx, type PlaceData } from "./policy.ts";

/** How long close-empty waits for the closing tab's socket to drop (architecture.md §7.2). */
const CLOSE_GRACE_MS = 1_000;
const forbidden = () => new HttpError(403, "forbidden");
const notFound = () => new HttpError(404, "not_found");
const ev = (id: string, op: AppEvent["op"]): AppEvent => ({ type: "note", id, op });

type Row = typeof schema.notes.$inferSelect;

/** Who hears about a note (security.md §6.5): the owner, the workspace while shared, or the project. */
export function noteRoutes(n: Pick<Row, "kind" | "ownerId" | "projectId">, shared: boolean): Route[] {
  if (n.kind === "project") return n.projectId ? [{ places: [{ type: "project", id: n.projectId }] }] : [];
  const routes: Route[] = n.ownerId ? [{ userId: n.ownerId }] : [];
  if (shared) routes.push("workspace");
  return routes;
}

const isManager = (ctx: MemberCtx) => ctx.role === "owner" || ctx.role === "manager";
const openProject = (ctx: MemberCtx, data: PlaceData, projectId: string | null) => !!projectId && canTask({ role: ctx.role, userId: ctx.userId }, "edit", projectId, data);

/**
 * The note `id` the caller may change, locked for the transaction. 404 when
 * it doesn't exist, is gone, or isn't theirs to see (its id is never
 * confirmed); 403 when they see it but may not do this.
 */
async function loadNote(tx: Tx, ctx: MemberCtx, data: PlaceData, id: string, action: "edit" | "delete"): Promise<Row> {
  const [n] = await tx
    .select()
    .from(schema.notes)
    .where(and(eq(schema.notes.id, id), eq(schema.notes.workspaceId, ctx.workspaceId), isNull(schema.notes.deletedAt)))
    .for("update");
  if (!n) throw notFound();
  if (n.kind === "personal") {
    if (n.ownerId !== ctx.userId) throw notFound();
    return n;
  }
  if (!openProject(ctx, data, n.projectId)) throw notFound();
  if (action === "delete" && n.ownerId !== ctx.userId && !isManager(ctx)) throw forbidden();
  return n;
}

/** A row as the client holds it (lib/notes.ts NoteView); a tag the caller can't open shows as none. */
export function view(n: Row, data: PlaceData, ctx: MemberCtx): NoteView {
  return {
    id: n.id,
    kind: n.kind,
    projectId: n.projectId && (n.kind === "project" || openProject(ctx, data, n.projectId)) ? n.projectId : null,
    title: n.title,
    color: n.color,
    pinned: n.pinned,
    position: n.position,
    shared: n.kind === "personal" && n.sharedWithWorkspace,
    html: n.bodyHtml,
    by: n.ownerId,
    updatedAt: n.updatedAt ? n.updatedAt.getTime() : null,
    updatedBy: n.updatedBy,
    createdAt: n.createdAt.getTime(),
  };
}

/** A personal note's project tag: one the caller can open, or none. */
function tagFor(ctx: MemberCtx, data: PlaceData, projectId: string): string | null {
  if (!projectId) return null;
  if (!openProject(ctx, data, projectId)) throw forbidden();
  return projectId;
}

/**
 * The composer's body: a Y update applied to a fresh document, checked
 * (size, structure, images; architecture.md §7.2, §7.8), and derived on the
 * server. Never the client's HTML (security.md §6.6).
 */
function bodyFrom(base64: string): { state: Buffer; html: string; text: string } {
  const update = Buffer.from(base64, "base64");
  if (update.length > LIMITS.maxDoc) throw new HttpError(413, "too_large");
  const doc = new Y.Doc();
  try {
    try {
      Y.applyUpdate(doc, new Uint8Array(update));
    } catch {
      throw new HttpError(400, "invalid");
    }
    dropUnsafeImages(doc, null);
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    if (state.length > LIMITS.maxDoc) throw new HttpError(413, "too_large");
    const { html, text } = deriveFromYDoc(doc);
    return { state, html, text };
  } finally {
    doc.destroy();
  }
}

/** Personal notes of one owner, or one project's notes. */
const siblingsOf = (ctx: MemberCtx, n: Pick<Row, "kind" | "ownerId" | "projectId">) =>
  n.kind === "personal"
    ? and(eq(schema.notes.workspaceId, ctx.workspaceId), eq(schema.notes.kind, "personal"), eq(schema.notes.ownerId, n.ownerId ?? ""), isNull(schema.notes.deletedAt))
    : and(eq(schema.notes.workspaceId, ctx.workspaceId), eq(schema.notes.kind, "project"), eq(schema.notes.projectId, n.projectId ?? ""), isNull(schema.notes.deletedAt));

/** Emits `op` for note `n` to everyone who can read it now or could before (`wasShared`). */
function emitNote(emit: (e: AppEvent, to: Route) => void, n: Pick<Row, "id" | "kind" | "ownerId" | "projectId" | "sharedWithWorkspace">, op: AppEvent["op"], wasShared = n.sharedWithWorkspace) {
  for (const to of noteRoutes(n, n.sharedWithWorkspace || wasShared)) emit(ev(n.id, op), to);
}

/** The position that puts a note first among its siblings (a new or restored note goes on top). */
export async function topPosition(tx: Tx, ctx: MemberCtx, n: Pick<Row, "kind" | "ownerId" | "projectId">): Promise<number> {
  const where = siblingsOf(ctx, n);
  if (n.kind === "personal") {
    const [r] = await tx.select({ top: max(schema.notes.position) }).from(schema.notes).where(where);
    return Math.max(100, r?.top ?? 0) + 1;
  }
  const [r] = await tx.select({ low: min(schema.notes.position) }).from(schema.notes).where(where);
  return r?.low == null ? 0 : r.low - 1;
}

/** Soft-deletes `n`: to Trash when it has anything in it (Model:1428-1456), else just gone. */
async function trashNote(tx: Tx, ctx: MemberCtx, n: Row): Promise<{ trashId: string | null; batch: string }> {
  const now = new Date();
  const batch = createId();
  const empty = !n.title.trim() && isRichTextEmpty(n.bodyHtml);
  let trashId: string | null = null;
  if (!empty) {
    trashId = createId();
    await tx.insert(schema.trash).values({
      id: trashId,
      workspaceId: ctx.workspaceId,
      type: n.kind === "personal" ? "note" : "projnote",
      rootId: n.id,
      name: n.title || "Untitled note",
      projectId: n.kind === "project" ? n.projectId : null,
      // A personal note's entry is its owner's only (security.md F7).
      ownerId: ctx.userId,
      deletedBy: ctx.userId,
      deletedAt: now,
      deletedBatch: batch,
    });
  }
  await tx.update(schema.notes).set({ deletedAt: now, deletedBatch: batch, trashId }).where(eq(schema.notes.id, n.id));
  return { trashId, batch };
}

const noteCreate = defineMutation({
  name: "note.create",
  scope: "workspace",
  schema: NOTE_SCHEMAS["note.create"],
  /** Emits: note new (owner, or the project). */
  run: async ({ ctx, input, tx, emit }): Promise<NoteResult> => {
    const data = await loadAccessData(ctx.workspaceId, tx);
    const a = input as NoteArgs<"note.create">;
    let projectId: string | null;
    if (a.kind === "project") {
      if (!openProject(ctx, data, a.projectId)) throw forbidden();
      projectId = a.projectId;
    } else projectId = tagFor(ctx, data, a.projectId);
    const body = bodyFrom(a.body);
    // The composer saves only a note with something in it (TMB:5867).
    if (!a.title.trim() && isRichTextEmpty(body.html)) throw new HttpError(400, "empty");
    const position = await topPosition(tx, ctx, { kind: a.kind, ownerId: ctx.userId, projectId });
    const now = new Date();
    const [row] = await tx
      .insert(schema.notes)
      .values({
        id: a.id,
        workspaceId: ctx.workspaceId,
        ownerId: ctx.userId,
        projectId,
        kind: a.kind,
        title: a.title,
        color: a.color,
        pinned: a.pinned,
        position,
        sharedWithWorkspace: false,
        bodyYdoc: body.state,
        bodyHtml: body.html,
        bodyText: body.text,
        updatedBy: ctx.userId,
        updatedAt: now,
        createdAt: now,
      })
      .returning();
    emitNote(emit, row, "new");
    return { notes: [view(row, data, ctx)], removed: [] };
  },
});

const noteUpdate = defineMutation({
  name: "note.update",
  scope: "workspace",
  schema: NOTE_SCHEMAS["note.update"],
  /** Emits: note upd (owner and, while shared, the workspace; or the project). */
  run: async ({ ctx, input, tx, emit }): Promise<NoteResult> => {
    const data = await loadAccessData(ctx.workspaceId, tx);
    const n = await loadNote(tx, ctx, data, input.id, "edit");
    const p = input.patch;
    const set: Partial<typeof schema.notes.$inferInsert> = {};
    if (p.title !== undefined && p.title !== n.title) Object.assign(set, { title: p.title, updatedAt: new Date(), updatedBy: ctx.userId });
    if (p.color !== undefined) set.color = p.color;
    if (p.pinned !== undefined) set.pinned = p.pinned;
    if (p.projectId !== undefined) {
      // A project note's project never changes; a personal note's tag does.
      if (n.kind === "project") throw new HttpError(400, "invalid");
      set.projectId = tagFor(ctx, data, p.projectId);
    }
    if (!Object.keys(set).length) return { notes: [view(n, data, ctx)], removed: [] };
    const [row] = await tx.update(schema.notes).set(set).where(eq(schema.notes.id, n.id)).returning();
    emitNote(emit, row, "upd");
    return { notes: [view(row, data, ctx)], removed: [] };
  },
});

const noteShare = defineMutation({
  name: "note.share",
  scope: "workspace",
  schema: NOTE_SCHEMAS["note.share"],
  /**
   * Personal notes only (project notes are read by everyone on the project).
   * Emits: note upd to the owner and the workspace (readers drop it on unshare).
   * Unsharing closes no socket: link readers have none (architecture.md §7.4).
   */
  run: async ({ ctx, input, tx, emit }): Promise<NoteResult> => {
    const data = await loadAccessData(ctx.workspaceId, tx);
    const n = await loadNote(tx, ctx, data, input.id, "edit");
    if (n.kind !== "personal") throw new HttpError(400, "invalid");
    if (n.sharedWithWorkspace === input.shared) return { notes: [view(n, data, ctx)], removed: [] };
    // Sharing hands out a link to the current text (D.3 #7): store any live edits first.
    if (input.shared) await flushDoc(docName(ctx.workspaceId, "note", n.id));
    const [row] = await tx.update(schema.notes).set({ sharedWithWorkspace: input.shared }).where(eq(schema.notes.id, n.id)).returning();
    emitNote(emit, row, "upd", true);
    return { notes: [view(row, data, ctx)], removed: [] };
  },
});

const noteDuplicate = defineMutation({
  name: "note.duplicate",
  scope: "workspace",
  schema: NOTE_SCHEMAS["note.duplicate"],
  /**
   * The copy takes the current text (D.3 #7), colour and project, unpinned
   * and unshared, just after the original; a project note's copy is the
   * copier's. Emits: note new, and note upd for each note moved down.
   */
  run: async ({ ctx, input, tx, emit }): Promise<NoteResult> => {
    const data = await loadAccessData(ctx.workspaceId, tx);
    // Live edits not stored yet go into the copy.
    await flushDoc(docName(ctx.workspaceId, "note", input.id));
    const n = await loadNote(tx, ctx, data, input.id, "edit");
    const step = n.kind === "personal" ? -1 : 1;
    const moved = await tx
      .update(schema.notes)
      .set({ position: sql`${schema.notes.position} + ${step}` })
      .where(and(siblingsOf(ctx, n), step < 0 ? lt(schema.notes.position, n.position) : gt(schema.notes.position, n.position)))
      .returning();
    const now = new Date();
    const [copy] = await tx
      .insert(schema.notes)
      .values({
        id: input.newId,
        workspaceId: ctx.workspaceId,
        ownerId: n.kind === "personal" ? n.ownerId : ctx.userId,
        projectId: n.projectId,
        kind: n.kind,
        title: n.title.trim() ? `Copy of ${n.title}` : "",
        color: n.color,
        pinned: false,
        position: n.position + step,
        sharedWithWorkspace: false,
        bodyYdoc: n.bodyYdoc,
        bodyHtml: n.bodyHtml,
        bodyText: n.bodyText,
        updatedBy: ctx.userId,
        updatedAt: now,
        createdAt: now,
      })
      .returning();
    emitNote(emit, copy, "new");
    for (const m of moved) emitNote(emit, m, "upd");
    return { notes: [view(copy, data, ctx), ...moved.map((m) => view(m, data, ctx))], removed: [] };
  },
});

const noteDelete = defineMutation({
  name: "note.delete",
  scope: "workspace",
  schema: NOTE_SCHEMAS["note.delete"],
  /**
   * Soft delete (Trash, Phase 13); its sockets close after commit (runMutation's
   * revoke on a "del"). Emits: note del (owner and workspace if shared; or the project), trash new (the caller).
   */
  run: async ({ ctx, input, tx, emit }): Promise<NoteResult & { batch?: string }> => {
    const data = await loadAccessData(ctx.workspaceId, tx);
    const n = await loadNote(tx, ctx, data, input.id, "delete");
    const { trashId, batch } = await trashNote(tx, ctx, n);
    emitNote(emit, n, "del");
    if (trashId) emit({ type: "trash", id: trashId, op: "new" }, { userId: ctx.userId });
    // Only a note that went to Trash can come back (no toast for an empty one, history.js:92-101).
    return { notes: [], removed: [n.id], ...(trashId ? { batch } : {}) };
  },
});

const noteCloseEmpty = defineMutation({
  name: "note.closeEmpty",
  scope: "workspace",
  schema: NOTE_SCHEMAS["note.closeEmpty"],
  /**
   * Closing an emptied note deletes it outright (TMB:6172-6185;
   * projectNotes.js:407-417), only when its title and text are empty, the
   * caller may delete it, and no other connection has it open
   * (architecture.md §7.2). The caller closes its own socket first. Otherwise
   * the note stays. Emits: note del when it goes.
   */
  run: async ({ ctx, input, tx, emit }): Promise<NoteResult & { deleted: boolean }> => {
    const data = await loadAccessData(ctx.workspaceId, tx);
    const n = await loadNote(tx, ctx, data, input.id, "edit");
    const name = docName(ctx.workspaceId, "note", n.id);
    // The caller's own socket closes just before this request: give the
    // server a moment to see it go before counting the others.
    let live = liveDoc(name);
    for (let waited = 0; live && live.connections > 0 && waited < CLOSE_GRACE_MS; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      live = liveDoc(name);
    }
    const mayDelete = n.kind === "personal" || n.ownerId === ctx.userId || isManager(ctx);
    const deleted = closeEmptyDecision({ title: n.title, html: live ? live.html : n.bodyHtml, otherConnections: live?.connections ?? 0, mayDelete, isEmpty: isRichTextEmpty });
    if (!deleted) return { notes: [view(n, data, ctx)], removed: [], deleted };
    // Its files can't come back: marked deleted with no batch, trash-purge removes their objects (as purgeEntries).
    await tx
      .update(schema.files)
      .set({ deletedAt: new Date(), deletedBatch: null })
      .where(and(eq(schema.files.workspaceId, ctx.workspaceId), eq(schema.files.ownerType, "note"), eq(schema.files.ownerId, n.id), isNull(schema.files.deletedAt)));
    await tx.delete(schema.notes).where(eq(schema.notes.id, n.id));
    emitNote(emit, n, "del");
    return { notes: [], removed: [n.id], deleted };
  },
});

export const NOTE_MUTATIONS = [noteCreate, noteUpdate, noteShare, noteDuplicate, noteDelete, noteCloseEmpty];

/**
 * A shared personal note read by link (`/notes/{id}?owner={uid}`,
 * SharedNoteDialog; TaskyDemo.jsx:255-272): anyone in the workspace may
 * read it once its owner shared it (O9: guests too). No socket: the reader
 * refetches on the note's event (architecture.md §7.4).
 */
export async function readSharedNote(tx: Pick<Tx, "select">, ctx: MemberCtx, id: string, owner: string): Promise<{ note: { title: string; html: string } } | { error: "missing" | "unshared" }> {
  const [n] = await tx
    .select({ title: schema.notes.title, html: schema.notes.bodyHtml, shared: schema.notes.sharedWithWorkspace, ownerId: schema.notes.ownerId })
    .from(schema.notes)
    .where(and(eq(schema.notes.id, id), eq(schema.notes.workspaceId, ctx.workspaceId), eq(schema.notes.kind, "personal"), isNull(schema.notes.deletedAt)))
    .limit(1);
  if (!n || n.ownerId !== owner) return { error: "missing" };
  if (!n.shared && n.ownerId !== ctx.userId) return { error: "unshared" };
  return { note: { title: n.title, html: n.html } };
}
