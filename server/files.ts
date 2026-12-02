// Files (Phase 7, architecture.md §9, security.md §8.7): a private
// S3-compatible bucket (R2 in production, MinIO in dev and CI) reached only
// through S3_* and aws4fetch. Uploads and downloads stream through the
// server; the bucket is never public and the client never supplies a URL.
// Keys are `ws/<workspaceId>/<fileId>`. Logs carry the file id and size only.
import { AwsClient } from "aws4fetch";
import { and, eq, isNull } from "drizzle-orm";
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
import { publish, type AppEvent, type Route, type Routed } from "./events.ts";
import { logLine } from "./log.ts";
import { appOrigin, defineMutation, type Tx } from "./mutation.ts";
import { canFile, HttpError, loadAccessData, membershipFor, type FileOwner, type MemberCtx } from "./policy.ts";
import { loadTaskDetail } from "./taskDetail.ts";

type Db = Pick<ReturnType<typeof getDb>, "select">;

// ---------------------------------------------------------------------------
// The bucket
// ---------------------------------------------------------------------------

type Bucket = { client: AwsClient; base: string };
let bucket: Bucket | null | undefined;

/** The bucket from S3_ENDPOINT, S3_BUCKET, S3_KEY and S3_SECRET, or null when any is missing. */
export function storage(): Bucket | null {
  if (bucket !== undefined) return bucket;
  const { S3_ENDPOINT: endpoint, S3_BUCKET: name, S3_KEY: key, S3_SECRET: secret } = process.env;
  bucket =
    endpoint && name && key && secret
      ? // Path-style URLs work on R2 and MinIO alike; R2's region is "auto".
        { client: new AwsClient({ accessKeyId: key, secretAccessKey: secret, service: "s3", region: "auto" }), base: `${endpoint.replace(/\/+$/, "")}/${encodeURIComponent(name)}` }
      : null;
  return bucket;
}

const need = () => {
  const b = storage();
  if (!b) throw new HttpError(503, "storage_unavailable");
  return b;
};
const objectUrl = (b: Bucket, key: string) => `${b.base}/${key.split("/").map(encodeURIComponent).join("/")}`;
export const fileKey = (workspaceId: string, fileId: string) => `ws/${workspaceId}/${fileId}`;

/** Stores `body` (exactly `length` bytes) at `key`. The upload fails, storing nothing, if the stream errors. */
export async function putObject(key: string, body: ReadableStream<Uint8Array> | Uint8Array, length: number, type: string): Promise<void> {
  const b = need();
  const req = await b.client.sign(objectUrl(b, key), { method: "PUT", body: body as unknown as RequestInit["body"], headers: { "content-length": String(length), "content-type": type } });
  const res = await fetch(req, { duplex: "half" } as RequestInit);
  await res.body?.cancel();
  if (!res.ok) throw new Error(`bucket put ${res.status}`);
}

/** The object's response (its body streams), or null when it isn't there. 304 passes through. */
export async function getObject(key: string, ifNoneMatch?: string | null): Promise<Response | null> {
  const b = need();
  const res = await b.client.fetch(objectUrl(b, key), ifNoneMatch ? { headers: { "if-none-match": ifNoneMatch } } : undefined);
  if (res.status === 404) return null;
  if (!res.ok && res.status !== 304) throw new Error(`bucket get ${res.status}`);
  return res;
}

export async function deleteObject(key: string): Promise<void> {
  const b = need();
  const res = await b.client.fetch(objectUrl(b, key), { method: "DELETE" });
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`bucket delete ${res.status}`);
}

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

/**
 * An upload: session, exact Origin, membership, edit access to the owner,
 * then the raw body streams to the bucket while its magic bytes are checked
 * against the allowlist and its size against the limit. On any failure
 * nothing is stored. Emits: file new (the task's id) to the task's project,
 * for a task's attachments.
 */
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
    const ownerType = q.get("ownerType") as OwnerType;
    const ownerId = q.get("ownerId") ?? "";
    id = q.get("id") ?? "";
    const inline = q.get("inline") === "1";
    const name = cleanFileName(q.get("name"));
    if (!OWNER_TYPES.includes(ownerType) || !OWNER_ID.test(ownerId) || !ID_PATTERN.test(id)) throw new HttpError(400, "invalid");
    if (blockedName(name)) throw new HttpError(415, "type_not_allowed");

    const db = getDb();
    const owner = await resolveOwner(db, ctx.workspaceId, ownerType, ownerId);
    if (!owner) throw new HttpError(404, "not_found");
    const data = await loadAccessData(ctx.workspaceId);
    if (!canFile({ role: ctx.role, userId: ctx.userId }, "write", owner, data)) throw new HttpError(403, "forbidden");

    const { limit, imagesOnly } = uploadRule(ownerType, inline);
    const declared = Number(request.headers.get("content-length"));
    if (!request.headers.get("content-length") || !Number.isSafeInteger(declared) || declared < 0) throw new HttpError(411, "length_required");
    if (declared > limit) throw new HttpError(413, "too_large");
    if (!declared || !request.body) throw new HttpError(400, "empty");
    size = declared;
    const [taken] = await db.select({ id: schema.files.id }).from(schema.files).where(eq(schema.files.id, id));
    if (taken) throw new HttpError(409, "id_conflict");

    const { head, done, rest } = await readHead(request.body);
    const mime = sniff(head, done, imagesOnly);
    if (!mime) {
      await rest.cancel().catch(() => undefined);
      throw new HttpError(415, "type_not_allowed");
    }
    const key = fileKey(ctx.workspaceId, id);
    let tooLarge = false;
    try {
      await putObject(key, counted(head, done, rest, Math.min(declared, limit), () => (tooLarge = true)), declared, mime);
    } catch {
      await deleteObject(key).catch(() => undefined);
      throw tooLarge ? new HttpError(413, "too_large") : new HttpError(400, "upload_failed");
    }

    const taskId = owner.type === "pending" || inline ? null : await taskOfOwner(db, ownerType, ownerId);
    try {
      await db.transaction(async (tx) => {
        await tx.insert(schema.files).values({ id, workspaceId: ctx.workspaceId, key, name, size: declared, mime, uploadedBy: ctx.userId, ownerType, ownerId, inline });
        // "attached <name>" in the task's history (feature-inventory §2.10).
        if (owner.type === "task") {
          await tx.insert(schema.activity).values({ id: createId(), workspaceId: ctx.workspaceId, taskId: ownerId, actorId: ctx.userId, type: "attach", to: name, at: new Date() });
        }
      });
    } catch (error) {
      await deleteObject(key).catch(() => undefined);
      throw (error as { cause?: { code?: string } })?.cause?.code === "23505" ? new HttpError(409, "id_conflict") : error;
    }
    if (taskId && "projectId" in owner) {
      const events: Routed[] = [{ event: { type: "file", id: taskId, op: "new" }, to: { places: [{ type: "project", id: owner.projectId as string }] } }];
      publish(ctx.workspaceId, events, request.headers.get("x-tab-id"));
    }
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
    if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found");
    const db = getDb();
    const [file] = await db.select().from(schema.files).where(and(eq(schema.files.id, id), isNull(schema.files.deletedAt)));
    if (!file) throw new HttpError(404, "not_found");
    const ctx = await memberOf(user.id, file.workspaceId);
    if (!ctx) throw new HttpError(404, "not_found");
    const owner = await resolveOwner(db, file.workspaceId, file.ownerType, file.ownerId);
    if (!owner) throw new HttpError(404, "not_found");
    const data = await loadAccessData(file.workspaceId);
    if (!canFile({ role: ctx.role, userId: ctx.userId }, "read", owner, data, file.uploadedBy)) throw new HttpError(403, "forbidden");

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
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Remove and restore (soft, in a batch: Undo is Phase 13)
// ---------------------------------------------------------------------------

type FileRow = typeof schema.files.$inferSelect;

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

/** Undo a remove (Phase 13's toast calls it): the batch's files come back, each checked again. Emits: file new. */
const fileRestore = defineMutation({
  name: "file.restore",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["file.restore"],
  run: async ({ ctx, input, tx, emit }) => {
    const rows = await tx.select().from(schema.files).where(and(eq(schema.files.deletedBatch, input.batch), eq(schema.files.workspaceId, ctx.workspaceId)));
    if (!rows.some((f) => f.deletedAt)) throw new HttpError(404, "not_found");
    let taskId: string | null = null;
    for (const file of rows.filter((f) => f.deletedAt)) {
      const owner = await allowed(tx, ctx, file);
      await tx.update(schema.files).set({ deletedAt: null, deletedBatch: null }).where(eq(schema.files.id, file.id));
      taskId = (await changed(tx, file, owner, "new", emit)) ?? taskId;
    }
    return detailOf(tx, ctx, taskId);
  },
});

export const FILE_MUTATIONS = [fileRemove, fileRestore];
