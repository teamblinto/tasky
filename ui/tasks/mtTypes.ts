// View values read by the task list / board (prototype
// components/views/MyTasksView.jsx): exactly the fields that view reads. The
// prototype builds `e.mt` in model/TaskyModelBase.js (`tn`, TMB:4714-5770;
// rows `pE`, TMB:5026-5200; groups `mtAllGroups`, TMB:5283-5355) and `e.fl` as `fa`
// (TMB:2215). The data fields match lib/selectors/tasks.ts (TaskRowVals,
// TaskGroupVals, TaskListVals); the handlers are the ones the view adds.
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import type { RunLabel } from "@/ui/runs/runValues";
import type { ViewId, ViewSwitchPj } from "./ViewSwitch";

type Click = (event: MouseEvent) => void;

/** One task row (list) or card (board). */
export type MtRow = {
  id: string;
  /** Subtask nesting level (0 = a task); rows are indented per level, up to 4. */
  depth?: number;
  name: string;
  nameColor: string;
  /** The person can't change this task (fields disabled, not draggable). */
  readOnly: boolean;
  /** What its AI run is doing, if it has one. */
  run?: RunLabel;

  // Status circle
  statusLabel: string;
  statusColor: string;
  statusFill: string;
  openStatus: Click;

  // Subtasks
  /** A subtask row: shows the subtask icon with "Subtask of …". */
  isSub: boolean;
  parentName: string;
  hasSubs: boolean;
  /** "done/total" of its subtasks. */
  subBadge: string;
  /** The badge opens/closes its subtasks (else it's a plain badge). */
  subsToggle: boolean;
  subsOpen: boolean;
  subsOpenStr: string;
  toggleSubs: Click;

  // Inline rename
  renaming: boolean;
  notRenaming: boolean;
  draft: string;
  typeName: (event: ChangeEvent<HTMLInputElement>) => void;
  nameKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  saveName: () => void;

  // Row / card itself
  open: Click;
  key: (event: KeyboardEvent) => void;
  moreBg: string;
  moreFg: string;
  openMenu: Click;

  // Fields
  priority: string;
  prioColor: string;
  openPrio: Click;
  due: string;
  hasDue: boolean;
  noDue: boolean;
  dueTitle: string;
  dueColor: string;
  dueWeight: number;
  openDue: Click;
  avName: string;
  avIni: string;
  avBg: string;
  avFg: string;
  openAssignee: Click;
  hasDept: boolean;
  noDept: boolean;
  deptLabel: string;
  deptBg: string;
  deptFg: string;
  openDept: Click;
};

/** One group (list) or column (board). */
export type MtGroup = {
  /** React key in the list (the prototype falls back to the index). */
  id?: string;
  /** The group's key (board column key, drop target id). */
  key: string;
  label: string;

  // Title: flag, avatar, chip or plain label, and a note
  hasFlag: boolean;
  flag: string;
  hasAv: boolean;
  avIni: string;
  avBg: string;
  avFg: string;
  chip: boolean;
  plain: boolean;
  bg: string | undefined;
  fg: string | undefined;
  hasNote: boolean;
  note: string;
  showHead: boolean;
  /** Tasks in the group (open subtask rows don't count). */
  count: number;
  /** Workflow view: "AI", "Manual" or "Off path"; "" elsewhere. */
  modeLabel: string;

  // List: collapse
  open: boolean;
  expanded: string;
  /** The chevron's CSS transform. */
  chev: string;
  toggle: () => void;

  rows: MtRow[];

  // Inline add (project pages)
  adding: boolean;
  showAdd: boolean;
  startAdd: Click;

  /** Board: tasks can be dropped in this column. */
  canDrop: boolean;
};

/** A Subtasks mode in the toolbar's Subtasks menu. */
export type MtSubMode = {
  id: string;
  label: string;
  desc: string;
  checked: boolean;
  pick: () => void;
};

/** `e.mt`: the task list / board of My Tasks, Managed by Me and a project. */
export type MtVals = {
  show: boolean;
  groups: MtGroup[];
  boardGroups: MtGroup[];
  empty: boolean;
  emptyTitle: string;
  emptyText: string;

  // View switch
  view: ViewId;
  setView: (view: ViewId) => void;
  isBoard: boolean;
  /** Workflow view with no workflow yet: the setup shows instead of columns. */
  workflowSetup: boolean;
  setUpWorkflow: () => void;

  // Board drag and drop
  boardDrag: boolean;
  /** Columns are statuses: top-level cards skip their status circle. */
  boardByStatus: boolean;
  /** Whether a task can be dropped in a column (TaskyModel.js:2045). */
  canMoveTo?: (taskId: string, groupKey: string) => boolean;
  moveTask: (taskId: string, groupKey: string) => void;

  // Group and sort button
  groupLabel: string;
  groupTip: string;
  groupBorder: string;
  groupBtnBg: string;
  groupFg: string;
  groupWeight: number;
  groupOpenStr: string;
  /** A toolbar option menu is open (arrow keys don't reopen Group). */
  optOpen: boolean;
  openGroupBy: (event: MouseEvent | KeyboardEvent) => void;

  // Filter
  openFilter: Click;
  filterOpenStr: string;
  filterActive: boolean;
  clearFilters: Click;

  // Subtasks menu
  subModes: MtSubMode[];
  subsOn: boolean;
  subsBg: string;
  subsFg: string;

  // Show completed
  closedBg: string;
  closedFg: string;
  doneStr: string;
  doneLabel: string;
  toggleDone: (event?: MouseEvent) => void;

  // Reset all
  resetAllShow: boolean;
  resetAll: Click;

  // Search
  searchPh: string;
  query: string;
  setQuery: (event: ChangeEvent<HTMLInputElement>) => void;

  // Inline add (project pages)
  draft: string;
  typeDraft: (event: ChangeEvent<HTMLInputElement>) => void;
  draftKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  newPrio: Click;
  newPrioLabel: string;
  newPrioColor: string;
  newDue: Click;
  newHasDue: boolean;
  newNoDue: boolean;
  newDueLabel: string;
  newAssignee: Click;
  newAvName: string;
  newAvIni: string;
  newAvBg: string;
  newAvFg: string;
  saveBg: string;
  saveCursor: string;
  saveOffStr: string;
  cancelAdd: (event?: MouseEvent) => void;
  saveAdd: (event?: MouseEvent) => void;
};

/** The top-level view values MyTasksView reads (`e`). */
export type MyTasksViewVals = {
  mt: MtVals;
  /** The project page's view values (Notes button in the view switch). */
  pjv?: ViewSwitchPj;
  /** The filter toggle's look (`fa`, TMB:2215-2224). */
  fl: { wrapBorder: string; wrapBg: string; bg: string; fg: string };
  canCreateTask: boolean;
  openCreate: () => void;
  closeMenus: () => void;
  /** Stops a click reaching the row (inline inputs). */
  stop: (event: MouseEvent) => void;
};
