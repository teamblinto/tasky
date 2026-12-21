// The Sprints page's values (prototype model/sprints.js scopedSprintVals for
// the workspace page, allSprintsVals): the sprints with the tasks of every
// project the caller can open, each person's load against their own time,
// out-of-sprint work, the overview's counts and outcomes, and the backlog.
// Pure data over the client's snapshot; ui/sprints/sprintValues.ts adds the
// handlers.
import { formatDate, formatDateRange, type DateFormatPrefs } from "../dateFormat.ts";
import { formatDuration } from "../estimates.ts";
import { personalOf, workScheduleOf } from "../settings.ts";
import {
  canSetLeave,
  addDays,
  endAfterWorkDays,
  hoursOf,
  isIso,
  isOutcomeOf,
  isOutOfSprint,
  newSprintDraft,
  outcomeTree,
  personTime,
  plannedLevel,
  plannedLimits,
  sprintCounts,
  sprintDaysOf,
  sprintDraftError,
  sprintsOf,
  SPRINT_STATUS,
  workDates,
  workDaysBetween,
  workDaysOf,
  taskEstimate,
  managerEstimate,
  normalizeExcluded,
  type DeptCount,
  type PlanLimits,
  type SprintDraft,
  type SprintStatus,
} from "../sprints.ts";
import { projectStatuses, type Task } from "../tasks.ts";
import type { Snapshot } from "../../server/snapshot.ts";

export type SprintPerson = { uid: string; name: string; ini: string; photo: string };

export type SprintTaskRow = {
  id: string;
  name: string;
  parentName: string;
  projectId: string;
  projectName: string;
  statusLabel: string;
  statusColor: string;
  done: boolean;
  priority: string;
  dept: string;
  assignee: SprintPerson;
  estimate: number;
  estLabel: string;
  due: string;
  dueIso: string;
  dueLabel: string;
  status: string;
  pmUid: string;
  pmEstimate: number;
  overdue: boolean;
  sprintId: string;
  canMove: boolean;
};

export type PersonLoad = SprintPerson & {
  dept: string;
  planned: number;
  plannedLabel: string;
  completed: number;
  member: boolean;
  tasks: number;
  pct: number;
  level: "" | "over" | "under";
  capacity: number;
  capLabel: string;
  days: number;
  totalDays: number;
  freeMins: number;
  /** The sprint's working days, and those of them they're on leave. */
  dates: string[];
  leave: string[];
  /** Whether the viewer may change their leave (their own, or an owner's or manager's). */
  canSetLeave: boolean;
};

/** An outcome or step as shown (a task that is gone keeps its recorded name and status, without a link). */
export type OutcomeRow = Partial<SprintTaskRow> & { id: string; name: string; status: string; statusLabel: string; dueIso: string; dueLabel: string; assignee: SprintPerson; gone?: boolean };
export type Outcome = OutcomeRow & { steps: OutcomeRow[]; stepsTotal: number; stepsDone: number };
export type DeptView = Omit<DeptCount, "people"> & { people: (SprintPerson & { total: number; done: number })[] };
export type SprintStats = {
  total: number;
  done: number;
  out: number | null;
  outDone: number | null;
  sprintDepts: DeptView[] | null;
  outDepts: DeptView[] | null;
  outcomes: Outcome[] | null;
};

export type SprintRow = {
  id: string;
  name: string;
  goal: string;
  start: string;
  end: string;
  /** Days left out of the sprint (no working day, no capacity). */
  excludedDays: string[];
  /** Working days, excluded days not counted. */
  days: number;
  status: SprintStatus;
  statusLabel: string;
  statusBg: string;
  statusFg: string;
  isActive: boolean;
  isPlanned: boolean;
  isDone: boolean;
  rangeLabel: string;
  tasks: SprintTaskRow[];
  total: number;
  doneCount: number;
  pct: number;
  estLabel: string;
  hasEstimates: boolean;
  stats: SprintStats;
  limits: PlanLimits;
  load: PersonLoad[];
  outOfSprint: SprintTaskRow[];
  outLoad: PersonLoad[];
  overCount: number;
  unfinished: number;
  canStart: boolean;
  startBlocked: boolean;
};

export type SprintsData = {
  canManage: boolean;
  sprints: SprintRow[];
  open: SprintRow[];
  completed: SprintRow[];
  backlog: SprintTaskRow[];
  hasActive: boolean;
  sprintDays: number;
  people: SprintPerson[];
  me: string;
  isOwner: boolean;
  datePrefs: DateFormatPrefs & { today: string };
  newDraft: () => { name: string; goal: string; start: string; days: number };
  draftError: (draft: SprintDraft) => string;
  endFor: (start: string, days: number, excluded?: readonly string[]) => string;
  daysFor: (start: string, end: string, excluded?: readonly string[]) => number;
  /** Whether `iso` is a working day (Settings → Work schedule): only those can be excluded. */
  isWorkDay: (iso: string) => boolean;
  /** Excluded days kept for a draft's dates (normalizeExcluded). */
  excludedFor: (days: readonly string[], start: string, end: string) => string[];
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((s) => s[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

/** The workspace Sprints page (`/sprints`) for the caller, on `today`. */
export function selectSprints(snap: Snapshot, today: string): SprintsData {
  const me = snap.me.id;
  const role = snap.membership.role;
  const settings = snap.wsSettings;
  const wd = workDaysOf(settings);
  const work = workScheduleOf(settings);
  const own = personalOf(snap.membership.profile);
  const prefs = { dateFmt: own.dateFmt, time24: own.time24 };
  const canManage = role === "owner" || role === "manager";
  const tasks = snap.tasks;
  const sprints = sprintsOf(snap.sprints);
  const ids = new Set(sprints.map((s) => s.id));
  const places = { workspaceStatuses: snap.workspace.statuses, spaces: snap.spaces, folders: snap.folders, projects: snap.projects };
  const projectById = new Map(snap.projects.map((p) => [p.id, p]));
  const statusCache = new Map<string, { id: string; name: string; color: string }[]>();
  const statusOf = (projectId: string, id: string) => {
    if (!statusCache.has(projectId)) statusCache.set(projectId, projectStatuses(places, projectId));
    return statusCache.get(projectId)!.find((s) => s.id === id) || { name: id || "To Do", color: "#9CA3AF" };
  };
  const personOf = (uid: string): SprintPerson => {
    const p = snap.people.find((x) => x.id === uid);
    const name = p?.name || p?.email || (uid ? "Former member" : "Unassigned");
    return { uid, name, ini: initials(name), photo: p?.image || "" };
  };

  // Every task the snapshot holds is in a project the caller can open (scoped on the server).
  const scoped = Object.values(tasks).filter((t) => projectById.has(t.projectId));

  const row = (task: Task): SprintTaskRow => {
    const st = statusOf(task.projectId, task.status);
    const parent = task.parent ? tasks[task.parent] : undefined;
    const est = taskEstimate(task);
    const pmOther = !!task.pm && task.pm !== task.assignee;
    return {
      id: task.id,
      name: task.name || "Untitled task",
      parentName: parent ? parent.name : "",
      projectId: task.projectId,
      projectName: projectById.get(task.projectId)?.name ?? "",
      statusLabel: st.name,
      statusColor: st.color || "#9CA3AF",
      done: task.status === "done",
      priority: task.priority || "",
      dept: task.dept || "",
      assignee: personOf(task.assignee),
      estimate: est,
      // Exactly as the task's details show it ("22m 30s"); totals are rounded to the minute (hoursOf).
      estLabel: formatDuration(est),
      due: task.due ? formatDate(task.due, prefs) : "",
      dueIso: task.due || "",
      // As the task lists show it: "Today", "Tomorrow" or the date (without the time).
      dueLabel: task.due ? (task.due === today ? "Today" : task.due === addDays(today, 1) ? "Tomorrow" : formatDate(task.due, prefs)) : "",
      status: task.status || "todo",
      pmUid: pmOther ? task.pm : "",
      pmEstimate: pmOther ? managerEstimate(task, work, today) : 0,
      overdue: !!task.due && task.due < today && task.status !== "done",
      sprintId: task.sprintId && ids.has(task.sprintId) ? task.sprintId : "",
      // Anyone who can open a task edits it (security.md §5 "Task: edit … sprint": proj).
      canMove: true,
    };
  };
  const byPlan = (a: SprintTaskRow, b: SprintTaskRow) => Number(a.done) - Number(b.done) || a.name.localeCompare(b.name);
  const hasActive = sprints.some((x) => x.status === "active");

  // Everyone who works here: the members, and the guests with their own hours (sprints.js:311-313).
  const ownMinutes = (uid: string) => snap.sprintTime.ownMinutes[uid] ?? null;
  const members = snap.people.filter((p) => p.id && (p.role !== "guest" || ownMinutes(p.id) !== null));
  const limits = plannedLimits(settings);

  /** sprints.js loadOf: each person's planned, completed and capacity on `dates`. `done`: a completed sprint (nobody is under). */
  const loadOf = (entries: readonly Task[], dates: string[], done = false): PersonLoad[] => {
    const loadBy = new Map(members.map((p) => [p.id, { planned: 0, completed: 0, tasks: 0 }]));
    const add = (uid: string, key: "planned" | "completed" | "tasks", mins: number) => {
      if (!uid) return;
      if (!loadBy.has(uid)) loadBy.set(uid, { planned: 0, completed: 0, tasks: 0 });
      loadBy.get(uid)![key] += mins || 0;
    };
    for (const task of entries) {
      if (task.assignee) {
        add(task.assignee, "planned", taskEstimate(task));
        if (task.status === "done") add(task.assignee, "completed", taskEstimate(task));
        add(task.assignee, "tasks", 1);
      }
      if (task.pm && task.pm !== task.assignee) {
        add(task.pm, "planned", managerEstimate(task, work, today));
        if (task.status === "done") add(task.pm, "completed", managerEstimate(task, work, today));
      }
    }
    return [...loadBy.entries()]
      .map(([uid, v]) => {
        const p = personOf(uid);
        const off = snap.sprintTime.daysOff[uid] ?? [];
        const time = personTime(work, ownMinutes(uid), off, dates);
        const capacity = time.mins;
        const level = dates.length ? plannedLevel(limits, v.planned, capacity) : "";
        return {
          ...p,
          dept: snap.people.find((m) => m.id === uid)?.dept || "",
          planned: v.planned,
          plannedLabel: hoursOf(v.planned),
          completed: v.completed,
          member: members.some((m) => m.id === uid),
          tasks: v.tasks,
          pct: capacity ? Math.round((v.planned / capacity) * 100) : 0,
          // A completed sprint's people aren't under: its unfinished work has moved on.
          level: done && level === "under" ? "" : level,
          capacity,
          capLabel: hoursOf(capacity),
          days: time.days,
          totalDays: dates.length,
          dates,
          leave: dates.filter((d) => off.includes(d)),
          canSetLeave: canSetLeave(snap.membership.role, snap.me.id, uid),
          freeMins: Math.max(0, (capacity * limits.max) / 100 - v.planned),
        } satisfies PersonLoad;
      })
      .sort((a, b) => b.planned - a.planned || a.name.localeCompare(b.name));
  };

  const withPeople = (depts: DeptCount[] | null | undefined): DeptView[] | null =>
    depts ? depts.map((d) => ({ ...d, people: (d.people || []).map((p) => ({ ...personOf(p.uid), ...p })) })) : null;

  const sprintRows: SprintRow[] = sprints.map((sp) => {
    // A completed sprint shows its tasks as they were then, wherever they are now.
    const isDone = sp.status === "done";
    const tasksThen = (outTasks: boolean) =>
      scoped.flatMap((t) => {
        const r = t.sprints?.find((x) => x.id === sp.id);
        if (!r) return (outTasks ? isOutOfSprint(t, sp, ids) : t.sprintId === sp.id) ? [t] : [];
        return r.out === outTasks ? [{ ...t, sprintId: outTasks ? "" : sp.id, status: r.status }] : [];
      });
    const inSprint = isDone ? tasksThen(false) : scoped.filter((t) => t.sprintId === sp.id);
    const asRow = (t: Task) => (isDone ? { ...row(t), overdue: false } : row(t));
    const rows = inSprint.map(asRow).sort(byPlan);
    const excludedDays = sp.excludedDays ?? [];
    const dates = workDates(sp.start, sp.end, wd, excludedDays);
    const load = loadOf(inSprint, dates, isDone);
    const out = isDone ? tasksThen(true) : scoped.filter((t) => isOutOfSprint(t, sp, ids));
    const doneCount = rows.filter((r) => r.done).length;
    const est = rows.reduce((sum, r) => sum + r.estimate, 0);
    const st = SPRINT_STATUS[sp.status] || SPRINT_STATUS.planned;
    // A completed sprint's own record counts every project's tasks: the owner's only (security.md F21).
    const rec = sp.status === "done" && sp.doneStats ? sp.doneStats : null;
    const total = rec ? rec.total : rows.length;
    const doneN = rec ? rec.done : doneCount;
    const now = sprintCounts(inSprint, out);
    const byId = new Map(rows.map((x) => [x.id, x]));
    const asWas = (o: { id: string; name: string; status: string }): OutcomeRow => {
      const task = tasks[o.id];
      if (!task || !projectById.has(task.projectId)) {
        return { id: o.id, name: o.name, status: o.status, statusLabel: "", projectName: "", assignee: personOf(""), dueIso: "", dueLabel: "", gone: true };
      }
      const s = statusOf(task.projectId, o.status);
      return { ...row(task), status: o.status, statusLabel: s.name, statusColor: s.color || "#9CA3AF", done: o.status === "done", overdue: false };
    };
    const recorded = rec?.outcomes;
    const live = outcomeTree(
      inSprint.filter((t) => isOutcomeOf(t, sp.id, tasks)).map((t) => t.id),
      inSprint.map((t) => t.id),
      tasks,
    );
    const outcomes: (OutcomeRow & { steps: OutcomeRow[] })[] = recorded
      ? recorded.map((o) => ({ ...asWas(o), steps: o.steps.map(asWas) }))
      : live.map((o) => ({ ...byId.get(o.id)!, steps: o.steps.map((s) => byId.get(s)!) }));
    const stats: SprintStats = rec
      ? {
          total,
          done: doneN,
          out: rec.out ?? null,
          outDone: rec.outDone ?? null,
          sprintDepts: withPeople(rec.sprintDepts ?? (now.total === total ? now.sprintDepts : null)),
          outDepts: withPeople(rec.outDepts),
          outcomes: null,
        }
      : { ...now, sprintDepts: withPeople(now.sprintDepts), outDepts: withPeople(now.outDepts), outcomes: null };
    // A sprint completed before outcomes were recorded may have had others.
    stats.outcomes =
      rec && !recorded && !outcomes.length
        ? null
        : outcomes
            // A task without steps is its own step; one in review counts as done.
            .map((o) => {
              const steps = o.steps.length ? o.steps : [o];
              const stepsDone = steps.filter((x) => x.status === "done" || x.status === "review").length;
              return { ...o, stepsTotal: steps.length, stepsDone };
            })
            .sort((a, b) => (a.dueIso || "9").localeCompare(b.dueIso || "9") || a.name.localeCompare(b.name));
    return {
      id: sp.id,
      name: sp.name,
      goal: sp.goal || "",
      start: sp.start,
      end: sp.end,
      excludedDays,
      days: dates.length,
      status: sp.status,
      statusLabel: st.label,
      statusBg: st.bg,
      statusFg: st.fg,
      isActive: sp.status === "active",
      isPlanned: sp.status === "planned",
      isDone: sp.status === "done",
      rangeLabel: isIso(sp.start) && isIso(sp.end) ? formatDateRange(sp.start, sp.end, prefs) : "No dates",
      tasks: rows,
      total,
      doneCount: doneN,
      pct: total ? Math.round((doneN / total) * 100) : 0,
      estLabel: hoursOf(est),
      hasEstimates: est > 0,
      stats,
      limits,
      load,
      outOfSprint: out.map(asRow).sort(byPlan),
      // Only the people with out-of-sprint work.
      outLoad: loadOf(out, dates)
        .filter((p) => p.planned > 0 || p.tasks > 0)
        .map((p) => ({ ...p, member: true })),
      overCount: load.filter((p) => p.level === "over").length,
      unfinished: rows.filter((r) => !r.done).length,
      canStart: canManage && sp.status === "planned" && !hasActive,
      startBlocked: sp.status === "planned" && hasActive,
    };
  });

  const backlog = scoped
    .filter((t) => t.status !== "done" && !(t.sprintId && ids.has(t.sprintId)))
    .map(row)
    .sort((a, b) => a.name.localeCompare(b.name));

  const people = new Map<string, SprintPerson>();
  for (const r of [...sprintRows.flatMap((s) => [...s.tasks, ...s.outOfSprint]), ...backlog]) {
    const key = r.assignee.uid || "";
    if (!people.has(key)) people.set(key, r.assignee);
  }

  return {
    canManage,
    sprints: sprintRows,
    open: sprintRows.filter((s) => !s.isDone),
    completed: sprintRows.filter((s) => s.isDone),
    backlog,
    hasActive,
    sprintDays: sprintDaysOf(settings),
    people: [...people.values()].sort((a, b) => (!a.uid ? 1 : !b.uid ? -1 : a.name.localeCompare(b.name))),
    me,
    // The overview (the sprint's stats) is the owner's.
    isOwner: role === "owner",
    datePrefs: { ...prefs, today },
    newDraft: () => newSprintDraft(snap.sprints, settings, today),
    draftError: (draft) => sprintDraftError(draft, wd),
    endFor: (start, days, excluded) => (isIso(start) ? endAfterWorkDays(start, Math.max(1, days || 1), wd, excluded) : ""),
    daysFor: (start, end, excluded) => workDaysBetween(start, end, wd, excluded),
    isWorkDay: (iso) => workDaysBetween(iso, iso, wd) === 1,
    excludedFor: (days, start, end) => normalizeExcluded(days, start, end, wd),
  };
}
