// The one place access is decided (security.md §8.1, architecture.md §5.1).
// Phase 2 holds membership and project visibility; later phases add
// taskAccess, docAccess, canManageTrash and the rest of the §8.1 list here.
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { getSessionUser } from "./auth.ts";

export const ROLES = ["owner", "manager", "member", "guest"] as const;
export type Role = (typeof ROLES)[number];

/** Who is acting, in which workspace, as what. Built only by requireMember. */
export type MemberCtx = {
  userId: string;
  workspaceId: string;
  slug: string;
  role: Role;
  /** "token": a read-only API call (server/apiTokens.ts requireReader). "mcp": an AI app the person connected (server/mcp). */
  via: "session" | "token" | "mcp";
};

/** An HTTP failure with a fixed, non-identifying body. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  // Plain fields, not parameter properties: Node's type stripping may run this file.
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
  toResponse(): Response {
    return Response.json({ error: this.code }, { status: this.status });
  }
}

const isRole = (value: unknown): value is Role => (ROLES as readonly string[]).includes(value as string);

/**
 * The caller's active membership of the workspace `slug`, or null. Matched by
 * user id only (security.md §3): an invite row is bound on first sign-in.
 * The role comes from the row and is never defaulted (SEC-3). A deleted
 * workspace (pending purge) has no members until its owner restores it.
 */
export async function membershipFor(userId: string, slug: string): Promise<MemberCtx | null> {
  const [row] = await getDb()
    .select({ workspaceId: schema.workspaces.id, slug: schema.workspaces.slug, role: schema.memberships.role, status: schema.memberships.status })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.workspaces.slug, slug), eq(schema.memberships.userId, userId), isNull(schema.workspaces.deletedAt)))
    .limit(1);
  if (!row || row.status !== "active" || !isRole(row.role)) return null;
  return { userId, workspaceId: row.workspaceId, slug: row.slug, role: row.role, via: "session" };
}

/**
 * Session + active membership in `slug`, or throws: 401 without a session,
 * 403 without an active membership (also for a workspace that doesn't exist,
 * so the answer doesn't reveal which slugs are taken).
 */
export async function requireMember(headers: Headers, slug: string): Promise<MemberCtx> {
  const user = await getSessionUser(headers);
  if (!user) throw new HttpError(401, "unauthenticated");
  const ctx = await membershipFor(user.id, slug);
  if (!ctx) throw new HttpError(403, "forbidden");
  return ctx;
}

/** A project with its place, and the place_access rows that can touch it. */
export type ProjectPlace = { id: string; spaceId: string; folderId: string | null };
export type AccessRow = { placeType: "space" | "folder" | "project"; placeId: string; userId: string; kind: "grant" | "revoke" };

/**
 * canAccessProject (prototype P:131-136): the owner always; a guest only
 * when granted on the project, its folder or its space; a member or manager
 * unless revoked on any of those.
 */
export function canAccessProject(role: Role, userId: string, project: ProjectPlace, access: readonly AccessRow[]): boolean {
  if (role === "owner") return true;
  const onPlace = (kind: AccessRow["kind"]) =>
    access.some(
      (a) =>
        a.userId === userId &&
        a.kind === kind &&
        ((a.placeType === "project" && a.placeId === project.id) ||
          (a.placeType === "folder" && project.folderId !== null && a.placeId === project.folderId) ||
          (a.placeType === "space" && a.placeId === project.spaceId)),
    );
  return role === "guest" ? onPlace("grant") : !onPlace("revoke");
}

export type PlaceType = AccessRow["placeType"];
export type PlaceRef = { type: PlaceType; id: string };
/** The workspace's live places and access rows: everything the place policy reads. */
export type PlaceData = {
  spaces: { id: string }[];
  folders: { id: string; spaceId: string }[];
  projects: ProjectPlace[];
  access: AccessRow[];
};

/**
 * The workspace's live places and its access rows. A project whose folder
 * is gone (deleted, or in another space) counts as directly in its space,
 * as in the prototype (folders.js:8-10), so a grant or revoke left on a dead
 * folder never applies.
 */
export async function loadAccessData(workspaceId: string, db: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<PlaceData> {
  const live = (t: typeof schema.spaces | typeof schema.folders | typeof schema.projects) => and(eq(t.workspaceId, workspaceId), isNull(t.deletedAt));
  const spaces = await db.select({ id: schema.spaces.id }).from(schema.spaces).where(live(schema.spaces));
  const folders = await db.select({ id: schema.folders.id, spaceId: schema.folders.spaceId }).from(schema.folders).where(live(schema.folders));
  const spaceIds = new Set(spaces.map((s) => s.id));
  const folderSpace = new Map(folders.filter((f) => spaceIds.has(f.spaceId)).map((f) => [f.id, f.spaceId]));
  const projects = (
    await db
      .select({ id: schema.projects.id, spaceId: schema.projects.spaceId, folderId: schema.projects.folderId })
      .from(schema.projects)
      .where(live(schema.projects))
  )
    .filter((p) => spaceIds.has(p.spaceId))
    .map((p) => ({ ...p, folderId: p.folderId && folderSpace.get(p.folderId) === p.spaceId ? p.folderId : null }));
  const access = await db
    .select({ placeType: schema.placeAccess.placeType, placeId: schema.placeAccess.placeId, userId: schema.placeAccess.userId, kind: schema.placeAccess.kind })
    .from(schema.placeAccess)
    .where(eq(schema.placeAccess.workspaceId, workspaceId));
  return { spaces: spaces.filter((s) => spaceIds.has(s.id)), folders: folders.filter((f) => folderSpace.has(f.id)), projects, access };
}

/** Ids of the projects `ctx` may open (architecture.md §5.1). */
export async function visibleProjectIds(ctx: MemberCtx, db = getDb()): Promise<Set<string>> {
  const { projects, access } = await loadAccessData(ctx.workspaceId, db);
  return new Set(projects.filter((p) => canAccessProject(ctx.role, ctx.userId, p, access)).map((p) => p.id));
}

// ---------------------------------------------------------------------------
// Places: spaces, folders and projects (security.md §5 hierarchy rows).
// ---------------------------------------------------------------------------

/** Who acts. `null` is someone with no active membership (removed): denied everything. */
export type Actor = { role: Role; userId: string } | null;

export type PlaceAction = "view" | "create" | "rename" | "move" | "reorder" | "delete" | "share" | "favorite" | "statuses";

const isManager = (role: Role) => role === "owner" || role === "manager";

function revokedOn(actor: { userId: string }, data: PlaceData, type: PlaceType, id: string) {
  return data.access.some((a) => a.userId === actor.userId && a.kind === "revoke" && a.placeType === type && a.placeId === id);
}

/** The projects inside a place (a project: itself). */
function projectsIn(data: PlaceData, place: PlaceRef): ProjectPlace[] {
  return data.projects.filter((p) => (place.type === "project" ? p.id : place.type === "folder" ? p.folderId : p.spaceId) === place.id);
}

/** The space a place is in (a space: itself), or null when the place doesn't exist. */
function spaceOf(data: PlaceData, place: PlaceRef): string | null {
  if (place.type === "space") return data.spaces.some((s) => s.id === place.id) ? place.id : null;
  if (place.type === "folder") return data.folders.find((f) => f.id === place.id)?.spaceId ?? null;
  return data.projects.find((p) => p.id === place.id)?.spaceId ?? null;
}

/**
 * Whether `actor` sees a place (the prototype's scoped view, P:166-279): a
 * project they can open; a folder or space holding one of those, or (not
 * for guests) one they weren't taken off.
 */
export function canSeePlace(actor: Actor, place: PlaceRef, data: PlaceData): boolean {
  if (!actor) return false;
  const space = spaceOf(data, place);
  if (!space) return false;
  if (place.type === "project") return canAccessProject(actor.role, actor.userId, data.projects.find((p) => p.id === place.id)!, data.access);
  if (projectsIn(data, place).some((p) => canAccessProject(actor.role, actor.userId, p, data.access))) return true;
  if (actor.role === "guest") return false;
  return !revokedOn(actor, data, "space", space) && !(place.type === "folder" && revokedOn(actor, data, "folder", place.id));
}

/**
 * Whether an owner or manager may change a place: they see it, and (for a
 * change that reaches every project inside, `whole`) they can open every
 * project in it. A manager taken off a project never changes it through its
 * folder or space (security.md §5: "not where taken off"; TM:842-855).
 */
function canManage(actor: Actor, place: PlaceRef, data: PlaceData, whole = false): boolean {
  if (!actor || !isManager(actor.role) || !canSeePlace(actor, place, data)) return false;
  return !whole || projectsIn(data, place).every((p) => canAccessProject(actor.role, actor.userId, p, data.access));
}

/**
 * The hierarchy rows of security.md §5 as one decision. `target` is the
 * place acted on; for "create" it is the parent (a space or folder), or
 * null for a new space; for "move" `to` is the new parent; for "reorder"
 * `to` is the project it moves next to.
 *
 * - view: canSeePlace.
 * - create, rename, delete, move, reorder, share: owners and managers, on
 *   places they manage; members and guests never (TM:983-986).
 * - favorite: anyone who sees the folder or project (spaces have no
 *   favourite, TMB:11154).
 */
export function canPlace(actor: Actor, action: PlaceAction, target: PlaceRef | null, data: PlaceData, to?: PlaceRef | null): boolean {
  if (!actor) return false;
  switch (action) {
    case "view":
      return !!target && canSeePlace(actor, target, data);
    case "favorite":
      return !!target && target.type !== "space" && canSeePlace(actor, target, data);
    case "create":
      if (!target) return isManager(actor.role);
      return target.type !== "project" && canManage(actor, target, data);
    case "rename":
    case "share":
      return !!target && canManage(actor, target, data);
    case "delete":
    case "statuses":
      // A space or folder takes (or moves) every project inside with it; its
      // status list applies to every project inside that sets none.
      return !!target && canManage(actor, target, data, target.type !== "project");
    case "move":
      if (!target || !to || target.type === "space" || to.type === "project") return false;
      if (target.type === "folder" && to.type !== "space") return false;
      return canManage(actor, target, data, true) && canManage(actor, to, data);
    case "reorder":
      return (
        !!target &&
        !!to &&
        target.type === "project" &&
        to.type === "project" &&
        spaceOf(data, target) === spaceOf(data, to) &&
        canManage(actor, target, data) &&
        canManage(actor, to, data)
      );
  }
}

// ---------------------------------------------------------------------------
// Tasks (security.md §5 task rows): access follows the task's project,
// resolved by project_id only (F11). Every role that can open the project
// may create, edit, move and delete its tasks (O5 default: prototype
// behaviour, F24/D2).
// ---------------------------------------------------------------------------

export type TaskAction = "view" | "create" | "edit" | "move" | "setParent" | "delete";

/**
 * Whether `actor` may do `action` to a task in `projectId`. A move needs
 * the destination too (`to`); setParent needs the new parent's project
 * (`to`, the same project: TMB parentTaskCandidates), so a conversion is
 * checked like a move on both the old and the new parent (F18).
 */
export function canTask(actor: Actor, action: TaskAction, projectId: string, data: PlaceData, to?: string): boolean {
  if (!actor) return false;
  const open = (id: string | undefined) => {
    const p = id ? data.projects.find((x) => x.id === id) : undefined;
    return !!p && canAccessProject(actor.role, actor.userId, p, data.access);
  };
  if (!open(projectId)) return false;
  if (action === "move") return !!to && open(to);
  if (action === "setParent") return to === undefined || (to === projectId && open(to));
  return true;
}

export type RunAction = "view" | "events" | "start" | "cancel" | "decide";

/**
 * Whether `actor` may do `action` to an AI run of a task in `projectId`, the
 * task's current project: state and result ("view") like the task itself, all
 * else not for guests.
 */
export function canRun(actor: Actor, action: RunAction, projectId: string, data: PlaceData): boolean {
  return canTask(actor, "view", projectId, data) && (action === "view" || actor?.role !== "guest");
}

/**
 * Whether `userId` (with workspace role `role`, or none) can be a task's
 * assignee or manager in the project: an active member who can open it
 * (isActiveProjectMember, TM:885-915).
 */
export function isProjectMember(role: Role | undefined, userId: string, projectId: string, data: PlaceData): boolean {
  const p = data.projects.find((x) => x.id === projectId);
  return !!role && !!p && canAccessProject(role, userId, p, data.access);
}

/** Every place `actor` sees (canSeePlace), as "type:id" keys: what the event bus routes by. */
export function visiblePlaceKeys(actor: Actor, data: PlaceData): Set<string> {
  const refs: PlaceRef[] = [
    ...data.spaces.map((s) => ({ type: "space" as const, id: s.id })),
    ...data.folders.map((f) => ({ type: "folder" as const, id: f.id })),
    ...data.projects.map((p) => ({ type: "project" as const, id: p.id })),
  ];
  return new Set(refs.filter((r) => canSeePlace(actor, r, data)).map((r) => `${r.type}:${r.id}`));
}

/** Active members' roles in a workspace, by user id (the role is never defaulted, SEC-3). None in a deleted workspace. */
export async function activeRoles(workspaceId: string): Promise<Map<string, Role>> {
  const rows = await getDb()
    .select({ userId: schema.memberships.userId, role: schema.memberships.role })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.memberships.workspaceId, workspaceId), eq(schema.memberships.status, "active"), isNull(schema.workspaces.deletedAt)));
  return new Map(rows.filter((r) => r.userId && isRole(r.role)).map((r) => [r.userId!, r.role as Role]));
}

/** A person a share list can name, with their workspace role. */
export type SharePerson = { userId: string; role: Role };

/**
 * Whether `actor` may change `person`'s entry on a share list
 * (TM:842-855): nobody changes the owner's or their own; only the owner
 * changes a manager's.
 */
export function canChangeShareOf(actor: Actor, person: SharePerson): boolean {
  if (!actor || !isManager(actor.role) || person.userId === actor.userId) return false;
  if (person.role === "owner") return false;
  return person.role !== "manager" || actor.role === "owner";
}

/** Where "/" sends a signed-in person: last workspace → onboarding → /no-access (WS:129-141). */
export async function homeFor(userId: string, email: string, next?: string | null): Promise<string> {
  const db = getDb();
  const mine = await db
    .select({ slug: schema.workspaces.slug })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.status, "active"), isNull(schema.workspaces.deletedAt)))
    .orderBy(sql`${schema.memberships.lastSeenAt} desc nulls last`, schema.memberships.seq);
  const [creator] = await db
    .select({ email: schema.creatorAllowlist.email })
    .from(schema.creatorAllowlist)
    .where(sql`lower(${schema.creatorAllowlist.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);
  if (next === "/create-workspace" && creator) return next;
  const nextSlug = typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next.split("/")[1] : null;
  if (nextSlug && mine.some((w) => w.slug === nextSlug)) return next!;
  if (mine.length) return `/${mine[0].slug}/dashboard`;
  // An owner whose only workspaces are deleted can still restore them.
  const [deleted] = await db
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(and(eq(schema.workspaces.ownerId, userId), isNotNull(schema.workspaces.deletedAt)))
    .limit(1);
  if (deleted) return "/deleted-workspaces";
  if (creator) return "/create-workspace";
  return "/no-access";
}

/** Whether this email is on the creator allow-list (security.md F22). */
export async function canCreateWorkspace(email: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ email: schema.creatorAllowlist.email })
    .from(schema.creatorAllowlist)
    .where(sql`lower(${schema.creatorAllowlist.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);
  return !!row;
}

// ---------------------------------------------------------------------------
// Comments (security.md §5 comment rows, F4): they follow the task's
// project. The author is the server's, never the client's.
// ---------------------------------------------------------------------------

export type CommentAction = "view" | "create" | "edit" | "delete" | "like";

/**
 * Whether `actor` may do `action` to a comment on a task in `projectId`
 * (written by `authorId`): read, write, reply and like whoever can open the
 * project; edit the author only; delete the author, or an owner or manager
 * who can open the project. A comment whose author is gone is nobody's own
 * (the prototype counted it as yours, TMB:666).
 */
export function canComment(actor: Actor, action: CommentAction, projectId: string, data: PlaceData, authorId?: string | null): boolean {
  if (!actor || !canTask(actor, "view", projectId, data)) return false;
  const own = !!authorId && authorId === actor.userId;
  if (action === "edit") return own;
  if (action === "delete") return own || isManager(actor.role);
  return true;
}

// ---------------------------------------------------------------------------
// Files (security.md §8.7, architecture.md §9): a file follows its owner's
// rule. Reading needs read access to the owner, uploading and removing
// need edit access. An owner row that doesn't exist yet (a comment being
// written, a task being created, R3 client ids) is "pending": only the
// person who uploaded may read the file until the owner is created.
// ---------------------------------------------------------------------------

export type FileOwner =
  | { type: "task" | "taskdesc"; projectId: string }
  | { type: "comment"; projectId: string; authorId: string | null }
  | { type: "note"; projectId: string | null; ownerId: string | null; shared: boolean }
  | { type: "logo" }
  | { type: "teamphoto" }
  | { type: "avatar"; userId: string }
  | { type: "pending" };

/**
 * Whether `actor` may read or write (upload, remove) a file of `owner`
 * (null: the owner is gone). `uploadedBy` is the file's uploader, for a
 * pending owner. Attachments: anyone who can edit the task removes them
 * (security.md §5 "decide": the prototype's behaviour).
 */
export function canFile(actor: Actor, action: "read" | "write", owner: FileOwner | null, data: PlaceData, uploadedBy?: string | null): boolean {
  if (!actor || !owner) return false;
  switch (owner.type) {
    case "pending":
      return action === "write" || (!!uploadedBy && uploadedBy === actor.userId);
    case "task":
    case "taskdesc":
      return canTask(actor, action === "read" ? "view" : "edit", owner.projectId, data);
    case "comment":
      return canComment(actor, action === "read" ? "view" : "edit", owner.projectId, data, owner.authorId);
    case "note":
      if (owner.projectId) return canTask(actor, action === "read" ? "view" : "edit", owner.projectId, data);
      return owner.ownerId === actor.userId || (action === "read" && owner.shared);
    case "logo":
      // Settings → company is the owner's (security.md §5).
      return action === "read" || actor.role === "owner";
    case "teamphoto":
      // Settings → Teams is the owner's and managers' (security.md §5).
      return action === "read" || isManager(actor.role);
    case "avatar":
      return action === "read" || owner.userId === actor.userId;
  }
}

/**
 * Who may be notified about a task (security.md F10, §6.7): an active member
 * of the workspace (`role` known) who can open its project. Checked when a
 * notification is made, and again when the Inbox reads it (Phase 10).
 */
export const notificationRecipient = (role: Role | undefined, userId: string, projectId: string, data: PlaceData): boolean => isProjectMember(role, userId, projectId, data);

// ---------------------------------------------------------------------------
// Collaborative documents (architecture.md §7.4, security.md §6.1): notes
// and task descriptions. Trashed or deleted rows never reach here (none).
// ---------------------------------------------------------------------------

export type DocTarget =
  | { type: "note"; kind: "personal" | "project"; ownerId: string | null; projectId: string | null; shared: boolean }
  | { type: "task"; projectId: string };
export type DocAccess = "write" | "read" | "none";

/**
 * A personal note: its owner writes; anyone in the workspace reads it once
 * it is shared (O9 default: guests too). A project note or a description:
 * whoever may edit tasks in the project writes; nobody else gets anything.
 */
export function docAccess(actor: Actor, doc: DocTarget | null, data: PlaceData): DocAccess {
  if (!actor || !doc) return "none";
  if (doc.type === "task") return canTask(actor, "edit", doc.projectId, data) ? "write" : "none";
  if (doc.kind === "project") return doc.projectId && canTask(actor, "edit", doc.projectId, data) ? "write" : "none";
  if (doc.ownerId === actor.userId) return "write";
  return doc.shared ? "read" : "none";
}

// ---------------------------------------------------------------------------
// Settings and members (security.md §5 settings and team-list rows).
// ---------------------------------------------------------------------------

export { canEditSetting } from "../lib/settingsAccess.ts";

export type MemberAction = "invite" | "role" | "remove";

/**
 * Whether `actor` may invite, change the role of, or remove `target`
 * (null for an invite). Owners and managers only (canEditSetting team
 * members). Nobody removes or demotes the owner, and the owner role is never
 * given (one owner, security.md §3). O5 default (prototype behaviour, F13 /
 * D1): a manager may change or remove another manager, or themselves.
 */
export function canMember(actor: Actor, action: MemberAction, target: { role: Role } | null): boolean {
  if (!actor || !isManager(actor.role)) return false;
  if (action === "invite") return target === null;
  return !!target && target.role !== "owner";
}

/**
 * Sprints (security.md §5; sprints.js:830 sprintChangesAllowed): everyone
 * reads them; owners and managers create, edit, start, complete and delete
 * them. Moving a task between sprints is a task edit (canTask "edit").
 */
export const sprintChangesAllowed = (role: Role) => role === "owner" || role === "manager";

/** A completed sprint's record (`done_stats`, the Sprint overview) is the owner's (sprints.js:661; security.md F21, D5). */
export const canSeeSprintStats = (role: Role) => role === "owner";

// ---------------------------------------------------------------------------
// Time entries (security.md §5 "Time entries: create/edit/delete — own",
// SEC-5): an entry follows its task's project; it is always written as the
// caller, and only its author edits or deletes it, for every role (no role
// changes another person's time). Reading follows the task.
// ---------------------------------------------------------------------------

export type TimeAction = "view" | "create" | "edit" | "delete";

/** Whether `actor` may do `action` to a time entry on a task in `projectId` (logged by `authorId`). */
export function canTimeEntry(actor: Actor, action: TimeAction, projectId: string, data: PlaceData, authorId?: string | null): boolean {
  if (!actor || !canTask(actor, action === "view" ? "view" : "edit", projectId, data)) return false;
  if (action === "view" || action === "create") return true;
  return !!authorId && authorId === actor.userId;
}

// ---------------------------------------------------------------------------
// Trash (security.md §5 trash rows; canManageTrash, TM:599-611; F7, F8).
// ---------------------------------------------------------------------------

export type TrashTarget = { type: "task" | "note" | "projnote"; ownerId: string | null; deletedBy: string | null; projectId: string | null };

/**
 * Whether `actor` may see, restore and delete forever a Trash entry. A
 * personal note's entry is its owner's alone (F7). Tasks and project notes:
 * the owner any; a manager any in a project not taken from them; members and
 * guests only what they deleted, by user id (never by name, F8), in a project
 * they can open. An entry whose project was deleted (it can't be restored,
 * only deleted) stays with owners and managers; members and guests no longer
 * see it, as their scoped state dropped it (P:259-277).
 */
export function canManageTrash(actor: Actor, entry: TrashTarget, data: PlaceData): boolean {
  if (!actor) return false;
  if (entry.type === "note") return !!entry.ownerId && entry.ownerId === actor.userId;
  if (actor.role === "owner") return true;
  const live = !!entry.projectId && data.projects.some((p) => p.id === entry.projectId);
  if (isManager(actor.role)) return !live || canTask(actor, "view", entry.projectId!, data);
  return entry.deletedBy === actor.userId && live && canTask(actor, "view", entry.projectId!, data);
}
