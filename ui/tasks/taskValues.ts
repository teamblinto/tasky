// The task screens' view values: the selectors' data (lib/selectors/tasks.ts)
// joined with the prototype's handlers, under the prototype's names — the
// list view-model `mt` (`tn`, TMB:4714-5770), the filter panel `fl` (`fa`,
// TMB:2039-2640), the row field popover `fp` (`Gb`, TMB:4072-4191), the row
// ⋯ menu `sm` (`t4`, TMB:4497-4700 + TM:2078-2090), the Priority List ⋯
// menu `mm` (`Kb`, TMB:4409-4496) and the Dashboard (TMB:774-1110,
// 1906-2000, 12855-12910). Writes go through taskActs (the store's
// optimistic queue); everything else is UI state.
import type { FileDeps } from "@/ui/files";
import type { ChangeEvent, DragEvent, KeyboardEvent, MouseEvent, SyntheticEvent } from "react";
import {
  DASH_FILTERS,
  groupScopeKey,
  LIST_FILTERS,
  listFilters,
  listPageOf,
  priorityIds,
  selectDashboard,
  selectTaskList,
  taskContext,
  type FilterState,
  type ListPage,
  statusGroups,
  type StatusGroup,
  type TaskUi,
} from "@/lib/selectors/tasks";
import { createId } from "@/lib/ids";
import { formatDate } from "@/lib/dateFormat";
import { monthGrid } from "@/lib/dates";
import type { Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import type { TaskMenu, UiState } from "@/ui/shell/viewModel";
import { PRIORITY_COLORS } from "@/ui/palette";
import type { DashboardVals, MineGroup, MmVals, PriorityRow, SmVals } from "./dashTypes";
import type { FlDay, FlVals, FpOption, FpVals, OptMenuVals } from "./filterTypes";
import type { MtGroup, MtRow, MtVals } from "./mtTypes";
import { dialogValues } from "./dialogValues";
import { detailValues, IB_COMPOSER, type DetailDeps } from "./detailValues";
import { followItem } from "@/ui/inbox/follow";
import { loadWorkflow, openStatusEditor } from "@/ui/places/statusEditorValues";
import { offerUndo } from "@/ui/shell/undo";
import type { TaskActs } from "./taskActs";
import { runLabel } from "@/ui/runs/runValues";

type Ev = { stopPropagation?: () => void; preventDefault?: () => void } | undefined | null;
const stop = (e: Ev) => e?.stopPropagation?.();
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const PRIOS = ["Urgent", "High", "Medium", "Normal", "Low"] as const;
const prioColor = (p: string) => PRIORITY_COLORS[p as keyof typeof PRIORITY_COLORS];

export type TaskDeps = {
  acts: TaskActs;
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  getServer: () => Snapshot;
  /** The button a field popover or row menu opens from (the prototype's taskFieldAnchor / taskMenuAnchor). */
  anchor: HTMLElement | null;
  setAnchor: (el: HTMLElement | null) => void;
  /** Drag source, set synchronously on dragstart (the prototype's `t._drag`). */
  drag: { current: { src: "prio" | "mine"; id: string } | null };
  /** The chips the date picker and the Create task project menu open from (taskDateAnchor, createProjectAnchor). */
  refs: { date: HTMLElement | null; ctProj: HTMLElement | null };
  workspaceSlug: string;
  today: string;
  /** Saves a task's links (task detail: the task.setLinks mutation). */
  setTaskLinks?: (id: string, links: { url: string; title: string }[]) => void;
  /** Opens a task in the detail panel (asks first when changes aren't saved). */
  openTask?: (id: string) => void;
  /** Uploads (Phase 7). */
  files?: FileDeps;
};

/** Where a popover opens: below `el`, relative to the app root (`[data-zt-root]`). */
function below(el: HTMLElement, width: number, gap: number) {
  const root = el.closest("[data-zt-root]") ?? document.body;
  const r = el.getBoundingClientRect();
  const o = root.getBoundingClientRect();
  return { left: Math.min(r.left - o.left, (window.innerWidth || 1440) - width), top: r.bottom - o.top + gap };
}

const taskUiOf = (ui: UiState): TaskUi => ui as unknown as TaskUi;

export function taskValues(server: Snapshot, ui: UiState, d: DetailDeps) {
  const ctx = taskContext(server, d.today);
  const tui = taskUiOf(ui);
  const page = listPageOf(ui);
  const menu = ui.menu && typeof ui.menu === "object" && ui.menu.type !== "spmenu" ? (ui.menu as TaskMenu) : null;
  const closeMenu = () => d.setUi({ menu: null });
  /** Opens (or, the same one again, closes) a task menu. */
  const toggleMenu = (next: TaskMenu, same: (m: TaskMenu) => boolean, anchor?: HTMLElement) => {
    const cur = d.getUi().menu;
    if (cur && typeof cur === "object" && cur.type !== "spmenu" && same(cur as TaskMenu)) return closeMenu();
    if (anchor) d.setAnchor(anchor);
    d.setUi({ menu: next });
  };
  /** The field popover for task `id` (TMB `cn`). "_mtnew" is the list's inline add. */
  const openField = (id: string, field: Extract<TaskMenu, { type: "field" }>["field"]) => (e: MouseEvent) => {
    stop(e);
    toggleMenu({ type: "field", field, id }, (m) => m.type === "field" && m.field === field && m.id === id, e.currentTarget as HTMLElement);
  };
  const dv = dialogValues(server, ui, d, ctx, openField);
  const helpers = { openField, openDate: dv.openDate, linkForm: dv.linkForm, linkRow: dv.linkRow };
  const detail = detailValues(server, ui, d, ctx, helpers);
  const openDue = (id: string) => dv.openDate(id, "due");
  /** Row, card and Dashboard clicks open the task (asking first when changes aren't saved). */
  const openTask = (id: string) => d.openTask?.(id);

  const filterKey = (p: ListPage) => (p === "project" ? "pjFilters" : p === "managing" ? "mgFilters" : "mtFilters") as "pjFilters" | "mgFilters" | "mtFilters";
  /** Change the open page's filter (`Qa`, TMB:2076-2096). */
  const editFilter = (fn: (f: FilterState) => void) => {
    const now = d.getUi();
    const p = listPageOf(now);
    const base = p ? listFilters(taskUiOf(now), p) : (now.filters ?? DASH_FILTERS);
    const f: FilterState = { ...base, status: { ...base.status }, prio: { ...base.prio }, from: base.from || "", to: base.to || "", sprint: base.sprint || "" };
    fn(f);
    d.setUi(p ? ({ [filterKey(p)]: f, mtNew: [] } as Partial<UiState>) : { filters: f });
  };

  // ---- List (`mt`) --------------------------------------------------------
  const list = page ? selectTaskList(server, tui, d.today, ctx) : null;
  const groupPick = (id: string) => () => {
    const now = d.getUi();
    if (!page) return;
    d.setUi({ menu: null, mtGroupBy: { ...now.mtGroupBy, [page]: id }, mtAdd: null, mtDraft: "", mtNew: [] });
  };
  let mt: MtVals & OptMenuVals;
  // An open task hides the list it shows over (`mt.show`, TMB:4721).
  if (!list || !page || (page === "project" && ui.projectNotes) || (!!ui.detailId && !!server.tasks[ui.detailId])) {
    mt = { show: false } as MtVals & OptMenuVals;
  } else {
    const subIsOpen = (id: string) => (list.subMode === "expanded" ? ui.mtSubOpen[id] !== false : ui.mtSubOpen[id] === true);
    const runOf = (id: string) => {
      const run = server.tasks[id]?.run;
      return run && runLabel(run, server.aiRunner, new Date(), ctx.prefs);
    };
    const rowOf = (r: (typeof list.groups)[number]["rows"][number]): MtRow => ({
      ...r,
      run: runOf(r.id),
      openStatus: openField(r.id, "status"),
      toggleSubs: (e) => {
        stop(e);
        d.setUi({ mtSubOpen: { ...d.getUi().mtSubOpen, [r.id]: !subIsOpen(r.id) } });
      },
      typeName: (e) => d.setUi({ renameDraft: e.target.value }),
      saveName: () => {
        const now = d.getUi();
        if (now.renameId !== r.id) return;
        d.acts.rename(r.id, now.renameDraft || "");
        d.setUi({ renameId: null, renameDraft: null });
      },
      nameKey: (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          d.setUi({ renameId: null, renameDraft: null });
        }
      },
      open: (e) => {
        stop(e);
        if (d.getUi().renameId !== r.id) openTask(r.id);
      },
      key: (e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          openTask(r.id);
        }
      },
      moreBg: menu?.type === "sub" && menu.id === r.id ? "#E5E7EB" : "transparent",
      moreFg: menu?.type === "sub" && menu.id === r.id ? "#111827" : "#6B7280",
      openMenu: (e) => {
        stop(e);
        toggleMenu(
          { type: "sub", from: "mt", id: r.id, move: false, statusItem: list.boardByStatus && list.isBoard },
          (m) => m.type === "sub" && m.id === r.id,
          e.currentTarget as HTMLElement,
        );
      },
      openPrio: openField(r.id, "priority"),
      openDue: openDue(r.id),
      openAssignee: openField(r.id, "assignee"),
      openDept: openField(r.id, "dept"),
    });
    const groupOf = (g: (typeof list.groups)[number]): MtGroup => ({
      ...g,
      toggle: () => d.setUi({ mtClosed: { ...d.getUi().mtClosed, [groupScopeKey(tui, g.key)]: g.open } }),
      rows: g.rows.map(rowOf),
      startAdd: (e) => {
        stop(e);
        d.setUi({
          mtAdd: g.key,
          mtDraft: "",
          mtDraftTask: { priority: server.settings.defPrio, assignee: server.me.id, due: "", time: "", start: "", startTime: "" },
          mtClosed: { ...d.getUi().mtClosed, [groupScopeKey(tui, g.key)]: false },
          menu: null,
        });
      },
    });
    const groups = list.groups.map(groupOf);
    const boardGroups = list.boardGroups.map(groupOf);
    const draft = ui.mtDraftTask;
    const av = ctx.person(draft.assignee);
    const hasDraft = !!ui.mtDraft.trim();
    const optMenu = menu?.type === "mtopt" ? menu : null;
    const filterMenu = menu?.type === "filter" && !menu.only;
    const cancelAdd = (e?: Ev) => {
      stop(e);
      d.setUi({ mtAdd: null, mtDraft: "", menu: null });
    };
    const saveAdd = (e?: Ev) => {
      stop(e);
      const now = d.getUi();
      const name = now.mtDraft.trim();
      const g = list.groups.find((x) => x.key === now.mtAdd);
      if (!name || !g || page !== "project" || !ui.projectId) return;
      const id = createId();
      const t = now.mtDraftTask;
      d.acts.create({
        id,
        projectId: ui.projectId,
        parent: "",
        name,
        status: (g.patch?.status as string | undefined) ?? "todo",
        priority: t.priority as Task["priority"] as (typeof PRIOS)[number],
        assignee: t.assignee,
        pm: server.me.id,
        dept: "",
        due: t.due,
        start: t.start,
        startTime: t.startTime,
        time: t.time,
        estimate: {},
        repeat: null,
        descHtml: "",
        links: [],
      });
      d.setUi({ mtDraft: "", mtAdd: null, mtClosed: { ...now.mtClosed, [groupScopeKey(tui, g.key)]: false }, mtNew: [...now.mtNew, id], menu: null });
    };
    /** The group's status as the task's own project has it (a group can hold several projects' statuses of one name). */
    const statusFor = (t: Task, g: (typeof list.groups)[number]) => ctx.statusList(t.projectId).find((x) => g.statusIds.includes(x.id))?.id;
    const canMoveTo = (taskId: string, key: string) => {
      const t = d.getServer().tasks[taskId];
      const g = list.boardGroups.find((x) => x.key === key);
      if (!t || !g?.dropPatch) return false;
      const uid = g.dropPatch.assignee;
      if (uid && !(server.projectMembers[t.projectId] ?? []).includes(uid)) return false;
      return !g.dropPatch.status || !!statusFor(t, g);
    };
    mt = {
      show: true,
      groups,
      boardGroups,
      empty: list.empty,
      emptyTitle: list.emptyTitle,
      emptyText: list.emptyText,
      view: list.view,
      setView: (view) => d.setUi({ mtView: { ...d.getUi().mtView, [page]: view }, menu: null }),
      isBoard: list.isBoard,
      workflowSetup: list.workflowSetup,
      setUpWorkflow: () => {
        const id = d.getUi().projectId;
        if (!id) return;
        d.setUi({ menu: null, sed: openStatusEditor(d.getServer(), { type: "project", id }, { turnOn: true }) });
        void loadWorkflow(d, id);
      },
      boardDrag: list.boardDrag,
      boardByStatus: list.boardByStatus,
      canMoveTo,
      // Dropped back where it shows (a subtask sits in its parent's column), or not allowed: nothing (TM:2066-2077).
      moveTask: (taskId, key) => {
        const g = list.boardGroups.find((x) => x.key === key);
        if (!g?.dropPatch || g.rows.some((r) => r.id === taskId) || !canMoveTo(taskId, key)) return;
        const t = d.getServer().tasks[taskId];
        const patch = (g.dropPatch.status ? { status: statusFor(t, g) } : g.dropPatch) as Record<string, string>;
        if (Object.keys(patch).every((k) => (t[k as keyof Task] || "") === patch[k])) return;
        d.acts.update(taskId, patch, () => {
          // A Workflow column shows even when the filter hides its status: keep a card dropped there shown,
          // like one added there. A completed one is left to the filter.
          if (list.view === "workflow" && patch.status) {
            const kept = d.getUi().mtNew;
            if (patch.status === "done") {
              if (kept.includes(taskId)) d.setUi({ mtNew: kept.filter((id) => id !== taskId) });
            } else if (listFilters(tui, "project").status[patch.status] === false && !kept.includes(taskId)) {
              d.setUi({ mtNew: [...kept, taskId] });
            }
          }
        });
        closeMenu();
      },
      groupLabel: list.groupLabel,
      groupTip: list.groupTip,
      groupBorder: list.groupBorder,
      groupBtnBg: list.groupActive ? "#E6F4FF" : optMenu ? "#F3F4F6" : "#FFFFFF",
      groupFg: list.groupFg,
      groupWeight: list.groupWeight,
      groupOpenStr: optMenu ? "true" : "false",
      optOpen: !!optMenu,
      openGroupBy: (e) => {
        stop(e);
        const el = e.currentTarget as HTMLElement;
        const at = below(el, 236, 4);
        toggleMenu({ type: "mtopt", field: "group", ...at }, (m) => m.type === "mtopt");
      },
      closeOpt: closeMenu,
      optLeft: optMenu ? `${optMenu.left}px` : "0px",
      optTop: optMenu ? `${optMenu.top}px` : "0px",
      optTitle: "Group tasks",
      optSections: optMenu
        ? [
            {
              title: "Group by",
              opts: list.groupOptions.map((o) => {
                const checked = o.id === list.groupBy;
                return { id: o.id, label: o.label, isDefault: o.id === "status", checked, checkedStr: checked ? "true" : "false", rowBg: checked ? "#F9FAFB" : "transparent", pick: groupPick(o.id) };
              }),
              reset: groupPick("status"),
            },
          ]
        : [],
      openFilter: (e) => openPanel(e),
      filterOpenStr: filterMenu ? "true" : "false",
      filterActive: list.filterActive,
      clearFilters: (e) => fl.clear(e as MouseEvent<HTMLButtonElement>),
      subModes: list.subModes.map((m) => ({ ...m, pick: () => d.setUi({ mtSubMode: m.id, mtSubOpen: {}, mtNew: [], menu: null }) })),
      subsOn: list.subsOn,
      subsBg: list.subsBg,
      subsFg: list.subsFg,
      closedBg: list.closedBg,
      closedFg: list.closedFg,
      doneStr: list.doneStr,
      doneLabel: list.doneLabel,
      toggleDone: (e) => {
        stop(e);
        editFilter((f) => {
          const on = f.status.done;
          f.status.done = !(on !== undefined && on !== false);
        });
        closeMenu();
      },
      resetAllShow: list.resetAllShow,
      resetAll: (e) => {
        stop(e);
        d.setUi({ [filterKey(page)]: LIST_FILTERS, mtNew: [], menu: null, mtGroupBy: { ...d.getUi().mtGroupBy, [page]: "status" }, mtAdd: null, mtDraft: "", mtSubMode: "collapsed", mtSubOpen: {} } as Partial<UiState>);
      },
      searchPh: list.searchPh,
      query: list.query,
      setQuery: (e) => d.setUi({ mtQuery: e.target.value, mtNew: [] }),
      draft: ui.mtDraft,
      typeDraft: (e: ChangeEvent<HTMLInputElement>) => d.setUi({ mtDraft: e.target.value }),
      draftKey: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
          e.preventDefault();
          saveAdd();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancelAdd();
        }
      },
      newPrio: openField("_mtnew", "priority"),
      newPrioLabel: draft.priority,
      newPrioColor: prioColor(draft.priority),
      newDue: openDue("_mtnew"),
      newHasDue: !!draft.due,
      newNoDue: !draft.due,
      newDueLabel: draft.due ? ctx.dateLabel(draft.due) + (draft.time ? ", " + ctx.timeLabel(draft.time) : "") : "",
      newAssignee: openField("_mtnew", "assignee"),
      newAvName: av[0],
      newAvIni: av[1],
      newAvBg: av[2],
      newAvFg: av[3],
      saveBg: hasDraft ? "#0070C9" : "#93C5FD",
      saveCursor: hasDraft ? "pointer" : "default",
      saveOffStr: hasDraft ? "false" : "true",
      cancelAdd,
      saveAdd,
    };
  }

  // ---- Dashboard ----------------------------------------------------------
  const pgDash = ui.page === "dashboard";
  const dash = pgDash ? selectDashboard(server, tui, d.today, ctx) : null;

  // ---- Filter panel (`fl`) -------------------------------------------------
  const fMenu = menu?.type === "filter" ? menu : null;
  const only = fMenu?.only ?? null;
  const f: FilterState = page ? listFilters(tui, page) : (ui.filters ?? DASH_FILTERS);
  const base = page ? LIST_FILTERS : DASH_FILTERS;
  const active = page ? list!.filterActive : !!dash?.filterActive;
  const statusList: StatusGroup[] = (list ?? dash)?.statuses ?? statusGroups(ctx);
  const usedStatuses = (list ?? dash)?.usedStatuses ?? [];
  function openPanel(e: MouseEvent) {
    stop(e);
    const cur = d.getUi().menu;
    if (cur && typeof cur === "object" && cur.type === "filter") return closeMenu();
    const at = below(e.currentTarget as HTMLElement, 312, 6);
    d.setUi({ menu: { type: "filter", ...at, cal: false }, fView: null });
  }
  const statusOn = (x: FilterState, id: string) => (x.status[id] === undefined ? base.status[id] !== false : x.status[id] !== false);
  const look = <T extends { checked: boolean }>(o: T) => ({ ...o, cBorder: o.checked ? "#0091FF" : "#E5E7EB", cBg: o.checked ? "#F0F7FF" : "#FFFFFF", cFg: o.checked ? "#0060AD" : "#4B5563", cWeight: o.checked ? 600 : 500 });
  const curFilter = () => {
    const now = d.getUi();
    const p = listPageOf(now);
    return p ? listFilters(taskUiOf(now), p) : (now.filters ?? DASH_FILTERS);
  };
  const statuses = statusList.filter((x) => x.id !== "done");
  const groupOn = (x: FilterState, s: StatusGroup) => s.ids.some((id) => statusOn(x, id));
  const setGroup = (x: FilterState, s: StatusGroup, on: boolean) => {
    for (const id of s.ids) x.status[id] = on;
  };
  const allStatus = (x: FilterState) => statuses.every((s) => s.ids.every((id) => statusOn(x, id)));
  const allPrio = (x: FilterState) => PRIOS.every((p) => x.prio[p] !== false);
  const calField: "from" | "to" = fMenu?.calField ?? (f.from && !f.to ? "to" : "from");
  const setCalField = (c: "from" | "to") => {
    const m = d.getUi().menu;
    if (m && typeof m === "object" && m.type === "filter") d.setUi({ menu: { ...m, calField: c } });
  };
  const setCal = (cal: boolean) => {
    const m = d.getUi().menu;
    if (m && typeof m === "object" && m.type === "filter") d.setUi({ menu: { ...m, cal } });
  };
  const anchorDay = f.from || d.today;
  const view = ui.fView ?? { y: +anchorDay.slice(0, 4), m: +anchorDay.slice(5, 7) - 1 };
  const days: FlDay[] = monthGrid(view.y, view.m).map(({ iso, day, inMonth }) => {
    const isFrom = iso === f.from;
    const isTo = !!f.to && iso === f.to;
    const between = !!f.from && !!f.to && iso > f.from && iso < f.to;
    const end = isFrom || isTo;
    return {
      label: day,
      iso,
      sel: calField === "to" ? isTo : isFrom,
      today: iso === d.today,
      bg: end ? "#0091FF" : "transparent",
      fg: end ? "#FFFFFF" : inMonth ? "#111827" : "#C4C9D1",
      weight: end || iso === d.today ? 600 : 400,
      border: iso === d.today && !end ? "1px solid #0091FF" : "0",
      band: between || (f.to && f.to !== f.from && end) ? "#E6F4FF" : "transparent",
      bandRadius: isFrom && f.to && f.to !== f.from ? "8px 0 0 8px" : isTo && f.to !== f.from ? "0 8px 8px 0" : "0",
      pick: (e) => {
        stop(e);
        const field = calField;
        editFilter((x) => {
          x.due = "custom";
          if (field === "from" || !x.from) {
            x.from = iso;
            if (x.to && x.to < iso) x.to = "";
          } else if (iso < x.from) {
            x.to = x.from;
            x.from = iso;
          } else x.to = iso;
        });
        setCalField("to");
      },
    };
  });
  const dayLabel = (iso: string) => formatDate(iso, ctx.prefs, { today: d.today });
  const panelTitles: Record<string, string> = { status: "Status", due: "Due date", prio: "Priority", project: "Project", subs: "Subtasks", dept: "Department", asg: "Assignee" };
  const fl: FlVals & { active: boolean; bg: string; fg: string; wrapBorder: string; wrapBg: string; openPanel: (e: MouseEvent) => void } = {
    active,
    open: !!fMenu,
    left: fMenu ? `${fMenu.left}px` : "0px",
    top: fMenu ? `${fMenu.top}px` : "0px",
    bg: active ? "transparent" : fMenu ? "#F3F4F6" : "transparent",
    fg: active ? "#0060AD" : fMenu ? "#111827" : "#6B7280",
    wrapBorder: active ? "1px solid #CCE7FF" : "1px solid transparent",
    wrapBg: active ? "#E6F4FF" : "transparent",
    openPanel,
    panelW: "300px",
    panelTitle: only ? panelTitles[only] : "Filter",
    resetLabel: only ? "Clear" : "Reset",
    clear: (e?: MouseEvent<HTMLButtonElement>) => {
      stop(e);
      // Clearing keeps the show-completed choice (keepDone, TMB:2066-2075).
      const keep = curFilter().status.done;
      const next: FilterState = { ...base, status: { ...base.status }, prio: { ...base.prio } };
      if (page && keep !== undefined) next.status.done = keep !== false;
      d.setUi(page ? ({ [filterKey(page)]: next, mtNew: [] } as Partial<UiState>) : { filters: next });
      setCal(false);
    },
    chips: true,
    list: false,
    legendGap: "0",
    legendDisplay: only ? "none" : "block",
    showStatus: !only || only === "status",
    // A picked status keeps its chip when its last task leaves it, so it can be turned off.
    statusOpts: statuses.filter((s) => usedStatuses.includes(s.id) || (!allStatus(f) && groupOn(f, s))).map((s) =>
      look({
        label: s.label,
        bg: s.bg,
        fg: s.fg,
        dot: s.fg,
        checked: !allStatus(f) && groupOn(f, s),
        toggle: () => {
          const h = curFilter();
          const on = statuses.filter((x) => groupOn(h, x));
          editFilter((x) => {
            if (allStatus(h)) for (const j of statuses) setGroup(x, j, j.id === s.id);
            else if (groupOn(h, s) && on.length <= 1) for (const j of statuses) setGroup(x, j, true);
            else setGroup(x, s, !groupOn(x, s));
          });
        },
      }),
    ),
    sprintOpts:
      page === "project" && server.sprints.some((s) => s.status !== "done")
        ? [
            ...server.sprints
              .filter((s) => s.status !== "done")
              .sort((a, b) => (a.status === "active" ? -1 : b.status === "active" ? 1 : (a.start || "").localeCompare(b.start || "")))
              .map((s) => ({ id: s.id, label: s.name + (s.status === "active" ? " · Active" : "") })),
            { id: "backlog", label: "Backlog" },
          ].map((o) => look({ label: o.label, checked: (f.sprint || "") === o.id, pick: () => editFilter((x) => (x.sprint = (x.sprint || "") === o.id ? "" : o.id)) }))
        : [],
    showDue: !only || only === "due",
    dueOpts: (
      [
        ["any", "Any date"],
        ["overdue", "Overdue"],
        ["today", "Today"],
        ["none", "No due date"],
        ["custom", "Custom range"],
      ] as const
    ).map(([id, label]) =>
      look({
        label,
        checked: id !== "any" && (f.due || "any") === id,
        pick: () => {
          editFilter((x) => {
            x.due = id;
            if (id !== "custom") {
              x.from = "";
              x.to = "";
            }
          });
          setCal(id === "custom");
        },
      }),
    ),
    isCustom: f.due === "custom",
    rangeMargin: "8px 0 0 0",
    rangeBorder: fMenu?.cal ? "#0091FF" : "#E5E7EB",
    rangeFg: f.from ? "#111827" : "#6B7280",
    rangeLabel: f.from ? (f.to && f.to !== f.from ? `${dayLabel(f.from)} – ${dayLabel(f.to)}` : dayLabel(f.from)) : "Pick a date",
    toggleCal: () => setCal(!fMenu?.cal),
    showPrio: !only || only === "prio",
    prioOpts: PRIOS.map((p) =>
      look({
        label: p,
        color: prioColor(p),
        checked: !allPrio(f) && f.prio[p] !== false,
        toggle: () => {
          const h = curFilter();
          const on = PRIOS.filter((x) => h.prio[x] !== false);
          editFilter((x) => {
            if (allPrio(h)) for (const j of PRIOS) x.prio[j] = j === p;
            else if (h.prio[p] !== false && on.length <= 1) for (const j of PRIOS) x.prio[j] = true;
            else x.prio[p] = x.prio[p] === false;
          });
        },
      }),
    ),
    showDept: only === "dept",
    deptOpts: [],
    showAsg: only === "asg",
    asgOpts: [],
    showSubs: only === "subs",
    subsOpts: [],
    showProject: only === "project",
    projSortOpts: [],
    calOpen: !!fMenu?.cal && f.due === "custom",
    calLeft: fMenu && fMenu.left + 300 + 8 + 264 > (typeof window !== "undefined" ? window.innerWidth : 1440) - 8 ? "-273px" : "307px",
    calTop: "0px",
    fromLabel: f.from ? dayLabel(f.from) : "Pick a date",
    toLabel: f.to ? dayLabel(f.to) : "Optional",
    fromActive: calField === "from",
    toActive: calField === "to",
    fromBorder: calField === "from" ? "#0091FF" : "#E5E7EB",
    toBorder: calField === "to" ? "#0091FF" : "#E5E7EB",
    fromFg: f.from ? "#111827" : "#9CA3AF",
    toFg: f.to ? "#111827" : "#9CA3AF",
    pickFrom: (e) => {
      stop(e);
      setCalField("from");
    },
    pickTo: (e) => {
      stop(e);
      setCalField("to");
    },
    calHint: calField === "from" ? "Pick a start date" : "Pick an end date (optional)",
    monthLabel: `${MONTHS[view.m]} ${view.y}`,
    prevMonth: (e: SyntheticEvent) => {
      stop(e);
      d.setUi({ fView: view.m === 0 ? { y: view.y - 1, m: 11 } : { y: view.y, m: view.m - 1 } });
    },
    nextMonth: (e: SyntheticEvent) => {
      stop(e);
      d.setUi({ fView: view.m === 11 ? { y: view.y + 1, m: 0 } : { y: view.y, m: view.m + 1 } });
    },
    days,
    closeCal: () => setCal(false),
  };

  // ---- Field popover (`fp`) -------------------------------------------------
  let fp: FpVals = { open: false };
  const fMenuField = menu?.type === "field" ? menu : null;
  const fieldTask: (Pick<Task, "status" | "priority" | "assignee" | "pm" | "dept" | "projectId"> & { id: string }) | null = fMenuField
    ? fMenuField.id === "_mtnew"
      ? { id: "_mtnew", status: "todo", priority: ui.mtDraftTask.priority, assignee: ui.mtDraftTask.assignee, pm: server.me.id, dept: "", projectId: ui.projectId ?? "" }
      : fMenuField.id === "_ct"
        ? ui.ct && { id: "_ct", status: ui.ct.status, priority: ui.ct.priority, assignee: ui.ct.assignee, pm: ui.ct.pm, dept: ui.ct.dept, projectId: ui.ct.projectId }
        : fMenuField.id === "_new"
          ? // The subtask quick-add, in the open task's project.
            ui.detailId && server.tasks[ui.detailId]
            ? { id: "_new", status: "todo", priority: ui.subNew.priority, assignee: ui.subNew.assignee, pm: server.me.id, dept: "", projectId: server.tasks[ui.detailId].projectId }
            : null
          : (server.tasks[fMenuField.id] ?? null)
    : null;
  if (fMenuField && fieldTask) {
    const field = fMenuField.field;
    const set = (patch: Partial<Task>) => {
      if (fieldTask.id === "_mtnew") d.setUi({ mtDraftTask: { ...d.getUi().mtDraftTask, ...(patch as object) }, menu: null });
      else if (fieldTask.id === "_new") d.setUi({ subNew: { ...d.getUi().subNew, ...(patch as object) }, menu: null });
      else if (fieldTask.id === "_ct") {
        const ct = d.getUi().ct;
        if (ct) d.setUi({ ct: { ...ct, ...(patch as object) }, menu: null });
      } else {
        d.acts.update(fieldTask.id, patch as Record<string, string>);
        closeMenu();
      }
    };
    type Raw = FpOption extends infer O ? (O extends FpOption ? Omit<O, "selStr" | "rowBg"> : never) : never;
    const kp = (o: Raw): FpOption => ({ ...o, selStr: o.sel ? "true" : "false", rowBg: o.sel ? "#F3F4F6" : "transparent" }) as FpOption;
    let options: FpOption[] = [];
    if (field === "status")
      options = ctx.statusList(fieldTask.projectId).map((s) => kp({ label: s.label, bg: s.bg, fg: s.fg, isChip: true, isFlag: false, isAv: false, showText: false, sel: fieldTask.status === s.id, pick: () => set({ status: s.id }) }));
    if (field === "priority") options = PRIOS.map((p) => kp({ label: p, color: prioColor(p), isFlag: true, isChip: false, isAv: false, showText: true, sel: fieldTask.priority === p, pick: () => set({ priority: p }) }));
    if (field === "assignee" || field === "pm") {
      const cur = fieldTask[field] || server.me.id;
      // Only active members who can open the task's project (TM:1804-1823).
      const allowed = server.projectMembers[fieldTask.projectId] ?? server.people.map((p) => p.id);
      options = server.people
        .filter((p) => allowed.includes(p.id))
        .map((p) => {
          const av = ctx.person(p.id);
          return kp({ id: p.id, label: av[0], ini: av[1], bg: av[2], fg: av[3], isAv: true, isChip: false, isFlag: false, showText: true, sel: cur === p.id, pick: () => set({ [field]: p.id }) });
        });
    }
    if (field === "dept") options = [...ctx.deptNames, ""].map((n) => kp({ label: n || "No department", isChip: false, isFlag: false, isAv: false, showText: true, sel: fieldTask.dept === n, pick: () => set({ dept: n }) }));
    fp = {
      open: true,
      showTitle: field !== "assignee" && field !== "pm",
      anchor: d.anchor,
      key: `${fieldTask.id}:${field}`,
      placement: fieldTask.id === "_ct" ? "above" : "auto",
      title: { status: "Status", priority: "Priority", assignee: "Assignee", pm: "Manager", dept: "Department" }[field],
      options,
    };
  }

  // ---- Row ⋯ menu (`sm`) ------------------------------------------------------
  let sm: SmVals = { open: false };
  const smMenu = menu?.type === "sub" ? menu : null;
  const smTask = smMenu ? server.tasks[smMenu.id] : undefined;
  if (smMenu && smTask) {
    const link = `${typeof window !== "undefined" ? window.location.origin : ""}/${d.workspaceSlug}/tasks/${smTask.id}`;
    const setSub = (patch: Partial<Extract<TaskMenu, { type: "sub" }>>) => {
      const m = d.getUi().menu;
      if (m && typeof m === "object" && m.type === "sub") d.setUi({ menu: { ...m, ...patch } });
    };
    const inPrio = d.acts.inPriority(smTask.id);
    const mine = (smTask.assignee || server.me.id) === server.me.id;
    sm = {
      open: true,
      id: smTask.id,
      anchor: d.anchor,
      copyLabel: "Copy link",
      copyFg: "#374151",
      copyLink: () => {
        try {
          void navigator.clipboard?.writeText(link);
        } catch {
          // Clipboard refused: as in the prototype, the menu just closes.
        }
        closeMenu();
      },
      newTab: () => {
        window.open(link, "_blank", "noopener");
        closeMenu();
      },
      rename: () => {
        // From the task detail's ⋯: edit the task name right there (TMB:4558-4571).
        if (smMenu.from === "dt") {
          closeMenu();
          setTimeout(() => {
            const input = document.querySelector<HTMLInputElement>('.zt-task-detail input[aria-label="Task name"]');
            if (input && !input.readOnly) {
              input.focus();
              input.select();
            }
          }, 0);
          return;
        }
        d.setUi({ renameId: smTask.id, renameDraft: smTask.name, menu: null });
      },
      readOnly: false,
      showStatus: smMenu.statusItem,
      changeStatus: () => d.setUi({ menu: { type: "field", field: "status", id: smTask.id } }),
      showPrio: (smMenu.from === "mt" || smMenu.from === "dt") && mine,
      prioLabel: inPrio ? "Remove from Priority List" : "Add to Priority List",
      togglePrio: () => {
        d.acts.togglePriority(smTask.id);
        closeMenu();
      },
      // Whoever can open a project may create tasks in it (server/policy.ts canTask).
      canDuplicate: server.projects.some((p) => p.id === smTask.projectId),
      duplicate: () => {
        const now = d.getUi();
        // The first click of a double click closed the menu.
        if (!now.menu) return;
        const { id, saved } = d.acts.duplicate(smTask.id);
        // Shown in the list like any new task, whatever its filters.
        d.setUi({ menu: null, mtNew: [...now.mtNew, id], mtClosed: { ...now.mtClosed, [groupScopeKey(tui, "st-todo")]: false } });
        void saved.then((ok) => {
          if (ok) offerUndo("Task duplicated", undefined, { label: "Open", href: `/${d.workspaceSlug}/tasks/${id}`, open: () => d.openTask?.(id) });
        });
      },
      canMove: true,
      move: smMenu.move,
      moveStr: smMenu.move ? "true" : "false",
      moveBg: smMenu.move ? "#F3F4F6" : "transparent",
      toggleMove: (e) => {
        stop(e);
        setSub({ move: !smMenu.move });
      },
      openMove: () => setSub({ move: true }),
      closeMove: () => setSub({ move: false }),
      spaces: [...server.spaces]
        .sort((a, b) => a.position - b.position)
        .map((sp) => ({
          name: sp.name,
          projects: server.projects
            .filter((p) => p.spaceId === sp.id)
            .sort((a, b) => a.position - b.position)
            .map((p) => {
              const checked = smTask.projectId === p.id;
              return {
                name: p.name,
                checked,
                checkedStr: checked ? ("true" as const) : ("false" as const),
                rowBg: checked ? "#F0F7FF" : "transparent",
                pick: () => {
                  if (!checked) d.acts.move(smTask.id, p.id);
                  closeMenu();
                },
              };
            }),
        }))
        .filter((g) => g.projects.length > 0),
      canConvert: detail.canConvert(smTask.id),
      toSubtask: () => d.setUi({ menu: { type: "convert", id: smTask.id, query: "" } }),
      isSub: !!smTask.parent && !!server.tasks[smTask.parent],
      ...followItem(server, smTask.id, smMenu.from === "dt", { mutate: d.mutate, closeMenu }),
      toParent: () => {
        d.acts.setParent(smTask.id, "");
        closeMenu();
      },
      canDel: true,
      remove: () => {
        d.acts.remove(smTask.id);
        closeMenu();
      },
    };
  }

  // ---- Priority List ⋯ menu (`mm`) -------------------------------------------
  let mm: MmVals = { open: false };
  const mmMenu = menu?.type === "more" ? menu : null;
  const mmTask = mmMenu ? server.tasks[mmMenu.id] : undefined;
  if (mmMenu && mmTask) {
    const list2 = ctx.statusList(mmTask.projectId);
    const cur = list2.find((s) => s.id === mmTask.status) ?? list2[0];
    const setSub = (sub: boolean) => {
      const m = d.getUi().menu;
      if (m && typeof m === "object" && m.type === "more" && m.sub !== sub) d.setUi({ menu: { ...m, sub } });
    };
    const flipX = mmMenu.left + 220 + 180 > (typeof window !== "undefined" ? window.innerWidth : 1440) - 8;
    const flipY = mmMenu.top + 6 + 190 > (typeof window !== "undefined" ? window.innerHeight : 900) - 8;
    mm = {
      open: true,
      left: `${mmMenu.left}px`,
      top: `${mmMenu.top}px`,
      curLabel: cur.label,
      curBg: cur.bg,
      curFg: cur.fg,
      sub: mmMenu.sub,
      subStr: mmMenu.sub ? "true" : "false",
      subBg: mmMenu.sub ? "#F3F4F6" : "transparent",
      subLeft: flipX ? "-186px" : "214px",
      subTop: flipY ? "auto" : "-6px",
      subBottom: flipY ? "-6px" : "auto",
      toggleSub: (e) => {
        stop(e);
        setSub(!mmMenu.sub);
      },
      openSub: () => setSub(true),
      closeSub: () => setSub(false),
      statuses: list2.map((s) => {
        const checked = mmTask.status === s.id;
        return {
          label: s.label,
          bg: s.bg,
          fg: s.fg,
          checked,
          checkedStr: checked ? "true" : "false",
          rowBg: checked ? "#F9FAFB" : "transparent",
          pick: () => {
            // Completing it from the Priority List also takes it off (TMB:4466-4476).
            d.acts.setStatus(mmTask.id, s.id, s.id === "done" ? () => d.acts.removeFromPriority(mmTask.id) : undefined);
            closeMenu();
          },
        };
      }),
      remove: () => {
        d.acts.removeFromPriority(mmTask.id);
        closeMenu();
      },
    };
  }

  return {
    mt,
    fl,
    fp,
    sm,
    mm,
    dp: dv.dp,
    ct: dv.ct,
    lkm: dv.lkm,
    createTask: dv.createTask,
    dt: detail.dt,
    convertTask: detail.convertTask,
    cmm: detail.cmm,
    cf: detail.cf,
    /** A task's comments and composer for the Inbox conversation (Phase 10): the detail's, reused. */
    threadOf: (taskId: string) => detailValues(server, { ...ui, detailId: taskId }, d, ctx, helpers, IB_COMPOSER).dt,
    ...dashboardValues(ui, d, dash, openField, openDue, menu),
  };
}

/** The Dashboard's top-level values and its two lists' handlers. */
function dashboardValues(
  ui: UiState,
  d: TaskDeps,
  dash: ReturnType<typeof selectDashboard> | null,
  openField: (id: string, field: "status" | "priority") => (e: MouseEvent) => void,
  openDue: (id: string) => (e: MouseEvent) => void,
  menu: TaskMenu | null,
): Omit<DashboardVals, "fl" | "closeMenus" | "stop"> {
  const empty = { pgDash: false, stats: { open: 0, today: 0, overdue: 0, done: 0 }, priorityTasks: [] as PriorityRow[], groups: [] as MineGroup[], guestNothing: false };
  const drag = ui.dash;
  const endDrag = () => {
    d.drag.current = null;
    d.setUi({ dash: { dragId: null, dragSrc: null, overId: null, overAfter: false, zoneOver: false } });
  };
  /** What is being dragged: our own drag, or a dataTransfer "zt:mine:<id>" (`Yp`, TMB:853). */
  const dragged = (e: DragEvent) => {
    if (d.drag.current?.id) return d.drag.current;
    try {
      const m = /^zt:(mine|prio):(.+)$/.exec(e.dataTransfer.getData("text/plain") || "");
      if (m) return { src: m[1] as "mine" | "prio", id: m[2] };
    } catch {
      // No data on this event.
    }
    return null;
  };
  const visible = () => priorityIds(d.getServer(), taskContext(d.getServer(), d.today));
  const startDrag = (src: "prio" | "mine", id: string, height: number) => (e: DragEvent<HTMLElement>) => {
    try {
      e.dataTransfer.effectAllowed = src === "mine" ? "copyMove" : "move";
      e.dataTransfer.setData("text/plain", `zt:${src}:${id}`);
      const row = (e.currentTarget as HTMLElement).closest(".zt-row");
      if (row) e.dataTransfer.setDragImage(row, 24, height);
    } catch {
      // Some browsers refuse drag data; the drag still works through d.drag.
    }
    d.drag.current = { src, id };
    setTimeout(() => {
      if (d.drag.current?.id === id) d.setUi({ dash: { ...d.getUi().dash, dragId: id, dragSrc: src }, menu: null });
    }, 0);
  };
  const handled = new WeakSet<Event>();
  if (!dash) return { ...empty, zoneActive: false, zoneBorder: "#EEF0F3", zoneBg: "transparent", zoneEndLine: "2px solid transparent", zoneOver: () => undefined, zoneDrop: () => undefined, reorderPriorities: () => undefined, showDoneStr: "false", doneLabel: "", doneBg: "", doneFg: "", toggleDone: () => undefined };
  const openMore = (id: string) => (e: MouseEvent) => {
    stop(e);
    const el = e.currentTarget as HTMLElement;
    const root = el.closest("[data-zt-root]") ?? document.body;
    const r = el.getBoundingClientRect();
    const o = root.getBoundingClientRect();
    const topBelow = r.bottom - o.top + 4;
    const top = topBelow + 96 > (window.innerHeight || 900) - 10 ? r.top - o.top - 4 - 96 : topBelow;
    const cur = d.getUi().menu;
    if (cur && typeof cur === "object" && cur.type === "more" && cur.id === id) return d.setUi({ menu: null });
    d.setUi({ menu: { type: "more", id, sub: false, left: r.right - o.left - 220, top } });
  };
  const priorityTasks: PriorityRow[] = dash.priorityTasks.map((r) => ({
    ...r,
    prioColor: r.prioColor ?? "",
    prioOpen: menu?.type === "field" && menu.field === "priority" && menu.id === r.id,
    dropLine: drag.overId === r.id && drag.dragId && (drag.dragId !== r.id || drag.dragSrc === "mine") ? (drag.overAfter ? "inset 0 -2px 0 #0091FF" : "inset 0 2px 0 #0091FF") : "none",
    opacity: drag.dragId === r.id ? 0.4 : 1,
    moreBg: menu?.type === "more" && menu.id === r.id ? "#E5E7EB" : "transparent",
    moreFg: menu?.type === "more" && menu.id === r.id ? "#111827" : "#6B7280",
    openStatus: openField(r.id, "status"),
    openDetail: (e) => {
      stop(e);
      d.openTask?.(r.id);
    },
    openPrio: openField(r.id, "priority"),
    openDue: openDue(r.id),
    openMore: openMore(r.id),
    onDragStart: startDrag("prio", r.id, 26),
    onDragEnd: () => setTimeout(endDrag, 0),
    onDragOver: (e) => {
      if (!dragged(e)) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        e.dataTransfer.dropEffect = d.drag.current?.src === "mine" ? "copy" : "move";
      } catch {
        // Read-only dataTransfer.
      }
      const box = e.currentTarget.getBoundingClientRect();
      const after = e.clientY >= (box.top + box.bottom) / 2;
      const now = d.getUi().dash;
      if (now.overId !== r.id || now.overAfter !== after) d.setUi({ dash: { ...now, overId: r.id, overAfter: after } });
    },
    onDrop: (e) => {
      e.preventDefault();
      e.stopPropagation();
      handled.add(e.nativeEvent);
      const src = dragged(e);
      d.drag.current = null;
      const box = e.currentTarget.getBoundingClientRect();
      const after = e.clientY >= (box.top + box.bottom) / 2;
      if (src && src.id !== r.id) d.acts.insertPriority(visible(), src.id, r.id, after);
      endDrag();
    },
  }));
  const groups: MineGroup[] = dash.groups.map((g) => ({
    ...g,
    expanded: g.open ? "true" : "false",
    toggle: () => d.setUi({ openGroups: { ...d.getUi().openGroups, [g.id]: !g.open } }),
    tasks: g.tasks.map((t) => ({
      ...t,
      prioOpen: menu?.type === "field" && menu.field === "priority" && menu.id === t.id,
      opacity: drag.dragSrc === "mine" && drag.dragId === t.id ? 0.5 : 1,
      openStatus: openField(t.id, "status"),
      openDetail: (e) => {
        stop(e);
        d.openTask?.(t.id);
      },
      openPrio: openField(t.id, "priority"),
      openDue: openDue(t.id),
      onDragStart: startDrag("mine", t.id, 19),
      onDragEnd: () => setTimeout(endDrag, 0),
    })),
  }));
  return {
    pgDash: true,
    stats: dash.stats,
    priorityTasks,
    groups,
    guestNothing: dash.guestNothing,
    zoneActive: drag.dragSrc === "mine",
    zoneBorder: drag.dragSrc === "mine" ? "#0091FF" : "#EEF0F3",
    zoneBg: drag.dragSrc === "mine" ? "#F8FBFF" : "transparent",
    zoneEndLine: drag.overId === "priority-end" ? "2px solid #0091FF" : "2px solid transparent",
    zoneOver: (e) => {
      const src = dragged(e);
      if (!src) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = src.src === "mine" ? "copy" : "move";
      } catch {
        // Read-only dataTransfer.
      }
      if (d.getUi().dash.overId !== "priority-end") d.setUi({ dash: { ...d.getUi().dash, overId: "priority-end", overAfter: true } });
    },
    zoneDrop: (e) => {
      e.preventDefault();
      if (handled.has(e.nativeEvent)) return;
      const src = dragged(e);
      if (src?.src === "mine") d.acts.insertPriority(visible(), src.id, null, true);
      endDrag();
    },
    reorderPriorities: (from, to) => d.acts.reorderPriorities(visible(), from, to),
    showDoneStr: dash.showDoneStr === "true" ? "true" : "false",
    doneLabel: dash.doneLabel,
    doneBg: dash.doneBg,
    doneFg: dash.doneFg,
    toggleDone: () => d.setUi({ showDone: !d.getUi().showDone }),
  };
}

export type TaskValues = ReturnType<typeof taskValues>;
