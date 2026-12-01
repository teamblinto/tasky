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
];
const state = { spaces: [], tasks: {}, notes: [], pnotes: [], set: { teams: [] } };

describe("routeFromPath / pathFromRoute", () => {
  for (const role of ROLES) {
    for (const workspacesTab of [true, false]) {
      it(`${role}, workspaces tab ${workspacesTab}`, () => {
        for (const segments of PATHS) {
          const mine = routeFromPath(segments, role, { workspacesTab });
          const theirs = proto.stateFromPath(segments, state, role, { workspacesTab });
          const label = "/" + segments.join("/");
          expect(!!mine, label).toBe(!!theirs);
          if (!mine || !theirs) continue;
          expect(mine.page, label).toBe(theirs.page);
          if (mine.page === "settings") expect(mine.setTab, label).toBe(theirs.setTab);
          if (mine.page === "team") expect(mine.teamId, label).toBe(theirs.teamId);
          expect(pathFromRoute(mine), label).toBe(proto.pathFromState({ ...state, ...theirs }));
        }
      });
    }
  }
});
