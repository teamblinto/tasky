// Phase 9 B: per-person UI choices (removes differences.md #14). What is
// read at start, and what is saved as the UI changes: one merged me.prefs
// per pause, only the keys that changed, the rest on leaving.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PREF_KEYS } from "@/lib/settings";
import { taskUiFromPrefs } from "@/lib/selectors/tasks";
import { TIME_VIEWS_UI } from "@/lib/selectors/timeViews";
import { layoutFromPrefs, PREF_UI, startPrefsSync } from "@/ui/shell/prefsSync";
import type { UiState } from "@/ui/shell/viewModel";

function fakeStore(ui: Partial<UiState>) {
  let view = { ui: { collapsed: false, closed: {}, showDone: false, mtQuery: "", projectTabs: {}, tv: TIME_VIEWS_UI } as unknown as UiState };
  view = { ui: { ...view.ui, ...ui } };
  const subs = new Set<() => void>();
  return {
    subscribe: (fn: () => void) => (subs.add(fn), () => void subs.delete(fn)),
    getView: () => view,
    set(patch: Partial<UiState>) {
      view = { ui: { ...view.ui, ...patch } };
      for (const fn of subs) fn();
    },
  };
}

describe("prefs sync", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("every saved key has a UI field, and every UI field is a saved key", () => {
    expect(Object.keys(PREF_UI).sort()).toEqual([...PREF_KEYS].sort());
  });
  it("reads the sidebar layout from saved prefs, ignoring bad values", () => {
    expect(layoutFromPrefs({ closed: { a: true, b: "x" }, fdSecClosed: true, projTab: { p: "notes", q: "bad" } })).toEqual({
      closed: { a: true },
      fdSecClosed: true,
      pjSecClosed: false,
      projectTabs: { p: "notes" },
    });
    expect(layoutFromPrefs(null)).toEqual({ closed: {}, fdSecClosed: false, pjSecClosed: false, projectTabs: {} });
  });
  it("still loads an old stored view, and the workflow view", () => {
    expect(taskUiFromPrefs({ mtView: { project: "board", mytasks: "list" } }).mtView).toEqual({ project: "board", mytasks: "list" });
    expect(taskUiFromPrefs({ mtView: { project: "workflow" } }).mtView).toEqual({ project: "workflow" });
    expect(taskUiFromPrefs({ mtView: "board" }).mtView).toEqual({});
  });
  it("sends one merge of only the changed keys after a pause, and what is left on stop", () => {
    const store = fakeStore({});
    const sent: [Record<string, unknown>, boolean][] = [];
    const stop = startPrefsSync(store, (p, k) => sent.push([p, k]), 800);
    store.set({ collapsed: true });
    store.set({ showDone: true });
    store.set({ menu: null } as Partial<UiState>); // not a preference
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(800);
    expect(sent).toEqual([[{ collapsed: true, showDone: true }, false]]);
    store.set({ collapsed: true }); // unchanged value: nothing to send
    vi.advanceTimersByTime(800);
    expect(sent).toHaveLength(1);
    store.set({ mtQuery: "abc" });
    stop();
    expect(sent[1]).toEqual([{ mtQuery: "abc" }, true]);
  });
});
