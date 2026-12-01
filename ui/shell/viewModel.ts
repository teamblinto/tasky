// The shell's view values: the prototype's renderVals fields the Sidebar,
// Topbar and WorkspaceSwitcher read (TaskyModelBase.js:300-350,
// 12660-12945, TaskyModel.js:2782-2785), with the same names and literal
// values, computed from the snapshot and the UI state. Later phases add
// their own selectors next to this one.
import type { Page, SettingsTab, ShellRole } from "@/lib/routes";
import type { Snapshot } from "@/server/snapshot";

export type UiState = {
  page: Page;
  setTab: SettingsTab | null;
  teamId: string | null;
  collapsed: boolean;
  favSecOpen: boolean;
  wsSecOpen: boolean;
  /** One app menu at a time (the prototype's `menu`). */
  menu: string | null;
  searchOpen: boolean;
  searchQuery: string;
  shortcutsOpen: boolean;
};

export const NAV_PAGES = ["mytasks", "managing", "notes", "timesheet", "workload", "sprints", "team", "settings", "trash"] as const;
export type NavPage = (typeof NAV_PAGES)[number];
export type NavItem = { bg: string; fg: string; w: number; current: "page" | undefined };

export const PAGE_TITLES: Partial<Record<Page, string>> = {
  dashboard: "Dashboard",
  inbox: "Inbox",
  mytasks: "My Tasks",
  managing: "Managed by Me",
  notes: "Notes",
  timesheet: "Timesheet",
  workload: "Workload",
  sprints: "Sprints",
  team: "Team",
  settings: "Settings",
};

type Profile = { name?: unknown; title?: unknown; settings?: { dateFmt?: unknown; time24?: unknown; avatar?: unknown; googlePhoto?: unknown } };
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function shellValues(snapshot: Snapshot, ui: UiState) {
  const role: ShellRole = snapshot.membership.role;
  const limited = role === "member" || role === "guest";
  const profile = (snapshot.membership.profile ?? {}) as Profile;
  const prefs = (snapshot.membership.prefs ?? {}) as { navHidden?: unknown };
  const company = snapshot.workspace.company.trim();
  const myName = str(profile.name).trim() || snapshot.me.name;
  const myPhoto = str(profile.settings?.avatar) || snapshot.me.image || "";
  let myIni =
    (myName || "Me")
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "ME";
  if (myIni.length < 2) myIni = (myName || "Me").trim().slice(0, 2).toUpperCase();
  const collapsed = ui.collapsed;
  const navTip = Object.fromEntries(Object.entries(PAGE_TITLES).map(([page, title]) => [page, collapsed ? title! : ""])) as Record<string, string>;
  const nv = Object.fromEntries(
    NAV_PAGES.map((page) => {
      const on = ui.page === page;
      return [page, { bg: on ? "#F1F3F5" : "transparent", fg: on ? "#111827" : "#374151", w: 500, current: on ? "page" : undefined } satisfies NavItem];
    }),
  ) as Record<NavPage, NavItem>;
  const noSharedProjects = role === "guest" && snapshot.projects.length === 0;
  const navHidden = Array.isArray(prefs.navHidden) ? (prefs.navHidden as string[]) : [];
  return {
    role,
    coName: company || "Set agency name",
    coIni: (company || "W")
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase(),
    coPhoto: "",
    coHasPhoto: false,
    myName,
    myTitle: str(profile.title).trim() || "No job title",
    myPhoto,
    myHasPhoto: !!myPhoto,
    myNoPhoto: !myPhoto,
    myIni,
    datePrefs: { dateFmt: str(profile.settings?.dateFmt) || null, time24: !!profile.settings?.time24 },
    collapsed,
    expandedSidebar: !collapsed,
    collapsedCls: collapsed ? "zt-collapsed" : "",
    toggleLabel: collapsed ? "Expand sidebar" : "Collapse sidebar",
    navTip,
    nv,
    navHidden,
    dashCurrent: ui.page === "dashboard" ? "page" : "false",
    inboxCurrent: ui.page === "inbox" ? "page" : "false",
    dashBg: ui.page === "dashboard" ? "#F1F3F5" : "transparent",
    dashFg: ui.page === "dashboard" ? "#111827" : "#374151",
    dashW: 500,
    inboxBg: ui.page === "inbox" ? "#F1F3F5" : "transparent",
    inboxFg: ui.page === "inbox" ? "#111827" : "#374151",
    inboxW: 500,
    // The inbox arrives with Phase 10; nothing is unread until then.
    inboxCount: 0,
    hasInboxCount: false,
    showTeamNav: !limited,
    canNewSpace: !limited,
    favOpen: ui.favSecOpen,
    favOpenStr: ui.favSecOpen ? "true" : "false",
    favChev: ui.favSecOpen ? "rotate(0deg)" : "rotate(-90deg)",
    // Favourites and the spaces tree arrive with Phase 3: both lists are empty.
    favEmpty: true,
    wsOpen: ui.wsSecOpen,
    wsOpenStr: ui.wsSecOpen ? "true" : "false",
    wsChev: ui.wsSecOpen ? "rotate(0deg)" : "rotate(-90deg)",
    showWsSec: true,
    noSharedProjects,
    canCreateTask: !(role === "guest") || snapshot.projects.length > 0,
    navigationKey: [ui.page, ui.teamId, ui.setTab].join("/"),
  };
}

export type ShellValues = ReturnType<typeof shellValues>;
