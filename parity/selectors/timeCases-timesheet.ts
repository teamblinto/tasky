// Selector parity for the Timesheet (B2 §1): lib/selectors/timesheet.ts on a
// persona's snapshot against the prototype's `ts` (P0) for the same state.
// cases.ts spreads TIMESHEET_CASES into SNAPSHOT_CASES. Compared: the data
// fields TimesheetView and TimesheetTaskPicker render (no handlers; a row's
// `remove` handler is compared as `removable`). Not compared: entries' `edit`
// (ours: every own entry, SEC-5; the prototype's: canMoveTask) and the
// picker's position (menu state, not the selector's).
import { selectTimesheet } from "../../lib/selectors/timesheet.ts";
import { mondayOf, timeViewsFromPrefs, type TimeViewsUi } from "../../lib/selectors/timeViews.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import type { SnapshotCase } from "./cases.ts";

/** fixtures/seed.json frozenNow (the runner's `today`). */
const SEED_TODAY = "2026-11-30";

type Spec = readonly (string | readonly [string, Spec])[];
function shape(value: unknown, spec: Spec): unknown {
  if (Array.isArray(value)) return value.map((v) => shape(v, spec));
  if (!value || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  return Object.fromEntries(spec.map((k) => (typeof k === "string" ? [k, o[k]] : [k[0], shape(o[k[0]], k[1])])));
}

const DAY: Spec = ["label", "today", "labelFg", "labelWeight", "total", "okW", "overW", "topBorder", "colBg"];
const CELL: Spec = ["iso", "editing", "notEditing", "draft", "hint", "hintFg", "hintOk", "hintInfo", "label", "tip", "fg", "weight", "colBg", "aria", "title"];
const ROW: Spec = ["id", "name", "statusLabel", "project", "statusColor", "statusFill", "total", ["cells", CELL]];
const ITEM: Spec = ["time", "task", "project", "note", "noteFg", "dur", "tip", "billable"];
const TS: Spec = [
  "rangeLabel", "notThisWeek", "weekTotal", "wkOkW", "wkOverW", "cols", "minW", ["days", DAY], "empty", "hideWkStr", "swBg", "swJustify",
  ["views", ["label", "onStr", "bg", "shadow", "fg", "weight"]], "gridView", "entriesView", ["entryDays", ["iso", "label", "labelFg", "total", ["items", ITEM]]],
  "noEntries", "noEntriesText", "pickQuery", ["pickItems", ["name", "project"]], "pickEmpty",
];

function project(vals: unknown) {
  const v = vals as { rows: { removable?: boolean; remove?: unknown }[] };
  return {
    ...(shape(v, TS) as object),
    rows: v.rows.map((r) => ({ ...(shape(r, ROW) as object), removable: r.removable === true || typeof r.remove === "function" })),
  };
}

const TV_KEYS = ["tsWeek", "tsView", "tsHideWk", "tsExtra", "tsEdit", "tsPickQ"] as const;
/** The new app's time-view state for a prototype patch: the person's saved prefs, then the patch's keys. */
function tvFor(snap: Snapshot, patch: Record<string, unknown>): TimeViewsUi {
  const tv = timeViewsFromPrefs(snap.membership.prefs) as Record<string, unknown>;
  for (const k of TV_KEYS) if (k in patch) tv[k] = patch[k];
  return tv as TimeViewsUi;
}

function tsCase(label: string, uid: string, patch: Record<string, unknown> | ((snap: Snapshot) => Record<string, unknown>) = {}): SnapshotCase {
  const p = (snap: Snapshot) => ({ page: "timesheet", ...(typeof patch === "function" ? patch(snap) : patch) });
  return {
    label: `timesheet ${label}`,
    uid,
    field: "ts",
    patch: p,
    proto: (vals) => project(vals.ts),
    select: (snap, today) => project(selectTimesheet(snap, tvFor(snap, p(snap)), today)),
  };
}

const PERSONAS = ["demo-omar", "demo-amina", "demo-yusuf", "demo-ibrahim"] as const;
const WEEK = mondayOf(SEED_TODAY);
/** The persona's first "Add task" choice this week (none: no extra row). */
const firstPick = (snap: Snapshot) => selectTimesheet(snap, tvFor(snap, { tsExtra: {} }), SEED_TODAY).pickItems[0]?.id;
/** The persona's first row this week, for an editing cell. */
const firstRow = (snap: Snapshot) => selectTimesheet(snap, tvFor(snap, {}), SEED_TODAY).rows[0]?.id;

export const TIMESHEET_CASES: SnapshotCase[] = [
  ...PERSONAS.map((uid) => tsCase("this week", uid)),
  ...PERSONAS.map((uid) => tsCase("entries", uid, { tsView: "entries" })),
  tsCase("previous week", "demo-omar", { tsWeek: -1 }),
  tsCase("next week", "demo-omar", { tsWeek: 1 }),
  tsCase("previous week entries", "demo-yusuf", { tsWeek: -1, tsView: "entries" }),
  tsCase("weekends shown", "demo-omar", { tsHideWk: false }),
  tsCase("weekends shown entries", "demo-amina", { tsHideWk: false, tsView: "entries" }),
  ...PERSONAS.map((uid) =>
    tsCase("added row", uid, (snap) => {
      const id = firstPick(snap);
      return { tsExtra: id ? { [WEEK]: [id] } : {} };
    }),
  ),
  tsCase("picker search", "demo-amina", { tsPickQ: "a" }),
  tsCase("editing cell", "demo-omar", (snap) => {
    const id = firstRow(snap);
    return id ? { tsEdit: { k: id, iso: WEEK, val: "2h" } } : {};
  }),
];
