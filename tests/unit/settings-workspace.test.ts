// Phase 9 D: the workspace tabs' pure pieces, without React: department
// rows and their sort ids, the member mutations' optimistic applies, and
// the status editor opened on the workspace (Settings → Tasks).
import { describe, expect, it } from "vitest";
import { wsSettingsOf } from "@/lib/settings";
import { DEFAULT_STATUSES, type StatusPlaces } from "@/lib/tasks";
import { inheritedStatuses, statusEditorNote, statusEditorStart } from "@/lib/statusEditor";
import type { Snapshot } from "@/server/snapshot";
import { editDraft, memberMutation, saveMutation, savedOf } from "@/ui/settings/settingsModel";
import { deptRowKeys, deptRowsOf } from "@/ui/settings/workspaceValues";

const server = {
  me: { id: "o", name: "Omar", email: "omar@example.test", image: null },
  membership: { role: "owner", title: "", dept: "", profile: {}, prefs: {}, priorityOrder: [], timer: null },
  wsSettings: wsSettingsOf({ depts: [{ name: "Design", color: "purple" }, { name: "Development", color: "blue" }] }),
  workspace: { id: "w", slug: "w", name: "W", company: "W", statuses: null, ownerId: "o", logo: "" },
  people: [
    { id: "o", name: "Omar", image: null, role: "owner", email: "omar@example.test" },
    { id: "y", name: "Yusuf", image: null, role: "member", email: "yusuf@example.test" },
  ],
  invites: [{ email: "new@example.test", role: "member", name: "", title: "", dept: "", invitedBy: "o" }],
} as unknown as Snapshot;

describe("departments", () => {
  const saved = savedOf(server);
  it("rows keep the name they loaded with as prev; added rows have none", () => {
    expect(deptRowsOf(saved, undefined)).toEqual([
      { name: "Design", color: "purple", prev: "Design" },
      { name: "Development", color: "blue", prev: "Development" },
    ]);
    const draft = { depts: [{ name: "Product design", color: "purple", prev: "Design" }, { name: "QA", color: "green", prev: null }] };
    expect(deptRowsOf(saved, draft)).toEqual(draft.depts);
    // Copies: editing a row never changes the draft in place.
    deptRowsOf(saved, draft)[0].name = "X";
    expect(draft.depts[0].name).toBe("Product design");
  });
  it("sort ids number repeated name and colour pairs", () => {
    const keys = deptRowKeys([{ name: "A", color: "blue" }, { name: "A", color: "blue" }, { name: "B", color: "blue" }]);
    expect(new Set(keys).size).toBe(3);
    expect(keys[0]).not.toBe(keys[1]);
  });
  it("a renamed row makes the tab dirty; its prev goes to settings.depts so the server moves the tasks (#43)", () => {
    const rows = deptRowsOf(saved, undefined).map((d) => (d.prev === "Design" ? { ...d, name: "Product design" } : d));
    const drafts = editDraft({}, "depts", { depts: rows }, saved, "owner");
    expect(drafts.depts).toBeTruthy();
    const m = saveMutation("depts", drafts.depts!);
    expect(m.name).toBe("settings.depts");
    expect((m.args as { depts: { prev: string | null }[] }).depts[0]).toMatchObject({ name: "Product design", prev: "Design" });
    // The page's copy keeps no prev.
    expect(m.apply(server).wsSettings.depts[0]).toEqual({ name: "Product design", color: "purple" });
  });
  it("members and guests can't draft departments (canEditSetting)", () => {
    expect(editDraft({}, "depts", { depts: [] }, saved, "member")).toEqual({});
    expect(editDraft({}, "depts", { depts: [] }, saved, "guest")).toEqual({});
  });
});

describe("member mutations act at once (differences.md #42, #47)", () => {
  it("invite: a lower-cased pending row; inviting someone on the list again changes nothing", () => {
    const m = memberMutation("member.invite", { email: " Sara@Example.test ", role: "manager" });
    expect(m.args).toEqual({ email: "sara@example.test", role: "manager" });
    const after = m.apply(server);
    expect(after.invites.map((i) => [i.email, i.role])).toContainEqual(["sara@example.test", "manager"]);
    expect(memberMutation("member.invite", { email: "yusuf@example.test", role: "member" }).apply(server)).toBe(server);
    expect(memberMutation("member.invite", { email: "new@example.test", role: "guest" }).apply(server)).toBe(server);
  });
  it("setRole changes a person or a pending invite", () => {
    expect(memberMutation("member.setRole", { email: "yusuf@example.test", role: "manager" }).apply(server).people.find((p) => p.id === "y")?.role).toBe("manager");
    expect(memberMutation("member.setRole", { email: "new@example.test", role: "guest" }).apply(server).invites[0].role).toBe("guest");
  });
  it("remove drops the person or invite and sends only the email", () => {
    const m = memberMutation("member.remove", { email: "yusuf@example.test", role: "member" });
    expect(m.args).toEqual({ email: "yusuf@example.test" });
    expect(m.apply(server).people.map((p) => p.id)).toEqual(["o"]);
    expect(memberMutation("member.remove", { email: "new@example.test" }).apply(server).invites).toEqual([]);
  });
});

describe("the status editor on the workspace (Settings → Tasks; differences.md #27 removed)", () => {
  const places = { workspaceStatuses: null, spaces: [], folders: [], projects: [] } as unknown as StatusPlaces;
  it("opens on the workspace's list, which falls back to the defaults", () => {
    expect(inheritedStatuses(places, { type: "workspace", id: "" })).toBe(DEFAULT_STATUSES);
    const start = statusEditorStart(places, { type: "workspace", id: "" });
    expect(start.list.map((s) => s.name)).toEqual(DEFAULT_STATUSES.map((s) => s.name));
  });
  it("its note names every place", () => {
    expect(statusEditorNote("workspace", "")).toMatch(/^Every space, folder and project uses these statuses, unless it sets its own\./);
  });
});
