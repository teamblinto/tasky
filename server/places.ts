// The hierarchy and sharing mutations (Phase 3): spaces, folders and
// projects (create, rename, move, reorder, delete), share lists and place
// favourites. Each checks server/policy.ts canPlace inside the transaction,
// sets the server-owned fields itself (security.md §8.3), writes the §8.5
// audit rows (share changes; deletion of spaces, folders and projects) and
// emits {type,id,op} events with their route, published after commit by runMutation.
// Input schemas and the client's optimistic applies: lib/places.ts.
import { and, asc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { PLACE_SCHEMAS, reorderIds } from "../lib/places.ts";
import type { AppEvent, Route } from "./events.ts";
import { defineMutation, type Emit, type Tx } from "./mutation.ts";
import { canChangeShareOf, canPlace, HttpError, loadAccessData, type MemberCtx, type PlaceAction, type PlaceRef, type PlaceType, type Role } from "./policy.ts";
import { cancelRuns, lockWorkflows } from "./runState.ts";
import { lockTasks, statusGone } from "./tasks.ts";

/** The built-in status ids (prototype model/defaults.js DEFAULT_STATUSES). */
const DEFAULT_STATUS_IDS = ["todo", "progress", "review", "blocked", "done"];

const forbidden = () => new HttpError(403, "forbidden");

async function allow(tx: Tx, ctx: MemberCtx, action: PlaceAction, target: PlaceRef | null, to?: PlaceRef | null) {
  const data = await loadAccessData(ctx.workspaceId, tx);
  if (!canPlace({ role: ctx.role, userId: ctx.userId }, action, target, data, to)) throw forbidden();
  return data;
}

async function audit(tx: Tx, ctx: MemberCtx, action: string, targetType: string, targetId: string, details: Record<string, unknown>) {
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: ctx.via, action, targetType, targetId, details });
}

const live = <T extends typeof schema.spaces | typeof schema.folders | typeof schema.projects>(t: T, ws: string) => and(eq(t.workspaceId, ws), isNull(t.deletedAt));

/** 409 when a live place of the same kind already has this name (case-insensitive, TMB:11525-11535). */
async function assertNameFree(tx: Tx, ctx: MemberCtx, kind: "space" | "folder" | "project", name: string, opts: { spaceId?: string; except?: string } = {}) {
  const t = kind === "space" ? schema.spaces : kind === "folder" ? schema.folders : schema.projects;
  const where = [live(t, ctx.workspaceId), sql`lower(${t.name}) = ${name.trim().toLowerCase()}`];
  if (kind === "folder") where.push(eq(schema.folders.spaceId, opts.spaceId!));
  if (opts.except) where.push(sql`${t.id} <> ${opts.except}`);
  const [hit] = await tx.select({ id: t.id }).from(t).where(and(...where)).limit(1);
  if (hit) throw new HttpError(409, "name_taken");
}

async function nextPosition(tx: Tx, t: typeof schema.spaces | typeof schema.folders | typeof schema.projects, where: ReturnType<typeof and>) {
  const [row] = await tx.select({ max: sql<number | null>`max(${t.position})` }).from(t).where(where);
  return (row?.max ?? -1) + 1;
}

/**
 * Copies the share lists of the places a moving item leaves onto the item
 * itself, so nobody's access changes (keepInheritedAccess, folders.js:48-60).
 */
async function keepInheritedAccess(tx: Tx, ctx: MemberCtx, left: { type: "space" | "folder"; id: string }[], onto: { type: "folder" | "project"; id: string }) {
  if (!left.length) return;
  const rows = await tx
    .select()
    .from(schema.placeAccess)
    .where(and(eq(schema.placeAccess.workspaceId, ctx.workspaceId), sql`(${schema.placeAccess.placeType}, ${schema.placeAccess.placeId}) in (${sql.join(left.map((l) => sql`(${l.type}::place_type, ${l.id})`), sql`, `)})`));
  if (!rows.length) return;
  await tx
    .insert(schema.placeAccess)
    .values(rows.map((r) => ({ workspaceId: ctx.workspaceId, placeType: onto.type, placeId: onto.id, userId: r.userId, kind: r.kind, addedBy: ctx.userId, position: r.position })))
    .onConflictDoNothing();
}

/**
 * Tasks of `projectIds` whose status isn't in their project's list (project
 * → folder → space → workspace → defaults) go back to To Do, as after a
 * move in the prototype (remapProjectStatuses, folders.js:67-88), and their
 * runs are cancelled. The projects' workflow stages for the statuses that
 * list lacks are dropped.
 */
async function remapStatuses(tx: Tx, ctx: MemberCtx, emit: Emit, projectIds: string[]) {
  if (!projectIds.length) return;
  await lockWorkflows(tx, ctx.workspaceId, projectIds);
  const [ws] = await tx.select({ statuses: schema.workspaces.statuses }).from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId));
  const rows = await tx
    .select({ id: schema.projects.id, p: schema.projects.statuses, f: schema.folders.statuses, s: schema.spaces.statuses })
    .from(schema.projects)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.projects.spaceId))
    .leftJoin(schema.folders, and(eq(schema.folders.id, schema.projects.folderId), isNull(schema.folders.deletedAt)))
    .where(inArray(schema.projects.id, projectIds));
  const lists = rows.map((r) => {
    const list = (r.p ?? r.f ?? r.s ?? ws?.statuses) as { id?: unknown }[] | null;
    return { id: r.id, ids: Array.isArray(list) ? list.map((x) => String(x?.id)) : DEFAULT_STATUS_IDS };
  });
  // An empty `or` would match every task.
  if (!lists.length) return;
  const gone = or(...lists.map((l) => statusGone(l.id, l.ids)))!;
  await lockTasks(tx, gone);
  for (const { id, ids } of lists) await tx.delete(schema.workflowStages).where(and(eq(schema.workflowStages.projectId, id), notInArray(schema.workflowStages.statusId, ids)));
  const reset = await tx.update(schema.tasks).set({ status: "todo" }).where(gone).returning({ id: schema.tasks.id });
  if (reset.length) await cancelRuns(tx, emit, inArray(schema.aiRuns.taskId, reset.map((r) => r.id)));
}

/**
 * Soft-deletes projects with their tasks and project notes: one Trash entry
 * per root task and per note, all in `batch` (TM:1169-1182, 1287-1305).
 * The tasks' runs are cancelled, and their favourites leave everyone's list.
 */
async function deleteProjects(tx: Tx, ctx: MemberCtx, emit: Emit, projectIds: string[], batch: string, now: Date) {
  if (!projectIds.length) return { tasks: 0, notes: 0 };
  await tx.update(schema.projects).set({ deletedAt: now, deletedBatch: batch }).where(inArray(schema.projects.id, projectIds));
  await lockWorkflows(tx, ctx.workspaceId, projectIds);

  const [me] = await tx
    .select({ order: schema.memberships.priorityOrder })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
  const favTasks = new Set(
    (
      await tx
        .select({ id: schema.favorites.targetId })
        .from(schema.favorites)
        .where(and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.userId, ctx.userId), eq(schema.favorites.targetType, "task")))
    ).map((f) => f.id),
  );
  const inProjects = and(inArray(schema.tasks.projectId, projectIds), isNull(schema.tasks.deletedAt))!;
  await lockTasks(tx, inProjects);
  const tasks = await tx
    .select({ id: schema.tasks.id, parentId: schema.tasks.parentId, name: schema.tasks.name, projectId: schema.tasks.projectId })
    .from(schema.tasks)
    .where(inProjects);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const rootOf = (id: string): string => {
    const seen = new Set<string>();
    let t = byId.get(id)!;
    while (t.parentId && byId.has(t.parentId) && !seen.has(t.id)) {
      seen.add(t.id);
      t = byId.get(t.parentId)!;
    }
    return t.id;
  };
  const groups = new Map<string, string[]>();
  for (const t of tasks) groups.set(rootOf(t.id), [...(groups.get(rootOf(t.id)) ?? []), t.id]);
  for (const [rootId, ids] of groups) {
    const root = byId.get(rootId)!;
    const trashId = createId();
    await tx.insert(schema.trash).values({
      id: trashId,
      workspaceId: ctx.workspaceId,
      type: "task",
      rootId,
      name: root.name,
      projectId: root.projectId,
      ownerId: ctx.userId,
      deletedBy: ctx.userId,
      deletedAt: now,
      deletedBatch: batch,
      priorityIds: (me?.order ?? []).filter((id) => ids.includes(id)),
      favoriteIds: ids.filter((id) => favTasks.has(id)),
    });
    await tx.update(schema.tasks).set({ deletedAt: now, deletedBatch: batch, trashId }).where(inArray(schema.tasks.id, ids));
  }
  await cancelRuns(tx, emit, eq(schema.tasks.deletedBatch, batch));

  const notes = await tx
    .select({ id: schema.notes.id, title: schema.notes.title, projectId: schema.notes.projectId })
    .from(schema.notes)
    .where(and(inArray(schema.notes.projectId, projectIds), eq(schema.notes.kind, "project"), isNull(schema.notes.deletedAt)));
  for (const n of notes) {
    const trashId = createId();
    await tx.insert(schema.trash).values({
      id: trashId,
      workspaceId: ctx.workspaceId,
      type: "projnote",
      rootId: n.id,
      name: n.title,
      projectId: n.projectId,
      ownerId: ctx.userId,
      deletedBy: ctx.userId,
      deletedAt: now,
      deletedBatch: batch,
    });
    await tx.update(schema.notes).set({ deletedAt: now, deletedBatch: batch, trashId }).where(eq(schema.notes.id, n.id));
  }

  await tx.delete(schema.favorites).where(and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.targetType, "project"), inArray(schema.favorites.targetId, projectIds)));
  return { tasks: tasks.length, notes: notes.length };
}

async function dropFolderFavorites(tx: Tx, ctx: MemberCtx, folderIds: string[]) {
  if (!folderIds.length) return;
  await tx.delete(schema.favorites).where(and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.targetType, "folder"), inArray(schema.favorites.targetId, folderIds)));
}

const ev = (type: AppEvent["type"], id: string, op: AppEvent["op"]): AppEvent => ({ type, id, op });
/** Routes to whoever sees this place now or saw it before (server/sse.ts). */
const at = (type: PlaceType, id: string): Route => ({ places: [{ type, id }] });

// ---------------------------------------------------------------------------

/** Emits: space new. */
const spaceCreate = defineMutation({
  name: "space.create",
  scope: "workspace",
  schema: PLACE_SCHEMAS["space.create"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "create", null);
    await assertNameFree(tx, ctx, "space", input.name);
    const position = await nextPosition(tx, schema.spaces, live(schema.spaces, ctx.workspaceId));
    await tx.insert(schema.spaces).values({ id: input.id, workspaceId: ctx.workspaceId, name: input.name, position });
    emit(ev("space", input.id, "new"), at("space", input.id));
  },
});

/** Emits: space upd. */
const spaceRename = defineMutation({
  name: "space.rename",
  scope: "workspace",
  schema: PLACE_SCHEMAS["space.rename"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "rename", { type: "space", id: input.id });
    await assertNameFree(tx, ctx, "space", input.name, { except: input.id });
    await tx.update(schema.spaces).set({ name: input.name }).where(eq(schema.spaces.id, input.id));
    emit(ev("space", input.id, "upd"), at("space", input.id));
  },
});

/** Emits: space del; project del for each project inside. */
const spaceDelete = defineMutation({
  name: "space.delete",
  scope: "workspace",
  schema: PLACE_SCHEMAS["space.delete"],
  run: async ({ ctx, input, tx, emit }) => {
    const data = await allow(tx, ctx, "delete", { type: "space", id: input.id });
    const batch = createId();
    const now = new Date();
    const projectIds = data.projects.filter((p) => p.spaceId === input.id).map((p) => p.id);
    const folderIds = data.folders.filter((f) => f.spaceId === input.id).map((f) => f.id);
    // The space, its folders, then their projects (server/runState.ts, lock order).
    const [space] = await tx.update(schema.spaces).set({ deletedAt: now, deletedBatch: batch }).where(eq(schema.spaces.id, input.id)).returning({ name: schema.spaces.name });
    if (folderIds.length) await tx.update(schema.folders).set({ deletedAt: now, deletedBatch: batch }).where(inArray(schema.folders.id, folderIds));
    await dropFolderFavorites(tx, ctx, folderIds);
    const gone = await deleteProjects(tx, ctx, emit, projectIds, batch, now);
    await audit(tx, ctx, "space.delete", "space", input.id, { name: space?.name, batch, projects: projectIds, folders: folderIds, ...gone });
    emit(ev("space", input.id, "del"), at("space", input.id));
    for (const id of projectIds) emit(ev("project", id, "del"), at("project", id));
    return { batch };
  },
});

/** Emits: folder new. */
const folderCreate = defineMutation({
  name: "folder.create",
  scope: "workspace",
  schema: PLACE_SCHEMAS["folder.create"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "create", { type: "space", id: input.spaceId });
    await assertNameFree(tx, ctx, "folder", input.name, { spaceId: input.spaceId });
    const position = await nextPosition(tx, schema.folders, and(live(schema.folders, ctx.workspaceId), eq(schema.folders.spaceId, input.spaceId)));
    await tx.insert(schema.folders).values({ id: input.id, workspaceId: ctx.workspaceId, spaceId: input.spaceId, name: input.name, position });
    emit(ev("folder", input.id, "new"), at("folder", input.id));
  },
});

/** Emits: folder upd. */
const folderRename = defineMutation({
  name: "folder.rename",
  scope: "workspace",
  schema: PLACE_SCHEMAS["folder.rename"],
  run: async ({ ctx, input, tx, emit }) => {
    const data = await allow(tx, ctx, "rename", { type: "folder", id: input.id });
    await assertNameFree(tx, ctx, "folder", input.name, { spaceId: data.folders.find((f) => f.id === input.id)!.spaceId, except: input.id });
    await tx.update(schema.folders).set({ name: input.name }).where(eq(schema.folders.id, input.id));
    emit(ev("folder", input.id, "upd"), at("folder", input.id));
  },
});

/** Emits: folder upd; project upd for each inside. */
const folderMove = defineMutation({
  name: "folder.move",
  scope: "workspace",
  schema: PLACE_SCHEMAS["folder.move"],
  run: async ({ ctx, input, tx, emit }) => {
    const data = await allow(tx, ctx, "move", { type: "folder", id: input.id }, { type: "space", id: input.spaceId });
    const from = data.folders.find((f) => f.id === input.id)!.spaceId;
    // Same space: nothing to do (moveFolder rejects it, folders.js:141).
    if (from === input.spaceId) return;
    const [folder] = await tx.select({ name: schema.folders.name }).from(schema.folders).where(eq(schema.folders.id, input.id));
    await assertNameFree(tx, ctx, "folder", folder.name, { spaceId: input.spaceId });
    await keepInheritedAccess(tx, ctx, [{ type: "space", id: from }], { type: "folder", id: input.id });
    const folderPos = await nextPosition(tx, schema.folders, and(live(schema.folders, ctx.workspaceId), eq(schema.folders.spaceId, input.spaceId)));
    await tx.update(schema.folders).set({ spaceId: input.spaceId, position: folderPos }).where(eq(schema.folders.id, input.id));
    const moving = data.projects.filter((p) => p.folderId === input.id);
    let pos = await nextPosition(tx, schema.projects, and(live(schema.projects, ctx.workspaceId), eq(schema.projects.spaceId, input.spaceId)));
    for (const p of moving) await tx.update(schema.projects).set({ spaceId: input.spaceId, position: pos++ }).where(eq(schema.projects.id, p.id));
    await remapStatuses(
      tx,
      ctx,
      emit,
      moving.map((p) => p.id),
    );
    emit(ev("folder", input.id, "upd"), at("folder", input.id));
    for (const p of moving) emit(ev("project", p.id, "upd"), at("project", p.id));
  },
});

/** Emits: folder del; project upd for each inside (they move up to the space). */
const folderDelete = defineMutation({
  name: "folder.delete",
  scope: "workspace",
  schema: PLACE_SCHEMAS["folder.delete"],
  run: async ({ ctx, input, tx, emit }) => {
    const data = await allow(tx, ctx, "delete", { type: "folder", id: input.id });
    const batch = createId();
    const now = new Date();
    const [folder] = await tx.update(schema.folders).set({ deletedAt: now, deletedBatch: batch }).where(eq(schema.folders.id, input.id)).returning({ name: schema.folders.name });
    // Its projects move up to the space and keep the folder's share lists (folders.js:177-205).
    const moving = data.projects.filter((p) => p.folderId === input.id);
    for (const p of moving) await keepInheritedAccess(tx, ctx, [{ type: "folder", id: input.id }], { type: "project", id: p.id });
    if (moving.length)
      await tx
        .update(schema.projects)
        .set({ folderId: null })
        .where(
          inArray(
            schema.projects.id,
            moving.map((p) => p.id),
          ),
        );
    await remapStatuses(
      tx,
      ctx,
      emit,
      moving.map((p) => p.id),
    );
    await dropFolderFavorites(tx, ctx, [input.id]);
    await audit(tx, ctx, "folder.delete", "folder", input.id, { name: folder?.name, batch, projects: moving.map((p) => p.id) });
    emit(ev("folder", input.id, "del"), at("folder", input.id));
    for (const p of moving) emit(ev("project", p.id, "upd"), at("project", p.id));
    return { batch };
  },
});

/** The parent a project goes into: its space, or a folder of that space. */
async function parentRef(tx: Tx, ctx: MemberCtx, spaceId: string, folderId: string | null): Promise<PlaceRef> {
  if (!folderId) return { type: "space", id: spaceId };
  const [f] = await tx.select({ spaceId: schema.folders.spaceId }).from(schema.folders).where(and(eq(schema.folders.id, folderId), live(schema.folders, ctx.workspaceId)));
  if (!f || f.spaceId !== spaceId) throw forbidden();
  return { type: "folder", id: folderId };
}

/** Emits: project new. */
const projectCreate = defineMutation({
  name: "project.create",
  scope: "workspace",
  schema: PLACE_SCHEMAS["project.create"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "create", await parentRef(tx, ctx, input.spaceId, input.folderId));
    await assertNameFree(tx, ctx, "project", input.name);
    const position = await nextPosition(tx, schema.projects, and(live(schema.projects, ctx.workspaceId), eq(schema.projects.spaceId, input.spaceId)));
    await tx.insert(schema.projects).values({ id: input.id, workspaceId: ctx.workspaceId, spaceId: input.spaceId, folderId: input.folderId, name: input.name, position });
    emit(ev("project", input.id, "new"), at("project", input.id));
  },
});

/** Emits: project upd. */
const projectRename = defineMutation({
  name: "project.rename",
  scope: "workspace",
  schema: PLACE_SCHEMAS["project.rename"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "rename", { type: "project", id: input.id });
    await assertNameFree(tx, ctx, "project", input.name, { except: input.id });
    await tx.update(schema.projects).set({ name: input.name }).where(eq(schema.projects.id, input.id));
    emit(ev("project", input.id, "upd"), at("project", input.id));
  },
});

/** Emits: project upd. */
const projectMove = defineMutation({
  name: "project.move",
  scope: "workspace",
  schema: PLACE_SCHEMAS["project.move"],
  run: async ({ ctx, input, tx, emit }) => {
    const to = await parentRef(tx, ctx, input.spaceId, input.folderId);
    const data = await allow(tx, ctx, "move", { type: "project", id: input.id }, to);
    const p = data.projects.find((x) => x.id === input.id)!;
    if (p.spaceId === input.spaceId && p.folderId === input.folderId) return;
    await keepInheritedAccess(
      tx,
      ctx,
      [...(p.folderId && p.folderId !== input.folderId ? [{ type: "folder" as const, id: p.folderId }] : []), ...(p.spaceId !== input.spaceId ? [{ type: "space" as const, id: p.spaceId }] : [])],
      { type: "project", id: p.id },
    );
    // It goes last in its new place, as in the prototype (folders.js:120-129).
    const position = await nextPosition(tx, schema.projects, and(live(schema.projects, ctx.workspaceId), eq(schema.projects.spaceId, input.spaceId), sql`${schema.projects.id} <> ${p.id}`));
    await tx.update(schema.projects).set({ spaceId: input.spaceId, folderId: input.folderId, position }).where(eq(schema.projects.id, p.id));
    await remapStatuses(tx, ctx, emit, [p.id]);
    emit(ev("project", p.id, "upd"), at("project", p.id));
  },
});

/** Emits: space upd (its project order). */
const projectReorder = defineMutation({
  name: "project.reorder",
  scope: "workspace",
  schema: PLACE_SCHEMAS["project.reorder"],
  run: async ({ ctx, input, tx, emit }) => {
    const data = await allow(tx, ctx, "reorder", { type: "project", id: input.from }, { type: "project", id: input.to });
    const spaceId = data.projects.find((p) => p.id === input.from)!.spaceId;
    const list = await tx
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(and(live(schema.projects, ctx.workspaceId), eq(schema.projects.spaceId, spaceId)))
      .orderBy(asc(schema.projects.position), asc(schema.projects.createdAt));
    const ids = reorderIds(
      list.map((r) => r.id),
      input.from,
      input.to,
    );
    for (const [i, id] of ids.entries()) await tx.update(schema.projects).set({ position: i }).where(eq(schema.projects.id, id));
    emit(ev("space", spaceId, "upd"), at("space", spaceId));
  },
});

/** Emits: project del. */
const projectDelete = defineMutation({
  name: "project.delete",
  scope: "workspace",
  schema: PLACE_SCHEMAS["project.delete"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "delete", { type: "project", id: input.id });
    const batch = createId();
    const [p] = await tx.select({ name: schema.projects.name }).from(schema.projects).where(eq(schema.projects.id, input.id));
    const gone = await deleteProjects(tx, ctx, emit, [input.id], batch, new Date());
    await audit(tx, ctx, "project.delete", "project", input.id, { name: p?.name, batch, ...gone });
    emit(ev("project", input.id, "del"), at("project", input.id));
    return { batch };
  },
});

/**
 * A place's share lists (setProjectMembers / setProjectRemoved /
 * setPlaceAccess, P:281-319): `guests` get it, `removed` members and
 * managers are taken off. Whether a row is a grant or a revoke follows the
 * person's role, never the client. Only entries that change are checked
 * (canChangeShareOf: never the owner or oneself; managers by the owner only).
 * Emits: access upd to each person whose entry changed; space/folder/project upd for the place.
 */
const accessSet = defineMutation({
  name: "access.set",
  scope: "workspace",
  schema: PLACE_SCHEMAS["access.set"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "share", { type: input.placeType, id: input.placeId });
    const people = new Map(
      (
        await tx
          .select({ userId: schema.memberships.userId, role: schema.memberships.role })
          .from(schema.memberships)
          .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "active")))
      )
        .filter((m): m is { userId: string; role: Role } => !!m.userId)
        .map((m) => [m.userId, m.role]),
    );
    const guests = new Set(input.guests);
    const removed = new Set(input.removed);
    for (const id of guests) if (people.get(id) !== "guest") throw new HttpError(400, "invalid");
    for (const id of removed) if (people.get(id) !== "member" && people.get(id) !== "manager") throw new HttpError(400, "invalid");

    const onPlace = and(eq(schema.placeAccess.workspaceId, ctx.workspaceId), eq(schema.placeAccess.placeType, input.placeType), eq(schema.placeAccess.placeId, input.placeId));
    const current = await tx.select({ userId: schema.placeAccess.userId, kind: schema.placeAccess.kind }).from(schema.placeAccess).where(onPlace);
    const had = new Map(current.map((r) => [r.userId, r.kind]));
    const want = (id: string): "grant" | "revoke" | undefined => (guests.has(id) ? "grant" : removed.has(id) ? "revoke" : undefined);
    // Only active people's entries are this dialog's to change.
    const changed = [...people.keys()].filter((id) => had.get(id) !== want(id));
    const actor = { role: ctx.role, userId: ctx.userId };
    for (const id of changed) if (!canChangeShareOf(actor, { userId: id, role: people.get(id)! })) throw forbidden();
    if (!changed.length) return;

    const drop = changed.filter((id) => had.has(id));
    if (drop.length) await tx.delete(schema.placeAccess).where(and(onPlace, inArray(schema.placeAccess.userId, drop)));
    const add = changed.filter((id) => want(id));
    if (add.length) {
      await tx.insert(schema.placeAccess).values(
        add.map((userId, i) => ({ workspaceId: ctx.workspaceId, placeType: input.placeType, placeId: input.placeId, userId, kind: want(userId)!, addedBy: ctx.userId, position: current.length + i })),
      );
    }
    await audit(tx, ctx, "share.update", input.placeType, input.placeId, {
      changes: changed.map((id) => ({ userId: id, from: had.get(id) ?? null, to: want(id) ?? null })),
    });
    // Each person whose entry changed re-reads everything; whoever sees the place refetches its share list.
    for (const id of changed) emit(ev("access", input.placeId, "upd"), { userId: id });
    emit(ev(input.placeType, input.placeId, "upd"), at(input.placeType, input.placeId));
  },
});

/** Emits: favorite new (to the caller). */
const favoriteAdd = defineMutation({
  name: "favorite.add",
  scope: "workspace",
  schema: PLACE_SCHEMAS["favorite.add"],
  run: async ({ ctx, input, tx, emit }) => {
    await allow(tx, ctx, "favorite", { type: input.targetType, id: input.targetId });
    const mine = and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.userId, ctx.userId));
    const [row] = await tx.select({ max: sql<number | null>`max(${schema.favorites.position})` }).from(schema.favorites).where(mine);
    await tx
      .insert(schema.favorites)
      .values({ workspaceId: ctx.workspaceId, userId: ctx.userId, targetType: input.targetType, targetId: input.targetId, position: (row?.max ?? -1) + 1 })
      .onConflictDoNothing();
    emit(ev("favorite", input.targetId, "new"), { userId: ctx.userId });
  },
});

/** Emits: favorite del (to the caller). */
const favoriteRemove = defineMutation({
  name: "favorite.remove",
  scope: "workspace",
  schema: PLACE_SCHEMAS["favorite.remove"],
  run: async ({ ctx, input, tx, emit }) => {
    // Only the caller's own row; removing one that isn't there changes nothing.
    await tx
      .delete(schema.favorites)
      .where(
        and(
          eq(schema.favorites.workspaceId, ctx.workspaceId),
          eq(schema.favorites.userId, ctx.userId),
          eq(schema.favorites.targetType, input.targetType),
          eq(schema.favorites.targetId, input.targetId),
        ),
      );
    emit(ev("favorite", input.targetId, "del"), { userId: ctx.userId });
  },
});

/** Emits: favorite upd (to the caller). */
const favoriteReorder = defineMutation({
  name: "favorite.reorder",
  scope: "workspace",
  schema: PLACE_SCHEMAS["favorite.reorder"],
  run: async ({ ctx, input, tx, emit }) => {
    const mine = and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.userId, ctx.userId));
    const rows = await tx.select({ targetType: schema.favorites.targetType, targetId: schema.favorites.targetId, position: schema.favorites.position }).from(schema.favorites).where(mine);
    const places = rows.filter((r) => r.targetType !== "task").sort((a, b) => a.position - b.position);
    const key = (r: { targetType: string; targetId: string }) => `${r.targetType}:${r.targetId}`;
    const order = new Map(input.keys.map((k, i) => [key(k), i]));
    // The place favourites' own slots, refilled in the new order (task favourites keep theirs).
    const slots = places.map((r) => r.position);
    const sorted = [...places].sort((a, b) => (order.get(key(a)) ?? Infinity) - (order.get(key(b)) ?? Infinity));
    for (const [i, r] of sorted.entries()) {
      if (r.position === slots[i]) continue;
      await tx
        .update(schema.favorites)
        .set({ position: slots[i] })
        .where(and(mine, eq(schema.favorites.targetType, r.targetType), eq(schema.favorites.targetId, r.targetId)));
    }
    emit(ev("favorite", ctx.userId, "upd"), { userId: ctx.userId });
  },
});

export const PLACE_MUTATIONS = [
  spaceCreate,
  spaceRename,
  spaceDelete,
  folderCreate,
  folderRename,
  folderMove,
  folderDelete,
  projectCreate,
  projectRename,
  projectMove,
  projectReorder,
  projectDelete,
  accessSet,
  favoriteAdd,
  favoriteRemove,
  favoriteReorder,
];
