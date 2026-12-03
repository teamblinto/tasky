import { describe, expect, it } from "vitest";
import { pathFromRoute, routeFromPath, sharedNoteFromUrl } from "@/lib/routes";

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
