// "Duplicate task" in a task's ⋯ menu (ui/tasks/taskValues.ts, SubtaskMenu.tsx,
// ui/shell/undo.ts): who sees it, one copy per click, and the message with its
// link. What is copied: tests/unit/tasks-domain.test.ts; the server's part:
// tests/db/tasks.test.ts and tests/db/files.test.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TASK_UI } from "@/lib/selectors/tasks";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";
import type { SmOpen } from "@/ui/tasks/dashTypes";
import { SubtaskMenu } from "@/ui/tasks/SubtaskMenu";
import { taskValues } from "@/ui/tasks/taskValues";

const offerUndo = vi.hoisted(() => vi.fn());
vi.mock("@/ui/shell/undo", async (original) => ({ ...(await original<object>()), offerUndo }));

function menu({ projects = ["p1"], saved = Promise.resolve(true) as Promise<boolean> } = {}) {
  const snapshot = {
    me: { id: "me", name: "Me", email: "", image: null },
    membership: { role: "owner", profile: {}, prefs: {}, priorityOrder: [] },
    workspace: { statuses: null },
    wsSettings: { statusTemplates: [], teams: [] },
    settings: { defPrio: "Normal", depts: [], subtaskLevels: 3, work: {} },
    spaces: [{ id: "s", name: "S", position: 0, statuses: null }],
    folders: [],
    projects: projects.map((id) => ({ id, spaceId: "s", folderId: null, name: "P", position: 0, statuses: null, workflow: null })),
    projectMembers: { p1: ["me"] },
    people: [],
    sprints: [],
    tasks: { a: { id: "a", projectId: "p1", parent: "", name: "a", status: "progress", priority: "Normal", assignee: "me", pm: "me", dept: "", due: "", time: "", estimate: {} } },
  } as unknown as Snapshot;
  let ui = {
    ...DEFAULT_TASK_UI,
    page: "project",
    projectId: "p1",
    mtClosed: {},
    menu: { type: "sub", from: "mt", id: "a", move: false, statusItem: false },
    mtDraft: "",
    mtDraftTask: { priority: "Normal", assignee: "me", due: "", time: "", start: "", startTime: "" },
    tv: {},
  } as unknown as UiState;
  const duplicate = vi.fn(() => ({ id: "copy000001", saved }));
  const openTask = vi.fn();
  const deps = {
    getUi: () => ui,
    setUi: (patch: Partial<UiState>) => void (ui = { ...ui, ...patch }),
    getServer: () => snapshot,
    acts: { duplicate, inPriority: () => false },
    openTask,
    workspaceSlug: "studio",
    today: "2026-11-30",
  } as unknown as Parameters<typeof taskValues>[2];
  const sm = taskValues(snapshot, ui, deps).sm as SmOpen;
  return { sm, ui: () => ui, duplicate, openTask };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const html = (sm: SmOpen) => renderToStaticMarkup(createElement(SubtaskMenu, { v: { sm, closeMenus: () => {}, stop: () => {} } }));

describe("Duplicate task in the ⋯ menu", () => {
  beforeEach(() => offerUndo.mockClear());

  it("is a menu item for whoever can open the project, and not shown to others", () => {
    expect(html(menu().sm)).toMatch(/<button[^>]*role="menuitem"[^>]*>(?:(?!<\/button>).)*Duplicate task<\/button>/);
    expect(html(menu({ projects: [] }).sm)).not.toContain("Duplicate task");
  });

  it("closes the menu, keeps the copy shown in the list, and says so with a link once it is saved", async () => {
    let answer!: (ok: boolean) => void;
    const m = menu({ saved: new Promise((r) => (answer = r)) });
    m.sm.duplicate();
    expect(m.duplicate).toHaveBeenCalledExactlyOnceWith("a");
    expect(m.ui().menu).toBeNull();
    expect(m.ui().mtNew).toEqual(["copy000001"]);
    await tick();
    expect(offerUndo).not.toHaveBeenCalled();
    answer(true);
    await tick();
    expect(offerUndo).toHaveBeenCalledExactlyOnceWith("Task duplicated", undefined, { label: "Open", href: "/studio/tasks/copy000001", open: expect.any(Function) });
    offerUndo.mock.calls[0][2].open();
    expect(m.openTask).toHaveBeenCalledExactlyOnceWith("copy000001");
  });

  it("a double click makes one copy", () => {
    const m = menu();
    m.sm.duplicate();
    m.sm.duplicate();
    expect(m.duplicate).toHaveBeenCalledTimes(1);
  });

  it("says nothing when the copy isn't saved (the SyncNotice does)", async () => {
    const m = menu({ saved: Promise.resolve(false) });
    m.sm.duplicate();
    await tick();
    expect(offerUndo).not.toHaveBeenCalled();
  });
});
