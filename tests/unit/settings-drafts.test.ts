// Phase 9 C: Settings drafts (feature-inventory B3 §1) and tab fallback
// (B3 §0), without React.
import { describe, expect, it } from "vitest";
import { wsSettingsOf } from "@/lib/settings";
import type { Snapshot } from "@/server/snapshot";
import { anyDirty, editDraft, saveError, saveMutation, savedOf, showsSaveBar, tabDirty } from "@/ui/settings/settingsModel";
import { initialsOf, shownTab } from "@/ui/settings/settingsValues";

const server = {
  me: { id: "me", name: "Account Name", email: "me@example.test", image: "https://example.test/g.png" },
  membership: { role: "member", title: "Dev", dept: "", profile: { name: "Ana", title: "Developer" }, prefs: { navHidden: ["timesheet"] }, priorityOrder: [], timer: null },
  wsSettings: wsSettingsOf({ company: "Noor", defPrio: "Normal" }),
  workspace: { id: "w", slug: "w", name: "W", company: "Noor", statuses: null, ownerId: "o", logo: "" },
  settings: { defPrio: "Normal", depts: [], subtaskLevels: 3, work: {} },
  people: [{ id: "me", name: "Ana", image: null, role: "member", title: "Developer" }],
} as unknown as Snapshot;

describe("settings drafts", () => {
  const saved = savedOf(server);
  it("reads personal keys from the profile, the sidebar list from older prefs", () => {
    expect(saved).toMatchObject({ name: "Ana", title: "Developer", dateFmt: "text", time24: false, navHidden: ["timesheet"], company: "Noor" });
  });
  it("keeps only keys that differ; editing back to the saved value cleans the tab", () => {
    let d = editDraft({}, "profile", { name: "Ana B" }, saved, "member");
    expect(d).toEqual({ profile: { name: "Ana B" } });
    expect(tabDirty(d, "profile")).toBe(true);
    d = editDraft(d, "profile", { name: "Ana" }, saved, "member");
    expect(d).toEqual({});
    expect(anyDirty(d)).toBe(false);
  });
  it("drops keys the tab doesn't save or the role can't change (canEditSetting)", () => {
    expect(editDraft({}, "profile", { company: "X" }, saved, "owner")).toEqual({});
    expect(editDraft({}, "company", { company: "X" }, saved, "manager")).toEqual({});
    expect(editDraft({}, "company", { company: "X" }, saved, "owner")).toEqual({ company: { company: "X" } });
    expect(editDraft({}, "tasks", { billableDefault: true, defPrio: "High" }, saved, "manager")).toEqual({ tasks: { defPrio: "High" } });
  });
  it("the save bar shows on personal tabs always, on workspace tabs for those who may edit them (Base:10103-10115)", () => {
    for (const role of ["owner", "manager", "member", "guest"] as const) {
      for (const t of ["profile", "notif", "prefs"] as const) expect(showsSaveBar(role, t)).toBe(true);
      expect(showsSaveBar(role, "company")).toBe(role === "owner");
      for (const t of ["tasks", "depts", "work", "sprints", "team"] as const) expect(showsSaveBar(role, t)).toBe(role === "owner" || role === "manager");
      for (const t of ["workspaces", "apps", "trash", "imports", "api"] as const) expect(showsSaveBar(role, t)).toBe(false);
    }
  });
  it("Work schedule and Sprint rules can't be saved while invalid", () => {
    expect(saveError("work", { ...saved, workStart: "18:00", workEnd: "09:00" })).not.toBe("");
    expect(saveError("sprints", { ...saved, sprintDays: 0 })).not.toBe("");
    expect(saveError("profile", saved)).toBe("");
  });
  it("Profile, Notifications and Preferences save to the person (me.settings); the rest to the workspace", () => {
    const m = saveMutation("profile", { name: "Ana B", avatar: "f1" });
    expect(m.name).toBe("me.settings");
    const after = m.apply(server);
    expect(after.me.name).toBe("Ana B");
    expect(after.people[0]).toMatchObject({ name: "Ana B", image: "/api/files/f1" });
    const w = saveMutation("company", { company: "Noor Ltd" });
    expect(w.name).toBe("settings.company");
    expect(w.apply(server).workspace.company).toBe("Noor Ltd");
  });
});

describe("settings tab fallback (Base:8683-8695)", () => {
  it("members and guests fall back to Profile for Departments, Sprints and Imports; guests for API too", () => {
    for (const role of ["member", "guest"] as const) for (const t of ["depts", "sprints", "imports"] as const) expect(shownTab(t, role, true)).toBe("profile");
    expect(shownTab("api", "guest", true)).toBe("profile");
    expect(shownTab("api", "member", true)).toBe("api");
    expect(shownTab("depts", "manager", true)).toBe("depts");
    // AI apps is personal: everyone can see and end their own connections.
    for (const role of ["owner", "manager", "member", "guest"] as const) expect(shownTab("apps", role, false)).toBe("apps");
    expect(shownTab("workspaces", "owner", false)).toBe("profile");
    expect(shownTab(null, "owner", true)).toBe("profile");
  });
  it("initials as the avatar shows them", () => {
    expect(initialsOf("Ana Bell Cruz")).toBe("AB");
    expect(initialsOf("Ana")).toBe("AN");
    expect(initialsOf("")).toBe("ME");
  });
});
