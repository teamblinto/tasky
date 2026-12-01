// Page-level URL <-> page mapping matches the prototype's stateFromPath /
// pathFromState for every page, settings tab, role and the team page.
import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/routes.js";
import { pathFromRoute, routeFromPath, type ShellRole } from "@/lib/routes";

const ROLES: ShellRole[] = ["owner", "manager", "member", "guest"];
const PATHS = [
  [], ["dashboard"], ["inbox"], ["my-tasks"], ["managed"], ["assigned"], ["notes"], ["timesheet"], ["workload"], ["sprints"],
  ["team"], ["team", "default"], ["settings"], ...["profile", "notifications", "preferences", "workspaces", "trash", "general", "tasks", "departments", "work-schedule", "sprints", "team", "imports", "api", "nope"].map((t) => ["settings", t]),
  ["nope"], ["constructor"], ["dashboard", "x"], ["settings", "general", "x"], ["%E0%A4%A"],
  ["projects"], ["projects", "p1"], ["projects", "p1", "notes"], ["projects", "p1", "board"], ["projects", "p1", "notes", "a", "b"], ["projects", "nope"],
  ["spaces"], ["spaces", "s1"], ["spaces", "nope"], ["spaces", "s1", "x"],
];
const state = { spaces: [{ id: "s1", name: "S", projects: [{ id: "p1", name: "P" }] }], tasks: {}, notes: [], pnotes: [], set: { teams: [] } };
const places = { projects: ["p1"], spaces: ["s1"] };

describe("routeFromPath / pathFromRoute", () => {
  for (const role of ROLES) {
    for (const workspacesTab of [true, false]) {
      it(`${role}, workspaces tab ${workspacesTab}`, () => {
        for (const segments of PATHS) {
          const mine = routeFromPath(segments, role, { workspacesTab, places });
          const theirs = proto.stateFromPath(segments, state, role, { workspacesTab });
          const label = "/" + segments.join("/");
          expect(!!mine, label).toBe(!!theirs);
          if (!mine || !theirs) continue;
          expect(mine.page, label).toBe(theirs.page);
          if (mine.page === "settings") expect(mine.setTab, label).toBe(theirs.setTab);
          if (mine.page === "team") expect(mine.teamId, label).toBe(theirs.teamId);
          if (mine.page === "project") expect(mine.projectId, label).toBe(state.spaces[0].projects.find((p) => p.name === theirs.projName)?.id);
          if (mine.page === "space") expect(mine.spaceId, label).toBe(theirs.spaceId);
          expect(pathFromRoute(mine), label).toBe(proto.pathFromState({ ...state, ...theirs }));
        }
      });
    }
  }
});
