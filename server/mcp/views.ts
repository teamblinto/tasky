// The shapes tools answer with: names beside ids, and nothing empty, so an
// answer stays short.
import type { Snapshot } from "../snapshot.ts";
import type { Task } from "../../lib/tasks.ts";
import { estimateMinutes, formatDuration } from "../../lib/estimates.ts";
import type { TimeEntry } from "../../lib/timeEntries.ts";
import type { Sprint } from "../../lib/sprints.ts";
import type { NoteView } from "../../lib/notes.ts";
import { richTextToPlain } from "../../lib/richText.ts";
import { AI_NAME, type DetailRun } from "../../lib/taskDetail.ts";
import { statusesOf } from "./find.ts";
import type { Workspace } from "./tool.ts";

/** Without undefined, null, "" and empty lists. */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length))) as Partial<T>;
}

export const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : undefined);
const named = (rows: readonly { id: string; name: string }[], id: string | null | undefined, gone: string) => (id ? { id, name: rows.find((r) => r.id === id)?.name ?? gone } : undefined);
export const person = (s: Snapshot, id: string | null | undefined) => named(s.people, id, "Former or hidden member");
/** Who made something: Claude, for whoever started its run, or a person. */
export const maker = (s: Snapshot, id: string | null | undefined, run?: DetailRun) => (run && !id ? compact({ name: AI_NAME, started_by: person(s, run.startedBy) }) : person(s, id));
export const project = (s: Snapshot, id: string | null | undefined) => named(s.projects, id, "Unknown project");

export function taskView(ws: Workspace, s: Snapshot, t: Task) {
  const status = statusesOf(s, t.projectId).find((x) => x.id === t.status);
  const e = t.estimate as { estimateWork?: number };
  const minutes = e.estimateWork ?? estimateMinutes(t.estimate as Parameters<typeof estimateMinutes>[0]);
  return compact({
    id: t.id,
    name: t.name,
    url: ws.url(`/tasks/${t.id}`),
    project: project(s, t.projectId),
    parent: t.parent && s.tasks[t.parent] ? { id: t.parent, name: s.tasks[t.parent].name } : undefined,
    status: status?.name ?? t.status,
    done: t.status === "done",
    priority: t.priority,
    assignee: person(s, t.assignee),
    manager: person(s, t.pm),
    department: t.dept,
    start: t.start,
    start_time: t.startTime,
    due: t.due,
    due_time: t.time,
    estimate: minutes ? formatDuration(minutes) : undefined,
    manager_estimate: t.pmEstimate,
    repeat: t.repeat,
    sprint: named(s.sprints, t.sprintId, "Unknown sprint"),
    outside_sprint: t.outOfSprint ? named(s.sprints, t.outOfSprint, "Unknown sprint") : undefined,
    completed_on: t.completedAt,
  });
}

export const entryView = (s: Snapshot, e: TimeEntry) =>
  compact({
    id: e.id,
    task: { id: e.taskId, name: s.tasks[e.taskId]?.name ?? "" },
    project: project(s, s.tasks[e.taskId]?.projectId),
    person: person(s, e.who),
    date: e.date,
    start_time: e.time,
    worked: formatDuration(e.workMins ?? e.mins),
    worked_minutes: e.workMins ?? e.mins,
    note: e.note,
    billable: e.billable,
  });

export function sprintView(s: Snapshot, sp: Sprint) {
  const tasks = Object.values(s.tasks).filter((t) => t.sprintId === sp.id);
  return compact({ id: sp.id, name: sp.name, goal: sp.goal, status: sp.status, start: sp.start, end: sp.end, excluded_days: sp.excludedDays, tasks: tasks.length, tasks_done: tasks.filter((t) => t.status === "done").length });
}

export function noteView(ws: Workspace, s: Snapshot, n: NoteView, body: "none" | "preview" | "full" = "preview") {
  const text = body === "none" ? "" : richTextToPlain(n.html).replace(/\s+/g, " ").trim();
  return compact({
    id: n.id,
    kind: n.kind,
    title: n.title || "Untitled note",
    url: ws.url(n.kind === "project" ? `/projects/${n.projectId}/notes/${n.id}` : `/notes/${n.id}`),
    project: project(s, n.projectId),
    pinned: n.pinned || undefined,
    color: n.color,
    shared_by_link: n.shared || undefined,
    author: person(s, n.by),
    updated_at: iso(n.updatedAt),
    ...(body === "full" ? { body_html: n.html } : { preview: text.slice(0, 200) }),
  });
}

/** One page of `rows`. */
export function page<T, V>(rows: readonly T[], a: { limit?: number; offset?: number }, view: (row: T) => V, max = 200) {
  const offset = a.offset ?? 0;
  const limit = Math.min(a.limit ?? 50, max);
  const items = rows.slice(offset, offset + limit).map(view);
  const next = offset + items.length;
  return { total: rows.length, items, ...(next < rows.length ? { next_offset: next } : {}) };
}
