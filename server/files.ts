// Files (Phase 7, architecture.md §9, security.md §8.7): a private
// S3-compatible bucket (R2 in production, MinIO in dev and CI) reached only
// through S3_* and aws4fetch. Uploads and downloads stream through the
// server; the bucket is never public and the client never supplies a URL.
// Each upload attempt has its own object key, `ws/<workspaceId>/<fileId>-<random>`
// (older rows: without the random part), saved on the row: read the row's,
// never build one. Logs carry the file id and size only.
// The AI runner reads and saves a run's files here too, with its own token and
// the run's lease instead of a session (server/runs.ts says which files).
import { and, count, eq, inArray, isNull, ne } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId, ID_PATTERN } from "../lib/ids.ts";
import {
  blockedName,
  cleanFileName,
  contentDisposition,
  INLINE_TYPES,
  OWNER_TYPES,
  sniff,
  SNIFF_BYTES,
  uploadRule,
  type OwnerType,
} from "../lib/files.ts";
import { DETAIL_SCHEMAS, type DetailResult } from "../lib/taskDetail.ts";
import { getSessionUser } from "./auth.ts";
import { deleteObject, fileKey, getObject, putObject, storage } from "./bucket.ts";
import { publish, type AppEvent, type Route, type Routed } from "./events.ts";
import { logLine } from "./log.ts";
import { appOrigin, defineMutation, type Tx } from "./mutation.ts";
import { canFile, HttpError, loadAccessData, membershipFor, type FileOwner, type MemberCtx, type PlaceData } from "./policy.ts";
import { failed } from "./runnerRoute.ts";
import { filesOfTask, holdRun, runForLease, type HeldRun } from "./runs.ts";
import { loadTaskDetail } from "./taskDetail.ts";

type Db = Pick<ReturnType<typeof getDb>, "select">;

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

/** Owners a file may be uploaded to before they exist (client ids, R3). */
const PENDING_OK = new Set<OwnerType>(["task", "taskdesc", "comment", "note"]);

/**
 * The owner row's access facts. Null when it is gone (deleted, or its task
 * or project is), or is no owner at all (a logo of another workspace, an
 * avatar of someone who isn't a member). A row that doesn't exist yet is
 * `pending` for the owner types that allow it.
 */
export async function resolveOwner(db: Db, workspaceId: string, ownerType: OwnerType, ownerId: string): Promise<FileOwner | null> {
  const pending = () => (PENDING_OK.has(ownerType) ? ({ type: "pending" } as const) : null);
  const task = async (id: string) => {
    const [t] = await db
      .select({ projectId: schema.tasks.projectId, deletedAt: schema.tasks.deletedAt, workspaceId: schema.tasks.workspaceId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, id));
    return t;
  };
  switch (ownerType) {
    case "task":
    case "taskdesc": {
      const t = await task(ownerId);
      if (!t) return pending();
      return t.workspaceId === workspaceId && !t.deletedAt ? { type: ownerType, projectId: t.projectId } : null;
    }
    case "comment": {
      const [c] = await db
        .select({ taskId: schema.comments.taskId, authorId: schema.comments.authorId, deletedAt: schema.comments.deletedAt, workspaceId: schema.comments.workspaceId })
        .from(schema.comments)
        .where(eq(schema.comments.id, ownerId));
      if (!c) return pending();
      const t = c.workspaceId === workspaceId && !c.deletedAt ? await task(c.taskId) : undefined;
      return t && !t.deletedAt ? { type: "comment", projectId: t.projectId, authorId: c.authorId } : null;
    }
    case "note": {
      const [n] = await db
        .select({ projectId: schema.notes.projectId, kind: schema.notes.kind, ownerId: schema.notes.ownerId, shared: schema.notes.sharedWithWorkspace, deletedAt: schema.notes.deletedAt, workspaceId: schema.notes.workspaceId })
        .from(schema.notes)
        .where(eq(schema.notes.id, ownerId));
      if (!n) return pending();
      if (n.workspaceId !== workspaceId || n.deletedAt) return null;
      return n.kind === "project" ? (n.projectId ? { type: "note", projectId: n.projectId, ownerId: n.ownerId, shared: false } : null) : { type: "note", projectId: null, ownerId: n.ownerId, shared: n.shared };
    }
    case "logo":
      return ownerId === workspaceId ? { type: "logo" } : null;
    case "avatar": {
      const [m] = await db
        .select({ userId: schema.memberships.userId })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.workspaceId, workspaceId), eq(schema.memberships.userId, ownerId), eq(schema.memberships.status, "active")));
      return m ? { type: "avatar", userId: ownerId } : null;
    }
  }
}

/** The task a file's change shows on (its detail is refetched), or null. */
async function taskOfOwner(db: Db, ownerType: OwnerType, ownerId: string): Promise<string | null> {
  if (ownerType === "task") return ownerId;
  if (ownerType !== "comment") return null;
  const [c] = await db.select({ taskId: schema.comments.taskId }).from(schema.comments).where(eq(schema.comments.id, ownerId));
  return c?.taskId ?? null;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** Download types sent as themselves; any other stored type goes out as application/octet-stream. */
const SERVED_TYPES = new Set(["application/pdf", "application/zip"]);

/** Headers on every file response, errors included. */
const SAFE = { "x-content-type-options": "nosniff", "cache-control": "private, no-cache" };

const fail = (error: unknown): Response => {
  const e = error instanceof HttpError ? error : null;
  if (!e) logLine({ level: "error", msg: "file request failed", error: (error as Error)?.name ?? "Error" });
  return Response.json({ error: e?.code ?? "server_error" }, { status: e?.status ?? 500, headers: SAFE });
};

/** The caller's membership of the workspace with this id, or null. */
async function memberOf(userId: string, workspaceId: string): Promise<MemberCtx | null> {
  const [w] = await getDb().select({ slug: schema.workspaces.slug }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  return w ? membershipFor(userId, w.slug) : null;
}

const OWNER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The first `SNIFF_BYTES` of a stream (fewer when it ends sooner), and a
 * stream of everything, the head included. `done` says the head is all of it.
 */
async function readHead(body: ReadableStream<Uint8Array>): Promise<{ head: Uint8Array; done: boolean; rest: ReadableStreamDefaultReader<Uint8Array> }> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  let done = false;
  while (size < SNIFF_BYTES) {
    const r = await reader.read();
    if (r.done) {
      done = true;
      break;
    }
    parts.push(r.value);
    size += r.value.length;
  }
  const head = new Uint8Array(size);
  let at = 0;
  for (const p of parts) head.set(p, (at += p.length) - p.length);
  return { head, done, rest: reader };
}

/**
 * `head` then the rest of `reader`, erroring (so the bucket stores nothing)
 * as soon as more than `max` bytes arrive or the client goes away.
 */
function counted(head: Uint8Array, done: boolean, reader: ReadableStreamDefaultReader<Uint8Array>, max: number, onTooLarge: () => void): ReadableStream<Uint8Array> {
  let seen = head.length;
  return new ReadableStream<Uint8Array>({
    start(ctl) {
      if (head.length) ctl.enqueue(head);
      if (done) ctl.close();
    },
    async pull(ctl) {
      const r = await reader.read();
      if (r.done) return ctl.close();
      seen += r.value.length;
      if (seen > max) {
        onTooLarge();
        await reader.cancel().catch(() => undefined);
        return ctl.error(new Error("too large"));
      }
      ctl.enqueue(r.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

// ---------------------------------------------------------------------------
// POST /api/w/:ws/files?ownerType=&ownerId=&id=&name=[&inline=1]
// ---------------------------------------------------------------------------

/** How many files one AI run may save. */
const MAX_RUN_FILES = 50;

export type Upload = { ownerType: OwnerType; ownerId: string; id: string; name: string; inline: boolean; size: number; body: ReadableStream<Uint8Array> };

/**
 * Stores one file for `ctx`: edit access to the owner, then the body streams
 * to the bucket while its magic bytes are checked against the allowlist and
 * its size against the limit. On any failure nothing is stored. `inTx` runs
 * in the transaction that adds the file's row. Emits: file new (the task's
 * id) to the task's project, for a task's attachments.
 *
 * With `opts.run`, an AI run saves an output: it is an attachment of the run's
 * task whatever `u` says, made by no person, so no role is asked. Instead the
 * run's lease must still hold when the row is added, and the run may save
 * `MAX_RUN_FILES` files. Type, name and size rules are the same.
 */
export async function storeUpload(ctx: MemberCtx, u: Upload, tab: string | null, inTx?: (tx: Tx) => Promise<void>): Promise<void>;
export async function storeUpload(ctx: Pick<MemberCtx, "workspaceId">, u: Upload, tab: string | null, inTx: undefined, opts: { run: HeldRun }): Promise<void>;
export async function storeUpload(ctx: Pick<MemberCtx, "workspaceId">, u: Upload, tab: string | null, inTx?: (tx: Tx) => Promise<void>, opts?: { run: HeldRun }): Promise<void> {
  if (!storage()) throw new HttpError(503, "storage_unavailable");
  const run = opts?.run;
  // Null for a run's file; the overloads give everyone else a whole MemberCtx.
  const person = run ? null : (ctx as MemberCtx);
  const { ownerType, ownerId, inline } = run ? { ownerType: "task" as const, ownerId: run.taskId, inline: false } : u;
  const { id } = u;
  const name = cleanFileName(u.name);
  if (!OWNER_TYPES.includes(ownerType) || !OWNER_ID.test(ownerId) || !ID_PATTERN.test(id)) throw new HttpError(400, "invalid");
  if (blockedName(name)) throw new HttpError(415, "type_not_allowed");

  const db = getDb();
  const owner = await resolveOwner(db, ctx.workspaceId, ownerType, ownerId);
  if (!owner) throw new HttpError(404, "not_found");
  const data = await loadAccessData(ctx.workspaceId);
  if (person && !canFile({ role: person.role, userId: person.userId }, "write", owner, data)) throw new HttpError(403, "forbidden");

  const { limit, imagesOnly } = uploadRule(ownerType, inline);
  if (!Number.isSafeInteger(u.size) || u.size < 0) throw new HttpError(411, "length_required");
  if (u.size > limit) throw new HttpError(413, "too_large");
  if (!u.size) throw new HttpError(400, "empty");
  const [taken] = await db.select({ id: schema.files.id }).from(schema.files).where(eq(schema.files.id, id));
  if (taken) throw new HttpError(409, "id_conflict");
  // Not counting this id: a repeat of a file that is being saved meets it, and is told so.
  const checkRoom = async (from: Db) => {
    if (run && (await from.select({ n: count() }).from(schema.files).where(and(eq(schema.files.runId, run.id), ne(schema.files.id, id))))[0].n >= MAX_RUN_FILES) throw new HttpError(409, "too_many_files");
  };
  // Before the body is read and stored; counted again, with the run held, when the row is added.
  await checkRoom(db);

  const { head, done, rest } = await readHead(u.body);
  const mime = sniff(head, done, imagesOnly);
  if (!mime) {
    await rest.cancel().catch(() => undefined);
    throw new HttpError(415, "type_not_allowed");
  }
  // Its own key: of two attempts under one id, the one that fails removes only what it stored.
  const key = fileKey(ctx.workspaceId, `${id}-${createId()}`);
  const drop = () => deleteObject(key).catch(() => undefined);
  let tooLarge = false;
  try {
    await putObject(key, counted(head, done, rest, Math.min(u.size, limit), () => (tooLarge = true)), u.size, mime);
  } catch {
    await drop();
    throw tooLarge ? new HttpError(413, "too_large") : new HttpError(400, "upload_failed");
  }

  const taskId = owner.type === "pending" || inline ? null : await taskOfOwner(db, ownerType, ownerId);
  try {
    await db.transaction(async (tx) => {
      if (run) {
        // The run is held from here on, so files that come at once are counted one after another.
        await holdRun(tx, run);
        await checkRoom(tx);
      }
      const by = person?.userId ?? null;
      await tx.insert(schema.files).values({ id, workspaceId: ctx.workspaceId, key, name, size: u.size, mime, uploadedBy: by, ownerType, ownerId, inline, runId: run?.id });
      // "attached <name>" in the task's history (feature-inventory §2.10).
      if (owner.type === "task") {
        await tx.insert(schema.activity).values({ id: createId(), workspaceId: ctx.workspaceId, taskId: ownerId, actorId: by, type: "attach", to: name, at: new Date(), runId: run?.id });
      }
      await inTx?.(tx);
    });
  } catch (error) {
    await drop();
    throw (error as { cause?: { code?: string } })?.cause?.code === "23505" ? new HttpError(409, "id_conflict") : error;
  }
  if (taskId && "projectId" in owner) {
    const events: Routed[] = [{ event: { type: "file", id: taskId, op: "new" }, to: { places: [{ type: "project", id: owner.projectId as string }] } }];
    publish(ctx.workspaceId, events, tab);
  }
}

/** The file an upload request carries. `declared` is its Content-Length, NaN without one. */
function uploaded(request: Request): Pick<Upload, "id" | "name" | "size" | "body"> & { declared: number } {
  const q = new URL(request.url).searchParams;
  const length = request.headers.get("content-length");
  const declared = length ? Number(length) : NaN;
  // No body at all is an empty file, refused as such.
  const body = request.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() });
  return { id: q.get("id") ?? "", name: q.get("name") ?? "", size: request.body || !declared ? declared : 0, body, declared };
}

/** An upload from the app: session, exact Origin, membership, a declared length, then storeUpload. */
export async function handleUpload(request: Request, slug: string): Promise<Response> {
  const started = Date.now();
  let status = 500;
  let size = 0;
  let id = "";
  try {
    const user = await getSessionUser(request.headers);
    if (!user) throw new HttpError(401, "unauthenticated");
    const origin = request.headers.get("origin");
    if (!origin || origin === "null" || origin !== appOrigin()) throw new HttpError(403, "bad_origin");
    const ctx = await membershipFor(user.id, slug);
    if (!ctx) throw new HttpError(403, "forbidden");

    const q = new URL(request.url).searchParams;
    const { declared, ...file } = uploaded(request);
    id = file.id;
    const upload: Upload = { ...file, ownerType: q.get("ownerType") as OwnerType, ownerId: q.get("ownerId") ?? "", inline: q.get("inline") === "1" };
    if (Number.isSafeInteger(declared)) size = declared;
    await storeUpload(ctx, upload, request.headers.get("x-tab-id"));
    status = 200;
    return Response.json({ id }, { headers: SAFE });
  } catch (error) {
    status = error instanceof HttpError ? error.status : 500;
    // Don't leave the client's body half-read.
    await request.body?.cancel().catch(() => undefined);
    return fail(error);
  } finally {
    logLine({ level: "info", msg: "file upload", id, size, status, ms: Date.now() - started });
  }
}

// ---------------------------------------------------------------------------
// GET /api/files/:id
// ---------------------------------------------------------------------------

/** The file `userId` may read, or throws: 404 when it isn't there for them, 403 when its owner can't be read. */
export async function readableFile(userId: string, id: string): Promise<FileRow> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found");
  const db = getDb();
  const [file] = await db.select().from(schema.files).where(and(eq(schema.files.id, id), isNull(schema.files.deletedAt)));
  if (!file) throw new HttpError(404, "not_found");
  const ctx = await memberOf(userId, file.workspaceId);
  if (!ctx) throw new HttpError(404, "not_found");
  if (!storage()) throw new HttpError(503, "storage_unavailable");
  const owner = await resolveOwner(db, file.workspaceId, file.ownerType, file.ownerId);
  if (!owner) throw new HttpError(404, "not_found");
  const data = await loadAccessData(file.workspaceId);
  if (!canFile({ role: ctx.role, userId: ctx.userId }, "read", owner, data, file.uploadedBy)) throw new HttpError(403, "forbidden");
  return file;
}

/**
 * A download: the owner's read rule runs on every request. 404 for a file
 * that doesn't exist (or is removed, or of another workspace), 403 when the
 * owner can't be read. Images of the four safe types show inline; the rest,
 * SVG and HTML included, always download.
 */
export async function handleDownload(request: Request, id: string): Promise<Response> {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) throw new HttpError(401, "unauthenticated");
    return await serveFile(request, await readableFile(user.id, id));
  } catch (error) {
    return fail(error);
  }
}

/** The file's bytes, for whoever was found to be allowed to read it. */
async function serveFile(request: Request, file: FileRow): Promise<Response> {
  const object = await getObject(file.key, request.headers.get("if-none-match"));
  if (!object) throw new HttpError(404, "not_found");
  const etag = object.headers.get("etag");
  const inline = INLINE_TYPES.has(file.mime);
  const headers: Record<string, string> = {
    ...SAFE,
    "content-type": file.mime === "text/plain" ? "text/plain; charset=utf-8" : inline || SERVED_TYPES.has(file.mime) ? file.mime : "application/octet-stream",
    "content-disposition": contentDisposition(file.name, inline),
    // Opened on its own, the file runs nothing.
    "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    ...(etag ? { etag } : {}),
  };
  if (object.status === 304) return new Response(null, { status: 304, headers });
  return new Response(object.body, { status: 200, headers: { ...headers, "content-length": String(file.size) } });
}

// ---------------------------------------------------------------------------
// GET and POST /api/runner/runs/:id/files
// ---------------------------------------------------------------------------

/** One file of the run's task, with the headers of a download. 404 for any other. */
export async function handleRunDownload(request: Request, runId: string): Promise<Response> {
  const started = Date.now();
  try {
    const run = await runForLease(request, runId);
    if (!storage()) throw new HttpError(503, "storage_unavailable");
    const id = new URL(request.url).searchParams.get("id") ?? "";
    const [file] = ID_PATTERN.test(id) ? await getDb().select().from(schema.files).where(and(eq(schema.files.id, id), filesOfTask(run))) : [];
    if (!file) throw new HttpError(404, "not_found");
    return await serveFile(request, file);
  } catch (error) {
    return failed(error, "run file", started, { run: runId });
  }
}

/** An output of a run: the runner chose its id, the raw body is the file. */
export async function handleRunUpload(request: Request, runId: string): Promise<Response> {
  const started = Date.now();
  let status = 500;
  let size = 0;
  let id = "";
  // Logged only from here: before that, the id in the address is anyone's text.
  let held: { run?: string } = {};
  try {
    const run = await runForLease(request, runId);
    held = { run: run.id };
    const { declared, ...file } = uploaded(request);
    id = file.id;
    if (Number.isSafeInteger(declared)) size = declared;
    await storeUpload(run, { ...file, ownerType: "task", ownerId: run.taskId, inline: false }, null, undefined, { run });
    status = 201;
    return Response.json({ id }, { status, headers: SAFE });
  } catch (error) {
    // Don't leave the runner's body half-read.
    await request.body?.cancel().catch(() => undefined);
    const response = failed(error, "run upload", started, held);
    status = response.status;
    return response;
  } finally {
    logLine({ level: "info", msg: "run file upload", ...held, id, size, status, ms: Date.now() - started });
  }
}

type FileRow = typeof schema.files.$inferSelect;

// ---------------------------------------------------------------------------
// The pictures of a duplicated task's description (server/taskDuplicate.ts)
// ---------------------------------------------------------------------------

type PictureCopy = { from: FileRow; id: string };

/** A picture in sanitised HTML, which writes ">" and quotes inside an attribute as entities. */
const PICTURE = /(<img\b[^>]*? src="\/api\/files\/)([a-z0-9]{10})(?=")/g;

/**
 * `html` with a new file id for each picture a copy of the task gets as its
 * own, and those pictures, for copyPictures. A picture of anything outside the
 * task's project keeps its address: the copy would show it to people who can't
 * open it where it is.
 */
export async function picturesToCopy(tx: Tx, ctx: MemberCtx, data: PlaceData, html: string, projectId: string): Promise<{ html: string; pictures: PictureCopy[] }> {
  const ids = [...new Set([...html.matchAll(PICTURE)].map((m) => m[2]))];
  if (!ids.length) return { html, pictures: [] };
  const files = await tx.select().from(schema.files).where(and(inArray(schema.files.id, ids), eq(schema.files.workspaceId, ctx.workspaceId), isNull(schema.files.deletedAt)));
  const copies = new Map<string, PictureCopy>();
  for (const from of files) {
    const owner = await resolveOwner(tx, ctx.workspaceId, from.ownerType, from.ownerId);
    const here = !!owner && "projectId" in owner && owner.projectId === projectId;
    if (here && INLINE_TYPES.has(from.mime) && canFile({ role: ctx.role, userId: ctx.userId }, "read", owner, data, from.uploadedBy)) copies.set(from.id, { from, id: createId() });
  }
  return { html: html.replace(PICTURE, (_tag, before: string, id: string) => before + (copies.get(id)?.id ?? id)), pictures: [...copies.values()] };
}

/**
 * Stores each picture again, as a file of task `taskId`'s description. When one
 * fails, what was stored is removed and the answer is 503.
 */
export async function copyPictures(tx: Tx, workspaceId: string, taskId: string, pictures: PictureCopy[]): Promise<void> {
  if (!pictures.length) return;
  if (!storage()) throw new HttpError(503, "storage_unavailable");
  const keys: string[] = [];
  try {
    for (const { from, id } of pictures) {
      const object = await getObject(from.key);
      // Its bytes are gone, so the original doesn't show it either.
      if (!object?.body) continue;
      const key = fileKey(workspaceId, `${id}-${createId()}`);
      keys.push(key);
      await putObject(key, object.body, from.size, from.mime);
      // The same uploader: an AI run reads only the files of people it may trust (filesOfTask).
      await tx.insert(schema.files).values({ id, workspaceId, key, name: from.name, size: from.size, mime: from.mime, uploadedBy: from.uploadedBy, ownerType: "taskdesc", ownerId: taskId, inline: true });
    }
  } catch (error) {
    for (const key of keys) await deleteObject(key).catch(() => undefined);
    logLine({ level: "error", msg: "picture copy failed", id: taskId, error: (error as Error)?.name ?? "Error" });
    throw new HttpError(503, "storage_unavailable");
  }
}

// ---------------------------------------------------------------------------
// Remove and restore (soft, in a batch: Undo is Phase 13)
// ---------------------------------------------------------------------------

/** Who sees the change: the task's project, for a task's or a comment's attachments. */
async function changed(tx: Tx, file: FileRow, owner: FileOwner, op: "del" | "new", emit: (e: AppEvent, to: Route) => void): Promise<string | null> {
  const taskId = file.inline ? null : await taskOfOwner(tx, file.ownerType, file.ownerId);
  if (taskId && "projectId" in owner && owner.projectId) emit({ type: "file", id: taskId, op }, { places: [{ type: "project", id: owner.projectId }] });
  return taskId;
}

async function allowed(tx: Tx, ctx: MemberCtx, file: FileRow): Promise<FileOwner> {
  const owner = await resolveOwner(tx, ctx.workspaceId, file.ownerType, file.ownerId);
  if (!owner) throw new HttpError(404, "not_found");
  if (!canFile({ role: ctx.role, userId: ctx.userId }, "write", owner, await loadAccessData(ctx.workspaceId, tx), file.uploadedBy)) throw new HttpError(403, "forbidden");
  return owner;
}

const detailOf = async (tx: Tx, ctx: MemberCtx, taskId: string | null, batch?: string): Promise<DetailResult | null> =>
  taskId ? { taskId, detail: await loadTaskDetail(tx, ctx, taskId), ...(batch ? { batch } : {}) } : null;

/**
 * Remove an attachment: anyone who can edit its owner (security.md §5,
 * "decide": the prototype's behaviour). Soft, in a batch for Undo (Phase
 * 13); the object stays until the owner is purged. Emits: file del.
 */
const fileRemove = defineMutation({
  name: "file.remove",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["file.remove"],
  run: async ({ ctx, input, tx, emit }) => {
    const [file] = await tx.select().from(schema.files).where(and(eq(schema.files.id, input.id), eq(schema.files.workspaceId, ctx.workspaceId), isNull(schema.files.deletedAt)));
    if (!file) throw new HttpError(404, "not_found");
    const owner = await allowed(tx, ctx, file);
    const batch = createId();
    await tx.update(schema.files).set({ deletedAt: new Date(), deletedBatch: batch }).where(eq(schema.files.id, file.id));
    return detailOf(tx, ctx, await changed(tx, file, owner, "del", emit), batch);
  },
});

/**
 * Brings back the files removed in `batch`, each checked again (403 when one
 * isn't the caller's to put back). The tasks whose detail shows them, and
 * whether there was anything to restore. The Undo toast's restorer
 * (server/trash.ts) and file.restore share it. Emits: file new.
 */
export async function restoreFiles(tx: Tx, ctx: MemberCtx, batch: string, emit: (e: AppEvent, to: Route) => void): Promise<{ found: boolean; taskIds: string[] }> {
  const rows = await tx.select().from(schema.files).where(and(eq(schema.files.deletedBatch, batch), eq(schema.files.workspaceId, ctx.workspaceId)));
  const gone = rows.filter((f) => f.deletedAt);
  const taskIds = new Set<string>();
  for (const file of gone) {
    const owner = await allowed(tx, ctx, file);
    await tx.update(schema.files).set({ deletedAt: null, deletedBatch: null }).where(eq(schema.files.id, file.id));
    const taskId = await changed(tx, file, owner, "new", emit);
    if (taskId) taskIds.add(taskId);
  }
  return { found: gone.length > 0, taskIds: [...taskIds] };
}

/** Undo a remove: the batch's files come back, each checked again. Emits: file new. */
const fileRestore = defineMutation({
  name: "file.restore",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["file.restore"],
  run: async ({ ctx, input, tx, emit }) => {
    const { found, taskIds } = await restoreFiles(tx, ctx, input.batch, emit);
    if (!found) throw new HttpError(404, "not_found");
    return detailOf(tx, ctx, taskIds.at(-1) ?? null);
  },
});

export const FILE_MUTATIONS = [fileRemove, fileRestore];
