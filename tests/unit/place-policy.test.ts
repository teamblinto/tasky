// SEC-1, hierarchy and sharing rows (security.md §5, §8.1): every persona ×
// every place action, as one table. Personas: owner, manager, member,
// guest, a manager taken off a project, and a removed user (no active
// membership, so no actor). The DB-backed refusals (403 for a removed user,
// per-mutation policy) are in tests/db/places.test.ts.
import { describe, expect, it } from "vitest";
import { canChangeShareOf, canPlace, canSeePlace, type Actor, type PlaceAction, type PlaceData, type PlaceRef, type Role } from "@/server/policy";

// s1: folder f1 (p1, p2) and p3 directly in it. s2: p4.
// The guest has p1; the manager taken off ("mgoff") lost p2.
const data: PlaceData = {
  spaces: [{ id: "s1" }, { id: "s2" }],
  folders: [{ id: "f1", spaceId: "s1" }],
  projects: [
    { id: "p1", spaceId: "s1", folderId: "f1" },
    { id: "p2", spaceId: "s1", folderId: "f1" },
    { id: "p3", spaceId: "s1", folderId: null },
    { id: "p4", spaceId: "s2", folderId: null },
  ],
  access: [
    { placeType: "project", placeId: "p1", userId: "guest", kind: "grant" },
    { placeType: "project", placeId: "p2", userId: "mgoff", kind: "revoke" },
  ],
};

const PERSONAS = ["owner", "manager", "member", "guest", "mgoff", "removed"] as const;
type Persona = (typeof PERSONAS)[number];
const actorOf = (p: Persona): Actor =>
  p === "removed" ? null : { userId: p, role: (p === "mgoff" ? "manager" : p) as Role };

const sp = (id: string): PlaceRef => ({ type: "space", id });
const fd = (id: string): PlaceRef => ({ type: "folder", id });
const pj = (id: string): PlaceRef => ({ type: "project", id });

// One row per case: who may do it. Everyone else may not.
type Row = [label: string, action: PlaceAction, target: PlaceRef | null, to: PlaceRef | null, allowed: Persona[]];
const ALL: Persona[] = ["owner", "manager", "member", "guest", "mgoff"];
const STAFF: Persona[] = ["owner", "manager", "mgoff"];
const ROWS: Row[] = [
  ["view a shared project", "view", pj("p1"), null, ALL],
  ["view a project the guest lacks and mgoff was taken off", "view", pj("p2"), null, ["owner", "manager", "member"]],
  ["view a space with nothing shared with the guest", "view", sp("s2"), null, STAFF.concat("member")],
  ["view the folder holding the guest's project", "view", fd("f1"), null, ALL],
  ["view a place that doesn't exist", "view", pj("nope"), null, []],

  ["create a space", "create", null, null, STAFF],
  ["create a project or folder in a space", "create", sp("s2"), null, STAFF],
  ["create a project in a folder", "create", fd("f1"), null, STAFF],
  ["create inside a project (not a parent)", "create", pj("p3"), null, []],

  ["rename a space", "rename", sp("s1"), null, STAFF],
  ["rename a folder", "rename", fd("f1"), null, STAFF],
  ["rename a project", "rename", pj("p3"), null, STAFF],
  ["rename a project mgoff was taken off", "rename", pj("p2"), null, ["owner", "manager"]],

  ["move a project to another space", "move", pj("p3"), sp("s2"), STAFF],
  ["move a project into a folder", "move", pj("p3"), fd("f1"), STAFF],
  ["move a project mgoff was taken off", "move", pj("p2"), sp("s2"), ["owner", "manager"]],
  ["move a folder holding a project mgoff was taken off", "move", fd("f1"), sp("s2"), ["owner", "manager"]],
  ["move a folder into a folder", "move", fd("f1"), fd("f1"), []],
  ["move a space", "move", sp("s1"), sp("s2"), []],

  ["reorder projects in one space", "reorder", pj("p3"), pj("p1"), STAFF],
  ["reorder next to a project mgoff was taken off", "reorder", pj("p3"), pj("p2"), ["owner", "manager"]],
  ["reorder across spaces", "reorder", pj("p3"), pj("p4"), []],

  ["delete a project", "delete", pj("p3"), null, STAFF],
  ["delete a project mgoff was taken off", "delete", pj("p2"), null, ["owner", "manager"]],
  ["delete a folder holding a project mgoff was taken off", "delete", fd("f1"), null, ["owner", "manager"]],
  ["delete a space holding a project mgoff was taken off", "delete", sp("s1"), null, ["owner", "manager"]],
  ["delete a space mgoff sees whole", "delete", sp("s2"), null, STAFF],

  ["share a project", "share", pj("p1"), null, STAFF],
  ["share a project mgoff was taken off", "share", pj("p2"), null, ["owner", "manager"]],
  ["share a folder", "share", fd("f1"), null, STAFF],
  ["share a space", "share", sp("s2"), null, STAFF],

  ["favourite a shared project", "favorite", pj("p1"), null, ALL],
  ["favourite a project mgoff was taken off", "favorite", pj("p2"), null, ["owner", "manager", "member"]],
  ["favourite a folder", "favorite", fd("f1"), null, ALL],
  ["favourite a space (no such favourite)", "favorite", sp("s1"), null, []],

  ["edit a project's statuses", "statuses", pj("p3"), null, STAFF],
  ["edit the statuses of a project mgoff was taken off", "statuses", pj("p2"), null, ["owner", "manager"]],
  ["edit a folder's statuses (holds a project mgoff was taken off)", "statuses", fd("f1"), null, ["owner", "manager"]],
  ["edit a space's statuses mgoff sees whole", "statuses", sp("s2"), null, STAFF],
];

describe("SEC-1: place actions × personas", () => {
  for (const [label, action, target, to, allowed] of ROWS) {
    it.each(PERSONAS.map((p) => [p, allowed.includes(p)] as const))(`${label}: %s → %s`, (persona, expected) => {
      expect(canPlace(actorOf(persona), action, target, data, to)).toBe(expected);
    });
  }

  it("covers every action", () => {
    const actions: PlaceAction[] = ["view", "create", "rename", "move", "reorder", "delete", "share", "favorite", "statuses"];
    expect(new Set(ROWS.map((r) => r[1]))).toEqual(new Set(actions));
  });

  it("a dead folder's grant or revoke applies to nothing", () => {
    const stale: PlaceData = { ...data, folders: [], projects: [{ id: "p1", spaceId: "s1", folderId: null }], access: [{ placeType: "folder", placeId: "f1", userId: "guest", kind: "grant" }] };
    expect(canSeePlace({ userId: "guest", role: "guest" }, pj("p1"), stale)).toBe(false);
  });
});

describe("SEC-1: whose share entry a sharer may change (TM:842-855)", () => {
  const people: [string, Role][] = [
    ["owner", "owner"],
    ["manager", "manager"],
    ["member", "member"],
    ["guest", "guest"],
  ];
  // [actor, person] → allowed
  const table: Record<Persona, Record<string, boolean>> = {
    owner: { owner: false, manager: true, member: true, guest: true },
    manager: { owner: false, manager: false, member: true, guest: true },
    mgoff: { owner: false, manager: false, member: true, guest: true },
    member: { owner: false, manager: false, member: false, guest: false },
    guest: { owner: false, manager: false, member: false, guest: false },
    removed: { owner: false, manager: false, member: false, guest: false },
  };
  for (const persona of PERSONAS) {
    it.each(people)(`${persona} changing %s`, (person, role) => {
      // A different person with that role (the "manager" row is another manager).
      expect(canChangeShareOf(actorOf(persona), { userId: `other-${person}`, role })).toBe(table[persona][person]);
    });
  }
  it("nobody changes their own entry", () => {
    expect(canChangeShareOf({ userId: "manager", role: "manager" }, { userId: "manager", role: "manager" })).toBe(false);
  });
});
