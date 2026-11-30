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
