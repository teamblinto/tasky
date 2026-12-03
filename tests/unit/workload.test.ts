// Phase 11: the Workload page's selector (lib/selectors/workload.ts,
// feature-inventory B2 §2; prototype K0, TMB:7517-7752) and its values'
// handlers (ui/time/workloadValues.ts), on a hand-built snapshot.
import { describe, expect, it } from "vitest";
import { formatDateRange } from "@/lib/dateFormat";
import { selectWorkload, wlEstimate, wlManaged } from "@/lib/selectors/workload";
import { TIME_VIEWS_UI, type TimeViewsUi } from "@/lib/selectors/timeViews";
import type { Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";
import { workloadValues } from "@/ui/time/workloadValues";
import type { TimeViewDeps } from "@/ui/time/viewDeps";

const TODAY = "2026-12-03"; // a Thursday: the week is Mon 2026-11-30 … Sun 2026-12-06

const task = (id: string, over: Partial<Task>): Task => ({
  id,
  projectId: "p1",
  parent: "",
  name: id,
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

const TASKS: Record<string, Task> = {
  alpha: task("alpha", { name: "Alpha", due: "2026-12-02", priority: "High", estimate: { estimate: "2h" } }),
  // Unassigned counts as mine; 10h on a 9h day is over capacity.
  bravo: task("bravo", { name: "Bravo", assignee: "", due: "2026-12-04", estimate: { estimate: "10h" } }),
  // Planned days: 11-28 (before the week), 11-30 (Monday), 12-05 (after due → moved onto the due date 12-01).
  charlie: task("charlie", { name: "Charlie", start: "2026-11-28", due: "2026-12-01", estimate: { estimate: "3h 30m", estimateDays: { "2026-11-28": 60, "2026-11-30": 120, "2026-12-05": 30 } } }),
  // No estimate, due in the week: a row with "—".
  delta: task("delta", { name: "Delta", due: "2026-12-03", projectId: "gone" }),
  // Managed: someone else's, I'm the pm with my own estimate (on the due date, a Saturday); their estimate is ignored.
  echo: task("echo", { name: "Echo", assignee: "other", pm: "me", due: "2026-12-05", estimate: { estimate: "8h", estimateDays: { "2026-12-01": 480 } } }),
  // I'm the pm but have no estimate of my own: not mine.
  foxtrot: task("foxtrot", { name: "Foxtrot", assignee: "other", pm: "me", due: "2026-12-02", estimate: { estimate: "4h" } }),
  // Completed: hidden by Hide completed, still counted.
  golf: task("golf", { name: "Golf", status: "done", due: "2026-12-02", estimate: { estimate: "1h" } }),
  // No due date, next week, someone else's: never shown.
  hotel: task("hotel", { name: "Hotel", estimate: { estimate: "1h" } }),
  india: task("india", { name: "India", due: "2026-12-08", estimate: { estimate: "1h" } }),
  juliet: task("juliet", { name: "Juliet", assignee: "other", due: "2026-12-02", estimate: { estimate: "1h" } }),
};

function snap(tasks: Record<string, Task> = TASKS, pm: Record<string, string> = { echo: "3h" }): Snapshot {
  return {
    me: { id: "me", name: "Me", email: "me@x.test", image: null },
    membership: { role: "member", title: "", dept: "", profile: {}, prefs: {}, priorityOrder: [], timer: null },
    workspace: { id: "w", slug: "w", name: "W", company: "", statuses: null, ownerId: "me", logo: "" },
    settings: { defPrio: "Normal", depts: [], subtaskLevels: null, work: { workStart: "09:00", workEnd: "18:00", breakStart: "13:00", breakEnd: "14:00" } },
    wsSettings: { workDays: [1, 2, 3, 4, 5] },
    people: [
      { id: "me", name: "Me", email: "me@x.test", image: null },
      { id: "other", name: "Other", email: "o@x.test", image: null },
    ],
    spaces: [{ id: "s1", name: "Marketing", position: 0, statuses: null }],
    folders: [],
    projects: [{ id: "p1", spaceId: "s1", folderId: null, name: "Website", position: 0, statuses: null }],
    tasks,
    time: { entries: {}, pmEstimates: pm },
  } as unknown as Snapshot;
}

const tv = (over: Partial<TimeViewsUi> = {}): TimeViewsUi => ({ ...TIME_VIEWS_UI, ...over });

describe("which tasks count (§2.1)", () => {
  const s = snap();
  it("managed: someone else's, I'm the pm, my estimate above 0", () => {
    expect(wlManaged(s, "me", TASKS.echo)).toBe(true);
    expect(wlManaged(s, "me", TASKS.foxtrot)).toBe(false);
    expect(wlManaged(s, "me", TASKS.alpha)).toBe(false);
    expect(wlManaged(s, "me", { ...TASKS.alpha, pm: "me" })).toBe(false);
  });
  it("the manager estimate falls back to the task row's", () => {
    expect(wlManaged(snap(TASKS, {}), "me", { ...TASKS.foxtrot, pmEstimate: "2h" })).toBe(true);
  });
  it("a managed task counts my estimate, all on its due date", () => {
    expect(wlEstimate(s, "me", TASKS.echo)).toEqual({ estimate: "3h", start: "", due: "2026-12-05" });
  });
  it("rows: mine or managed, due, planned in the week (or unestimated and due in it), by due then name", () => {
    const wl = selectWorkload(s, tv(), TODAY);
    expect(wl.rows.map((r) => r.id)).toEqual(["charlie", "alpha", "golf", "delta", "bravo", "echo"]);
    expect(wl.rows.find((r) => r.id === "echo")!.name).toBe("Echo (you manage)");
  });
});

describe("estimates and totals (§2.2, §2.5)", () => {
  const wl = selectWorkload(snap(), tv({ wlHideWk: false }), TODAY);
  const row = (id: string) => wl.rows.find((r) => r.id === id)!;
  it("days inside the span stay, days after the due date move onto it, days outside the week don't count", () => {
    expect(row("charlie").cells.map((c) => c.label)).toEqual(["2h", "30m", "—", "—", "—", "—", "—"]);
    expect(row("charlie").est).toBe("2h 30m");
  });
  it("a managed task's estimate lands on its due date", () => {
    expect(row("echo").cells.map((c) => c.label)).toEqual(["—", "—", "—", "—", "—", "3h", "—"]);
  });
  it("unestimated rows show —, in grey", () => {
    expect(row("delta")).toMatchObject({ est: "—", estColor: "#B8BEC6", project: "No project" });
    expect(row("delta").cells[3]).toEqual({ label: "—", fg: "#B8BEC6", weight: 400, colBg: "#FAFAFB" });
  });
  it("cells: bold time, grey off days", () => {
    expect(row("alpha").cells[2]).toEqual({ label: "2h", fg: "#111827", weight: 600, colBg: "#FAFAFB" });
    expect(row("alpha").cells[5].colBg).toBe("#F3F4F6");
  });
  it("row details: flag colour and priority, status, place", () => {
    expect(row("alpha")).toMatchObject({ priority: "High", prioColor: "#F59E0B", statusLabel: "To Do", statusColor: "#9CA3AF", statusFill: "transparent", project: "Marketing / Website" });
    expect(row("golf")).toMatchObject({ statusColor: "#16A34A", statusFill: "#16A34A" });
  });
  it("day and week totals", () => {
    expect(wl.days.map((d) => d.total)).toEqual(["2h", "30m", "3h", "0h", "10h", "3h", "0h"]);
    expect(wl.assigned).toBe("18h 30m");
    expect([wl.okW, wl.overW]).toEqual([`${(1110 / 2700) * 100}%`, "0%"]);
  });
  it("over capacity is red on work days only; days off show no capacity", () => {
    const [mon, , , thu, fri, sat] = wl.days;
    expect(fri).toMatchObject({ totalFg: "#B91C1C", capText: " / 9h", capTip: "9h including 1h break", okW: `${(540 / 600) * 100}%`, overW: `${(60 / 600) * 100}%` });
    expect(mon).toMatchObject({ totalFg: "#111827", label: "Mon, Nov 30", colBg: "#FFFFFF", today: false });
    expect(thu).toMatchObject({ today: true, labelFg: "#0060AD", labelWeight: 600, topBorder: "#0091FF" });
    expect(sat).toMatchObject({ totalFg: "#111827", capText: "", capTip: "", colBg: "#F7F8F9", okW: "100%", overW: "0%" });
  });
  it("header: capacity with the break, the no-estimate note", () => {
    expect(wl).toMatchObject({ weekCap: "45h", weekCapTip: "45h including 5h break", dayCap: "9h", hasNoEst: true, noEstText: "1 task has no estimate" });
    const two = selectWorkload(snap({ ...TASKS, kilo: task("kilo", { name: "Kilo", due: "2026-12-01" }) }), tv(), TODAY);
    expect(two.noEstText).toBe("2 tasks have no estimate");
  });
});

describe("switches, columns and the week (§2.3, §2.4)", () => {
  it("Hide weekends (default on): work-day columns only; totals still count the weekend", () => {
    const wl = selectWorkload(snap(), tv(), TODAY);
    expect(wl.days).toHaveLength(5);
    expect(wl.rows[0].cells).toHaveLength(5);
    expect(wl.cols).toBe("minmax(180px, 1fr) repeat(5, minmax(84px, 120px)) 112px");
    expect(wl.minW).toBe("712px");
    expect(wl).toMatchObject({ hideWkStr: "true", swBg: "#0091FF", swJustify: "flex-end", assigned: "18h 30m" });
    const all = selectWorkload(snap(), tv({ wlHideWk: false }), TODAY);
    expect(all.cols).toBe("minmax(180px, 1fr) repeat(7, minmax(84px, 100px)) 112px");
    expect(all.minW).toBe("880px");
    expect(all).toMatchObject({ hideWkStr: "false", swBg: "#D1D5DB", swJustify: "flex-start" });
  });
  it("Hide completed: done rows go, totals stay", () => {
    const shown = selectWorkload(snap(), tv(), TODAY);
    expect(shown).toMatchObject({ hideDoneStr: "false", doneBg: "#D1D5DB", doneJustify: "flex-start" });
    const hidden = selectWorkload(snap(), tv({ wlShowDone: false }), TODAY);
    expect(hidden.rows.map((r) => r.id)).not.toContain("golf");
    expect(hidden).toMatchObject({ hideDoneStr: "true", doneBg: "#0091FF", doneJustify: "flex-end", assigned: shown.assigned });
    expect(hidden.days.map((d) => d.total)).toEqual(shown.days.map((d) => d.total));
  });
  it("the week label and offsets", () => {
    const wl = selectWorkload(snap(), tv(), TODAY);
    expect(wl.rangeLabel).toBe(formatDateRange("2026-11-30", "2026-12-06", {}, { today: TODAY }));
    expect(wl.notThisWeek).toBe(false);
    const next = selectWorkload(snap(), tv({ wlWeek: 1 }), TODAY);
    expect(next.notThisWeek).toBe(true);
    expect(next.rows.map((r) => r.id)).toEqual(["india"]);
    expect(next.days.some((d) => d.today)).toBe(false);
  });
  it("the week button is pressed while its picker is open", () => {
    expect(selectWorkload(snap(), tv(), TODAY).wkBtnBg).toBe("transparent");
    expect(selectWorkload(snap(), tv(), TODAY, { type: "tswk", key: "wlWeek", left: 0, top: 0 }).wkBtnBg).toBe("#F1F3F5");
    expect(selectWorkload(snap(), tv(), TODAY, { type: "tswk", key: "tsWeek", left: 0, top: 0 }).wkBtnBg).toBe("transparent");
  });
});

describe("empty states (§2.6)", () => {
  it("nothing planned", () => {
    const wl = selectWorkload(snap(), tv({ wlWeek: 3 }), TODAY);
    expect(wl).toMatchObject({ empty: true, rows: [], emptyTitle: "Nothing planned this week", emptyText: "You have no tasks due in this week.", assigned: "0h", okW: "0%", overW: "0%", hasNoEst: false });
  });
  it("only completed tasks, hidden", () => {
    const wl = selectWorkload(snap({ golf: TASKS.golf }), tv({ wlShowDone: false }), TODAY);
    expect(wl).toMatchObject({ empty: true, emptyTitle: "No open tasks this week", emptyText: "Completed tasks are hidden. Turn off Hide completed to see them.", assigned: "1h" });
  });
});

describe("workloadValues", () => {
  function setup(over: Partial<TimeViewsUi> = {}) {
    let ui = { page: "workload", menu: null, tv: tv(over) } as unknown as UiState;
    const opened: string[] = [];
    const deps = {
      getServer: () => snap(),
      getUi: () => ui,
      setUi: (p: Partial<UiState>) => void (ui = { ...ui, ...p }),
      mutate: () => undefined,
      openTask: (id: string) => void opened.push(id),
      openLog: () => undefined,
      editEntry: () => undefined,
      prefs: {},
      today: TODAY,
    } as TimeViewDeps;
    return { deps, opened, ui: () => ui };
  }
  it("hidden off the page", () => {
    const { deps, ui } = setup();
    expect(workloadValues(snap(), { ...ui(), page: "timesheet" } as UiState, deps)).toEqual({ show: false });
  });
  it("week navigation and the switches", () => {
    const { deps, ui } = setup();
    const v = workloadValues(snap(), ui(), deps);
    if (!v.show) throw new Error("shown");
    v.prev();
    v.prev();
    expect(ui().tv.wlWeek).toBe(-2);
    v.next();
    expect(ui().tv.wlWeek).toBe(-1);
    v.thisWeek();
    expect(ui().tv.wlWeek).toBe(0);
    v.toggleWeekends();
    expect(ui().tv.wlHideWk).toBe(false);
    v.toggleDone();
    expect(ui().tv.wlShowDone).toBe(false);
  });
  it("a row opens its task on click, Enter or Space (on the row itself)", () => {
    const { deps, opened, ui } = setup();
    const v = workloadValues(snap(), ui(), deps);
    if (!v.show) throw new Error("shown");
    v.rows[0].open();
    const el = {};
    let prevented = 0;
    const key = (k: string, target: object = el) => ({ key: k, target, currentTarget: el, preventDefault: () => prevented++ }) as never;
    v.rows[0].key(key("Enter"));
    v.rows[0].key(key(" "));
    v.rows[0].key(key("a"));
    v.rows[0].key(key("Enter", {}));
    expect(opened).toEqual(["charlie", "charlie", "charlie"]);
    expect(prevented).toBe(2);
  });
});
