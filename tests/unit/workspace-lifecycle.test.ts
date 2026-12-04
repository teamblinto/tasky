// The pure rules behind deleting, restoring and handing over a workspace
// (lib/workspaceLifecycle.ts). The DB-backed authorization and recovery
// scenarios are tests/db/workspaces.test.ts.
import { describe, expect, it } from "vitest";
import { canBecomeOwner, confirmMatches, purgeAt, restorable, WORKSPACE_RESTORE_DAYS, WORKSPACE_SCHEMAS } from "@/lib/workspaceLifecycle";
import { isValidWorkspaceSlug } from "@/lib/routes";

const DAY = 86_400_000;

describe("restore window", () => {
  const deleted = new Date("2026-12-01T10:00:00Z");
  it("is 30 days", () => {
    expect(WORKSPACE_RESTORE_DAYS).toBe(30);
    expect(purgeAt(deleted).toISOString()).toBe("2026-12-31T10:00:00.000Z");
  });
  it("restorable up to the moment it is purged, not after", () => {
    expect(restorable(deleted, new Date(deleted.getTime() + 29 * DAY))).toBe(true);
    expect(restorable(deleted, new Date(deleted.getTime() + 30 * DAY - 1))).toBe(true);
    expect(restorable(deleted, new Date(deleted.getTime() + 30 * DAY))).toBe(false);
  });
});

describe("typed confirmation", () => {
  it("is the link name, ignoring case and spaces; nothing else", () => {
    expect(confirmMatches(" Noor-Studio ", "noor-studio")).toBe(true);
    expect(confirmMatches("noor studio", "noor-studio")).toBe(false);
    expect(confirmMatches("", "noor-studio")).toBe(false);
  });
});

describe("who can become the owner", () => {
  const p = (role: string, status = "active", userId: string | null = "u") => ({ role, status, userId });
  it("an active manager or member who has signed in", () => {
    expect(canBecomeOwner(p("manager"))).toBe(true);
    expect(canBecomeOwner(p("member"))).toBe(true);
  });
  it("never a guest, an invite, someone who never signed in, or the owner", () => {
    expect(canBecomeOwner(p("guest"))).toBe(false);
    expect(canBecomeOwner(p("member", "invited"))).toBe(false);
    expect(canBecomeOwner(p("member", "active", null))).toBe(false);
    expect(canBecomeOwner(p("owner"))).toBe(false);
  });
});

describe("schemas and routes", () => {
  it("are strict", () => {
    expect(WORKSPACE_SCHEMAS["workspace.delete"].safeParse({ confirm: "x", force: true }).success).toBe(false);
    expect(WORKSPACE_SCHEMAS["workspace.transferOwnership"].safeParse({ email: "a@b.co", confirm: "x" }).success).toBe(true);
    expect(WORKSPACE_SCHEMAS["workspace.restore"].safeParse({ id: "" }).success).toBe(false);
  });
  it("/deleted-workspaces is never a workspace's link", () => expect(isValidWorkspaceSlug("deleted-workspaces")).toBe(false));
});
