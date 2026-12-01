// The one place access is decided (security.md §8.1, architecture.md §5.1).
// Phase 2 holds membership and project visibility; later phases add
// taskAccess, docAccess, canManageTrash and the rest of the §8.1 list here.
import { and, eq, isNull, sql } from "drizzle-orm";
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
  via: "session";
};

/** An HTTP failure with a fixed, non-identifying body. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
  toResponse(): Response {
    return Response.json({ error: this.code }, { status: this.status });
  }
}

const isRole = (value: unknown): value is Role => (ROLES as readonly string[]).includes(value as string);

/**
 * The caller's active membership of the workspace `slug`, or null. Matched by
 * user id only (security.md §3): an invite row is bound on first sign-in.
 * The role comes from the row and is never defaulted (SEC-3).
 */
export async function membershipFor(userId: string, slug: string): Promise<MemberCtx | null> {
  const [row] = await getDb()
    .select({ workspaceId: schema.workspaces.id, slug: schema.workspaces.slug, role: schema.memberships.role, status: schema.memberships.status })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.workspaces.slug, slug), eq(schema.memberships.userId, userId)))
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

/** The workspace's live projects and its access rows (one read each). */
export async function loadAccessData(workspaceId: string, db = getDb()) {
  const projects = await db
    .select({ id: schema.projects.id, spaceId: schema.projects.spaceId, folderId: schema.projects.folderId })
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, workspaceId), isNull(schema.projects.deletedAt)));
  const access = await db
    .select({ placeType: schema.placeAccess.placeType, placeId: schema.placeAccess.placeId, userId: schema.placeAccess.userId, kind: schema.placeAccess.kind })
    .from(schema.placeAccess)
    .where(eq(schema.placeAccess.workspaceId, workspaceId));
  return { projects, access };
}

/** Ids of the projects `ctx` may open (architecture.md §5.1). */
export async function visibleProjectIds(ctx: MemberCtx, db = getDb()): Promise<Set<string>> {
  const { projects, access } = await loadAccessData(ctx.workspaceId, db);
  return new Set(projects.filter((p) => canAccessProject(ctx.role, ctx.userId, p, access)).map((p) => p.id));
}

/** Where "/" sends a signed-in person: last workspace → onboarding → /no-access (WS:129-141). */
export async function homeFor(userId: string, email: string, next?: string | null): Promise<string> {
  const db = getDb();
  const mine = await db
    .select({ slug: schema.workspaces.slug })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.status, "active")))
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
