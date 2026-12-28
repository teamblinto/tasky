// Phase 9 D: the workspace tabs' pure pieces, without React: department
// rows and their sort ids, the member mutations' optimistic applies, and
// the status editor opened on the workspace (Settings → Tasks).
import type { ChangeEvent } from "react";
import { describe, expect, it } from "vitest";
import { PICTURE_LIMIT } from "@/lib/files";
import { mergeTeamPhotos, SETTINGS_SCHEMAS, wsSettingsOf } from "@/lib/settings";
import { DEFAULT_STATUSES, type StatusPlaces } from "@/lib/tasks";
import { inheritedStatuses, statusEditorNote, statusEditorStart } from "@/lib/statusEditor";
import type { Snapshot } from "@/server/snapshot";
import { editDraft, memberMutation, saveMutation, savedOf } from "@/ui/settings/settingsModel";
import type { SettingsDeps } from "@/ui/settings/settingsValues";
import { deptRowKeys, deptRowsOf, workspaceValues } from "@/ui/settings/workspaceValues";
import { SG_UI, type UiState } from "@/ui/shell/viewModel";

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

describe("team photos (Settings → Team and roles → Teams)", () => {
  const TEAM = { id: "design0001", name: "Design", color: "purple", members: [] };
  type Role = Snapshot["membership"]["role"];
  /** The tab over a small store: `row(id)` reads it again after every change. */
  function tab({ photos = {}, role = "manager", uploaded = "newphoto01" }: { photos?: Record<string, string>; role?: Role; uploaded?: string | null | Promise<string | null> } = {}) {
    const s = { ...server, tasks: {}, membership: { ...server.membership, role }, wsSettings: wsSettingsOf({ company: "Noor", teams: [TEAM], teamPhotos: photos }) } as unknown as Snapshot;
    const v = { server: s, ui: { menu: null, settingsDrafts: {}, sgUi: SG_UI } as unknown as UiState };
    const sent: File[] = [];
    const deps = {
      store: { getView: () => v, setUi: (p: Partial<UiState>) => void (v.ui = { ...v.ui, ...p }), mutate: () => {} },
      uploadTeamPhoto: async (f: File) => {
        sent.push(f);
        return uploaded;
      },
      setAnchor: () => {},
      anchor: null,
    } as unknown as SettingsDeps;
    const values = () => workspaceValues(v.server, v.ui, deps, { ini: "O", photo: "" });
    const row = (id: string) => values().teamRows.find((t) => t.id === id)!;
    const pick = (id: string, type = "image/png", size = 10) => {
      const target = { files: [{ type, size, name: "p" }], value: "p" };
      return row(id).upload({ target } as unknown as ChangeEvent<HTMLInputElement>);
    };
    return { v, sent, values, row, pick, draft: () => v.ui.settingsDrafts.team };
  }

  it("the merge: not sent is unchanged, \"\" removes, an id sets, and teams that are gone lose theirs", () => {
    expect(mergeTeamPhotos({ default: "a", x: "b", gone: "c" }, { x: "", y: "d", stranger: "e" }, ["x", "y"])).toEqual({ default: "a", y: "d" });
    expect(mergeTeamPhotos({ x: "b" }, {}, ["x"])).toEqual({ x: "b" });
  });
  it("the schema takes file ids and \"\" only", () => {
    const ok = (teamPhotos: unknown) => SETTINGS_SCHEMAS["settings.teams"].safeParse({ teamPhotos }).success;
    expect(ok({ default: "newphoto01", [TEAM.id]: "" })).toBe(true);
    expect(ok({ default: "https://example.test/x.png" })).toBe(false);
    expect(ok({ default: null })).toBe(false);
    expect(ok(Object.fromEntries(Array.from({ length: 202 }, (_, i) => ["t" + i, ""])))).toBe(false);
  });
  it.each(["default", TEAM.id])("add, change and remove on %s; the draft holds only what changed", async (id) => {
    const t = tab({ photos: { default: "oldphoto01", [TEAM.id]: "oldphoto02" } });
    const old = t.row(id).photo;
    expect(old).toMatch(/^\/api\/files\/oldphoto0/);
    await t.pick(id);
    expect(t.row(id)).toMatchObject({ photo: "/api/files/newphoto01", hasPhoto: true, noPhoto: false, photoBusy: false, photoError: "" });
    expect(t.draft()).toEqual({ teamPhotos: { [id]: "newphoto01" } });
    t.row(id).removePhoto();
    expect(t.row(id)).toMatchObject({ photo: "", hasPhoto: false, noPhoto: true });
    expect(t.draft()).toEqual({ teamPhotos: { [id]: "" } });
  });
  it("back at the saved value, the tab is clean again", async () => {
    const t = tab();
    expect(t.row("default")).toMatchObject({ hasPhoto: false, ini: "N" });
    await t.pick("default");
    expect(t.draft()).toBeTruthy();
    t.row("default").removePhoto();
    expect(t.draft()).toBeUndefined();
  });
  it("a team not saved yet can have one; deleting that team takes it out of the draft", async () => {
    const t = tab();
    t.values().setNewTeam({ target: { value: "SEO" } } as ChangeEvent<HTMLInputElement>);
    t.values().addTeam();
    const id = t.v.ui.sgUi.teamOpen!;
    await t.pick(id);
    expect(t.draft()).toMatchObject({ teamPhotos: { [id]: "newphoto01" } });
    t.v.ui = { ...t.v.ui, menu: { type: "teammenu", id } } as UiState;
    t.values().tmmDelete();
    expect(t.draft()).toBeUndefined();
  });
  it("an upload that ends after its team was deleted changes nothing", async () => {
    let end: (id: string) => void = () => {};
    const t = tab({ uploaded: new Promise((r) => (end = r)) });
    const done = t.pick(TEAM.id);
    expect(t.row(TEAM.id).photoBusy).toBe(true);
    // A second pick while the first is uploading is ignored.
    await t.pick(TEAM.id);
    expect(t.sent).toHaveLength(1);
    t.v.ui = { ...t.v.ui, menu: { type: "teammenu", id: TEAM.id } } as UiState;
    t.values().tmmDelete();
    end("newphoto01");
    await done;
    expect(t.draft()).toEqual({ teams: [] });
  });
  it("a wrong type, one too large, an unreadable picture and a failed upload each say so and change nothing", async () => {
    const choose = "Choose a PNG, JPEG or WebP picture up to 2 MB.";
    for (const [type, size, uploaded, says, sent] of [
      ["application/pdf", 10, "newphoto01", choose, 0],
      ["image/gif", 10, "newphoto01", choose, 0],
      ["image/png", PICTURE_LIMIT + 1, "newphoto01", choose, 0],
      ["image/png", PICTURE_LIMIT, "", choose, 1],
      ["image/png", 10, null, "The photo couldn't be uploaded. Check your connection and try again.", 1],
    ] as const) {
      const t = tab({ photos: { default: "oldphoto01" }, uploaded });
      await t.pick("default", type, size);
      expect(t.row("default")).toMatchObject({ photo: "/api/files/oldphoto01", photoError: says, photoBusy: false });
      expect(t.row(TEAM.id).photoError).toBe("");
      expect(t.draft()).toBeUndefined();
      expect(t.sent).toHaveLength(sent);
    }
  });
  it("members and guests see the photo, have no control and can't draft one", async () => {
    for (const role of ["member", "guest"] as const) {
      const t = tab({ role, photos: { default: "oldphoto01" } });
      expect(t.row("default")).toMatchObject({ photo: "/api/files/oldphoto01", canPhoto: false });
      await t.pick("default");
      t.row("default").removePhoto();
      expect(t.sent).toEqual([]);
      expect(t.draft()).toBeUndefined();
    }
    for (const role of ["owner", "manager"] as const) expect(tab({ role }).row(TEAM.id).canPhoto).toBe(true);
  });
  it("saving sends only the changes and applies them as the server's merge does", () => {
    const { v } = tab({ photos: { default: "oldphoto01", [TEAM.id]: "oldphoto02" } });
    const m = saveMutation("team", { teamPhotos: { default: "" } });
    expect(m).toMatchObject({ name: "settings.teams", args: { teamPhotos: { default: "" } } });
    expect(m.apply(v.server).wsSettings.teamPhotos).toEqual({ [TEAM.id]: "oldphoto02" });
    expect(saveMutation("team", { teams: [] }).apply(v.server).wsSettings.teamPhotos).toEqual({ default: "oldphoto01" });
    expect(saveMutation("team", { defTeamName: "All" }).apply(v.server).wsSettings.teamPhotos).toEqual({ default: "oldphoto01", [TEAM.id]: "oldphoto02" });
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
