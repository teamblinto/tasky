// View values for the Dashboard (prototype components/Dashboard.jsx), the
// Priority List row's ⋯ menu (components/views/TaskMenu.jsx, `e.mm`) and the
// task row's ⋯ menu (components/views/SubtaskMenu.jsx, `e.sm`): exactly the
// fields those files read. Built in the prototype's model/TaskyModelBase.js
// (TMB) and model/TaskyModel.js (TM); line numbers below are TMB unless noted.
import type { DragEvent, MouseEvent } from "react";
import type { SearchGroup } from "@/ui/ProjectSearch";

type AriaBool = "true" | "false";

/** A closed menu: only `open: false`; the open menu's fields read as undefined. */
type Closed<T> = { open: false } & { [K in Exclude<keyof T, "open">]?: undefined };

// ---- Dashboard ---------------------------------------------------------

/** The four stat tiles (TM:2790, lib/tasks.js taskStatsFor). */
export type DashStats = { open: number; today: number; overdue: number; done: number };

/** One Priority List row (`SS`, TMB:948-1110; status fields from dashStatus, TMB:3126-3138). */
export type PriorityRow = {
  id: string;
  name: string;
  /** 1-based position. */
  num: number;
  priority: string;
  /** Flag colour for the priority (must be set: the flag's fill/stroke). */
  prioColor: string;
  prioOpen: boolean;
  due: string;
  dueTip: string | undefined;
  dueColor: string;
  dueWeight: number;
  /** box-shadow drop indicator ("none" or an inset blue line). */
  dropLine: string;
  opacity: number;
  moreBg: string;
  moreFg: string;
  statusColor: string;
  statusFill: string;
  statusLabel: string;
  openStatus: (event: MouseEvent<HTMLButtonElement>) => void;
  openDetail: (event?: MouseEvent<HTMLButtonElement>) => void;
  openPrio: (event: MouseEvent<HTMLButtonElement>) => void;
  openDue: (event: MouseEvent<HTMLButtonElement>) => void;
  openMore: (event: MouseEvent<HTMLButtonElement>) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
};

/** One My Tasks row inside a status group (TMB:1935-1985; status fields TMB:3139-3143). */
export type MineRow = {
  id: string;
  name: string;
  nameColor: string;
  priority: string;
  /** Flag colour; only read when `hasPrio`. */
  prioColor: string;
  hasPrio: boolean;
  prioOpen: boolean;
  due: string;
  dueTip: string | undefined;
  dueColor: string;
  dueWeight: number;
  opacity: number;
  statusColor: string;
  statusFill: string;
  statusLabel: string;
  openStatus: (event: MouseEvent<HTMLButtonElement>) => void;
  openDetail: (event?: MouseEvent<HTMLButtonElement>) => void;
  openPrio: (event: MouseEvent<HTMLButtonElement>) => void;
  openDue: (event: MouseEvent<HTMLButtonElement>) => void;
  onDragStart: (event: DragEvent<HTMLSpanElement>) => void;
  onDragEnd: (event: DragEvent<HTMLSpanElement>) => void;
};

/** One My Tasks status group (`qp`, TMB:1914-1999: the status plus these). */
export type MineGroup = {
  id: string;
  label: string;
  bg: string;
  fg: string;
  count: number;
  open: boolean;
  expanded: AriaBool;
  /** Caret transform: "rotate(0deg)" open, "rotate(-90deg)" closed. */
  chev: string;
  /** Bottom border ("0" on the last group). */
  border: string;
  tasks: MineRow[];
  toggle: () => void;
};

/** The filter button's fields Dashboard reads (`fa`, TMB:2215-2330). */
export type DashFl = {
  active: boolean;
  bg: string;
  fg: string;
  wrapBorder: string;
  wrapBg: string;
  openPanel: (event: MouseEvent<HTMLButtonElement>) => void;
  clear: (event?: MouseEvent<HTMLButtonElement>) => void;
};

/** What Dashboard reads from `v` (TMB:12678-12679, 12745, 12863-12921, 12999-13010; AppRoot.jsx:77). */
export type DashboardVals = {
  pgDash: boolean;
  stats: DashStats;
  priorityTasks: PriorityRow[];
  groups: MineGroup[];
  fl: DashFl;
  /** A guest nothing is shared with (AppRoot.jsx:77). */
  guestNothing: boolean;
  zoneActive: boolean;
  zoneBorder: string;
  zoneBg: string;
  zoneEndLine: string;
  zoneOver: (event: DragEvent<HTMLDivElement>) => void;
  zoneDrop: (event: DragEvent<HTMLDivElement>) => void;
  reorderPriorities: (fromId: string, toId: string) => void;
  closeMenus: () => void;
  stop: (event: MouseEvent) => void;
  showDoneStr: AriaBool;
  doneLabel: string;
  doneBg: string;
  doneFg: string;
  toggleDone: () => void;
};

// ---- TaskMenu (`e.mm`) -------------------------------------------------

/** One row of the "Status ›" submenu (TMB:4458-4489). */
export type MmStatus = {
  id?: string;
  label: string;
  bg: string;
  fg: string;
  checked: boolean;
  checkedStr: AriaBool;
  rowBg: string;
  pick: () => void;
};

export type MmOpen = {
  open: true;
  left: string;
  top: string;
  curLabel: string;
  curBg: string;
  curFg: string;
  sub: boolean;
  subStr: AriaBool;
  subBg: string;
  subLeft: string;
  subTop: string;
  subBottom: string;
  statuses: MmStatus[];
  toggleSub: (event: MouseEvent<HTMLButtonElement>) => void;
  openSub: () => void;
  closeSub: () => void;
  remove: () => void;
};

/** The Priority List row's ⋯ menu (`Kb`, TMB:4409-4496). */
export type MmVals = Closed<MmOpen> | MmOpen;

export type TaskMenuVals = {
  mm: MmVals;
  closeMenus: () => void;
  stop: (event: MouseEvent) => void;
};

// ---- SubtaskMenu (`e.sm`) ----------------------------------------------

/** A project in "Move to" (TMB:4596-4625). */
export type SmMoveProject = {
  id?: string;
  name: string;
  checked: boolean;
  checkedStr: AriaBool;
  rowBg: string;
  pick: () => void;
};

export type SmOpen = {
  open: true;
  /** Task id. */
  id: string;
  /** The ⋯ button that opened the menu (`t.taskMenuAnchor`). */
  anchor: HTMLElement | null;
  copyLabel: string;
  copyFg: string;
  copyLink: () => void;
  newTab: () => void;
  rename: () => void;
  /** TM:2079. */
  readOnly: boolean;
  showStatus: boolean;
  changeStatus: () => void;
  showPrio: boolean;
  prioLabel: string;
  togglePrio: () => void;
  /** "Duplicate task" (docs/differences.md #117): whoever may create tasks in its project. */
  canDuplicate: boolean;
  duplicate: () => void;
  canMove: boolean;
  move: boolean;
  moveStr: AriaBool;
  moveBg: string;
  toggleMove: (event: MouseEvent<HTMLButtonElement>) => void;
  openMove: () => void;
  closeMove: () => void;
  spaces: SearchGroup<SmMoveProject>[];
  /** TM:2083-2086. */
  canConvert: boolean;
  /** TM:2087-2094. */
  toSubtask: () => void;
  isSub: boolean;
  toParent: () => void;
  canDel: boolean;
  /** Follow / Unfollow task: the detail's ⋯ only (Phase 10, ui/inbox/follow.ts). */
  canFollow: boolean;
  followLabel: string;
  toggleFollow: (e?: MouseEvent) => void;
  remove: () => void;
};

/** The task row's ⋯ menu (`t4`, TMB:4497-4700; TM:2078-2095). */
export type SmVals = Closed<SmOpen> | SmOpen;

export type SubtaskMenuVals = {
  sm: SmVals;
  closeMenus: () => void;
  stop: (event: MouseEvent) => void;
};
