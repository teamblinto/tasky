// Per-person UI choices (Phase 9; removes differences.md #14): the sidebar's
// layout and the task lists' choices are saved in the person's membership
// (`me.prefs`), as the prototype saved them in its account state, and read
// once when the workspace opens (WorkspaceApp's first UI state).
//
// Saved quietly: changes are collected for a moment and sent as one
// `me.prefs` merge outside the store, so a refused or unsent save never
// shows the SyncNotice or holds the page open (they are conveniences, not
// work). On leaving the page what is waiting goes with `keepalive`.
import type { PrefKey } from "@/lib/settings";
import type { UiState } from "./viewModel";

/** Each saved preference and where it lives in the UI state. */
export const PREF_UI: Record<PrefKey, (ui: UiState) => unknown> = {
  collapsed: (ui) => ui.collapsed,
  favSecOpen: (ui) => ui.favSecOpen,
  wsSecOpen: (ui) => ui.wsSecOpen,
  closed: (ui) => ui.closed,
  fdSecClosed: (ui) => ui.fdSecClosed,
  pjSecClosed: (ui) => ui.pjSecClosed,
  projTab: (ui) => ui.projectTabs,
  mtGroupBy: (ui) => ui.mtGroupBy,
  mtView: (ui) => ui.mtView,
  mtSubMode: (ui) => ui.mtSubMode,
  mtSubOpen: (ui) => ui.mtSubOpen,
  mtClosed: (ui) => ui.mtClosed,
  mtFilters: (ui) => ui.mtFilters,
  mgFilters: (ui) => ui.mgFilters,
  pjFilters: (ui) => ui.pjFilters,
  filters: (ui) => ui.filters,
  showDone: (ui) => ui.showDone,
  openGroups: (ui) => ui.openGroups,
  mtQuery: (ui) => ui.mtQuery,
  mtNew: (ui) => ui.mtNew,
  actHidden: (ui) => ui.actHidden,
  tsView: (ui) => ui.tv.tsView,
  tsExtra: (ui) => ui.tv.tsExtra,
  tsHideWk: (ui) => ui.tv.tsHideWk,
  trPrefs: (ui) => ui.tv.trPrefs,
  wlShowDone: (ui) => ui.tv.wlShowDone,
  wlHideWk: (ui) => ui.tv.wlHideWk,
};

/** The saved layout choices of the first UI state (what isn't a choice keeps WorkspaceApp's default). */
export function layoutFromPrefs(prefs: unknown): Pick<UiState, "closed" | "fdSecClosed" | "pjSecClosed" | "projectTabs"> {
  const p = (prefs ?? {}) as Record<string, unknown>;
  const obj = <T>(v: unknown): T | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : null);
  const tabs = obj<Record<string, unknown>>(p.projTab) ?? {};
  return {
    closed: Object.fromEntries(Object.entries(obj<Record<string, unknown>>(p.closed) ?? {}).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>,
    fdSecClosed: p.fdSecClosed === true,
    pjSecClosed: p.pjSecClosed === true,
    projectTabs: Object.fromEntries(Object.entries(tabs).filter(([, v]) => v === "tasks" || v === "notes")) as UiState["projectTabs"],
  };
}

type Sub = { subscribe: (fn: () => void) => () => void; getView: () => { ui: UiState } };

/**
 * Watches the UI state and saves what changed in PREF_UI. Returns a stop
 * function (which also sends what is waiting).
 */
export function startPrefsSync(store: Sub, send: (prefs: Partial<Record<PrefKey, unknown>>, keepalive: boolean) => void, delay = 800): () => void {
  const keys = Object.keys(PREF_UI) as PrefKey[];
  const json = (ui: UiState) => Object.fromEntries(keys.map((k) => [k, JSON.stringify(PREF_UI[k](ui) ?? null)]));
  let saved = json(store.getView().ui);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (keepalive: boolean) => {
    if (timer) clearTimeout(timer);
    timer = null;
    const ui = store.getView().ui;
    const now = json(ui);
    const changed = keys.filter((k) => now[k] !== saved[k]);
    if (!changed.length) return;
    saved = now;
    send(Object.fromEntries(changed.map((k) => [k, PREF_UI[k](ui) ?? null])), keepalive);
  };
  let last = store.getView().ui;
  const unsub = store.subscribe(() => {
    const ui = store.getView().ui;
    if (ui === last) return;
    last = ui;
    if (!timer) timer = setTimeout(() => flush(false), delay);
  });
  const onHide = () => flush(true);
  const win = typeof window === "undefined" ? null : window;
  win?.addEventListener("pagehide", onHide);
  return () => {
    unsub();
    win?.removeEventListener("pagehide", onHide);
    flush(true);
  };
}

/** `me.prefs` over HTTP, outside the store (see the top of this file). */
export const sendPrefs = (slug: string, tab: string) => (prefs: Partial<Record<PrefKey, unknown>>, keepalive: boolean) => {
  void fetch(`/api/w/${encodeURIComponent(slug)}/m/me.prefs`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tab-id": tab },
    body: JSON.stringify({ prefs }),
    keepalive,
  }).catch(() => {});
};
