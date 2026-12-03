import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rowsToState, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { checkRoundTrip } from "@/db/seed/transforms";

const DEFAULT_UI_STATE = {
  collapsed: false,
  page: "dashboard",
  closed: {},
  order: [],
  dragId: null,
  dragSrc: null,
  detailId: null,
  favs: {},
  logDraft: "",
  likes: {},
  favSecOpen: false,
  navHidden: [],
  mtSubMode: "collapsed",
  mtSubOpen: {},
  wsSecOpen: true,
  cDraft: "",
  taskComments: {},
  detailFull: false,
  overId: null,
  showDone: false,
  trPrefs: {},
  mtGroupBy: {},
  mtView: {},
  openGroups: {
    todo: true,
    progress: true,
    review: false,
    blocked: false,
    done: true,
  },
  removed: [],
  menu: null,
  adding: false,
  newName: "",
  tab: "all",
  inboxView: null,
  ibDraft: "",
  cmFiles: {},
  followed: {},
  actHidden: false,
  nState: {},
  notes: [],
  threads: {},
  hPrio: 560,
  filters: {
    status: {
      todo: true,
      progress: true,
      review: true,
      blocked: true,
    },
    due: "any",
    prio: {
      Urgent: true,
      High: true,
      Medium: true,
      Normal: true,
      Low: true,
    },
  },
  hMine: 560,
  view: null,
  timeOpen: false,
  nextId: 9,
  pnotes: [],
  noteOrd: 100,
  projNotes: {},
  sprints: {},
  projTab: {},
  tasks: {},
  favPlaces: [],
  spaces: [],
  accountStates: {},
  profiles: {},
  trash: [],
  searchRecent: [],
  timer: null,
  priorityReferenceV2: true,
  referenceV2: true,
};

// The mapping alone, without a database: seed → rows → state.
// tests/db/seed-roundtrip.test.ts runs the same check through Postgres.
const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;

describe("seed mapping (in memory)", () => {
  const { rows, skippedImages } = seedToRows(seed);
  const exported = rowsToState(rows, seed.data.state.currentUid);
  const report = checkRoundTrip(seed.data.state, exported, { defaultUiState: DEFAULT_UI_STATE });

  it("reproduces every seed field or explains it with a verified rule", () => {
    expect(report.unexplained).toEqual([]);
    expect(report.failedChecks).toEqual([]);
  });

  it("applies the documented rules (and only those) to this seed", () => {
    expect([...report.applied.keys()].sort()).toEqual(
      [
        "accountStates.*.notes.*.day",
        "accountStates.*.notes.*.time",
        "accountStates.*.pnotes.*.formatted",
        "accountStates.*.pnotes.*.updated",
        "accountStates.*.pnotes.*.updatedLong",
        "closed",
        "collapsed",
        "demoNotifications",
        "detailFull",
        "nextId",
        "notes.*.day",
        "notes.*.time",
        "pnotes.*.formatted",
        "pnotes.*.updated",
        "pnotes.*.updatedLong",
        "priorityReferenceV2",
        "referenceV2",
        "tab",
        "taskComments.*.*.time",
        "tasks.*.logs.*.made",
        "timeOpen",
        "view",
        "wsSecOpen",
      ].sort(),
    );
  });

  it("catches a lost or changed field", () => {
    const lossy = structuredClone(rows);
    lossy.timeEntries.pop(); // a time entry goes missing
    lossy.tasks[0].priority = "Low"; // a value changes
    lossy.memberships[1].prefs = { ...lossy.memberships[1].prefs, mtView: "board" };
    const bad = checkRoundTrip(seed.data.state, rowsToState(lossy, seed.data.state.currentUid), { defaultUiState: DEFAULT_UI_STATE });
    const paths = bad.unexplained.map((d) => d.path);
    expect(paths.some((p) => /^tasks\.[a-z0-9]+\.logs\./.test(p))).toBe(true);
    expect(paths).toContain(`tasks.${rows.tasks[0].id}.priority`);
    expect(paths).toContain(`accountStates.${rows.memberships[1].userId}.mtView`);
  });

  it("fails a rule whose claim doesn't hold", () => {
    const changed = structuredClone(seed.data.state);
    changed.nextId = 99; // no longer the default, so it can't be dropped
    const bad = checkRoundTrip(changed, exported, { defaultUiState: DEFAULT_UI_STATE });
    expect(bad.failedChecks).toEqual([{ rule: "nextId", path: "nextId" }]);
  });

  it("keeps the prototype's IDs", () => {
    const st = seed.data.state;
    expect(rows.tasks.map((t) => t.id).sort()).toEqual(
      [...Object.keys(st.tasks), ...st.trash.flatMap((e: { items: object }) => Object.keys(e.items))].sort(),
    );
    expect(rows.projects.map((p) => p.id).sort()).toEqual(
      st.spaces.flatMap((s: { projects: { id: string }[] }) => s.projects.map((p) => p.id)).sort(),
    );
  });

  it("stores references by ID, never by name (R4)", () => {
    // pnotes and favPlaces name projects; Trash names the deleter.
    expect(rows.notes.filter((n) => n.kind === "personal" && n.projectId).every((n) => /^[a-z0-9]{10}$/.test(n.projectId))).toBe(true);
    expect(rows.favorites.filter((f) => f.targetType === "project").map((f) => f.targetId)).toContain("r4x8b3nf6a");
    expect(rows.trash[0].deletedBy).toBe("demo-omar");
    expect(rows.tasks.every((t) => !("project" in t))).toBe(true);
  });

  it("puts no data: URL into any column (R7)", () => {
    expect(skippedImages).toEqual([]);
    expect(JSON.stringify(rows)).not.toMatch(/data:image\//);
  });

  it("round-trips as any persona, not just the owner", () => {
    for (const uid of ["demo-amina", "demo-yusuf", "demo-ibrahim"]) {
      const as = rowsToState(rows, uid);
      expect(as.currentUid).toBe(uid);
      expect(as.order).toEqual(seed.data.state.accountStates[uid].order);
      expect(as.accountStates).toEqual(exported.accountStates);
    }
  });
});
