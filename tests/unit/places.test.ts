// lib/places.ts: each place mutation's schema refuses bad input, and each
// optimistic apply matches what the server does (tests/db/places.test.ts
// checks the server side against Postgres).
import { describe, expect, it, vi } from "vitest";
import { PLACE_APPLY, PLACE_SCHEMAS, nameTaken, reorderIds } from "@/lib/places";
import { DEFAULT_STATUSES } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { placeValues, type SpMenu } from "@/ui/places/placeValues";
import type { UiState } from "@/ui/shell/viewModel";

const base = {
  people: [
    { id: "o", name: "O", image: null, role: "owner" },
    { id: "g", name: "G", image: null, role: "guest" },
    { id: "m", name: "M", image: null, role: "member" },
  ],
  spaces: [
    { id: "s1", name: "One", position: 0 },
    { id: "s2", name: "Two", position: 1 },
  ],
  folders: [{ id: "f1", spaceId: "s1", name: "F", position: 0 }],
  projects: [
    { id: "p1", spaceId: "s1", folderId: "f1", name: "A", position: 0 },
    { id: "p2", spaceId: "s1", folderId: null, name: "B", position: 1 },
    { id: "p3", spaceId: "s1", folderId: null, name: "C", position: 2 },
    { id: "p4", spaceId: "s2", folderId: null, name: "D", position: 0 },
  ],
  placeAccess: [{ placeType: "folder", placeId: "f1", userId: "g", kind: "grant" }],
  favorites: [
    { targetType: "folder", targetId: "f1" },
    { targetType: "project", targetId: "p1" },
  ],
  projectStats: { p1: { tasks: 2, notes: 1 }, p2: { tasks: 0, notes: 0 }, p3: { tasks: 0, notes: 0 }, p4: { tasks: 1, notes: 0 } },
} as unknown as Snapshot;

describe("place schemas", () => {
  it.each(Object.entries(PLACE_SCHEMAS))("%s is strict and refuses an empty body", (_, schema) => {
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ extra: 1 }).success).toBe(false);
  });
  it("new ids follow R3; names are trimmed and non-empty", () => {
    expect(PLACE_SCHEMAS["space.create"].safeParse({ id: "abc", name: "X" }).success).toBe(false);
    expect(PLACE_SCHEMAS["space.create"].safeParse({ id: "abcdefghij", name: "  " }).success).toBe(false);
    expect(PLACE_SCHEMAS["space.create"].parse({ id: "abcdefghij", name: "  X " }).name).toBe("X");
  });
  it("grant or revoke is never the client's to say", () => {
    expect(PLACE_SCHEMAS["access.set"].safeParse({ placeType: "project", placeId: "p1", guests: [], removed: [], kind: "grant" }).success).toBe(false);
  });
});

describe("optimistic applies", () => {
  it("create appends at the next position", () => {
    expect(PLACE_APPLY["space.create"](base, { id: "s3", name: "Three" }).spaces.at(-1)).toEqual({ id: "s3", name: "Three", position: 2, statuses: null });
    expect(PLACE_APPLY["project.create"](base, { id: "p5", spaceId: "s1", folderId: null, name: "E" }).projects.at(-1)).toMatchObject({ position: 3 });
  });
  it("a create whose id a live refetch already brought in changes nothing", () => {
    expect(PLACE_APPLY["space.create"](base, { id: "s1", name: "One" })).toBe(base);
    expect(PLACE_APPLY["folder.create"](base, { id: "f1", spaceId: "s1", name: "F" })).toBe(base);
    expect(PLACE_APPLY["project.create"](base, { id: "p1", spaceId: "s1", folderId: "f1", name: "A" })).toBe(base);
  });
  it("reorder splices like the prototype", () => {
    expect(reorderIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorderIds(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    const s = PLACE_APPLY["project.reorder"](base, { from: "p3", to: "p1" });
    expect(s.projects.filter((p) => p.spaceId === "s1").map((p) => p.id)).toEqual(["p3", "p1", "p2"]);
    expect(PLACE_APPLY["project.reorder"](base, { from: "p3", to: "p4" })).toBe(base);
  });
  it("moving a project out of a folder keeps the folder's share list on it", () => {
    const s = PLACE_APPLY["project.move"](base, { id: "p1", spaceId: "s2", folderId: null });
    expect(s.projects.find((p) => p.id === "p1")).toMatchObject({ spaceId: "s2", folderId: null, position: 1 });
    expect(s.placeAccess).toContainEqual({ placeType: "project", placeId: "p1", userId: "g", kind: "grant" });
  });
  it("deleting a folder moves its projects up; deleting a space drops everything in it and its favourites", () => {
    const f = PLACE_APPLY["folder.delete"](base, { id: "f1" });
    expect(f.projects.find((p) => p.id === "p1")!.folderId).toBeNull();
    expect(f.favorites).toEqual([{ targetType: "project", targetId: "p1" }]);
    const s = PLACE_APPLY["space.delete"](base, { id: "s1" });
    expect(s.projects.map((p) => p.id)).toEqual(["p4"]);
    expect(s.folders).toEqual([]);
    expect(s.favorites).toEqual([]);
  });
  it("access.set replaces the place's entries; grant or revoke follows the list", () => {
    const s = PLACE_APPLY["access.set"](base, { placeType: "project", placeId: "p2", guests: ["g"], removed: ["m"] });
    expect(s.placeAccess.filter((a) => a.placeId === "p2")).toEqual([
      { placeType: "project", placeId: "p2", userId: "g", kind: "grant" },
      { placeType: "project", placeId: "p2", userId: "m", kind: "revoke" },
    ]);
  });
  it("favourites add once, remove and reorder", () => {
    expect(PLACE_APPLY["favorite.add"](base, { targetType: "project", targetId: "p1" })).toBe(base);
    expect(PLACE_APPLY["favorite.remove"](base, { targetType: "project", targetId: "p1" }).favorites).toHaveLength(1);
    expect(PLACE_APPLY["favorite.reorder"](base, { keys: [{ targetType: "project", targetId: "p1" }] }).favorites[0].targetId).toBe("p1");
  });
  it("nameTaken is case-insensitive and skips the row being renamed", () => {
    expect(nameTaken(base.projects, " a ")).toBe(true);
    expect(nameTaken(base.projects, "a", "p1")).toBe(false);
  });
});

describe("place menu: Claude's work", () => {
  const SAID = "Claude is working on tasks here. That work will be cancelled.";
  const extra = { id: "x", name: "Extra", color: "#9CA3AF", group: "active" };
  // p1 is in folder f1, which has its own list with "x" (or space s1 has it); p2 is beside it.
  function menu(m: Omit<SpMenu, "type">, { projectId = "p1", status = "x", state = "running", onSpace = false } = {}) {
    const s = {
      ...base,
      me: { id: "o" },
      membership: { role: "owner" },
      workspace: { statuses: null },
      spaces: base.spaces.map((x) => ({ ...x, statuses: onSpace && x.id === "s1" ? [...DEFAULT_STATUSES, extra] : null })),
      folders: [{ ...base.folders[0], statuses: onSpace ? null : [...DEFAULT_STATUSES, extra] }],
      projects: base.projects.map((p) => ({ ...p, statuses: null, workflow: null })),
      tasks: { t: { id: "t", projectId, status, run: { state } } },
      wsSettings: { statusTemplates: [] },
    } as unknown as Snapshot;
    const ui = { menu: { type: "spmenu", ...m }, closed: {}, projectTabs: {}, mtView: {}, sed: null } as unknown as UiState;
    const mutate = vi.fn();
    const confirmMove = vi.fn();
    const act = { getUi: () => ui, setUi: () => {}, mutate, confirmMove, open: () => {}, anchor: null, setAnchor: () => {}, workspaceSlug: "w" };
    const spm = placeValues(s, ui, act).spm as { delNote: string; moveGroups: { id: string; projects: { name: string; pick: () => void }[] }[] };
    return { spm, mutate, confirmMove };
  }
  const sp = { k: "sp", sid: "s1", pn: null, confirm: true } as const;
  const fd = { k: "fd", sid: "s1", pn: "f1", confirm: true } as const;
  const pj = { k: "pj", sid: "s1", pn: "p1", confirm: true } as const;

  it("the delete confirm says so only when the delete cancels an active run", () => {
    for (const m of [sp, fd, pj]) expect(menu(m).spm.delNote.endsWith(` ${SAID}`)).toBe(true);
    expect(menu(pj, { state: "awaiting_approval" }).spm.delNote).toContain(SAID);
    for (const m of [sp, fd, pj]) expect(menu(m, { state: "succeeded" }).spm.delNote).not.toContain("Claude");
    // Another space's or project's run; a deleted folder keeps a status the space has too.
    expect(menu(sp, { projectId: "p4", status: "progress" }).spm.delNote).not.toContain("Claude");
    expect(menu(pj, { projectId: "p2", status: "progress" }).spm.delNote).not.toContain("Claude");
    expect(menu(fd, { status: "progress" }).spm.delNote).not.toContain("Claude");
  });

  it("a move that resets a status with an active run asks first", () => {
    const cases = [
      [{ k: "pj", sid: "s1", pn: "p1" }, "s2"],
      [{ k: "fd", sid: "s1", pn: "f1" }, "spaces"],
    ] as const;
    for (const [m, group] of cases) {
      // A folder keeps its list wherever it goes, so only a project leaving it loses "x".
      const asks = m.k === "pj";
      const { spm, mutate, confirmMove } = menu(m);
      const rows = spm.moveGroups.find((g) => g.id === group)!.projects;
      rows.find((r) => r.name === (asks ? "No folder" : "Two"))!.pick();
      expect(confirmMove.mock.calls.length).toBe(asks ? 1 : 0);
      expect(mutate.mock.calls.length).toBe(asks ? 0 : 1);
      if (asks) {
        confirmMove.mock.calls[0][0]();
        expect(mutate.mock.calls[0][0].name).toBe("project.move");
      }
    }
  });

  it("a folder move away from the space whose list it uses asks first", () => {
    const { spm, mutate, confirmMove } = menu({ k: "fd", sid: "s1", pn: "f1" }, { onSpace: true });
    spm.moveGroups.find((g) => g.id === "spaces")!.projects.find((r) => r.name === "Two")!.pick();
    expect(mutate).not.toHaveBeenCalled();
    confirmMove.mock.calls[0][0]();
    expect(mutate.mock.calls[0][0].name).toBe("folder.move");
  });

  // Our own earlier delete or move leaves such a task in the client.
  it.each([{ projectId: "gone" }, { status: "gone" }])("a task that fitted nowhere before (%o) doesn't count", (opts) => {
    for (const m of [sp, fd, pj]) expect(menu(m, opts).spm.delNote).not.toContain("Claude");
    const { spm, mutate, confirmMove } = menu({ k: "pj", sid: "s1", pn: "p1" }, opts);
    spm.moveGroups.find((g) => g.id === "s2")!.projects[0].pick();
    expect(confirmMove).not.toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledOnce();
  });

  it("a move that keeps the status, or without an active run, just moves", () => {
    for (const opts of [{ status: "progress" }, { state: "canceled" }]) {
      const { spm, mutate, confirmMove } = menu({ k: "pj", sid: "s1", pn: "p1" }, opts);
      spm.moveGroups.find((g) => g.id === "s2")!.projects[0].pick();
      expect(confirmMove).not.toHaveBeenCalled();
      expect(mutate).toHaveBeenCalledOnce();
    }
  });
});
