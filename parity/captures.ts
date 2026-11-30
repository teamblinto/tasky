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
};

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
];
