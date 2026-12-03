// Selector parity for the Team page and its Time report (Phase 11,
// feature-inventory B2 §3-4): `vals.tp` against lib/selectors/team.ts for the
// owner and a manager, on every tab. The lead spreads TEAM_CASES into
// SNAPSHOT_CASES (parity/selectors/cases.ts). Projections keep the rendered
// data fields; the report's row keys are left out (projects are keyed by name
// in the prototype, by id here), and trPrefs.project is mapped name → id.
import type { SnapshotCase } from "./cases.ts";
import { selectTeam } from "../../lib/selectors/team.ts";
import { timeViewsFromPrefs, type ReportPrefs, type TimeViewsUi } from "../../lib/selectors/timeViews.ts";
import type { Snapshot } from "../../server/snapshot.ts";

type Spec = readonly (string | readonly [string, Spec])[];
function shape(value: unknown, spec: Spec): unknown {
  if (Array.isArray(value)) return value.map((v) => shape(v, spec));
  if (!value || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  return Object.fromEntries(spec.map((k) => (typeof k === "string" ? [k, o[k]] : [k[0], shape(o[k[0]], k[1])])));
}

const PERSON = ["key", "name", "title", "ini", "avBg", "avFg"] as const;
const CELL = ["none", "logged", "est", "fg", "okW", "overW", "overBg", "title"] as const;
const SEG = ["id", "label", "on", "onStr", "bg", "shadow", "fg", "weight"] as const;
const REPORT: Spec = [
  "mode", "isWeek", "isMonth", "label", "notCurrent", "resetLabel", "prevLabel", "nextLabel", ["modes", SEG], ["groups", SEG], ["bills", SEG],
  "projectLabel", ["projectSpaces", ["name", ["projects", ["name", "checked", "checkedStr", "rowBg"]]]], "personLabel",
  ["personOptions", ["key", "name", "ini", "avBg", "avFg", "checked"]], "withEst", "firstHead", ["summary", ["label", "value", "sub"]], "cols", "colVars",
  ["rows", ["isPerson", "name", "title", "ini", "avBg", "avFg", "logged", "loggedFg", "billable", "non", "est", "bar", "hasTasks", "expanded", "expandedStr", "chev",
    ["tasks", ["name", "sub", "logged", "loggedFg", "billable", "billFg", "non", "nonFg", "est"]]]],
  "empty", "emptyTitle", "emptyText", "note",
];
const DETAIL: Spec = [
  "isList", "isDetail", "hasMultipleTeams", "name", "ini", "icBg", "icFg", "countLabel", ["tabs", ["label", "onStr", "line", "fg", "weight"]],
  "isPrio", "isGrid", "isWl", "isCmp", "isReport", "cmpCols", "cmpMinW", "noPeople", "rangeLabel", "notThisWeek", "wkBtnBg", "hideWkStr", "swBg", "swJustify",
  "cols", "minW", ["days", ["label", "today", "fg", "w"]], "peopleHead", "note",
  ["prio", [...PERSON, "count", "empty", ["items", ["n", "name", "priority", "prioColor", "due", "dueFg", "dueW"]]]],
  ["rows", [...PERSON, "capText", "capTip", "open", "openStr", "chev", ["cells", ["label", "okH", "overH", "boxBg", "fg", "weight", "title"]], ["total", ["label", "okH", "overH", "fg"]],
    ["tasks", ["name", "project", "prioColor", ["cells", ["label", "fg", "weight"]], "total"]], "noTasks", "emptyText"]],
  ["cmp", [
    ["rows", [...PERSON, ["cells", CELL], ["total", CELL], ["tasks", ["name", "statusColor", "statusFill", "statusLabel", "project", ["cells", CELL], ["total", CELL]]], "hasTasks", "expanded", "expandedStr", "chev", "any"]],
    ["days", [...CELL, "label", "today", "labelFg", "labelWeight", "topBorder"]], ["total", CELL], "empty",
  ]],
  ["report", REPORT],
];
const LIST: Spec = ["isList", "isDetail", "hasMultipleTeams", "teamCount", ["teams", ["name", "ini", "icBg", "icFg", "isDefault", "count", ["stack", ["name", "ini", "avBg", "avFg"]], "hasMore", "more", "empty"]]];

type TeamPatch = { teamId?: string | null; tpTab?: TimeViewsUi["tpTab"]; tpWeek?: number; tpHideWk?: boolean; trPrefs?: ReportPrefs; trOff?: number; tpOpen?: Record<string, boolean>; tpCmpOpen?: Record<string, boolean> };

/** The seed's own team ("Studio Team"), or the default one. */
const ownTeam = (snap: Snapshot) => snap.wsSettings.teams[0]?.id ?? "default";

function teamCase(label: string, uid: string, p: TeamPatch = {}): SnapshotCase {
  const list = p.teamId === null;
  const state = (snap: Snapshot) => ({
    teamId: p.teamId === undefined ? ownTeam(snap) : p.teamId,
    tpTab: p.tpTab ?? "prio",
    tpWeek: p.tpWeek ?? 0,
    tpHideWk: p.tpHideWk ?? true,
    trPrefs: p.trPrefs ?? {},
    trOff: p.trOff ?? 0,
    tpOpen: p.tpOpen ?? {},
    tpCmpOpen: p.tpCmpOpen ?? {},
  });
  const spec = list ? LIST : DETAIL;
  return {
    label: `team ${label}`,
    uid,
    field: "tp",
    // The prototype keys trPrefs.project by the project's name.
    patch: (snap) => {
      const st = state(snap);
      const project = st.trPrefs.project ? snap.projects.find((x) => x.id === st.trPrefs.project)?.name : undefined;
      return { page: "team", ...st, trPrefs: { ...st.trPrefs, ...(project ? { project } : {}) }, trOpen: {} };
    },
    proto: (vals) => shape(vals.tp, spec),
    select: (snap, today) => {
      const st = state(snap);
      const tv: TimeViewsUi = { ...timeViewsFromPrefs(snap.membership.prefs), ...st, trOpen: {} };
      return shape(selectTeam(snap, tv, st.teamId, today), spec);
    },
  };
}

export const TEAM_CASES: SnapshotCase[] = ["demo-omar", "demo-amina"].flatMap((uid) => [
  teamCase("list", uid, { teamId: null }),
  teamCase("default prio", uid, { teamId: "default" }),
  ...(["prio", "workload", "timesheet", "compare", "report"] as const).map((tab) => teamCase(tab, uid, { tpTab: tab })),
  teamCase("workload last week", uid, { tpTab: "workload", tpWeek: -1, tpOpen: { [uid]: true } }),
  teamCase("timesheet weekends", uid, { tpTab: "timesheet", tpHideWk: false }),
  teamCase("compare last week, weekends", uid, { tpTab: "compare", tpWeek: -1, tpHideWk: false, tpCmpOpen: { [uid]: true } }),
  teamCase("report month", uid, { tpTab: "report", trPrefs: { mode: "month" }, trOff: -1 }),
  teamCase("report by project", uid, { tpTab: "report", trPrefs: { group: "project", mode: "month" } }),
  teamCase("report billable", uid, { tpTab: "report", trPrefs: { bill: "bill" } }),
  teamCase("report person", uid, { tpTab: "report", trPrefs: { person: "demo-amina", bill: "non" } }),
]).concat(websiteCase("demo-omar"), websiteCase("demo-amina"));

// The project filter: the seed's "Website" project (by id here, by name in the prototype).
function websiteCase(uid: string): SnapshotCase {
  const base = (snap: Snapshot) => teamCase("report Website", uid, { tpTab: "report", trPrefs: { project: snap.projects.find((x) => x.name === "Website")?.id ?? null, mode: "month" } });
  return {
    label: "team report Website",
    uid,
    field: "tp",
    patch: (snap) => base(snap).patch(snap),
    proto: (vals) => shape(vals.tp, DETAIL),
    select: (snap, today) => base(snap).select(snap, today),
  };
}
