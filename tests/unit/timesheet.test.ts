// Phase 11: the Timesheet selector (lib/selectors/timesheet.ts) and its
// handlers (ui/time/timesheetValues.ts) on a small hand-made snapshot,
// against the prototype's documented behaviour (feature-inventory B2 §1).
// Selector parity on the seed: parity/selectors/timeCases-timesheet.ts.
import { describe, expect, it, vi } from "vitest";
import { cellHint, durationWords, sanitizeDuration, selectTimesheet } from "@/lib/selectors/timesheet";
import { capBar, TIME_VIEWS_UI, type TimeViewsUi } from "@/lib/selectors/timeViews";
import type { TimeEntry } from "@/lib/timeEntries";
import type { Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";
import { timesheetValues } from "@/ui/time/timesheetValues";
import type { TimeViewDeps } from "@/ui/time/viewDeps";

const TODAY = "2026-12-02"; // a Wednesday: the week is Mon Nov 30 – Sun Dec 6
const WORK = { workStart: "09:00", workEnd: "18:00", breakDuration: "1h" }; // 9h day, 1h break: 8h work logs as 9h

const task = (id: string, name: string, over: Partial<Task> = {}): Task => ({
  id,
  projectId: "p1",
  parent: "",
  name,
  status: "todo",
  priority: "Normal",
  assignee: "me",
  pm: "",
  dept: "",
  due: "",
  start: "",
  startTime: "",
  time: "",
  estimate: {},
  repeat: null,
  sprintId: "",
  outOfSprint: "",
  outcome: null,
  completedAt: "",
  ...over,
});
const entry = (id: string, taskId: string, date: string, time: string, workMins: number, mins: number, over: Partial<TimeEntry> = {}): TimeEntry => ({
  id,
  taskId,
  who: "me",
  date,
  time,
  workMins,
  mins,
  note: "",
  billable: false,
  ...over,
});

function snap(entries: TimeEntry[] = ENTRIES): Snapshot {
  const tasks = Object.fromEntries(TASKS.map((t) => [t.id, t]));
  return {
    me: { id: "me", name: "Me", email: "me@x.test", image: null },
    membership: { role: "member", title: "", dept: "", profile: {}, prefs: {}, priorityOrder: [], timer: null },
    workspace: { id: "w", slug: "w", name: "W", company: "", statuses: null, ownerId: "o", logo: "" },
    settings: { defPrio: "Normal", depts: [], subtaskLevels: null, work: WORK },
    wsSettings: { workDays: [1, 2, 3, 4, 5], billableDefault: false },
    people: [{ id: "me", name: "Me", email: "me@x.test", image: null }],
    spaces: [{ id: "s1", name: "Studio", position: 0, statuses: null }],
    folders: [],
    projects: [{ id: "p1", spaceId: "s1", folderId: null, name: "Website", position: 0, statuses: null }],
    tasks,
    time: { entries: Object.fromEntries(entries.map((e) => [e.id, e])), pmEstimates: {} },
  } as unknown as Snapshot;
}

const TASKS = [
  task("t1", "Beta", { status: "progress" }),
  task("t2", "Alpha"),
  task("t3", "Zed", { assignee: "other", pm: "me" }),
  task("t4", "Finished", { status: "done" }),
  task("t5", "Theirs", { assignee: "other", pm: "other" }),
  task("t6", "Unassigned", { assignee: "", projectId: "" }),
  task("t7", "Managed two", { assignee: "other", pm: "me" }),
];
const ENTRIES = [
  entry("e1", "t1", "2026-11-30", "09:00", 120, 135, { note: "Design", billable: true }),
  entry("e2", "t1", "2026-11-30", "13:00", 60, 68),
  entry("e3", "t2", "2026-12-05", "10:00", 60, 60), // Saturday: a day off
  entry("e4", "t1", "2026-12-01", "10:00", 60, 68, { who: "other" }), // someone else's
  entry("e5", "t5", "2026-11-23", "10:00", 60, 68), // last week
];
const tv = (over: Partial<TimeViewsUi> = {}): TimeViewsUi => ({ ...TIME_VIEWS_UI, tsExtra: { "2026-11-30": ["t3", "t1"] }, ...over });

describe("typing a duration (Tn, jE, the cell hint)", () => {
  it("sanitizeDuration keeps digits, one dot per number, one colon, units after a digit and single spaces", () => {
    expect(sanitizeDuration("1h 30m")).toBe("1h 30m");
    expect(sanitizeDuration("1 h")).toBe("1h");
    expect(sanitizeDuration("1  h")).toBe("1h");
    expect(sanitizeDuration("  1h")).toBe("1h");
    expect(sanitizeDuration("1.5.5h")).toBe("1.55h");
    expect(sanitizeDuration("1:30:00")).toBe("1:3000");
    expect(sanitizeDuration("1H 30M")).toBe("1h 30m");
    expect(sanitizeDuration("abc")).toBe("");
    expect(sanitizeDuration("h1")).toBe("1");
    expect(sanitizeDuration(".5")).toBe("5");
    expect(sanitizeDuration(null)).toBe("");
  });
  it("durationWords", () => {
    expect(durationWords(0)).toBe("0 minutes");
    expect(durationWords(1)).toBe("1 minute");
    expect(durationWords(60)).toBe("1 hour");
    expect(durationWords(90)).toBe("1 hour 30 minutes");
    expect(durationWords(125)).toBe("2 hours 5 minutes");
  });
  it("the hint: format when empty, the error, or words with the break share", () => {
    expect(cellHint("", WORK, "2026-11-30")).toEqual({ hint: "Type time, like 1h 30m", hintFg: "#374151", hintOk: false, hintInfo: false });
    expect(cellHint("2h", WORK, "2026-11-30")).toEqual({ hint: "2 hours · 2h 15m including break", hintFg: "#374151", hintOk: true, hintInfo: false });
    expect(cellHint("0", WORK, "2026-11-30")).toMatchObject({ hint: "0 minutes", hintOk: true });
    expect(cellHint("x", WORK, "2026-11-30")).toEqual({ hint: "Try a format like 1h 30m, 45m or 1:30.", hintFg: "#B45309", hintOk: false, hintInfo: true });
    expect(cellHint("25h", WORK, "2026-11-30").hintInfo).toBe(true);
    // No break: no "including break".
    expect(cellHint("2h", { workStart: "09:00", workEnd: "17:00" }, "2026-11-30").hint).toBe("2 hours");
  });
});

describe("selectTimesheet", () => {
  it("the week, its label and the switches", () => {
    const v = selectTimesheet(snap(), tv(), TODAY);
    expect(v.weekStart).toBe("2026-11-30");
    expect(v.rangeLabel).toBe("Nov 30 – Dec 6");
    expect(v.notThisWeek).toBe(false);
    expect(selectTimesheet(snap(), tv({ tsWeek: -1 }), TODAY)).toMatchObject({ weekStart: "2026-11-23", notThisWeek: true });
    expect(v).toMatchObject({ hideWkStr: "true", swBg: "#0091FF", swJustify: "flex-end", gridView: true, entriesView: false });
    expect(v.cols).toBe("minmax(180px, 1fr) repeat(5, minmax(84px, 120px)) 112px");
    expect(v.minW).toBe("712px");
    const all = selectTimesheet(snap(), tv({ tsHideWk: false, tsView: "entries" }), TODAY);
    expect(all.cols).toBe("minmax(180px, 1fr) repeat(7, minmax(84px, 100px)) 112px");
    expect(all).toMatchObject({ hideWkStr: "false", swBg: "#D1D5DB", gridView: false, entriesView: true });
    expect(all.views.map((x) => [x.label, x.onStr, x.weight])).toEqual([
      ["Timesheet", "false", 500],
      ["Time entries", "true", 600],
    ]);
  });

  it("rows: my time this week, then the added ones last; each part by name", () => {
    const v = selectTimesheet(snap(), tv(), TODAY);
    // t1 has time but was also added: the prototype puts it with the added rows.
    expect(v.rows.map((r) => r.id)).toEqual(["t2", "t1", "t3"]);
    expect(v.empty).toBe(false);
    const r1 = v.rows[1];
    expect(r1).toMatchObject({ name: "Beta", statusLabel: "In Progress", project: "Studio / Website", total: "3h 23m", removable: false });
    // Added, no time this week: it can go again.
    expect(v.rows[2]).toMatchObject({ id: "t3", total: "—", removable: true });
    // Without the added rows only the logged ones show.
    expect(selectTimesheet(snap(), tv({ tsExtra: {} }), TODAY).rows.map((r) => r.id)).toEqual(["t2", "t1"]);
    // Nothing this week: the empty state.
    expect(selectTimesheet(snap(), tv({ tsExtra: {}, tsWeek: 2 }), TODAY)).toMatchObject({ rows: [], empty: true });
  });

  it("cells: label with the break share, the split tip, aria, colours; hidden days still count in totals", () => {
    const v = selectTimesheet(snap(), tv(), TODAY);
    const beta = v.rows.find((r) => r.id === "t1")!;
    expect(beta.cells.map((c) => c.iso)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(beta.cells[0]).toMatchObject({ label: "3h 23m", tip: "3h worked + 23m break", fg: "#111827", weight: 500, colBg: "#FAFAFB", aria: "3h 23m logged on Mon Nov 30", title: "Add or edit time", work: 180, editing: false, notEditing: true });
    // Someone else's time on Tuesday doesn't show.
    expect(beta.cells[1]).toMatchObject({ label: "—", tip: "", fg: "#B8BEC6", weight: 400, aria: "Log time on Tue Dec 1", title: "Log time" });
    expect(beta.cells[2].aria).toBe("Log time on Wed Today");
    // Alpha's time is on Saturday (hidden): no cell shows it, the row total does.
    const alpha = v.rows.find((r) => r.id === "t2")!;
    expect(alpha.cells.every((c) => c.label === "—")).toBe(true);
    expect(alpha.total).toBe("1h");
    // Shown with weekends: the off day's cell is grey.
    const open = selectTimesheet(snap(), tv({ tsHideWk: false }), TODAY).rows.find((r) => r.id === "t2")!;
    expect(open.cells[5]).toMatchObject({ iso: "2026-12-05", label: "1h", colBg: "#F3F4F6" });
  });

  it("day headers and the week total use capBar against the day and week capacity", () => {
    const v = selectTimesheet(snap(), tv(), TODAY);
    expect(v.days[0]).toMatchObject({ label: "Mon, Nov 30", today: false, labelFg: "#6B7280", total: "3h 23m", colBg: "#FFFFFF", topBorder: "transparent" });
    expect([v.days[0].okW, v.days[0].overW]).toEqual(capBar(203, 540));
    expect(v.days[2]).toMatchObject({ label: "Wed, Dec 2", today: true, labelFg: "#0060AD", labelWeight: 600, topBorder: "#0091FF", total: "0h", okW: "0%", overW: "0%" });
    // All seven days, Saturday too (hidden).
    expect(v.weekTotal).toBe("4h 23m");
    expect([v.wkOkW, v.wkOverW]).toEqual(capBar(263, 540 * 5));
    // A day off with time: a full bar.
    const sat = selectTimesheet(snap(), tv({ tsHideWk: false }), TODAY).days[5];
    expect(sat).toMatchObject({ colBg: "#F7F8F9", okW: "100%", overW: "0%" });
  });

  it("the cell being edited: its draft and hint", () => {
    const v = selectTimesheet(snap(), tv({ tsEdit: { k: "t1", iso: "2026-11-30", val: "2h" } }), TODAY);
    const c = v.rows.find((r) => r.id === "t1")!.cells[0];
    expect(c).toMatchObject({ editing: true, notEditing: false, draft: "2h", hint: "2 hours · 2h 15m including break", hintOk: true, hintInfo: false });
    expect(v.rows.find((r) => r.id === "t1")!.cells[1]).toMatchObject({ editing: false, hint: "" });
  });

  it("the picker: my open tasks and the ones I manage, not rows yet, in task order, filtered by name and project", () => {
    const v = selectTimesheet(snap(), tv(), TODAY);
    expect(v.pickItems).toEqual([
      { id: "t6", name: "Unassigned", project: "No project" },
      { id: "t7", name: "Managed two", project: "Website · You manage" },
    ]);
    expect(v.pickEmpty).toBe(false);
    // Not added this week: t3 is offered (I manage it).
    expect(selectTimesheet(snap(), tv({ tsExtra: {} }), TODAY).pickItems.map((x) => x.id)).toEqual(["t3", "t6", "t7"]);
    expect(selectTimesheet(snap(), tv({ tsPickQ: " WEBSITE " }), TODAY).pickItems.map((x) => x.id)).toEqual(["t7"]);
    expect(selectTimesheet(snap(), tv({ tsPickQ: "unass" }), TODAY).pickItems.map((x) => x.id)).toEqual(["t6"]);
    expect(selectTimesheet(snap(), tv({ tsPickQ: "zzz" }), TODAY)).toMatchObject({ pickItems: [], pickEmpty: true, pickQuery: "zzz" });
  });

  it("time entries: newest day first, latest entry first; days off hide with Hide weekends", () => {
    const v = selectTimesheet(snap(), tv({ tsView: "entries" }), TODAY);
    expect(v.entryDays.map((d) => d.iso)).toEqual(["2026-11-30"]);
    expect(v.entryDays[0]).toMatchObject({ label: "Mon, Nov 30", labelFg: "#111827", total: "3h 23m" });
    expect(v.entryDays[0].items).toEqual([
      { id: "e2", taskId: "t1", time: "1:00–2:08 pm", task: "Beta", project: "Website", note: "No note", noteFg: "#9CA3AF", dur: "1h 8m", tip: "1h worked + 8m break", billable: false },
      { id: "e1", taskId: "t1", time: "9:00–11:15 am", task: "Beta", project: "Website", note: "Design", noteFg: "#374151", dur: "2h 15m", tip: "2h worked + 15m break", billable: true },
    ]);
    expect(v.noEntries).toBe(false);
    const all = selectTimesheet(snap(), tv({ tsView: "entries", tsHideWk: false }), TODAY);
    expect(all.entryDays.map((d) => d.iso)).toEqual(["2026-12-05", "2026-11-30"]);
    // Today's header.
    const today = selectTimesheet(snap([entry("x", "t2", TODAY, "", 30, 34)]), tv(), TODAY).entryDays[0];
    expect(today).toMatchObject({ label: "Wed, Dec 2 · Today", labelFg: "#0060AD" });
    expect(today.items[0].time).toBe("—");
  });

  it("time entries' empty texts", () => {
    expect(selectTimesheet(snap([]), tv(), TODAY)).toMatchObject({ noEntries: true, noEntriesText: "No time entries this week." });
    const onlyWeekend = selectTimesheet(snap([ENTRIES[2]]), tv(), TODAY);
    expect(onlyWeekend).toMatchObject({ noEntries: true, noEntriesText: "This week's time entries are on hidden days off. Turn off Hide weekends to see them." });
    expect(selectTimesheet(snap([ENTRIES[2]]), tv({ tsHideWk: false }), TODAY).noEntries).toBe(false);
  });
});

describe("timesheetValues handlers", () => {
  function setup(over: Partial<TimeViewsUi> = {}) {
    const server = snap();
    let ui = { page: "timesheet", menu: null, tv: tv(over), time: { logEdit: null } } as unknown as UiState;
    const mutate = vi.fn();
    const openLog = vi.fn();
    const openTask = vi.fn();
    const editEntry = vi.fn();
    const deps: TimeViewDeps = {
      getServer: () => server,
      getUi: () => ui,
      setUi: (p) => {
        ui = { ...ui, ...p };
      },
      mutate,
      openTask,
      openLog,
      editEntry,
      prefs: {},
      today: TODAY,
    };
    const vals = () => {
      const v = timesheetValues(server, ui, deps);
      if (!v.show) throw new Error("hidden");
      return v;
    };
    return { deps, vals, mutate, openLog, openTask, editEntry, ui: () => ui };
  }

  it("is hidden off the Timesheet page", () => {
    const { deps } = setup();
    expect(timesheetValues(snap(), { page: "workload", tv: tv() } as unknown as UiState, deps)).toEqual({ show: false });
  });

  it("week navigation and the switches", () => {
    const h = setup();
    h.vals().next();
    h.vals().next();
    expect(h.ui().tv.tsWeek).toBe(2);
    h.vals().prev();
    expect(h.ui().tv.tsWeek).toBe(1);
    h.vals().thisWeek();
    expect(h.ui().tv.tsWeek).toBe(0);
    h.vals().toggleWeekends();
    expect(h.ui().tv.tsHideWk).toBe(false);
    h.vals().setView("entries");
    expect(h.ui().tv.tsView).toBe("entries");
  });

  it("editing a cell: starts from the worked time, sanitizes, saves the working minutes on blur", () => {
    const h = setup();
    const cell = () => h.vals().rows.find((r) => r.id === "t1")!.cells[0];
    cell().startEdit();
    expect(h.ui().tv.tsEdit).toEqual({ k: "t1", iso: "2026-11-30", val: "3h" });
    cell().setDraft({ target: { value: "4 hx" } });
    expect(h.ui().tv.tsEdit?.val).toBe("4h");
    cell().saveEdit();
    expect(h.mutate).toHaveBeenCalledTimes(1);
    expect(h.mutate.mock.calls[0][0]).toMatchObject({ name: "time.setDay", args: { taskId: "t1", date: "2026-11-30", workMins: 240 } });
    expect(h.ui().tv.tsEdit).toBeNull();
  });

  it("an empty day starts empty; an unreadable or unchanged time is not saved", () => {
    const h = setup();
    const cell = () => h.vals().rows.find((r) => r.id === "t1")!.cells[1];
    cell().startEdit();
    expect(h.ui().tv.tsEdit?.val).toBe("");
    cell().setDraft({ target: { value: "1:75" } });
    cell().saveEdit();
    expect(h.mutate).not.toHaveBeenCalled();
    expect(h.ui().tv.tsEdit).toBeNull();
    const mon = () => h.vals().rows.find((r) => r.id === "t1")!.cells[0];
    mon().startEdit();
    mon().saveEdit();
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("Enter blurs only a valid time; Escape cancels", () => {
    const h = setup({ tsEdit: { k: "t1", iso: "2026-11-30", val: "x" } });
    const blur = vi.fn();
    const key = (k: string, value: string) => h.vals().rows.find((r) => r.id === "t1")!.cells[0].editKey({ key: k, stopPropagation: () => {}, preventDefault: () => {}, currentTarget: { value, blur } });
    key("Enter", "x");
    expect(blur).not.toHaveBeenCalled();
    key("Enter", "2h");
    expect(blur).toHaveBeenCalledTimes(1);
    key("Escape", "2h");
    expect(h.ui().tv.tsEdit).toBeNull();
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("the clock in an editing cell opens Log time with the typed extra time", () => {
    const h = setup({ tsEdit: { k: "t1", iso: "2026-11-30", val: "4h 30m" } });
    const el = {} as Element;
    h.vals().rows.find((r) => r.id === "t1")!.cells[0].logEd({ stopPropagation: () => {}, currentTarget: el });
    expect(h.openLog).toHaveBeenCalledWith("t1", el, "2026-11-30", "1h 30m");
    expect(h.ui().tv.tsEdit).toBeNull();
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("picking adds a row for this week; a removable row goes again", () => {
    const h = setup();
    h.vals().pickItems.find((x) => x.id === "t6")!.pick();
    expect(h.ui().tv.tsExtra["2026-11-30"]).toEqual(["t3", "t1", "t6"]);
    expect(h.vals().rows.find((r) => r.id === "t1")!.remove).toBeNull();
    h.vals().rows.find((r) => r.id === "t3")!.remove!();
    expect(h.ui().tv.tsExtra["2026-11-30"]).toEqual(["t1", "t6"]);
  });

  it("entries: delete and edit my own entry", () => {
    const h = setup({ tsView: "entries" });
    const item = h.vals().entryDays[0].items[0];
    item.remove();
    expect(h.mutate.mock.calls[0][0]).toMatchObject({ name: "time.delete", args: { id: "e2" } });
    item.edit!();
    // The editor opens through timeValues.ts openEntry (own entries; a dirty editor asks first).
    expect(h.editEntry.mock.calls[0][0]).toMatchObject({ id: "e2", taskId: "t1" });
  });
});
