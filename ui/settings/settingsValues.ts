// The Settings page's view values (`sg`, Base:8678-10556 and Model:2792-2847):
// the tab lists and fallback, Profile, Notifications, Preferences (date and
// time, sidebar items), Workspaces, and the save bar over the tab's draft.
// The workspace tabs (General … Team and roles) are workspaceValues.ts';
// Trash is TrashSection.tsx (Phase 13); Imports / Exports and Tasky API are
// ImportsSection.tsx and ApiTokensSection.tsx (Phase 15).
import { formatDate, formatTime } from "@/lib/dateFormat";
import type { Page, SettingsTab, ShellRoute } from "@/lib/routes";
import { NAV_KEYS, NOTIF_KEYS, personalOf, type NotifKey } from "@/lib/settings";
import type { Store } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";
import { currentOf, editDraft, isDraftTab, saveError, saveMutation, savedOf, showsSaveBar, tabDirty, type DraftTab, type Saved } from "./settingsModel";
import type { AiAppsVals } from "./AiAppsSection";
import type { ApiVals } from "./ApiTokensSection";
import type { ImportsVals } from "./ImportsSection";
import type { TrashVals } from "./TrashSection";
import type { LifecycleVals } from "./WorkspaceLifecycle";
import { seg, sw, workspaceValues } from "./workspaceValues";

type Tab = { id: SettingsTab; label: string; currentStr: "page" | "false"; bg: string; fg: string; weight: number; pick: () => void };
type Seg = { id: string; label: string; onStr: "true" | "false"; bg: string; shadow: string; weight: number; pick: () => void };
type Switch = { id: string; label: string; desc: string; onStr: "true" | "false"; swBg: string; swJustify: string; toggle: () => void };

export type SettingsDeps = {
  store: Pick<Store<Snapshot, UiState>, "getView" | "setUi" | "mutate">;
  /** Opens a route through the unsaved-changes check. */
  open: (route: Partial<ShellRoute> & { page: Page }) => void;
  /** Settings → Workspaces: switch (through the unsaved check) and create. */
  switchTo: (slug: string) => void;
  createWorkspace: () => void;
  /** Uploads the person's new picture (a 160 px JPEG); its file id, or null. */
  uploadAvatar: (file: File) => Promise<string | null>;
  /** Uploads the workspace's new logo (a 160 px JPEG); its file id, or null. */
  uploadLogo: (file: File) => Promise<string | null>;
  /** Uploads a team's new photo (a 160 px JPEG); its file id, "" when the picture can't be read, or null when the upload fails. */
  uploadTeamPhoto: (file: File) => Promise<string | null>;
  /** The button the open Settings menu came from, and a way to set it. */
  anchor: HTMLElement | null;
  setAnchor: (el: HTMLElement) => void;
  copyText: (text: string) => void;
  /** The app's address (window.location.origin), and its host. */
  origin: string;
  host: string;
};

const ROLE_NAMES = { owner: "Owner", manager: "Manager", member: "Member", guest: "Guest" } as const;

/** Initials as the avatar shows them (`Oe`): first letters of two words, or the first two letters; "ME" when empty. */
export function initialsOf(name: string): string {
  const n = (name || "Me").trim();
  let ini =
    n
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "ME";
  if (ini.length < 2) ini = n.slice(0, 2).toUpperCase();
  return ini;
}


const NOTIF_ROWS: [NotifKey, string, string][] = [
  ["assign", "Assigned to me", "When someone gives you a task."],
  ["mention", "Mentions", "When someone @mentions you in a comment."],
  ["like", "Likes on my comments", "When someone likes one of your comments."],
  ["comment", "Comments on my tasks", "Comments on tasks you are assigned to or manage."],
  ["due", "Due date reminders", "The morning a task is due, and when it becomes overdue."],
  ["status", "Status changes", "When a task you're assigned to or manage moves to a new status."],
  ["sprint", "Sprint updates", "When a sprint with your tasks starts, ends or changes its dates."],
  ["approval", "Approvals and questions from Claude", "When Claude needs your approval or an answer."],
];

/** The tab shown for `setTab` (Base:8683-8695): unknown, legacy or closed tabs fall back to Profile. */
export function shownTab(setTab: SettingsTab | null, role: Snapshot["membership"]["role"], workspacesTab: boolean): SettingsTab {
  const limited = role === "member" || role === "guest";
  const t = setTab;
  if (!t) return "profile";
  if (limited && (t === "depts" || t === "sprints" || t === "imports")) return "profile";
  if (role === "guest" && t === "api") return "profile";
  if (t === "workspaces" && !workspacesTab) return "profile";
  return t;
}

export function settingsValues(server: Snapshot, ui: UiState, deps: SettingsDeps, now = Date.now()) {
  const role = server.membership.role;
  const limited = role === "member" || role === "guest";
  const workspacesTab = server.canCreateWorkspace || server.myWorkspaces.length > 1;
  const show = ui.page === "settings";
  const tab = shownTab(ui.setTab, role, workspacesTab);
  const drafts = ui.settingsDrafts;
  const saved = savedOf(server);
  const cur = (t: DraftTab): Saved => currentOf(saved, drafts, t);
  const edit = (t: DraftTab, patch: Record<string, unknown>) => {
    const s = deps.store.getView();
    deps.store.setUi({ settingsDrafts: editDraft(s.ui.settingsDrafts, t, patch, savedOf(s.server), s.server.membership.role) });
  };
  const tabItem = ([id, label]: [SettingsTab, string]): Tab => {
    const on = tab === id;
    return { id, label, currentStr: on ? "page" : "false", bg: on ? "#F1F3F5" : "transparent", fg: on ? "#111827" : "#374151", weight: 500, pick: () => deps.open({ page: "settings", setTab: id }) };
  };
  const tabs = (
    [
      ["profile", "Profile"],
      ["notif", "Notifications"],
      ["prefs", "Preferences"],
      ["workspaces", "Workspaces"],
      ["apps", "AI apps"],
    ] as [SettingsTab, string][]
  )
    .filter(([id]) => workspacesTab || id !== "workspaces")
    .map(tabItem);
  const ctabs = (
    [
      ["company", "General"],
      ["tasks", "Tasks"],
      ["depts", "Departments"],
      ["work", "Work schedule"],
      ["sprints", "Sprints"],
      ["team", "Team and roles"],
      ["trash", "Trash"],
    ] as [SettingsTab, string][]
  )
    .filter(([id]) => !limited || (id !== "depts" && id !== "sprints"))
    .map(tabItem);
  const itabs = (
    [
      ["imports", "Imports / Exports"],
      ["api", "Tasky API"],
    ] as [SettingsTab, string][]
  )
    .filter(([id]) => (id === "imports" ? !limited : role !== "guest"))
    .map(tabItem);

  // Profile.
  const profile = cur("profile");
  const photo = profile.avatar ? `/api/files/${encodeURIComponent(profile.avatar)}` : server.me.image || "";
  const av = {
    photo,
    hasPhoto: !!photo,
    noPhoto: !photo,
    ini: initialsOf(profile.name),
    nameShow: profile.name,
    sub: profile.title || "",
    /** Their own uploaded picture (not the Google one): "Remove photo" shows. */
    custom: !!profile.avatar,
    upload: async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || !/^image\//.test(file.type)) return;
      const id = await deps.uploadAvatar(file);
      if (id) edit("profile", { avatar: id });
    },
    removePhoto: () => edit("profile", { avatar: "" }),
  };

  // Preferences.
  const prefs = cur("prefs");
  const datePrefs = { dateFmt: prefs.dateFmt, time24: prefs.time24 };
  const dateOpts: Seg[] = (
    [
      ["text", "mmm d, yyyy"],
      ["mdy", "mm/dd/yyyy"],
      ["dmy", "dd/mm/yyyy"],
      ["ymd", "yyyy/mm/dd"],
    ] as const
  ).map(([id, label]) => ({ id, label, ...seg(prefs.dateFmt === id), pick: () => edit("prefs", { dateFmt: id }) }));
  const timeOpts: Seg[] = (
    [
      [false, "12-hour"],
      [true, "24-hour"],
    ] as const
  ).map(([v, label]) => ({ id: String(v), label, ...seg(prefs.time24 === v), pick: () => edit("prefs", { time24: v }) }));
  const today = new Date(now);
  const navHidden = prefs.navHidden;

  // Notifications.
  const notif = cur("notif").notif;
  const notifs: Switch[] = NOTIF_ROWS.map(([key, label, desc]) => {
    const on = key === "status" ? notif.status === true : notif[key] !== false;
    return { id: key, label, desc, ...sw(on), toggle: () => edit("notif", { notif: { ...notif, [key]: !on } }) };
  });

  // The save bar (Model:2830-2847).
  const draftTab = isDraftTab(tab) ? tab : null;
  const dirty = tabDirty(drafts, tab);
  const bad = draftTab && dirty ? saveError(draftTab, cur(draftTab)) : "";
  const saveChanges = (): string | void => {
    const s = deps.store.getView();
    const t = draftTab;
    if (!t) return;
    const draft = s.ui.settingsDrafts[t];
    if (!draft || !Object.keys(draft).length) return;
    const err = saveError(t, currentOf(savedOf(s.server), s.ui.settingsDrafts, t));
    if (err) return err;
    void deps.store.mutate(saveMutation(t, draft));
    const next = { ...s.ui.settingsDrafts };
    delete next[t];
    deps.store.setUi({ settingsDrafts: next });
  };
  const discardChanges = () => {
    const s = deps.store.getView();
    if (!draftTab) return;
    const next = { ...s.ui.settingsDrafts };
    delete next[draftTab];
    deps.store.setUi({ settingsDrafts: next, menu: null });
  };

  const ws = workspaceValues(server, ui, deps, { ini: initialsOf(profile.name), photo });

  return {
    ...ws,
    show,
    tab,
    tabs,
    ctabs,
    itabs,
    showCompany: true,
    isProfile: tab === "profile",
    isNotif: tab === "notif",
    isPrefs: tab === "prefs",
    isWorkspaces: tab === "workspaces",
    isCompany: tab === "company",
    isTasks: tab === "tasks",
    isDepts: tab === "depts",
    isWork: tab === "work",
    isSprints: tab === "sprints",
    isTeam: tab === "team",
    isTrash: tab === "trash",
    trash: {
      slug: server.workspace.slug,
      stamp: [server.tasks, server.notes],
      prefs: personalOf(server.membership.profile),
      personName: (uid: string | null) => (uid && server.people.find((p) => p.id === uid)?.name) || "",
      mutate: (m) => deps.store.mutate(m),
    } satisfies TrashVals,
    isImports: tab === "imports",
    imports: { slug: server.workspace.slug, prefs: personalOf(server.membership.profile), server } satisfies ImportsVals,
    isApps: tab === "apps",
    apps: { prefs: personalOf(server.membership.profile) } satisfies AiAppsVals,
    isApi: tab === "api",
    api: { slug: server.workspace.slug, prefs: personalOf(server.membership.profile) } satisfies ApiVals,
    // Danger zone (General) and Transfer ownership (Team and roles): the owner's.
    lifecycle: {
      isOwner: role === "owner",
      slug: server.workspace.slug,
      name: server.workspace.company || server.workspace.name,
      candidates: server.people
        .filter((p) => p.id !== server.me.id && (p.role === "manager" || p.role === "member") && !!p.email)
        .map((p) => ({ id: p.email!, name: p.name ? `${p.name} · ${p.email}` : p.email! }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    } satisfies LifecycleVals,
    // Profile.
    av,
    name: profile.name,
    title: profile.title,
    email: server.me.email,
    setName: (event: React.ChangeEvent<HTMLInputElement>) => edit("profile", { name: event.target.value }),
    setTitle: (event: React.ChangeEvent<HTMLInputElement>) => edit("profile", { title: event.target.value }),
    // Preferences.
    dateOpts,
    timeOpts,
    dateTimeExample: "Today: " + formatDate(today, datePrefs, { style: "numeric" }) + " · " + formatTime(today, datePrefs),
    navHidden,
    showTeamNav: !limited,
    navKeys: NAV_KEYS,
    toggleNav: (key: string) => {
      // Inbox can't be hidden any more: an old saved flag goes with the next edit.
      const list = navHidden.filter((k) => k !== "inbox");
      edit("prefs", { navHidden: list.includes(key) ? list.filter((k) => k !== key) : [...list, key] });
    },
    // Notifications.
    notifs,
    pushKey: server.pushKey,
    notifKeys: NOTIF_KEYS,
    // Workspaces.
    myWorkspaces: {
      canCreate: server.canCreateWorkspace,
      create: deps.createWorkspace,
      list: server.myWorkspaces.map((w) => ({
        slug: w.slug,
        name: w.name,
        logo: w.logo,
        link: `${deps.host}/${w.slug}`,
        role: ROLE_NAMES[w.role],
        current: w.slug === server.workspace.slug,
        switchTo: () => deps.switchTo(w.slug),
      })),
    },
    // Save bar.
    showSave: showsSaveBar(role, tab),
    saveDirty: dirty,
    saveOff: !dirty || !!bad,
    saveOffWhy: bad,
    saveChanges,
    discardChanges,
  };
}

export type SettingsVals = ReturnType<typeof settingsValues>;
