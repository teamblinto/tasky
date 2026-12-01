// canAccessProject, table-driven (prototype P:131-136; security.md §5
// "Project: view"). The DB-backed checks are in tests/db/policy.test.ts.
import { describe, expect, it } from "vitest";
import { canAccessProject, type AccessRow, type Role } from "@/server/policy";

const P = { id: "p1", spaceId: "s1", folderId: "f1" };
const loose = { id: "p2", spaceId: "s1", folderId: null };
const row = (placeType: AccessRow["placeType"], placeId: string, kind: AccessRow["kind"], userId = "u"): AccessRow => ({ placeType, placeId, kind, userId });

const cases: [string, Role, AccessRow[], boolean][] = [
  ["owner, nothing", "owner", [], true],
  ["owner, revoked (ignored)", "owner", [row("project", "p1", "revoke")], true],
  ["manager, nothing", "manager", [], true],
  ["member, nothing", "member", [], true],
  ["member, revoked on project", "member", [row("project", "p1", "revoke")], false],
  ["member, revoked on folder", "member", [row("folder", "f1", "revoke")], false],
  ["manager, revoked on space", "manager", [row("space", "s1", "revoke")], false],
  ["member, someone else revoked", "member", [row("project", "p1", "revoke", "other")], true],
  ["member, a grant changes nothing", "member", [row("project", "p1", "grant")], true],
  ["guest, nothing", "guest", [], false],
  ["guest, granted on project", "guest", [row("project", "p1", "grant")], true],
  ["guest, granted on folder", "guest", [row("folder", "f1", "grant")], true],
  ["guest, granted on space", "guest", [row("space", "s1", "grant")], true],
  ["guest, granted on another project", "guest", [row("project", "p9", "grant")], false],
  ["guest, someone else granted", "guest", [row("project", "p1", "grant", "other")], false],
];

describe("canAccessProject", () => {
  it.each(cases)("%s", (_, role, access, expected) => {
    expect(canAccessProject(role, "u", P, access)).toBe(expected);
  });
  it("a folder grant doesn't reach a project outside that folder", () => {
    expect(canAccessProject("guest", "u", loose, [row("folder", "f1", "grant")])).toBe(false);
    expect(canAccessProject("guest", "u", loose, [row("space", "s1", "grant")])).toBe(true);
  });
});
