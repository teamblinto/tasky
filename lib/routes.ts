// URL structure (prototype lib/routes.js; feature-inventory E.9):
//   /login, /no-access              account-level pages (no workspace)
//   /{workspace}/dashboard ...      everything inside a workspace
// The workspace segment is the workspace's unique URL name ("slug").
//
// Ported here: the reserved slugs and slug rules (copied unchanged), and the
// URL-segment tables. pathFromState / stateFromPath / CLOSED_PANELS work on
// the client store's state and are ported with it in Phase 2.

/**
 * Top-level paths that can never be used as a workspace URL, because they are
 * (or will be) pages of their own. Add any new top-level page here.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "login",
  "logout",
  "signup",
  "no-access",
  "create-workspace",
  "workspaces",
  "invite",
  "account",
  "settings",
  "admin",
  "api",
  "app",
  "auth",
  "help",
  "support",
  "docs",
  "blog",
  "pricing",
  "terms",
  "privacy",
  "static",
  "assets",
  "public",
  "_next",
  // Folders in public/ and generated files.
  "avatars",
  "fonts",
  "icon",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
  // Our brand (any link starting with "tasky" is also blocked, below).
  "blinto",
  // Sign-in, accounts and onboarding.
  "signin",
  "sign-in",
  "sign-up",
  "register",
  "join",
  "oauth",
  "callback",
  "verify",
  "confirm",
  "reset-password",
  "forgot-password",
  "password",
  "onboarding",
  "welcome",
  "profile",
  "user",
  "users",
  "me",
  "team",
  "teams",
  "workspace",
  "new",
  "billing",
  "checkout",
  "subscribe",
  "upgrade",
  "plans",
  // App pages that could become top-level later.
  "dashboard",
  "home",
  "inbox",
  "notes",
  "tasks",
  "projects",
  "search",
  "notifications",
  // Company / marketing / legal.
  "about",
  "contact",
  "careers",
  "jobs",
  "press",
  "news",
  "status",
  "security",
  "legal",
  "cookies",
  "gdpr",
  "faq",
  "guide",
  "guides",
  "download",
  "downloads",
  "mobile",
  "ios",
  "android",
  "integrations",
  "developer",
  "developers",
  "webhooks",
  // Infrastructure and technical names.
  "www",
  "mail",
  "email",
  "cdn",
  "media",
  "images",
  "img",
  "files",
  "uploads",
  "assets-cdn",
  "graphql",
  "health",
  "system",
  "root",
  "null",
  "undefined",
  "test",
  "demo",
  "official",
  "404",
  "500",
]);

/** Links that impersonate the app ("tasky", "tasky-support", "taskyapp"...). */
export const RESERVED_PREFIXES: readonly string[] = ["tasky"];

/** Lowercase letters, numbers and hyphens, 3–24 characters, no leading or trailing hyphen. */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,22}[a-z0-9])$/;

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug) || RESERVED_PREFIXES.some((p) => slug.startsWith(p));
}

/** Lowercase letters, numbers and hyphens, 3–24 characters, not reserved. */
export function isValidWorkspaceSlug(slug: unknown): slug is string {
  return typeof slug === "string" && SLUG_PATTERN.test(slug) && !isReservedSlug(slug);
}

/** URL segment for each internal page. */
export const PAGE_PATHS = {
  dashboard: "dashboard",
  inbox: "inbox",
  mytasks: "my-tasks",
  managing: "managed", // Managed by Me (/assigned still opens it)
  notes: "notes",
  timesheet: "timesheet",
  workload: "workload",
  sprints: "sprints",
  team: "team",
  settings: "settings",
  project: "projects",
  space: "spaces",
} as const;

export type Page = keyof typeof PAGE_PATHS;

/** Internal page for each URL segment, plus the earlier /assigned. */
export const PATH_PAGES: Readonly<Record<string, Page>> = {
  ...(Object.fromEntries(Object.entries(PAGE_PATHS).map(([page, segment]) => [segment, page])) as Record<string, Page>),
  assigned: "managing", // the page's earlier URL ("Assigned by Me")
};

/** URL segment for each settings tab. */
export const SETTINGS_TAB_PATHS = {
  profile: "profile",
  notif: "notifications",
  prefs: "preferences",
  workspaces: "workspaces",
  trash: "trash",
  company: "general",
  tasks: "tasks",
  depts: "departments",
  work: "work-schedule",
  sprints: "sprints",
  team: "team",
  // Integrations.
  imports: "imports",
  api: "api",
} as const;

export type SettingsTab = keyof typeof SETTINGS_TAB_PATHS;

export const PATH_SETTINGS_TABS: Readonly<Record<string, SettingsTab>> = Object.fromEntries(
  Object.entries(SETTINGS_TAB_PATHS).map(([tab, segment]) => [segment, tab]),
) as Record<string, SettingsTab>;

/** Splits "/noor-studio/projects/r4x8b3nf6a" into its workspace and the rest. */
export function splitWorkspacePath(pathname: string): { workspace: string; segments: string[] } {
  const [workspace = "", ...segments] = pathname.split("/").filter(Boolean);
  return { workspace, segments };
}

/** "/{workspace}{path}", e.g. "/noor-studio/dashboard". */
export const workspaceUrl = (workspace: string, path = "/dashboard") => `/${workspace}${path}`;

// ---------------------------------------------------------------------------
// URL <-> open page (prototype pathFromState / stateFromPath, routes.js:217-345).
// Phase 2 ports the page-level part: pages, settings tabs and the team page.
// Item links (tasks, inbox items, notes, projects, spaces) arrive with the
// phases that build those pages; until then they fall back to the dashboard,
// as the prototype does for a link it can't open.
// ---------------------------------------------------------------------------

export type ShellRole = "owner" | "manager" | "member" | "guest";
export type ShellRoute = {
  page: Page;
  setTab: SettingsTab | null;
  teamId: string | null;
  /** The open project (page "project") or space (page "space"). */
  projectId?: string | null;
  spaceId?: string | null;
  /** Project page: its Notes tab (/projects/{id}/notes). */
  projectNotes?: boolean;
  /** The task open over the page (/tasks/{id}, routes.js:225-227). */
  detailId?: string | null;
};
/** The places this person can open, for item links (the snapshot's ids). */
export type RoutePlaces = { projects: readonly string[]; spaces: readonly string[]; tasks?: Readonly<Record<string, unknown>> };

/** Members and guests can't open manager-only pages (permissions.js isLimitedRole). */
const isLimited = (role: ShellRole) => role === "member" || role === "guest";

/** Path inside the workspace for an open page, e.g. "/settings/general". */
export function pathFromRoute(route: ShellRoute): string {
  if (route.detailId) return `/tasks/${encodeURIComponent(route.detailId)}`;
  switch (route.page) {
    case "team":
      return route.teamId ? `/team/${encodeURIComponent(route.teamId)}` : "/team";
    case "settings":
      return `/settings/${SETTINGS_TAB_PATHS[route.setTab ?? "profile"] ?? "profile"}`;
    case "project":
      if (!route.projectId) return "/dashboard";
      return `/projects/${encodeURIComponent(route.projectId)}${route.projectNotes ? "/notes" : ""}`;
    case "space":
      return route.spaceId ? `/spaces/${encodeURIComponent(route.spaceId)}` : "/dashboard";
    default:
      return `/${PAGE_PATHS[route.page]}`;
  }
}

/** The page for `segments` (the path after the workspace), or null when unknown or not allowed. */
export function routeFromPath(
  segments: string[],
  role: ShellRole,
  { workspacesTab = true, places = { projects: [], spaces: [] } }: { workspacesTab?: boolean; places?: RoutePlaces } = {},
): ShellRoute | null {
  const [first = "dashboard", second, ...rest] = segments.map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment; // a stray "%" in the URL
    }
  });
  // Only a project goes deeper: /projects/{id}/notes(/{noteId}).
  if (rest.length && first !== PAGE_PATHS.project) return null;
  // A task link: a real task this person can open, shown over My Tasks
  // (opened from inside the app, it stays over the current page).
  if (first === "tasks") {
    if (!second || !places.tasks || !Object.hasOwn(places.tasks, second)) return null;
    return { page: "mytasks", setTab: null, teamId: null, detailId: second };
  }
  const page = Object.hasOwn(PATH_PAGES, first) ? PATH_PAGES[first] : undefined;
  if (!page) return null;
  const route = (p: Partial<ShellRoute>): ShellRoute => ({ page, setTab: null, teamId: null, ...p });
  switch (page) {
    case "project": {
      const [tab, noteId, ...more] = rest;
      if (!second || !places.projects.includes(second) || more.length || (tab && tab !== "notes")) return null;
      // A note link (/notes/{noteId}) opens the Notes tab; the note itself comes with Phase 8.
      void noteId;
      return route({ projectId: second, projectNotes: !!tab });
    }
    case "space":
      return second && places.spaces.includes(second) ? route({ spaceId: second }) : null;
    case "team":
      if (isLimited(role)) return null;
      // "default" is the team everyone is in; named teams come with Settings → Team.
      if (second && second !== "default") return null;
      return route({ teamId: second || null });
    case "settings": {
      const key = second || "profile";
      const tab = Object.hasOwn(PATH_SETTINGS_TABS, key) ? PATH_SETTINGS_TABS[key] : undefined;
      if (!tab || (["depts", "sprints", "imports"].includes(tab) && isLimited(role))) return null;
      if (tab === "api" && role === "guest") return null;
      if (tab === "workspaces" && !workspacesTab) return null;
      return route({ setTab: tab });
    }
    default:
      // Inbox items and notes (/inbox/{id}, /notes/{id}) come with Phases 8 and 10.
      return second ? null : route({});
  }
}
