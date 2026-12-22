// Reading: workspaces, tasks, boards, notes, sprints, time, notifications, history, Trash.
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../../db/client.ts";
import * as schema from "../../../db/schema.ts";
import { appOrigin } from "../../mutation.ts";
import { loadInbox } from "../../inbox.ts";
import { readSharedNote } from "../../notes.ts";
import { loadTaskDetail } from "../../taskDetail.ts";
import { listTrash } from "../../trash.ts";
import { formatDuration } from "../../../lib/estimates.ts";
import { fileUrl } from "../../../lib/files.ts";
import { NOTE_COLORS } from "../../../lib/notes.ts";
import { richTextToPlain } from "../../../lib/richText.ts";
import { AI_NAME, type DetailRun } from "../../../lib/taskDetail.ts";
import { isValidWorkspaceSlug } from "../../../lib/routes.ts";
import { personalOf } from "../../../lib/settings.ts";
import { noteMatches, searchSnapshot } from "../../../lib/search.ts";
import { sprintsOf } from "../../../lib/sprints.ts";
import { PRIORITIES, type Task } from "../../../lib/tasks.ts";
import { asTimer, timerElapsedMs } from "../../../lib/timeEntries.ts";
import { TASK_ORDER } from "../order.ts";
import { dateArg, findFolder, findPerson, findProject, findSpace, findSprint, findTask, folderArg, idArg, personArg, projectArg, spaceArg, sprintArg, statusesOf, taskArg } from "../find.ts";
import { dayStart, tool, ToolError, wsTool, type ToolDef, type Workspace } from "../tool.ts";
import { compact, entryView, iso, maker, noteView, page, person, project, sprintView, taskView } from "../views.ts";

const limit = z.number().int().min(1).max(200).optional().describe("How many to return (default 50)");
const offset = z.number().int().min(0).optional().describe("Where to start: a previous answer's next_offset");
const COLOR_NAMES = Object.fromEntries(NOTE_COLORS.map(([name, value]) => [value, name]));

async function taskDetail(ws: Workspace, id: string) {
  const s = await ws.snapshot();
  const t = findTask(s, id);
  const d = await loadTaskDetail(undefined, ws.ctx, id);
  if (!d) throw new ToolError(`No task ${id} that this person can see.`);
  const file = (f: { id: string; name: string; size: number; type: string; addedBy: string; run?: DetailRun }) => ({ id: f.id, name: f.name, size: f.size, type: f.type, added_by: maker(s, f.addedBy, f.run), url: appOrigin() + fileUrl(f.id) });
  return compact({
    ...taskView(ws, s, t),
    description_html: d.desc,
    blocked_reason_html: t.status === "blocked" ? d.blockNote : undefined,
    links: d.links,
    subtasks: Object.values(s.tasks)
      .filter((x) => x.parent === id)
      .map((x) => compact({ id: x.id, name: x.name, status: statusesOf(s, x.projectId).find((st) => st.id === x.status)?.name, assignee: person(s, x.assignee), due: x.due })),
    attachments: d.attachments.map(file),
    logged: d.logged.count ? { worked_and_breaks: formatDuration(d.logged.mins), entries: d.logged.count } : undefined,
    followers: d.followers.map((f) => person(s, f)),
    created_by: person(s, d.createdBy),
    created_at: iso(d.createdAt),
    comments: d.comments.map((c) => compact({ id: c.id, author: maker(s, c.author, c.run), at: iso(c.createdAt), edited: c.edited || undefined, reply_to: c.replyTo, html: c.html, likes: c.likes.map((l) => person(s, l)?.name), files: c.files.map(file) })),
    history: d.activity.slice(-30).map((a) => compact({ at: iso(a.at), by: maker(s, a.actor, a.run)?.name, started_by: a.run && person(s, a.run.startedBy)?.name, change: a.type, from: a.from, to: a.to })),
  });
}

export const READ_TOOLS: ToolDef[] = [
  tool({
    name: "list_workspaces",
    title: "List workspaces",
    description: "The connected person and the workspaces they can use, with their role in each. Start here.",
    kind: "read",
    input: {},
    run: async (session) => ({ person: { id: session.user.id, name: session.user.name, email: session.user.email }, workspaces: await session.workspaces() }),
  }),
  wsTool({
    name: "get_workspace",
    title: "Get workspace",
    description: "A workspace's map: spaces, folders and projects with their ids, people and roles, departments, teams, each project's statuses where they differ, the active sprint, and today's date there.",
    kind: "read",
    input: {},
    run: async (ws) => {
      const s = await ws.snapshot();
      const now = await ws.now();
      const base = (s.workspace.statuses ? s.workspace.statuses : statusesOf(s, "")).map((x) => x.name);
      const names = (id: string) => statusesOf(s, id).map((x) => x.name);
      const active = s.sprints.find((x) => x.status === "active");
      const projectOf = (p: (typeof s.projects)[number]) =>
        compact({ id: p.id, name: p.name, tasks: s.projectStats[p.id]?.tasks, notes: s.projectStats[p.id]?.notes, statuses: names(p.id).join() === base.join() ? undefined : names(p.id) });
      return compact({
        slug: s.workspace.slug,
        name: s.workspace.company || s.workspace.name,
        url: ws.url("/dashboard"),
        your_role: ws.ctx.role,
        today: now.date,
        time_now: now.time,
        time_zone: now.timeZone,
        statuses: base,
        priorities: PRIORITIES,
        default_priority: s.settings.defPrio,
        departments: s.settings.depts.map((d) => d.name),
        spaces: s.spaces.map((sp) =>
          compact({
            id: sp.id,
            name: sp.name,
            folders: s.folders.filter((f) => f.spaceId === sp.id).map((f) => ({ id: f.id, name: f.name, projects: s.projects.filter((p) => p.folderId === f.id).map(projectOf) })),
            projects: s.projects.filter((p) => p.spaceId === sp.id && !p.folderId).map(projectOf),
          }),
        ),
        favorites: s.favorites.map((f) => ({ type: f.targetType, id: f.targetId })),
        people: s.people.map((p) => compact({ id: p.id, name: p.name, role: p.role, email: p.email, title: p.title, department: p.dept })),
        invited: s.invites.map((i) => ({ email: i.email, role: i.role })),
        teams: s.wsSettings.teams.map((t) => ({ id: t.id, name: t.name, members: t.members })),
        active_sprint: active && sprintView(s, active),
      });
    },
  }),
  wsTool({
    name: "get_settings",
    title: "Get settings",
    description: "The workspace's settings: company, task defaults, work schedule, sprints, departments, teams; and the person's own (`mine`). Also who was given or taken off each space, folder and project.",
    kind: "read",
    input: {},
    run: async (ws) => {
      const s = await ws.snapshot();
      const { name, title, notif, dateFmt, time24 } = personalOf(s.membership.profile, { name: s.me.name, title: s.membership.title });
      return { settings: s.wsSettings, mine: { name, title, notif, dateFmt, time24 }, access: s.placeAccess.map((a) => ({ place_type: a.placeType, place_id: a.placeId, person: person(s, a.userId), access: a.kind === "grant" ? "given" : "taken off" })) };
    },
  }),
  tool({
    name: "search",
    title: "Search",
    description: "Finds tasks, projects and notes by words in their name (and the text of notes), in every workspace of the person or in one. Returns ids for fetch: up to 25 tasks, 25 projects and 25 notes a workspace, with the totals. For filters such as assignee or due date use list_tasks.",
    kind: "read",
    structured: true,
    input: { query: z.string().min(1).max(200), workspace: z.string().max(64).optional().describe("Only this workspace (its slug)") },
    run: async (session, a) => {
      const all = a.workspace ? [a.workspace] : (await session.workspaces()).map((w) => w.slug);
      const slugs = all.slice(0, 10);
      const totals: Record<string, Record<string, number>> = {};
      const results: { id: string; title: string; url: string; text: string }[] = [];
      for (const slug of slugs) {
        const ws = await session.workspace(slug);
        for (const group of searchSnapshot(await ws.snapshot(), a.query, 25)) {
          (totals[slug] ??= {})[group.label.toLowerCase()] = group.total;
          for (const r of group.rows) {
            const path = r.kind === "Task" ? `/tasks/${r.id}` : r.kind === "Project" ? `/projects/${r.id}` : r.pid ? `/projects/${r.pid}/notes/${r.id}` : `/notes/${r.id}`;
            results.push({ id: `${slug}/${r.kind.toLowerCase()}/${r.id}`, title: r.title, url: ws.url(path), text: `${r.kind} · ${r.sub}` });
          }
        }
      }
      return { results, totals, ...(all.length > slugs.length ? { not_searched: all.slice(slugs.length) } : {}) };
    },
  }),
  tool({
    name: "fetch",
    title: "Fetch",
    description: "The full content of one search result, by the id search gave.",
    kind: "read",
    structured: true,
    input: { id: z.string().min(1).max(200).describe("workspace/task/id, workspace/project/id or workspace/note/id") },
    run: async (session, a) => {
      const [slug = "", kind, id = ""] = a.id.split("/");
      if (!isValidWorkspaceSlug(slug) || !["task", "project", "note"].includes(kind)) throw new ToolError("That isn't an id search gives.");
      const ws = await session.workspace(slug);
      const s = await ws.snapshot();
      if (kind === "task") {
        const d = await taskDetail(ws, id);
        return { id: a.id, title: String(d.name), text: JSON.stringify(d), url: ws.url(`/tasks/${id}`), metadata: { kind, workspace: slug } };
      }
      if (kind === "note") {
        const n = s.notes[id];
        if (!n) throw new ToolError("No such note that this person can see.");
        return { id: a.id, title: n.title || "Untitled note", text: richTextToPlain(n.html), url: String(noteView(ws, s, n, "none").url), metadata: { kind, workspace: slug } };
      }
      const p = s.projects.find((x) => x.id === id);
      if (!p) throw new ToolError("No such project that this person can see.");
      const tasks = Object.values(s.tasks).filter((t) => t.projectId === id);
      const lines = tasks.slice(0, 300).map((t) => `${t.id} · ${t.name} · ${statusesOf(s, id).find((x) => x.id === t.status)?.name ?? t.status}${t.due ? ` · due ${t.due}` : ""}`);
      return { id: a.id, title: p.name, text: `${tasks.length} tasks\n${lines.join("\n")}`, url: ws.url(`/projects/${id}`), metadata: { kind, workspace: slug } };
    },
  }),
  wsTool({
    name: "list_tasks",
    title: "List tasks",
    description: "Tasks that match every filter given, subtasks included. Without `state` only open tasks are returned.",
    kind: "read",
    input: {
      query: z.string().max(200).optional().describe("Words in the task's name"),
      project: projectArg.optional(),
      space: spaceArg.optional(),
      folder: folderArg.optional(),
      state: z.enum(["open", "done", "all"]).optional(),
      status: z.string().max(100).optional().describe("A status name or id, e.g. In Review"),
      priority: z.enum(PRIORITIES).optional(),
      assignee: personArg.optional(),
      manager: personArg.optional(),
      department: z.string().max(100).optional(),
      sprint: sprintArg.optional().describe('A sprint\'s id or name, "active", or "none" for the backlog'),
      parent: idArg.optional().describe('Subtasks of this task id, or "none" for top-level tasks only'),
      due_from: dateArg.optional(),
      due_to: dateArg.optional(),
      overdue: z.boolean().optional().describe("Only open tasks due before today"),
      sort: z.enum(["due", "priority", "name", "created"]).optional().describe("Default: created, oldest first"),
      limit,
      offset,
    },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const wanted = a.status?.trim().toLowerCase();
      const projectId = a.project ? findProject(s, a.project).id : null;
      const spaceId = a.space ? findSpace(s, a.space).id : null;
      const folderId = a.folder ? findFolder(s, a.folder).id : null;
      const assignee = a.assignee ? findPerson(s, a.assignee).id : null;
      const manager = a.manager ? findPerson(s, a.manager).id : null;
      const sprint = a.sprint === undefined ? null : a.sprint === "none" ? "" : findSprint(s, a.sprint).id;
      const today = a.overdue ? (await ws.now()).date : "";
      const state = a.state ?? (wanted ? "all" : "open");
      const place = new Map(s.projects.map((p) => [p.id, p]));
      const statusName = (t: Task) => statusesOf(s, t.projectId).find((x) => x.id === t.status)?.name.toLowerCase();
      const rows = Object.values(s.tasks).filter(
        (t) =>
          (state === "all" || (t.status === "done") === (state === "done")) &&
          (!a.query || t.name.toLowerCase().includes(a.query.trim().toLowerCase())) &&
          (!projectId || t.projectId === projectId) &&
          (!spaceId || place.get(t.projectId)?.spaceId === spaceId) &&
          (!folderId || place.get(t.projectId)?.folderId === folderId) &&
          (!wanted || t.status === wanted || statusName(t) === wanted) &&
          (!a.priority || t.priority === a.priority) &&
          (!assignee || t.assignee === assignee) &&
          (!manager || t.pm === manager) &&
          (!a.department || t.dept.toLowerCase() === a.department.trim().toLowerCase()) &&
          (sprint === null || t.sprintId === sprint) &&
          (!a.parent || (a.parent === "none" ? !t.parent : t.parent === a.parent)) &&
          (!a.due_from || (!!t.due && t.due >= a.due_from)) &&
          (!a.due_to || (!!t.due && t.due <= a.due_to)) &&
          (!today || (!!t.due && t.due < today && t.status !== "done")),
      );
      if (a.sort && a.sort !== "created") rows.sort(TASK_ORDER[a.sort]);
      return page(rows, a, (t) => taskView(ws, s, t));
    },
  }),
  wsTool({
    name: "get_task",
    title: "Get task",
    description: "Everything on one task: fields, description, links, subtasks, attachments, comments, followers, logged time and recent history.",
    kind: "read",
    input: { task_id: taskArg },
    run: (ws, a) => taskDetail(ws, a.task_id),
  }),
  wsTool({
    name: "get_board",
    title: "Get board",
    description: "A project's board: its statuses in order, each with its tasks (up to 50 a column). `sprint` shows only that sprint's tasks.",
    kind: "read",
    input: { project: projectArg, sprint: sprintArg.optional(), include_subtasks: z.boolean().optional() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const p = findProject(s, a.project);
      const sprint = a.sprint ? findSprint(s, a.sprint).id : null;
      const tasks = Object.values(s.tasks).filter((t) => t.projectId === p.id && (!sprint || t.sprintId === sprint) && (a.include_subtasks || !t.parent));
      return {
        project: { id: p.id, name: p.name, url: ws.url(`/projects/${p.id}`) },
        columns: statusesOf(s, p.id).map((st) => {
          const mine = tasks.filter((t) => t.status === st.id);
          return { status: st.name, status_id: st.id, group: st.group, total: mine.length, tasks: mine.slice(0, 50).map((t) => compact({ id: t.id, name: t.name, priority: t.priority, assignee: person(s, t.assignee), due: t.due })) };
        }),
      };
    },
  }),
  wsTool({
    name: "get_priority_list",
    title: "Get Priority List",
    description: "The person's own Priority List, in order. Owners and managers can read someone else's.",
    kind: "read",
    input: { person: personArg.optional() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const who = findPerson(s, a.person ?? "me");
      let ids = s.teamPriorities?.[who.id];
      if (who.id === s.me.id) {
        const gone = (s.membership.prefs as { removed?: unknown } | null)?.removed;
        const removed = new Set(Array.isArray(gone) ? gone : []);
        ids = s.membership.priorityOrder.filter((id) => s.tasks[id] && !removed.has(id));
      }
      // As the app shows it: a task given to someone else since isn't on it.
      ids = ids?.filter((id) => (s.tasks[id].assignee || who.id) === who.id);
      if (!ids) throw new ToolError("Only owners and managers can read someone else's Priority List.");
      return { person: { id: who.id, name: who.name }, tasks: ids.map((id) => taskView(ws, s, s.tasks[id])) };
    },
  }),
  wsTool({
    name: "list_sprints",
    title: "List sprints",
    description: "The workspace's sprints: the active one first, then planned, then completed.",
    kind: "read",
    input: { status: z.enum(["planned", "active", "done"]).optional(), limit, offset },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      return page(sprintsOf(s.sprints).filter((x) => !a.status || x.status === a.status), a, (x) => sprintView(s, x));
    },
  }),
  wsTool({
    name: "get_sprint",
    title: "Get sprint",
    description: "One sprint with its tasks, the unplanned work done during it, and days off in it.",
    kind: "read",
    input: { sprint: sprintArg },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const sp = findSprint(s, a.sprint);
      const all = Object.values(s.tasks);
      const inside = (d: string) => d >= sp.start && d <= sp.end;
      return compact({
        ...sprintView(s, sp),
        task_list: all.filter((t) => t.sprintId === sp.id).slice(0, 300).map((t) => taskView(ws, s, t)),
        outside_sprint: all.filter((t) => t.outOfSprint === sp.id).slice(0, 100).map((t) => taskView(ws, s, t)),
        earlier_tasks: sp.status === "done" ? all.filter((t) => t.sprintId !== sp.id && t.sprints?.some((r) => r.id === sp.id)).slice(0, 100).map((t) => ({ id: t.id, name: t.name })) : undefined,
        days_off: Object.entries(s.sprintTime.daysOff).map(([id, days]) => ({ person: person(s, id), days: days.filter(inside) })).filter((x) => x.days.length),
      });
    },
  }),
  wsTool({
    name: "list_time_entries",
    title: "List time entries",
    description: "Logged time that matches every filter, newest first, with the total worked.",
    kind: "read",
    input: { person: personArg.optional(), project: projectArg.optional(), task_id: idArg.optional(), from: dateArg.optional(), to: dateArg.optional(), billable: z.boolean().optional(), limit, offset },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const who = a.person ? findPerson(s, a.person).id : null;
      const projectId = a.project ? findProject(s, a.project).id : null;
      const rows = Object.values(s.time.entries)
        .filter(
          (e) =>
            (!who || e.who === who) &&
            (!projectId || s.tasks[e.taskId]?.projectId === projectId) &&
            (!a.task_id || e.taskId === a.task_id) &&
            (!a.from || e.date >= a.from) &&
            (!a.to || e.date <= a.to) &&
            (a.billable === undefined || e.billable === a.billable),
        )
        .sort((x, y) => (y.date + y.time).localeCompare(x.date + x.time));
      const mins = rows.reduce((n, e) => n + (e.workMins ?? e.mins), 0);
      return { total_worked: formatDuration(mins) || "0m", total_worked_minutes: mins, ...page(rows, a, (e) => entryView(s, e)) };
    },
  }),
  wsTool({
    name: "get_timer",
    title: "Get timer",
    description: "The person's own running or paused timer, if there is one.",
    kind: "read",
    input: {},
    run: async (ws) => {
      const s = await ws.snapshot();
      const t = asTimer(s.membership.timer);
      return { timer: t && { task: { id: t.taskId, name: s.tasks[t.taskId]?.name ?? "" }, state: t.paused ? "paused" : "running", minutes: Math.floor(timerElapsedMs(t) / 60_000) } };
    },
  }),
  wsTool({
    name: "list_notes",
    title: "List notes",
    description: "The person's own notes and the notes of projects they can open, newest first.",
    kind: "read",
    input: { query: z.string().max(200).optional().describe("Words in the title, text or project name"), project: projectArg.optional(), kind: z.enum(["personal", "project"]).optional(), limit, offset },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const projectId = a.project ? findProject(s, a.project).id : null;
      const rows = Object.values(s.notes)
        .filter((n) => (!a.kind || n.kind === a.kind) && (!projectId || n.projectId === projectId) && (!a.query || noteMatches(n, project(s, n.projectId)?.name ?? "", a.query)))
        .sort((x, y) => (y.updatedAt ?? y.createdAt) - (x.updatedAt ?? x.createdAt));
      return page(rows, a, (n) => ({ ...noteView(ws, s, n), color: COLOR_NAMES[n.color] }));
    },
  }),
  wsTool({
    name: "get_note",
    title: "Get note",
    description: "One note with its full text. For a note someone shared by link, pass `owner` too (the person in the link).",
    kind: "read",
    input: { note_id: idArg, owner: idArg.optional() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const n = s.notes[a.note_id];
      if (n) return { ...noteView(ws, s, n, "full"), color: COLOR_NAMES[n.color] };
      const shared = a.owner ? await readSharedNote(getDb(), ws.ctx, a.note_id, a.owner) : null;
      if (shared && "note" in shared) return { id: a.note_id, title: shared.note.title, body_html: shared.note.html };
      throw new ToolError("No such note that this person can see.");
    },
  }),
  wsTool({
    name: "list_notifications",
    title: "List notifications",
    description: "The person's Inbox: assignments, mentions, comments, status changes and reminders, newest first.",
    kind: "read",
    input: { show: z.enum(["unread", "all", "cleared"]).optional().describe("Default: all that aren't cleared"), limit, offset },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const rows = (await loadInbox(undefined, ws.ctx)).filter((n) => (a.show === "cleared" ? n.cleared : !n.cleared && (a.show !== "unread" || !n.read)));
      return page(rows, a, (n) =>
        compact({ id: n.id, text: [n.pre, n.hl || n.hlDate, n.post].filter(Boolean).join(" ").replace(/\s+/g, " ").trim(), from: n.reminder ? undefined : n.ai && !n.who ? { name: AI_NAME } : person(s, n.who), at: iso(n.createdAt), read: n.read, task: n.taskId ? { id: n.taskId, name: s.tasks[n.taskId]?.name ?? "" } : undefined, sprint_id: n.sprintId }),
      );
    },
  }),
  wsTool({
    name: "list_activity",
    title: "List activity",
    description: "Recent changes to tasks the person can see: who changed what, newest first.",
    kind: "read",
    input: { project: projectArg.optional(), person: personArg.optional(), since: dateArg.optional().describe("From the start of this day, in the workspace's time zone"), limit },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const projects = a.project ? [findProject(s, a.project).id] : s.projects.map((p) => p.id);
      if (!projects.length) return { items: [] };
      const act = schema.activity;
      const rows = await getDb()
        .select({ at: act.at, actor: act.actorId, runId: act.runId, startedBy: schema.aiRuns.startedBy, type: act.type, from: act.from, to: act.to, taskId: act.taskId, name: schema.tasks.name, projectId: schema.tasks.projectId })
        .from(act)
        .innerJoin(schema.tasks, eq(schema.tasks.id, act.taskId))
        .leftJoin(schema.aiRuns, eq(schema.aiRuns.id, act.runId))
        .where(
          and(
            eq(act.workspaceId, ws.ctx.workspaceId),
            inArray(schema.tasks.projectId, projects),
            isNull(schema.tasks.deletedAt),
            a.person ? eq(act.actorId, findPerson(s, a.person).id) : undefined,
            a.since ? gte(act.at, dayStart(a.since, (await ws.now()).timeZone)) : undefined,
          ),
        )
        .orderBy(desc(act.at), desc(act.seq))
        .limit(a.limit ?? 50);
      return { items: rows.map((r) => compact({ at: r.at.toISOString(), by: maker(s, r.actor, r.runId ? { id: r.runId, startedBy: r.startedBy ?? "" } : undefined), task: { id: r.taskId, name: r.name }, project: project(s, r.projectId), change: r.type, from: r.from, to: r.to })) };
    },
  }),
  wsTool({
    name: "list_trash",
    title: "List Trash",
    description: "Deleted tasks and notes the person may restore or delete forever.",
    kind: "read",
    input: { limit, offset },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      return page(await listTrash(getDb(), ws.ctx), a, (t) => compact({ id: t.id, type: t.type, name: t.name, project: project(s, t.projectId), deleted_by: person(s, t.deletedBy), deleted_at: iso(t.deletedAt), project_deleted: t.orphaned || undefined }));
    },
  }),
];
