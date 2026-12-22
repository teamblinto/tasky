// The header search's values (prototype AppRoot.jsx:82-143) and opening a
// result (searchResultState, search.js:108-142). Results come from the
// client store only (lib/search.ts).
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import type { ShellRoute } from "@/lib/routes";
import { searchSnapshot, type SearchGroup, type SearchRow } from "@/lib/search";
import { projectStatuses } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { revealPlace } from "@/ui/places/placeValues";
import type { SearchVals } from "@/ui/shell/types";
import type { UiState } from "@/ui/shell/viewModel";

export type SearchDeps = {
  getServer: () => Snapshot;
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  /** Opens a page (asks first when changes aren't saved). */
  openPage: (route: Partial<ShellRoute>) => void;
  /** Opens a task over the page (asks first when changes aren't saved). */
  openTask: (id: string) => void;
  focusInput: () => void;
};

export type SearchView = SearchVals & {
  results: SearchGroup[];
  /** The highlighted row, over all groups. */
  index: number;
  hover: (index: number) => void;
  pick: (row: SearchRow) => void;
  /** A task row's status circle colour. */
  statusColor: (task: NonNullable<SearchRow["task"]>) => string;
  /** A task row's avatar: its assignee, or me when it has none (getProfile(assignee || "me")). */
  person: (task: NonNullable<SearchRow["task"]>) => { name: string; image: string | null };
};

const rowsOf = (s: Snapshot, ui: UiState) => searchSnapshot(s, ui.searchQuery).flatMap((g) => g.rows);

export function searchValues(s: Snapshot, ui: UiState, d: SearchDeps): SearchView {
  const open = ui.searchOpen && !!ui.searchQuery.trim();
  const results = open ? searchSnapshot(s, ui.searchQuery) : [];
  const count = results.reduce((n, g) => n + g.rows.length, 0);
  const index = Math.min(ui.searchIndex, Math.max(0, count - 1));

  const pick = (row: SearchRow) => {
    const ui = d.getUi();
    d.setUi({ searchOpen: false, searchQuery: "", searchIndex: 0, menu: null, ...(row.kind === "Task" ? { inboxId: null } : {}) });
    if (row.kind === "Task") d.openTask(row.id);
    else if (row.kind === "Project") d.openPage({ page: "project", projectId: row.id, projectNotes: ui.projectTabs[row.id] === "notes" });
    // A project note: the project's Notes tab, with the note open.
    else if (row.pid) d.openPage({ page: "project", projectId: row.pid, projectNotes: true, noteId: row.id });
    else d.openPage({ page: "notes", noteId: row.id });
    const { projects, tasks } = d.getServer();
    const projectId = row.kind === "Task" ? tasks[row.id]?.projectId : row.kind === "Project" ? row.id : row.pid;
    const project = projects.find((p) => p.id === projectId);
    if (project) revealPlace(d, project, "zt-project-" + project.id);
  };

  return {
    open,
    query: ui.searchQuery,
    activeId: count ? `search-result-${index}` : undefined,
    results,
    index,
    setQuery: (event: ChangeEvent<HTMLInputElement>) => d.setUi({ searchQuery: event.target.value, searchOpen: true, searchIndex: 0 }),
    focus: () => d.setUi({ searchOpen: true, searchIndex: 0, menu: null }),
    clear: (event: MouseEvent) => {
      event.preventDefault();
      d.setUi({ searchQuery: "", searchIndex: 0 });
      d.focusInput();
    },
    // Phones' "Cancel": close the results and empty the field.
    close: () => d.setUi({ searchOpen: false, searchQuery: "", searchIndex: 0 }),
    key: (event: KeyboardEvent<HTMLInputElement>) => {
      if (!["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      const ui = d.getUi();
      const rows = rowsOf(d.getServer(), ui);
      const at = Math.min(ui.searchIndex, Math.max(0, rows.length - 1));
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        d.setUi({ searchOpen: true, searchIndex: rows.length ? (at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length : 0 });
      } else if (event.key === "Enter") {
        if (!rows[at]) return;
        pick(rows[at]);
        event.currentTarget.blur();
      } else {
        d.setUi({ searchOpen: false });
        event.currentTarget.blur();
      }
    },
    hover: (i: number) => d.setUi({ searchIndex: i }),
    pick,
    statusColor: (task) =>
      projectStatuses({ workspaceStatuses: s.workspace.statuses, spaces: s.spaces, folders: s.folders, projects: s.projects }, task.projectId).find((x) => x.id === task.status)?.color ||
      "#9CA3AF",
    person: (task) => {
      const p = s.people.find((x) => x.id === (task.assignee || s.me.id));
      return { name: p?.name ?? "Former member", image: p?.image ?? null };
    },
  };
}
