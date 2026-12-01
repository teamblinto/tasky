// The scoped workspace snapshot (architecture.md §5.1): everything the
// client store starts from, filtered by policy. Phase 2 carries the shell's
// slices; each later phase adds its own. Personal fields (prefs, profile,
// timer, email) are the caller's own; guests get no one's email
// (security.md F2, SEC-2).
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { canAccessProject, loadAccessData, type MemberCtx, type Role } from "./policy.ts";

export type PersonView = { id: string; name: string; image: string | null; role: Role; email?: string; title?: string; dept?: string };

export type Snapshot = {
  me: { id: string; name: string; email: string; image: string | null };
  membership: { role: Role; title: string; dept: string; profile: unknown; prefs: unknown; priorityOrder: string[]; timer: unknown };
  workspace: { id: string; slug: string; name: string; company: string };
  /** The caller's own workspaces, for the workspace switcher; and whether they may create one. */
  myWorkspaces: { slug: string; name: string }[];
  canCreateWorkspace: boolean;
  people: PersonView[];
  spaces: { id: string; name: string; position: number }[];
  folders: { id: string; spaceId: string; name: string; position: number }[];
  projects: { id: string; spaceId: string; folderId: string | null; name: string; position: number }[];
};

export async function buildSnapshot(ctx: MemberCtx, db = getDb()): Promise<Snapshot> {
  const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId)).limit(1);
  const members = await db
    .select({ m: schema.memberships, u: schema.user })
    .from(schema.memberships)
    .innerJoin(schema.user, eq(schema.user.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "active")))
    .orderBy(asc(schema.memberships.seq));
  const mine = members.find((r) => r.u.id === ctx.userId)!;
  const { projects: places, access } = await loadAccessData(ctx.workspaceId, db);
  const visible = new Set(places.filter((p) => canAccessProject(ctx.role, ctx.userId, p, access)).map((p) => p.id));

  const projectRows = await db
    .select({ id: schema.projects.id, spaceId: schema.projects.spaceId, folderId: schema.projects.folderId, name: schema.projects.name, position: schema.projects.position })
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, ctx.workspaceId), isNull(schema.projects.deletedAt)))
    .orderBy(asc(schema.projects.position));
  const projects = projectRows.filter((p) => visible.has(p.id));
  const revokedOn = (type: "space" | "folder", id: string) =>
    access.some((a) => a.userId === ctx.userId && a.kind === "revoke" && a.placeType === type && a.placeId === id);
  // Guests see only the places holding something shared with them; others
  // see every place they weren't taken off.
  const keep = (type: "space" | "folder", id: string) =>
    projects.some((p) => (type === "space" ? p.spaceId : p.folderId) === id) || (ctx.role !== "guest" && !revokedOn(type, id));
  const spaces = (
    await db
      .select({ id: schema.spaces.id, name: schema.spaces.name, position: schema.spaces.position })
      .from(schema.spaces)
      .where(and(eq(schema.spaces.workspaceId, ctx.workspaceId), isNull(schema.spaces.deletedAt)))
      .orderBy(asc(schema.spaces.position))
  ).filter((s) => keep("space", s.id));
  const spaceIds = new Set(spaces.map((s) => s.id));
  const folders = (
    await db
      .select({ id: schema.folders.id, spaceId: schema.folders.spaceId, name: schema.folders.name, position: schema.folders.position })
      .from(schema.folders)
      .where(and(eq(schema.folders.workspaceId, ctx.workspaceId), isNull(schema.folders.deletedAt)))
      .orderBy(asc(schema.folders.position))
  ).filter((f) => spaceIds.has(f.spaceId) && keep("folder", f.id));

  // A guest sees only people who can open one of the guest's projects, and no emails.
  const people: PersonView[] = members
    .filter(
      (r) =>
        ctx.role !== "guest" ||
        r.u.id === ctx.userId ||
        places.some((p) => visible.has(p.id) && canAccessProject(r.m.role, r.u.id, p, access)),
    )
    .map((r) =>
      ctx.role === "guest"
        ? { id: r.u.id, name: r.u.name, image: r.u.image, role: r.m.role }
        : { id: r.u.id, name: r.u.name, image: r.u.image, role: r.m.role, email: r.m.email, title: r.m.title, dept: r.m.dept },
    );

  const mineAll = await db
    .select({ slug: schema.workspaces.slug, name: schema.workspaces.name, settings: schema.workspaces.settings })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.memberships.userId, ctx.userId), eq(schema.memberships.status, "active")))
    .orderBy(asc(schema.workspaces.createdAt));
  const companyOf = (settings: unknown) => {
    const company = (settings as { company?: unknown } | null)?.company;
    return typeof company === "string" && company.trim() ? company.trim() : "";
  };
  const [creator] = await db
    .select({ email: schema.creatorAllowlist.email })
    .from(schema.creatorAllowlist)
    .where(sql`lower(${schema.creatorAllowlist.email}) = ${mine.u.email.trim().toLowerCase()}`)
    .limit(1);
  const settings = (ws.settings ?? {}) as { company?: unknown };
  return {
    me: { id: mine.u.id, name: mine.u.name, email: mine.u.email, image: mine.u.image },
    membership: {
      role: ctx.role,
      title: mine.m.title,
      dept: mine.m.dept,
      profile: mine.m.profile,
      prefs: mine.m.prefs,
      priorityOrder: mine.m.priorityOrder,
      timer: mine.m.timer,
    },
    workspace: { id: ws.id, slug: ws.slug, name: ws.name, company: typeof settings.company === "string" ? settings.company : "" },
    myWorkspaces: mineAll.map((w) => ({ slug: w.slug, name: companyOf(w.settings) || w.name })),
    canCreateWorkspace: !!creator,
    people,
    spaces,
    folders,
    projects,
  };
}
