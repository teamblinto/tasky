// Page-level URL <-> page mapping matches the prototype's stateFromPath /
// pathFromState for every page, settings tab, role and the team page.
import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/routes.js";
import { pathFromRoute, routeFromPath, sharedNoteFromUrl, type ShellRole } from "@/lib/routes";

const ROLES: ShellRole[] = ["owner", "manager", "member", "guest"];
const PATHS = [
  [], ["dashboard"], ["inbox"], ["my-tasks"], ["managed"], ["assigned"], ["notes"], ["timesheet"], ["workload"], ["sprints"],
  ["team"], ["team", "default"], ["settings"], ...["profile", "notifications", "preferences", "workspaces", "trash", "general", "tasks", "departments", "work-schedule", "sprints", "team", "imports", "api", "nope"].map((t) => ["settings", t]),
  ["nope"], ["constructor"], ["dashboard", "x"], ["settings", "general", "x"], ["%E0%A4%A"],
  ["projects"], ["projects", "p1"], ["projects", "p1", "notes"], ["projects", "p1", "board"], ["projects", "p1", "notes", "a", "b"], ["projects", "nope"],
  ["spaces"], ["spaces", "s1"], ["spaces", "nope"], ["spaces", "s1", "x"],
  ["tasks"], ["tasks", "t1"], ["tasks", "nope"], ["tasks", "t1", "x"], ["tasks", "d1"], ["tasks", "constructor"],
  // Notes (Phase 8): a personal note, a project note, and each in the wrong place.
  ["notes", "n1"], ["notes", "nope"], ["notes", "n1", "x"], ["notes", "q1"],
  ["projects", "p1", "notes", "q1"], ["projects", "p1", "notes", "n1"], ["projects", "p1", "notes", "nope"], ["projects", "p1", "notes", "q1", "x"],
  // Inbox items (Phase 10).
  ["inbox", "i1"], ["inbox", "nope"], ["inbox", "i1", "x"],
];
// t1 is a task; d1 a draft (drafts never reach the new app's snapshot, security.md F12).
const state = { spaces: [{ id: "s1", name: "S", projects: [{ id: "p1", name: "P" }] }], tasks: { t1: { name: "T", project: "P" }, d1: { name: "D", project: "P", draft: true } }, notes: [{ id: "i1", taskId: "t1" }], pnotes: [{ id: "n1" }], projNotes: { p1: [{ id: "q1" }] }, set: { teams: [] } };
const places = {
  projects: ["p1"],
  spaces: ["s1"],
  tasks: { t1: true },
  notes: { n1: { kind: "personal" as const, projectId: null }, q1: { kind: "project" as const, projectId: "p1" } },
  inbox: ["i1"],
};

describe("routeFromPath / pathFromRoute", () => {
  for (const role of ROLES) {
    for (const workspacesTab of [true, false]) {
      it(`${role}, workspaces tab ${workspacesTab}`, () => {
        for (const segments of PATHS) {
          const mine = routeFromPath(segments, role, { workspacesTab, places });
          // A link opened fresh (`initial`): a task shows over My Tasks.
          const theirs = proto.stateFromPath(segments, state, role, { workspacesTab, initial: true });
          const label = "/" + segments.join("/");
          expect(!!mine, label).toBe(!!theirs);
          if (!mine || !theirs) continue;
          expect(mine.page, label).toBe(theirs.page);
          if (mine.page === "settings") expect(mine.setTab, label).toBe(theirs.setTab);
          if (mine.page === "team") expect(mine.teamId, label).toBe(theirs.teamId);
          if (mine.page === "project") expect(mine.projectId, label).toBe(state.spaces[0].projects.find((p) => p.name === theirs.projName)?.id);
          if (mine.page === "space") expect(mine.spaceId, label).toBe(theirs.spaceId);
          expect(mine.detailId ?? null, label).toBe(theirs.detailId ?? null);
          expect(mine.noteId ?? null, label).toBe(theirs.noteEdit ?? theirs.pnEdit ?? null);
          expect(mine.inboxId ?? null, label).toBe(theirs.inboxView ?? null);
          expect(pathFromRoute(mine), label).toBe(proto.pathFromState({ ...state, ...theirs }));
        }
      });
    }
  }
});

describe("sharedNoteFromUrl", () => {
  it("someone else's note with ?owner= only", () => {
    expect(sharedNoteFromUrl(["notes", "n1"], "?owner=u2", "u1")).toEqual({ id: "n1", owner: "u2" });
    expect(sharedNoteFromUrl(["notes", "n1"], "?owner=u1", "u1")).toBeNull(); // one's own: the normal route
    expect(sharedNoteFromUrl(["notes", "n1"], "", "u1")).toBeNull();
    expect(sharedNoteFromUrl(["notes"], "?owner=u2", "u1")).toBeNull();
    expect(sharedNoteFromUrl(["notes", "n1", "x"], "?owner=u2", "u1")).toBeNull();
    expect(sharedNoteFromUrl(["projects", "n1"], "?owner=u2", "u1")).toBeNull();
    expect(sharedNoteFromUrl(["notes", "%E0%A4%A"], "?owner=u2", "u1")).toEqual({ id: "%E0%A4%A", owner: "u2" });
  });
});

describe("/inbox/{id} before the Inbox is read (Phase 10)", () => {
  it("takes any id while the list isn't loaded, and only a listed one after", () => {
    expect(routeFromPath(["inbox", "x1"], "member", { places: { projects: [], spaces: [] } })).toMatchObject({ page: "inbox", inboxId: "x1" });
    expect(routeFromPath(["inbox", "x1"], "member", { places: { projects: [], spaces: [], inbox: [] } })).toBeNull();
    expect(pathFromRoute({ page: "inbox", setTab: null, teamId: null, inboxId: "a b" })).toBe("/inbox/a%20b");
  });
});

describe("/team/{id} (Phase 11)", () => {
  it("takes the default team and the workspace's own teams, for owners and managers only", () => {
    const places = { projects: [], spaces: [], teams: ["t1"] };
    expect(routeFromPath(["team", "t1"], "manager", { places })).toMatchObject({ page: "team", teamId: "t1" });
    expect(routeFromPath(["team", "default"], "owner", { places })).toMatchObject({ page: "team", teamId: "default" });
    expect(routeFromPath(["team", "t2"], "owner", { places })).toBeNull();
    expect(routeFromPath(["team", "t1"], "member", { places })).toBeNull();
    expect(routeFromPath(["team"], "guest", { places })).toBeNull();
  });
});
