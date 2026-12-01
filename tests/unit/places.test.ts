// lib/places.ts: each place mutation's schema refuses bad input, and each
// optimistic apply matches what the server does (tests/db/places.test.ts
// checks the server side against Postgres).
import { describe, expect, it } from "vitest";
import { PLACE_APPLY, PLACE_SCHEMAS, nameTaken, reorderIds } from "@/lib/places";
import type { Snapshot } from "@/server/snapshot";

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
