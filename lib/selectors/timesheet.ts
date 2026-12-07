// The Timesheet page's values (feature-inventory B2 §1; the prototype's `ts`
// view model `P0`, TMB:6744-7426): the week, its day headers and capacity
// bars, my rows (tasks with my time this week, then the ones added with
// "Add task"), the day cells and their edit hint, the totals, the "Add task"
// picker and the "Time entries" list. Only the viewer's own time (`who ===
// me`). Pure data over the client's snapshot; ui/time/timesheetValues.ts
// adds the handlers. Field names are the prototype's.
import { formatDate, formatDateRange, formatTime } from "../dateFormat.ts";
import { breakSplit, entryDurationError, entryMinutes, entryTimeRange, parseEntryDuration, type TimeEntry } from "../timeEntries.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import { capacityOf, capBar, durLabel, projectPath, weekOf, type TimeViewsUi } from "./timeViews.ts";
import { taskContext } from "./tasks.ts";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// ---- Typing a duration (B2 §0.4, §1.6) -----------------------------------

/**
 * `Tn` (TMB:477-510): what a duration field keeps as you type. Digits, one
 * "." after a digit (once per number), one ":" after a digit, "h" / "m"
 * after a digit (a space before the unit is dropped) and single spaces;
 * everything else goes.
 */
export function sanitizeDuration(text: unknown): string {
  let s = "";
  let last = "";
  let beforeSpace = "";
  let dot = false;
  for (const ch of String(text || "").split("")) {
    const c = ch.toLowerCase();
    if (/[0-9]/.test(c)) {
      if (last !== "d" && last !== ".") dot = false;
      s += c;
      last = "d";
    } else if (c === "." && last === "d" && !dot) {
      s += c;
      dot = true;
      last = ".";
    } else if (c === ":" && last === "d" && !s.includes(":")) {
      // "1:30" (hours:minutes).
      s += c;
      last = ":";
    } else if ((c === "h" || c === "m") && (last === "d" || (last === " " && beforeSpace === "d"))) {
      s = s.replace(/ $/, "") + c;
      last = "u";
    } else if (c === " " && s && last !== " ") {
      beforeSpace = last;
      s += " ";
      last = " ";
    }
  }
  return s;
}

/** `jE` (TMB:6797-6808): minutes in words, "1 hour 30 minutes", "0 minutes". */
export function durationWords(mins: number): string {
  if (!mins) return "0 minutes";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return (h ? h + (h === 1 ? " hour" : " hours") : "") + (h && m ? " " : "") + (m ? m + (m === 1 ? " minute" : " minutes") : "");
}

export type CellHint = { hint: string; hintFg: string; hintOk: boolean; hintInfo: boolean };

/**
 * The hint under an editing cell (TMB:6940-6947): the format when empty,
 * why it can't be saved (0 is fine: it clears the day), or the time in
 * words, with the break share when it adds to the logged time.
 */
export function cellHint(val: string, work: Snapshot["settings"]["work"], day: string): CellHint {
  const n = parseEntryDuration(val) || 0;
  const err = entryDurationError(val, true);
  const logged = n ? entryMinutes(n, work, day) : 0;
  const typed = !!val.trim();
  return {
    hint: typed ? err || durationWords(n) + (logged > n ? " · " + durLabel(logged) + " including break" : "") : "Type time, like 1h 30m",
    hintFg: err ? "#B45309" : "#374151",
    hintOk: typed && !err,
    hintInfo: !!err,
  };
}

// ---- The page ---------------------------------------------------------------

export type TsDay = {
  iso: string;
  label: string;
  /** On leave that day (the total reads "Leave" when no time is logged). */
  leave: boolean;
  today: boolean;
  labelFg: string;
  labelWeight: number;
  total: string;
  totalFg: string;
  /** "Leave" under the time logged on a leave day; "" otherwise. */
  note: string;
  okW: string;
  overW: string;
  topBorder: string;
  colBg: string;
};

export type TsCell = CellHint & {
  iso: string;
  editing: boolean;
  notEditing: boolean;
  draft: string;
  label: string;
  tip: string;
  fg: string;
  weight: number;
  colBg: string;
  aria: string;
  title: string;
  /** My working minutes that day (break share left out): what the cell edits. */
  work: number;
};

export type TsRow = {
  id: string;
  name: string;
  statusLabel: string;
  project: string;
  statusColor: string;
  statusFill: string;
  cells: TsCell[];
  total: string;
  /** Added with "Add task" and no time of mine this week: it can go again (TMB:7044-7060). */
  removable: boolean;
};

export type TsView = { id: "grid" | "entries"; label: string; onStr: "true" | "false"; bg: string; shadow: string; fg: string; weight: number };
export type TsPickItem = { id: string; name: string; project: string };
export type TsEntry = { id: string; taskId: string; time: string; task: string; project: string; note: string; noteFg: string; dur: string; tip: string; billable: boolean };
export type TsEntryDay = { iso: string; label: string; labelFg: string; total: string; items: TsEntry[] };

export function selectTimesheet(s: Snapshot, tv: TimeViewsUi, today: string) {
  const c = taskContext(s, today);
  const me = s.me.id;
  const work = s.settings.work;
  const cap = capacityOf(s, s.me.id);
  const week = weekOf(today, tv.tsWeek);
  const days = week.days;
  const hideWk = tv.tsHideWk !== false;
  // "Hide weekends" hides the days off in the work schedule.
  const cols = hideWk ? cap.workCols : [0, 1, 2, 3, 4, 5, 6];
  const inWeek = (iso: string) => !!iso && iso >= week.start && iso <= week.end;
  const extra = tv.tsExtra[week.start] ?? [];
  const taskIds = Object.keys(s.tasks);
  const taskOrder = new Map(taskIds.map((id, i) => [id, i]));

  // My entries this week, per task (tasks outside the snapshot drop theirs).
  const mine: Record<string, TimeEntry[]> = {};
  for (const e of Object.values(s.time.entries)) if (e.who === me && inWeek(e.date) && s.tasks[e.taskId]) (mine[e.taskId] ??= []).push(e);

  const statuses = c.statusList();
  const statusById = Object.fromEntries(statuses.map((x) => [x.id, x]));
  const circles = c.circles(statuses);

  // Rows (J0, TMB:6768-6793): my time this week, or added this week; added ones last, each part by name.
  const rowIds = taskIds.filter((id) => !!mine[id] || extra.includes(id));
  rowIds.sort((a, b) => {
    const x = extra.includes(a);
    const y = extra.includes(b);
    if (x !== y) return x ? 1 : -1;
    return s.tasks[a].name.localeCompare(s.tasks[b].name);
  });

  const dayTotals = days.map(() => 0);
  const edit = tv.tsEdit;
  const rows: TsRow[] = rowIds.map((id) => {
    const t = s.tasks[id];
    const circle = circles[t.status] ?? circles.todo;
    let total = 0;
    const cells: TsCell[] = [];
    days.forEach((iso, col) => {
      const list = (mine[id] ?? []).filter((e) => e.date === iso);
      const w = list.reduce((a, e) => a + e.mins, 0);
      // Working time (what's typed in the cell): logged time without the break share.
      const wk = list.reduce((a, e) => a + (e.workMins ?? e.mins), 0);
      dayTotals[col] += w;
      // The row's total is the whole week's, hidden days too.
      total += w;
      if (!cols.includes(col)) return;
      const editing = !!edit && edit.k === id && edit.iso === iso;
      const draft = editing && edit ? edit.val : "";
      const hint: CellHint = editing ? cellHint(draft, work, iso) : { hint: "", hintFg: "#374151", hintOk: false, hintInfo: false };
      cells.push({
        iso,
        editing,
        notEditing: !editing,
        draft,
        ...hint,
        label: w ? durLabel(w) : "—",
        // "1h worked + 8m break": the label includes the break share.
        tip: w ? breakSplit(w, wk) : "",
        fg: w ? "#111827" : "#B8BEC6",
        weight: w ? 500 : 400,
        colBg: cap.offDay(iso) || cap.leave(iso) ? "#F3F4F6" : "#FAFAFB",
        aria: (w ? durLabel(w) + " logged" : "Log time") + " on " + WEEKDAYS[col] + " " + c.dateLabel(iso),
        title: w ? "Add or edit time" : "Log time",
        work: Math.round(wk),
      });
    });
    return {
      id,
      name: t.name,
      statusLabel: statusById[t.status]?.label ?? "",
      project: projectPath(s, t.projectId),
      statusColor: circle[0],
      statusFill: circle[1],
      cells,
      total: total ? durLabel(total) : "—",
      removable: extra.includes(id) && !mine[id],
    };
  });

  // Week total: all seven days, also with days off hidden.
  const weekTotal = dayTotals.reduce((a, n) => a + n, 0);
  const [wkOkW, wkOverW] = capBar(weekTotal, cap.capIn(days));

  const dayHeads: TsDay[] = cols.map((col) => {
    const iso = days[col];
    const isToday = iso === today;
    const [okW, overW] = capBar(dayTotals[col], cap.dayCap(iso));
    const leave = cap.leave(iso);
    const none = leave && !dayTotals[col];
    return {
      iso,
      // No year (the week above shows it), so it fits the column.
      label: WEEKDAYS[col] + ", " + formatDate(iso, c.prefs, { today, year: "never" }),
      leave,
      today: isToday,
      labelFg: isToday ? "#0060AD" : "#6B7280",
      labelWeight: isToday ? 600 : 400,
      // On leave: "Leave", or the time logged anyway with "Leave" under it.
      total: none ? "Leave" : durLabel(dayTotals[col]),
      totalFg: none ? "#6B7280" : "#111827",
      note: leave && !none ? "Leave" : "",
      okW,
      overW,
      topBorder: isToday ? "#0091FF" : "transparent",
      colBg: cap.offDay(iso) || leave ? "#F7F8F9" : "#FFFFFF",
    };
  });

  // The picker (I4, TMB:7085-7095): my tasks (unassigned count) and the ones I manage, open, not a row yet; in task order.
  const q = (tv.tsPickQ || "").trim().toLowerCase();
  const isMine = (id: string) => (s.tasks[id].assignee || me) === me;
  const pickItems: TsPickItem[] = taskIds
    .filter((id) => {
      const t = s.tasks[id];
      return (isMine(id) || t.pm === me) && t.status !== "done" && !rowIds.includes(id) && (!q || (t.name + " " + c.projectName(t.projectId)).toLowerCase().includes(q));
    })
    .map((id) => ({ id, name: s.tasks[id].name, project: (c.projectName(s.tasks[id].projectId) || "No project") + (!isMine(id) ? " · You manage" : "") }));

  // Time entries (ff, TMB:7105-7187): newest day first, latest entry first (ties in task order).
  const all = Object.values(s.time.entries).filter((e) => e.who === me && inWeek(e.date) && s.tasks[e.taskId]);
  let entryDays: TsEntryDay[] = [...days]
    .reverse()
    .map((iso) => {
      const list = all
        .filter((e) => e.date === iso)
        .sort((a, b) => (taskOrder.get(a.taskId) ?? 0) - (taskOrder.get(b.taskId) ?? 0))
        .sort((a, b) => ((b.time || "") < (a.time || "") ? -1 : (a.time || "") < (b.time || "") ? 1 : 0));
      const isToday = iso === today;
      return {
        iso,
        // No year: the week above shows it.
        label: WEEKDAYS[days.indexOf(iso)] + ", " + formatDate(iso, c.prefs, { today, year: "never" }) + (isToday ? " · Today" : ""),
        labelFg: isToday ? "#0060AD" : "#111827",
        total: durLabel(list.reduce((a, e) => a + e.mins, 0)) + (cap.leave(iso) ? " · Leave" : ""),
        items: list.map((e) => {
          const t = s.tasks[e.taskId];
          return {
            id: e.id,
            taskId: e.taskId,
            // Start–end ("10:00–11:30 am"), as in Log time's entry list.
            time: e.time ? entryTimeRange(e.time, e.mins, c.prefs) || formatTime(e.time, c.prefs) : "—",
            task: t.name,
            project: c.projectName(t.projectId) || "No project",
            note: e.note || "No note",
            noteFg: e.note ? "#374151" : "#9CA3AF",
            dur: durLabel(e.mins),
            tip: breakSplit(e.mins, e.workMins),
            billable: e.billable === true,
          };
        }),
      };
    })
    .filter((d) => d.items.length > 0);
  // Days off hide with "Hide weekends" (the work schedule's, not just Sat / Sun).
  const before = entryDays.length;
  if (hideWk) entryDays = entryDays.filter((d) => !cap.offDay(d.iso));
  const hiddenDays = before - entryDays.length;

  const view = tv.tsView || "grid";
  const views: TsView[] = (
    [
      ["grid", "Timesheet"],
      ["entries", "Time entries"],
    ] as const
  ).map(([id, label]) => {
    const on = view === id;
    return { id, label, onStr: on ? "true" : "false", bg: on ? "#FFFFFF" : "transparent", shadow: on ? "0 1px 2px rgba(17, 24, 39, 0.08)" : "none", fg: on ? "#111827" : "#6B7280", weight: on ? 600 : 500 };
  });

  return {
    weekStart: week.start,
    rangeLabel: formatDateRange(week.start, week.end, c.prefs, { utc: true, today }),
    notThisWeek: !!tv.tsWeek,
    weekTotal: durLabel(weekTotal),
    wkOkW,
    wkOverW,
    // The task column keeps a floor and day columns give a little; past that the table scrolls sideways (minW).
    cols: "minmax(180px, 1fr) repeat(" + cols.length + ", minmax(84px, " + (hideWk ? "120px" : "100px") + ")) 112px",
    minW: 180 + cols.length * 84 + 112 + "px",
    days: dayHeads,
    rows,
    empty: !rows.length,
    hideWkStr: (hideWk ? "true" : "false") as "true" | "false",
    swBg: hideWk ? "#0091FF" : "#D1D5DB",
    swJustify: hideWk ? "flex-end" : "flex-start",
    views,
    gridView: view === "grid",
    entriesView: view === "entries",
    entryDays,
    noEntries: !entryDays.length,
    noEntriesText: hiddenDays ? "This week's time entries are on hidden days off. Turn off Hide weekends to see them." : "No time entries this week.",
    pickQuery: tv.tsPickQ || "",
    pickItems,
    pickEmpty: !pickItems.length,
  };
}

export type TimesheetData = ReturnType<typeof selectTimesheet>;
