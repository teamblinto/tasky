// Opening a search result shows its project in the sidebar: the places it is in open.
import { afterEach, expect, it, vi } from "vitest";
import type { SearchRow } from "@/lib/search";
import type { Snapshot } from "@/server/snapshot";
import { searchValues, type SearchDeps } from "@/ui/search/searchValues";
import type { UiState } from "@/ui/shell/viewModel";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const server = {
  projects: [{ id: "p1", name: "Site", spaceId: "s1", folderId: "f1" }],
  tasks: { t1: { id: "t1", projectId: "p1" }, t2: { id: "t2", projectId: "" } },
} as unknown as Snapshot;

function pick(row: Partial<SearchRow>) {
  vi.useFakeTimers();
  const scrollIntoView = vi.fn();
  const getElementById = vi.fn(() => ({ scrollIntoView }));
  vi.stubGlobal("document", { getElementById });
  let ui = { searchOpen: true, searchQuery: "x", searchIndex: 0, projectTabs: {}, closed: { s1: true, f1: true, s2: true }, wsSecOpen: false, fdSecClosed: true, pjSecClosed: true } as unknown as UiState;
  const deps: SearchDeps = { getServer: () => server, getUi: () => ui, setUi: (patch) => void (ui = { ...ui, ...patch }), openPage: vi.fn(), openTask: vi.fn(), focusInput: vi.fn() };
  searchValues(server, { ...ui, searchOpen: false }, deps).pick(row as SearchRow);
  vi.runAllTimers();
  return { ui, getElementById, scrollIntoView };
}

it.each([
  { kind: "Task", id: "t1" },
  { kind: "Project", id: "p1" },
  { kind: "Note", id: "n1", pid: "p1" },
] as Partial<SearchRow>[])("a $kind result opens its space and folder and scrolls to the project", (row) => {
  const { ui, getElementById, scrollIntoView } = pick(row);
  expect(ui).toMatchObject({ closed: { s1: false, f1: false, s2: true }, wsSecOpen: true, fdSecClosed: false, pjSecClosed: false });
  expect(getElementById).toHaveBeenCalledWith("zt-project-p1");
  expect(scrollIntoView).toHaveBeenCalled();
});

it("a result outside any project leaves the sidebar alone", () => {
  for (const row of [{ kind: "Task", id: "t2" }, { kind: "Note", id: "n2" }] as Partial<SearchRow>[]) {
    const { ui, scrollIntoView } = pick(row);
    expect(ui.closed).toEqual({ s1: true, f1: true, s2: true });
    expect(scrollIntoView).not.toHaveBeenCalled();
  }
});
