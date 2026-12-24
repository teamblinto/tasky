// The scoped workspace snapshot (architecture.md §5.1): everything the
// client store starts from, filtered by policy. Phase 2 carries the shell's
// slices; each later phase adds its own. Personal fields (prefs, profile,
// timer, email) are the caller's own; guests get no one's email
// (security.md F2, SEC-2).
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { asStatusList, taskFromRow, type SprintRecord, type Status, type Task } from "../lib/tasks.ts";
import type { TaskDetail } from "../lib/taskDetail.ts";
import type { InboxNote } from "../lib/inbox.ts";
import type { WorkSchedule } from "../lib/estimates.ts";
import type { NoteView } from "../lib/notes.ts";
import type { TimeSlice } from "../lib/timeEntries.ts";
import type { UsageWindow } from "../lib/runner.ts";
import type { AiRunner, StageMode, TaskRun } from "../lib/workflow.ts";
import { loadTime } from "./time.ts";
import { fileUrl, personalOf, wsSettingsOf, type WsSettings } from "../lib/settings.ts";
import { normalizeEmail } from "../lib/settingsAccess.ts";
import { canAccessProject, canSeePlace, loadAccessData, type AccessRow, type MemberCtx, type Role } from "./policy.ts";
import type { Sprint } from "../lib/sprints.ts";
import { pushKey } from "./push.ts";
import { runnerConfigured } from "./runnerConfig.ts";
import { loadLeave, loadSprints, sprintTimeFor } from "./sprints.ts";

/** An active person. `name`, `title` and `image` are their own Profile settings over the account's. */
export type PersonView = { id: string; name: string; image: string | null; role: Role; email?: string; title?: string; dept?: string };
/** Someone invited who hasn't signed in yet (Settings → Team). Never sent to guests. */
export type InviteView = { email: string; role: Role; name: string; title: string; dept: string; invitedBy: string | null };

export type Snapshot = {
  me: { id: string; name: string; email: string; image: string | null };
  membership: { role: Role; title: string; dept: string; profile: unknown; prefs: unknown; priorityOrder: string[]; timer: unknown };
  workspace: { id: string; slug: string; name: string; company: string; statuses: Status[] | null; ownerId: string; logo: string };
  /** The workspace settings task screens read (Settings → Tasks, departments). */
  settings: { defPrio: string; depts: { name: string; color: string }[]; subtaskLevels: number | null; work: WorkSchedule };
  /**
   * Every workspace setting (Settings, feature-inventory B3), scoped: members
   * and guests get only their own sprint hours; a guest's teams list only the
   * people in `people`, by id (no emails, security.md F2). Others' teams list
   * people by email (invites included).
   */
  wsSettings: WsSettings;
  /** Pending invites (Settings → Team). Empty for guests. */
  invites: InviteView[];
  /** The caller's own workspaces, for the workspace switcher; and whether they may create one. */
  myWorkspaces: { slug: string; name: string; role: Role; logo: string }[];
  canCreateWorkspace: boolean;
  /** This deployment's public VAPID key; null while push isn't set up (server/push.ts). */
  pushKey: string | null;
  /** The AI runner; null while none is set up (server/runnerConfig.ts) and for guests. */
  aiRunner: AiRunner | null;
  people: PersonView[];
  spaces: { id: string; name: string; position: number; statuses: Status[] | null }[];
  folders: { id: string; spaceId: string; name: string; position: number; statuses: Status[] | null }[];
  /** `workflow`: null when the project never had one. `stages` lists only modes other than manual, never instructions. */
  projects: { id: string; spaceId: string; folderId: string | null; name: string; position: number; statuses: Status[] | null; workflow: { enabled: boolean; stages: Record<string, StageMode> } | null }[];
  /**
   * Share lists. Owners and managers: every active person's entries on the
   * places they see (the Share dialog). Members and guests: their own only.
   */
  placeAccess: AccessRow[];
  /** The caller's place favourites, in order (folders and projects they can see). */
  favorites: { targetType: "folder" | "project"; targetId: string }[];
  /** Live tasks and project notes per visible project (the delete confirm's counts). */
  projectStats: Record<string, { tasks: number; notes: number }>;
  /** Per visible project, the people listed in `people` who can open it: who a task there may be assigned to (TM:1804-1823). */
  projectMembers: Record<string, string[]>;
  /** Every live task in a visible project (architecture §14 item 9; spike S8), without descriptions. */
  tasks: Record<string, Task>;
  /**
   * Notes the caller can open (Phase 8): their own personal notes (a
   * project tag only when they can open that project) and the notes of
   * every project they can open. Never anyone else's personal note: a
   * shared one is read by link (GET /api/w/:ws/notes/:id).
   */
  notes: Record<string, NoteView>;
  /** The workspace's sprints (read by everyone; done stats for the owner only, security.md F21). */
  sprints: Sprint[];
  /** Sprint capacity for the people in `people` (Phase 12): days off (O14, D5) and own hours a day in minutes (null: the Work schedule's). */
  sprintTime: { daysOff: Record<string, string[]>; ownMinutes: Record<string, number | null> };
  /** Time entries on the tasks above (every author's: Log time, Team) and their managers' estimates (Phase 11). */
  time: TimeSlice;
  /**
   * Team → Priorities (B2 §3.5): every active person's Priority List (their
   * order minus what they removed, only tasks in `tasks`), by person id.
   * Owners and managers only: {} for members and guests.
   */
  teamPriorities?: Record<string, string[]>;
  /**
   * Client only, never sent in the snapshot: task details read when a task
   * opens (GET /api/w/:ws/tasks/:id), kept by task id (lib/taskDetail.ts).
   */
  details?: Record<string, TaskDetail>;
  /** Client only, never in the snapshot: the caller's Inbox (GET /api/w/:ws/inbox, lib/inbox.ts). */
  inbox?: InboxNote[];
};

/** The task columns the snapshot carries (no description, no block note: lazy, Phase 6). */
export const TASK_COLUMNS = {
  id: schema.tasks.id,
  projectId: schema.tasks.projectId,
  parentId: schema.tasks.parentId,
  name: schema.tasks.name,
  status: schema.tasks.status,
  priority: schema.tasks.priority,
  assigneeId: schema.tasks.assigneeId,
  pmId: schema.tasks.pmId,
  dept: schema.tasks.dept,
  due: schema.tasks.due,
  start: schema.tasks.start,
  startTime: schema.tasks.startTime,
  time: schema.tasks.time,
  estimate: schema.tasks.estimate,
  repeat: schema.tasks.repeat,
  sprintId: schema.tasks.sprintId,
  outOfSprint: schema.tasks.outOfSprint,
  sprints: sql<SprintRecord[] | null>`(select jsonb_agg(jsonb_build_object('id', st.sprint_id, 'out', st.out, 'status', st.status) order by s.done_at, s.seq) from ${schema.sprintTasks} st join ${schema.sprints} s on s.id = st.sprint_id where st.task_id = ${schema.tasks}.id)`,
  outcome: schema.tasks.outcome,
  completedAt: schema.tasks.completedAt,
  pmEstimate: schema.tasks.pmEstimate,
  pmEstimateDays: schema.tasks.pmEstimateDays,
  run: sql<TaskRun | null>`(select case when r.state <> 'succeeded' then jsonb_build_object('id', r.id, 'state', r.state, 'wait', case when r.state = 'queued' then r.wait_reason end, 'until', case when r.state = 'queued' and r.wait_reason is not null then r.next_at end) end from ${schema.aiRuns} r where r.task_id = ${schema.tasks}.id and r.status_id = ${schema.tasks}.status order by r.created_at desc limit 1)`,
};

/**
 * Live tasks of `projectIds` (optionally only `ids`), keyed by id, as `who`
 * may see them: the caller passes visible projects only. A guest doesn't learn
 * until when a run waits, which is when the Claude usage limit resets.
 */
export async function loadTasks(db: Pick<ReturnType<typeof getDb>, "select"> = getDb(), who: Pick<MemberCtx, "workspaceId" | "role">, projectIds: string[], ids?: string[]): Promise<Record<string, Task>> {
  if (!projectIds.length || (ids && !ids.length)) return {};
  const where = [eq(schema.tasks.workspaceId, who.workspaceId), inArray(schema.tasks.projectId, projectIds), isNull(schema.tasks.deletedAt)];
  if (ids) where.push(inArray(schema.tasks.id, ids));
  const rows = await db.select(TASK_COLUMNS).from(schema.tasks).where(and(...where)).orderBy(asc(schema.tasks.seq));
  return Object.fromEntries(rows.map((r) => [r.id, taskFromRow(who.role === "guest" && r.run ? { ...r, run: { ...r.run, until: null } } : r)]));
}

/** The notes `ctx` can open (Snapshot.notes), by id. `visible`: the projects they can open. */
export async function loadNotes(db: Pick<ReturnType<typeof getDb>, "select">, ctx: Pick<MemberCtx, "workspaceId" | "userId">, visible: ReadonlySet<string>): Promise<Record<string, NoteView>> {
  const rows = await db
    .select({
      id: schema.notes.id,
      kind: schema.notes.kind,
      ownerId: schema.notes.ownerId,
      projectId: schema.notes.projectId,
      title: schema.notes.title,
      color: schema.notes.color,
      pinned: schema.notes.pinned,
      position: schema.notes.position,
      shared: schema.notes.sharedWithWorkspace,
      html: schema.notes.bodyHtml,
      updatedAt: schema.notes.updatedAt,
      updatedBy: schema.notes.updatedBy,
      createdAt: schema.notes.createdAt,
    })
    .from(schema.notes)
    .where(
      and(
        eq(schema.notes.workspaceId, ctx.workspaceId),
        isNull(schema.notes.deletedAt),
        or(
          and(eq(schema.notes.kind, "personal"), eq(schema.notes.ownerId, ctx.userId)),
          visible.size ? and(eq(schema.notes.kind, "project"), inArray(schema.notes.projectId, [...visible])) : sql`false`,
        ),
      ),
    );
  return Object.fromEntries(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        kind: r.kind,
        // A personal note's tag shows only when its owner can still open the project (permissions.js:227-234).
        projectId: r.projectId && visible.has(r.projectId) ? r.projectId : null,
        title: r.title,
        color: r.color,
        pinned: r.pinned,
        position: r.position,
        shared: r.kind === "personal" && r.shared,
        html: r.html,
        by: r.ownerId,
        updatedAt: r.updatedAt ? r.updatedAt.getTime() : null,
        updatedBy: r.updatedBy,
        createdAt: r.createdAt.getTime(),
      } satisfies NoteView,
    ]),
  );
}

/** Workspace settings the task screens read. */
export function taskSettings(settings: unknown): Snapshot["settings"] {
  const s = (settings ?? {}) as { defPrio?: unknown; depts?: unknown; subtaskLevels?: unknown };
  const depts = Array.isArray(s.depts)
    ? s.depts.filter((d): d is { name: string; color?: string } => !!d && typeof d.name === "string").map((d) => ({ name: d.name, color: typeof d.color === "string" ? d.color : "gray" }))
    : [];
  // The work schedule the estimate editor adds break time from (Settings → Work schedule).
  const w = s as Record<string, unknown>;
  const pick = (k: string) => (typeof w[k] === "string" ? (w[k] as string) : undefined);
  const work: WorkSchedule = {
    workStart: pick("workStart") ?? "09:00",
    workEnd: pick("workEnd") ?? "18:00",
    breakStart: pick("breakStart") ?? "13:00",
    breakEnd: pick("breakEnd") ?? "14:00",
    breakDuration: pick("breakDuration"),
    breakDays: Array.isArray(w.breakDays) ? (w.breakDays as unknown[]).filter((d): d is number => typeof d === "number") : undefined,
    breaks: w.breaks && typeof w.breaks === "object" ? (w.breaks as WorkSchedule["breaks"]) : undefined,
  };
  return { defPrio: typeof s.defPrio === "string" ? s.defPrio : "Normal", depts, subtaskLevels: typeof s.subtaskLevels === "number" ? s.subtaskLevels : null, work };
}

/** Snapshot.projects[].workflow of the projects in `ids` that have one. The caller passes visible projects only. */
async function loadStageModes(db: Pick<ReturnType<typeof getDb>, "select">, ids: string[]) {
  const out = new Map<string, NonNullable<Snapshot["projects"][number]["workflow"]>>();
  if (!ids.length) return out;
  const rows = await db
    .select({ id: schema.projectWorkflows.projectId, enabled: schema.projectWorkflows.enabled, statusId: schema.workflowStages.statusId, mode: schema.workflowStages.mode })
    .from(schema.projectWorkflows)
    .leftJoin(schema.workflowStages, and(eq(schema.workflowStages.projectId, schema.projectWorkflows.projectId), ne(schema.workflowStages.mode, "manual")))
    .where(inArray(schema.projectWorkflows.projectId, ids));
  for (const r of rows) {
    const w = out.get(r.id) ?? { enabled: r.enabled, stages: {} };
    if (r.statusId) w.stages[r.statusId] = r.mode as StageMode;
    out.set(r.id, w);
  }
  return out;
}

async function loadAiRunner(db: Pick<ReturnType<typeof getDb>, "select">): Promise<AiRunner> {
  const [r] = await db.select().from(schema.aiRunnerStatus);
  if (!r) return { state: "offline", until: null, usage: [] };
  return { state: r.state as AiRunner["state"], until: r.pausedUntil?.toISOString() ?? null, usage: r.usage as UsageWindow[] };
}

/** `tasks: false` leaves the task slice empty (the places refetch, which never needs it); `notes: false` the notes. */
export async function buildSnapshot(ctx: MemberCtx, db = getDb(), opts: { tasks?: boolean; notes?: boolean } = {}): Promise<Snapshot> {
  const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId)).limit(1);
  const members = await db
    .select({ m: schema.memberships, u: schema.user })
    .from(schema.memberships)
    .innerJoin(schema.user, eq(schema.user.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "active")))
    .orderBy(asc(schema.memberships.seq));
  const mine = members.find((r) => r.u.id === ctx.userId)!;
  const data = await loadAccessData(ctx.workspaceId, db);
  const { projects: places, access } = data;
  const actor = { role: ctx.role, userId: ctx.userId };
  // Guests see only the places holding something shared with them; others
  // see every place they weren't taken off (P:166-279).
  const sees = (type: "space" | "folder" | "project", id: string) => canSeePlace(actor, { type, id }, data);
  const visible = new Set(places.filter((p) => sees("project", p.id)).map((p) => p.id));
  const placeOf = new Map(places.map((p) => [p.id, p]));

  const workflows = await loadStageModes(db, [...visible]);
  // folderId comes from loadAccessData: null when its folder is gone.
  const projects = (
    await db
      .select({ id: schema.projects.id, spaceId: schema.projects.spaceId, name: schema.projects.name, position: schema.projects.position, statuses: schema.projects.statuses })
      .from(schema.projects)
      .where(and(eq(schema.projects.workspaceId, ctx.workspaceId), isNull(schema.projects.deletedAt)))
      .orderBy(asc(schema.projects.position), asc(schema.projects.createdAt))
  )
    .filter((p) => visible.has(p.id))
    .map((p) => ({ id: p.id, spaceId: p.spaceId, folderId: placeOf.get(p.id)!.folderId, name: p.name, position: p.position, statuses: asStatusList(p.statuses), workflow: workflows.get(p.id) ?? null }));
  const spaces = (
    await db
      .select({ id: schema.spaces.id, name: schema.spaces.name, position: schema.spaces.position, statuses: schema.spaces.statuses })
      .from(schema.spaces)
      .where(and(eq(schema.spaces.workspaceId, ctx.workspaceId), isNull(schema.spaces.deletedAt)))
      .orderBy(asc(schema.spaces.position), asc(schema.spaces.createdAt))
  )
    .filter((s) => sees("space", s.id))
    .map((s) => ({ ...s, statuses: asStatusList(s.statuses) }));
  const folders = (
    await db
      .select({ id: schema.folders.id, spaceId: schema.folders.spaceId, name: schema.folders.name, position: schema.folders.position, statuses: schema.folders.statuses })
      .from(schema.folders)
      .where(and(eq(schema.folders.workspaceId, ctx.workspaceId), isNull(schema.folders.deletedAt)))
      .orderBy(asc(schema.folders.position), asc(schema.folders.createdAt))
  )
    .filter((f) => sees("folder", f.id))
    .map((f) => ({ ...f, statuses: asStatusList(f.statuses) }));
  const shown = { space: new Set(spaces.map((s) => s.id)), folder: new Set(folders.map((f) => f.id)), project: visible };

  const activeIds = new Set(members.map((r) => r.u.id));
  const placeAccess = access.filter(
    (a) => shown[a.placeType].has(a.placeId) && (ctx.role === "owner" || ctx.role === "manager" ? activeIds.has(a.userId) : a.userId === ctx.userId),
  );

  const favorites = (
    await db
      .select({ targetType: schema.favorites.targetType, targetId: schema.favorites.targetId })
      .from(schema.favorites)
      .where(and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.userId, ctx.userId)))
      .orderBy(asc(schema.favorites.position))
  ).filter((f): f is Snapshot["favorites"][number] => (f.targetType === "folder" || f.targetType === "project") && shown[f.targetType].has(f.targetId));

  const projectStats: Snapshot["projectStats"] = Object.fromEntries(projects.map((p) => [p.id, { tasks: 0, notes: 0 }]));
  if (projects.length) {
    const ids = projects.map((p) => p.id);
    const taskCounts = await db
      .select({ id: schema.tasks.projectId, n: sql<number>`count(*)::int` })
      .from(schema.tasks)
      .where(and(inArray(schema.tasks.projectId, ids), isNull(schema.tasks.deletedAt)))
      .groupBy(schema.tasks.projectId);
    const noteCounts = await db
      .select({ id: schema.notes.projectId, n: sql<number>`count(*)::int` })
      .from(schema.notes)
      .where(and(inArray(schema.notes.projectId, ids), eq(schema.notes.kind, "project"), isNull(schema.notes.deletedAt)))
      .groupBy(schema.notes.projectId);
    for (const r of taskCounts) projectStats[r.id].tasks = r.n;
    for (const r of noteCounts) if (r.id) projectStats[r.id].notes = r.n;
  }

  // A guest sees only people who can open one of the guest's projects, and no emails.
  const people: PersonView[] = members
    .filter(
      (r) =>
        ctx.role !== "guest" ||
        r.u.id === ctx.userId ||
        places.some((p) => visible.has(p.id) && canAccessProject(r.m.role, r.u.id, p, access)),
    )
    .map((r) => {
      const own = personalOf(r.m.profile, { name: r.u.name, title: r.m.title });
      const image = own.avatar ? fileUrl(own.avatar) : r.u.image;
      return ctx.role === "guest"
        ? { id: r.u.id, name: own.name, image, role: r.m.role }
        : { id: r.u.id, name: own.name, image, role: r.m.role, email: r.m.email, title: own.title, dept: r.m.dept };
    });

  const projectMembers: Snapshot["projectMembers"] = Object.fromEntries(
    projects.map((p) => [p.id, people.filter((person) => canAccessProject(person.role, person.id, placeOf.get(p.id)!, access)).map((person) => person.id)]),
  );

  const stored = wsSettingsOf(ws.settings);
  const limited = ctx.role === "member" || ctx.role === "guest";
  const own = (m: Record<string, string>) => (ctx.userId in m ? { [ctx.userId]: m[ctx.userId] } : {});
  const idOfEmail = new Map(members.filter((r) => people.some((p) => p.id === r.u.id)).map((r) => [normalizeEmail(r.m.email), r.u.id]));
  const wsSettings: WsSettings = {
    ...stored,
    workHours: limited ? own(stored.workHours) : stored.workHours,
    fullHours: limited ? own(stored.fullHours) : stored.fullHours,
    teams:
      ctx.role === "guest"
        ? stored.teams.map((t) => ({ ...t, members: t.members.map((e) => idOfEmail.get(normalizeEmail(e))).filter((id): id is string => !!id) }))
        : stored.teams,
    // Only those who edit statuses use them.
    statusTemplates: limited ? [] : stored.statusTemplates,
  };
  const invites: InviteView[] =
    ctx.role === "guest"
      ? []
      : (
          await db
            .select()
            .from(schema.memberships)
            .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "invited")))
            .orderBy(asc(schema.memberships.seq))
        ).map((m) => ({ email: m.email, role: m.role, name: personalOf(m.profile).name, title: m.title, dept: m.dept, invitedBy: m.invitedBy }));

  const mineAll = await db
    .select({ slug: schema.workspaces.slug, name: schema.workspaces.name, settings: schema.workspaces.settings, role: schema.memberships.role })
    .from(schema.memberships)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.memberships.userId, ctx.userId), eq(schema.memberships.status, "active"), isNull(schema.workspaces.deletedAt)))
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
  const tasks = opts.tasks === false ? {} : await loadTasks(db, ctx, projects.map((p) => p.id));
  const notes = opts.notes === false ? {} : await loadNotes(db, ctx, visible);
  const sprints = await loadSprints(db, ctx);
  const minePersonal = personalOf(mine.m.profile, { name: mine.u.name, title: mine.m.title });
  return {
    // The account's own picture (Google); an uploaded one is in membership.profile.avatar (and in `people`).
    me: { id: mine.u.id, name: minePersonal.name, email: mine.u.email, image: mine.u.image },
    membership: {
      role: ctx.role,
      title: mine.m.title,
      dept: mine.m.dept,
      profile: mine.m.profile,
      prefs: mine.m.prefs,
      priorityOrder: mine.m.priorityOrder,
      timer: mine.m.timer,
    },
    workspace: {
      id: ws.id,
      slug: ws.slug,
      name: ws.name,
      company: typeof settings.company === "string" ? settings.company : "",
      statuses: asStatusList(ws.statuses),
      ownerId: ws.ownerId,
      logo: fileUrl(stored.coLogo),
    },
    settings: taskSettings(ws.settings),
    wsSettings,
    invites,
    myWorkspaces: mineAll.map((w) => ({ slug: w.slug, name: companyOf(w.settings) || w.name, role: w.role, logo: fileUrl(wsSettingsOf(w.settings).coLogo) })),
    canCreateWorkspace: !!creator,
    pushKey: pushKey(),
    aiRunner: ctx.role !== "guest" && runnerConfigured() ? await loadAiRunner(db) : null,
    people,
    spaces,
    folders,
    projects,
    placeAccess,
    favorites,
    projectStats,
    projectMembers,
    tasks,
    notes,
    sprints,
    sprintTime: sprintTimeFor(stored, people.map((p) => p.id), await loadLeave(db, ctx.workspaceId, people.map((p) => p.id))),
    time: opts.tasks === false ? { entries: {}, pmEstimates: {} } : await loadTime(db, ctx.workspaceId, Object.keys(tasks)),
    teamPriorities: limited
      ? {}
      : Object.fromEntries(
          members.map((r) => {
            const removed = (r.m.prefs as { removed?: unknown } | null)?.removed;
            const gone = new Set(Array.isArray(removed) ? removed : []);
            return [r.u.id, r.m.priorityOrder.filter((id) => id in tasks && !gone.has(id))] as const;
          }),
        ),
  };
}
