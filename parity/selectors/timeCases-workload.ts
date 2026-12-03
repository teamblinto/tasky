// Selector parity for the Workload page (`vals.wl`, prototype K0) and the
// shared week picker (`vals.wp`, prototype A4): the rendered data fields of
// both sides (handlers left out). cases.ts spreads WORKLOAD_CASES into
// SNAPSHOT_CASES.
import { selectWorkload } from "../../lib/selectors/workload.ts";
import { selectWorkWeek } from "../../lib/selectors/workWeek.ts";
import { timeViewsFromPrefs, type TimeViewsUi } from "../../lib/selectors/timeViews.ts";
import { personalOf } from "../../lib/settings.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import type { SnapshotCase } from "./cases.ts";

type Spec = readonly (string | readonly [string, Spec])[];
function shape(value: unknown, spec: Spec): unknown {
  if (Array.isArray(value)) return value.map((v) => shape(v, spec));
  if (!value || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  return Object.fromEntries(spec.map((k) => (typeof k === "string" ? [k, o[k]] : [k[0], shape(o[k[0]], k[1])])));
}

const DAY: Spec = ["label", "today", "labelFg", "labelWeight", "total", "totalFg", "capText", "capTip", "okW", "overW", "topBorder", "colBg"];
const ROW: Spec = ["name", "priority", "prioColor", "statusLabel", "statusColor", "statusFill", "project", "est", "estColor", ["cells", ["label", "fg", "weight", "colBg"]]];
const WL: Spec = [
  "show", "rangeLabel", "notThisWeek", "assigned", "okW", "overW", "hasNoEst", "noEstText", "cols", "minW", "hideWkStr", "swBg", "swJustify",
  "wkBtnBg", "hideDoneStr", "doneBg", "doneJustify", "emptyTitle", "emptyText", "empty", "weekCap", "weekCapTip", "dayCap", ["days", DAY], ["rows", ROW],
];
const WP: Spec = ["wkOpen", "wkLeft", "wkTop", "calMonth", ["calWeeks", ["bg", "sel", "aria", ["days", ["num", "fg", "weight"]]]]];

const TV_KEYS = ["wlWeek", "wlHideWk", "wlShowDone", "tsWeek", "tpWeek", "tsCalView"] as const;
/** The new app's time-view state for a prototype patch: the person's saved prefs, then the patch's keys. */
function tvFor(snap: Snapshot, patch: Record<string, unknown>): TimeViewsUi {
  const tv = timeViewsFromPrefs(snap.membership.prefs);
  for (const k of TV_KEYS) if (k in patch) (tv as Record<string, unknown>)[k] = patch[k];
  return tv;
}

function wlCase(label: string, uid: string, extra: Record<string, unknown> = {}): SnapshotCase {
  const patch: Record<string, unknown> = { page: "workload", ...extra };
  return {
    label,
    uid,
    field: "wl",
    patch: () => patch,
    proto: (vals) => shape(vals.wl, WL),
    select: (snap, today) => shape(selectWorkload(snap, tvFor(snap, patch), today, patch.menu ?? null), WL),
  };
}

function wpCase(label: string, uid: string, extra: Record<string, unknown> = {}): SnapshotCase {
  const patch: Record<string, unknown> = { page: "workload", menu: { type: "tswk", key: "wlWeek", left: 0, top: 0 }, tsCalView: null, ...extra };
  return {
    label,
    uid,
    field: "wp",
    patch: () => patch,
    proto: (vals) => shape(vals.wp, WP),
    select: (snap, today) => shape(selectWorkWeek(tvFor(snap, patch), patch.menu, today, personalOf(snap.membership.profile)), WP),
  };
}

const PERSONAS = ["demo-omar", "demo-amina", "demo-yusuf", "demo-ibrahim"] as const;

export const WORKLOAD_CASES: SnapshotCase[] = [
  // Every persona on the default week (owner, manager with managed tasks, member, guest).
  ...PERSONAS.map((uid) => wlCase("workload", uid)),
  wlCase("workload last week", "demo-omar", { wlWeek: -1 }),
  wlCase("workload next week", "demo-omar", { wlWeek: 1 }),
  wlCase("workload next week (manager)", "demo-amina", { wlWeek: 1 }),
  wlCase("workload weekends shown", "demo-omar", { wlHideWk: false }),
  wlCase("workload completed hidden", "demo-omar", { wlShowDone: false }),
  wlCase("workload completed hidden (member)", "demo-yusuf", { wlShowDone: false }),
  wlCase("workload picker open", "demo-omar", { menu: { type: "tswk", key: "wlWeek", left: 0, top: 0 } }),
  // The week picker: the selected week's month, another week, a moved month (today is 2026-11-30).
  wpCase("week picker", "demo-omar"),
  wpCase("week picker last week", "demo-omar", { wlWeek: -1 }),
  wpCase("week picker next month", "demo-omar", { tsCalView: { y: 2026, m: 11 } }),
  wpCase("week picker Timesheet key", "demo-yusuf", { menu: { type: "tswk", key: "tsWeek", left: 12, top: 40 }, tsWeek: 5 }),
];
