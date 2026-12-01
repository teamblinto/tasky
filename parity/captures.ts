// The single list of parity captures (implementation-plan §5.3): route ×
// role × viewport × state. Each phase owns the rows for its routes.
// tests/e2e/parity/visual.spec.ts runs every row against both apps.

export type Persona = "owner" | "manager" | "member" | "guest" | "signed-out";

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  laptop: { width: 1024, height: 768 },
  phone: { width: 390, height: 844 },
} as const;

export type ViewportName = keyof typeof VIEWPORTS;

export type Capture = {
  id: string;
  phase: number;
  /** Path on each app. Usually the same; a parity fixture page may differ. */
  route: { prototype: string; app: string };
  roles: Persona[];
  viewports: ViewportName[];
  /** The state shown, e.g. "default", "menu-open", "empty". */
  state: string;
  /**
   * Render the server HTML only (page scripts blocked). For states the
   * prototype shows only before its client code runs, like LoadingScreen.
   */
  serverHtmlOnly?: boolean;
  /** Text that must be visible before the capture (both apps). */
  waitForText?: string;
  /** Data in both apps (tests/e2e/parity/fixtures.ts). Omitted: whatever is loaded. */
  fixture?: "seed" | "empty" | "empty-2ws";
  /**
   * Compare only these elements (one screenshot each) instead of the page.
   * The shell rows use it: the content area is a later phase's page.
   */
  regions?: string[];
  /** An interaction run in both apps before the capture (tests/e2e/parity/harness.ts ACTIONS). */
  action?: "shortcuts" | "workspace-switcher" | "mobile-drawer";
};

const ALL_ROLES: Persona[] = ["owner", "manager", "member", "guest"];
const ALL_VIEWPORTS: ViewportName[] = ["desktop", "laptop", "phone"];
/** The shell: the sidebar (desktop and laptop) and the header. Phones have no visible sidebar. */
const SHELL_REGIONS = [".zt-aside:not([inert])", ".zt-header"];

export const CAPTURES: Capture[] = [
  {
    // The prototype's "/" renders LoadingScreen ("Loading your workspace…")
    // until its client code redirects; with scripts blocked it stays.
    id: "loading-screen",
    phase: 1,
    route: { prototype: "/", app: "/__parity/loading" },
    roles: ["signed-out"],
    viewports: ["desktop", "laptop", "phone"],
    state: "default",
    serverHtmlOnly: true,
    waitForText: "Loading your workspace…",
  },

  // Phase 2: account pages and the empty-workspace shell.
  { id: "login", phase: 2, route: { prototype: "/login", app: "/login" }, roles: ["signed-out"], viewports: ALL_VIEWPORTS, state: "default", waitForText: "Continue with Google" },
  { id: "no-access", phase: 2, route: { prototype: "/no-access", app: "/no-access" }, roles: ["signed-out"], viewports: ALL_VIEWPORTS, state: "default", waitForText: "You're not part of a workspace yet" },
  { id: "not-found", phase: 2, route: { prototype: "/x", app: "/x" }, roles: ["signed-out"], viewports: ALL_VIEWPORTS, state: "default", waitForText: "Page not found" },
  {
    // Omar is an approved creator in both apps (seed approvedCreators).
    id: "create-workspace",
    phase: 2,
    route: { prototype: "/create-workspace", app: "/create-workspace" },
    roles: ["owner"],
    viewports: ALL_VIEWPORTS,
    state: "default",
    fixture: "seed",
    waitForText: "Create your workspace",
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state: "empty-workspace",
    fixture: "empty",
    regions: SHELL_REGIONS,
    waitForText: "Your workspace",
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ["owner", "guest"],
    viewports: ["desktop", "phone"],
    state: "shortcuts-open",
    fixture: "empty",
    waitForText: "Your workspace",
    action: "shortcuts",
    regions: ['[aria-labelledby="zt-shortcuts-title"]'],
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ["owner"],
    viewports: ["desktop", "laptop"],
    state: "workspace-switcher-open",
    fixture: "empty-2ws",
    waitForText: "Your workspace",
    action: "workspace-switcher",
    regions: [".zt-ws-menu", ".zt-aside"],
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ALL_ROLES,
    viewports: ["phone"],
    state: "mobile-drawer-open",
    fixture: "empty",
    waitForText: "Your workspace",
    action: "mobile-drawer",
    regions: [".zt-aside"],
  },
];
