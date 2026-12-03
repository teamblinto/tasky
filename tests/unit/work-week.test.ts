// Phase 11: the shared week picker (lib/selectors/workWeek.ts,
// feature-inventory B2 §0.6; prototype A4, TMB:7427-7516) and its values'
// handlers (ui/time/workWeekValues.ts).
import { describe, expect, it } from "vitest";
import { formatDateRange } from "@/lib/dateFormat";
import { TIME_VIEWS_UI, type TimeViewsUi } from "@/lib/selectors/timeViews";
import { selectWorkWeek } from "@/lib/selectors/workWeek";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";
import type { TimeViewDeps } from "@/ui/time/viewDeps";
import { workWeekValues } from "@/ui/time/workWeekValues";

const TODAY = "2026-12-03"; // Thursday; this week starts Mon 2026-11-30
const tv = (over: Partial<TimeViewsUi> = {}): TimeViewsUi => ({ ...TIME_VIEWS_UI, ...over });
const menu = (key?: string) => ({ type: "tswk", key, left: 10, top: 20 });

function open(t: TimeViewsUi, m: unknown = menu("wlWeek")) {
  const wp = selectWorkWeek(t, m, TODAY, {});
  if (!wp.wkOpen) throw new Error("open");
  return wp;
}

describe("selectWorkWeek", () => {
  it("closed unless the menu is the week picker", () => {
    expect(selectWorkWeek(tv(), null, TODAY, {})).toEqual({ wkOpen: false, wkLeft: "0px", wkTop: "0px" });
    expect(selectWorkWeek(tv(), { type: "tspick", left: 0, maxH: 0 }, TODAY, {}).wkOpen).toBe(false);
    expect(selectWorkWeek(tv(), "something", TODAY, {}).wkOpen).toBe(false);
  });
  it("this week: the selected week's month, 6 rows from the Monday on or before the 1st", () => {
    // The month is the selected Monday's (TMB:7440): Mon Nov 30, so November.
    const wp = open(tv());
    expect(wp).toMatchObject({ wkLeft: "10px", wkTop: "20px", key: "wlWeek", calMonth: "November 2026", calView: { y: 2026, m: 10 } });
    expect(wp.calWeeks.map((w) => w.start)).toEqual(["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(wp.calWeeks.map((w) => w.offset)).toEqual([-5, -4, -3, -2, -1, 0]);
    expect(wp.calWeeks.map((w) => w.sel)).toEqual([false, false, false, false, false, true]);
  });
  it("the selected week is blue with white bold days", () => {
    const weeks = open(tv({ wlWeek: 1 })).calWeeks;
    const [sel, other] = [weeks[1], weeks[2]];
    expect(sel.bg).toBe("#0091FF");
    expect(sel.days.every((d) => d.fg === "#FFFFFF" && d.weight === 600)).toBe(true);
    expect(other.bg).toBe("transparent");
    expect(other.days.map((d) => d.num)).toEqual([14, 15, 16, 17, 18, 19, 20]);
    expect(other.days.every((d) => d.fg === "#111827" && d.weight === 400)).toBe(true);
  });
  it("days outside the month are grey; today is bold", () => {
    const row = open(tv({ wlWeek: 1 })).calWeeks[4];
    expect(row.days.map((d) => d.fg)).toEqual(["#111827", "#111827", "#111827", "#111827", "#C4C9D1", "#C4C9D1", "#C4C9D1"]);
    const prevMonth = open(tv({ wlWeek: -1 }));
    expect(prevMonth.calMonth).toBe("November 2026");
    expect(prevMonth.calWeeks[0].start).toBe("2026-10-26");
    const sel = prevMonth.calWeeks.find((w) => w.sel)!;
    expect([sel.start, sel.offset]).toEqual(["2026-11-23", -1]);
    // Today (Dec 3) sits in the last row: grey (December) but bold.
    expect(prevMonth.calWeeks[5].days[3]).toEqual({ num: 3, fg: "#C4C9D1", weight: 600 });
  });
  it("aria: the week's range", () => {
    const w = open(tv({ wlWeek: 1 })).calWeeks[1];
    expect(w.aria).toBe(formatDateRange("2026-12-07", "2026-12-13", {}, { today: TODAY }));
  });
  it("the page's own offset, tsWeek by default; tsCalView moves the month", () => {
    expect(open(tv({ tsWeek: 2, wlWeek: 0 }), menu()).calWeeks.find((w) => w.sel)!.start).toBe("2026-12-14");
    expect(open(tv({ tpWeek: 1 }), menu("tpWeek")).calWeeks.find((w) => w.sel)!.start).toBe("2026-12-07");
    const jan = open(tv({ tsCalView: { y: 2027, m: 0 } }));
    expect(jan.calMonth).toBe("January 2027");
    expect(jan.calWeeks[0]).toMatchObject({ start: "2026-12-28", offset: 4, sel: false });
    expect(jan.calWeeks.some((w) => w.sel)).toBe(false);
  });
});

describe("workWeekValues", () => {
  function setup(t: TimeViewsUi = tv({ wlWeek: 2 })) {
    let ui = { page: "workload", menu: menu("wlWeek"), tv: t } as unknown as UiState;
    const deps = {
      getServer: () => ({}) as Snapshot,
      getUi: () => ui,
      setUi: (p: Partial<UiState>) => void (ui = { ...ui, ...p }),
      mutate: () => undefined,
      openTask: () => undefined,
      openLog: () => undefined,
      editEntry: () => undefined,
      prefs: {},
      today: TODAY,
    } as TimeViewDeps;
    return { deps, ui: () => ui };
  }
  const ev = { stopPropagation: () => undefined };
  it("closed values", () => {
    const { deps, ui } = setup();
    expect(workWeekValues({} as Snapshot, { ...ui(), menu: null }, deps)).toEqual({ wkOpen: false });
  });
  it("picking a week sets the page's offset and closes", () => {
    const { deps, ui } = setup();
    const v = workWeekValues({} as Snapshot, ui(), deps);
    if (!v.wkOpen) throw new Error("open");
    v.calWeeks[3].pick();
    expect(ui().tv.wlWeek).toBe(3);
    expect(ui().menu).toBe(null);
  });
  it("Today: offset 0 and closes", () => {
    const { deps, ui } = setup();
    const v = workWeekValues({} as Snapshot, ui(), deps);
    if (!v.wkOpen) throw new Error("open");
    v.calToday(ev);
    expect(ui().tv.wlWeek).toBe(0);
    expect(ui().menu).toBe(null);
  });
  it("month arrows change tsCalView only, across years", () => {
    const { deps, ui } = setup();
    let v = workWeekValues({} as Snapshot, ui(), deps);
    if (!v.wkOpen) throw new Error("open");
    v.calNext(ev);
    expect(ui().tv.tsCalView).toEqual({ y: 2027, m: 0 });
    expect(ui().tv.wlWeek).toBe(2);
    expect(ui().menu).not.toBe(null);
    v = workWeekValues({} as Snapshot, ui(), deps);
    if (!v.wkOpen) throw new Error("open");
    v.calPrev(ev);
    v = workWeekValues({} as Snapshot, ui(), deps);
    if (!v.wkOpen) throw new Error("open");
    v.calPrev(ev);
    expect(ui().tv.tsCalView).toEqual({ y: 2026, m: 10 });
  });
  it("close", () => {
    const { deps, ui } = setup();
    const v = workWeekValues({} as Snapshot, ui(), deps);
    if (!v.wkOpen) throw new Error("open");
    v.close();
    expect(ui().menu).toBe(null);
  });
});
