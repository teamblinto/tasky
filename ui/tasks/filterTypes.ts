// View values read by the task-list Filter panel, the per-row field popover
// and the Group / Sort menu (prototype components/views/FilterPanel.jsx,
// FilterPopover.jsx, MyTasksOptionsMenu.jsx). Exactly the fields those
// components read; the prototype builds them in model/TaskyModelBase.js
// (`fa` → `e.fl`, `Gb` → `e.fp`, `tn` → `e.mt`).
import type { ChangeEvent, MouseEvent, SyntheticEvent } from "react";

/** Event handler of a checkbox / radio input. */
type InputChange = (event: ChangeEvent<HTMLInputElement>) => void;
/** Event handler of a button. */
type ButtonClick = (event: MouseEvent<HTMLButtonElement>) => void;

/** The compact chip look (TMB `j0`): blue when checked, grey otherwise. */
export type FlChipLook = {
  cBorder: string;
  cBg: string;
  cFg: string;
  cWeight: number;
};

/** Filter → Status option (not "done"). */
export type FlStatusOpt = FlChipLook & {
  id?: string;
  label: string;
  /** Status colours, for the list layout's badge. */
  bg: string;
  fg: string;
  /** Chip dot colour (the status's fg). */
  dot: string;
  checked: boolean;
  toggle: InputChange;
};

/** Filter → Sprint option (project task lists: open sprints + Backlog). */
export type FlSprintOpt = FlChipLook & {
  label: string;
  checked: boolean;
  pick: InputChange;
};

/** Filter → Due date option (radio). */
export type FlDueOpt = FlChipLook & {
  id?: string;
  label: string;
  checked: boolean;
  pick: InputChange;
};

/** Filter → Priority option. */
export type FlPrioOpt = FlChipLook & {
  id?: string;
  label: string;
  /** Flag colour. */
  color: string;
  checked: boolean;
  toggle: InputChange;
};

/** Filter → Department option (single-field panel). */
export type FlDeptOpt = {
  id?: string;
  label: string;
  color: string;
  dot: string;
  count: number;
  checked: boolean;
  toggle: InputChange;
};

/** Filter → Assignee option (single-field panel). */
export type FlAsgOpt = {
  id?: string;
  label: string;
  ini: string;
  avBg: string;
  avFg: string;
  count: number;
  checked: boolean;
  toggle: InputChange;
};

/** A plain radio row (Show subtasks, Sort by project name). */
export type FlRadioOpt = {
  id?: string;
  label: string;
  checked: boolean;
  pick: InputChange;
};

/** One of the custom-range calendar's 42 days. */
export type FlDay = {
  id?: string;
  /** Day of the month. */
  label: number;
  /** "YYYY-MM-DD". */
  iso: string;
  /** The day Tab lands on (the start, or the end while filling End). */
  sel: boolean;
  today: boolean;
  bg: string;
  fg: string;
  weight: number;
  border: string;
  /** Range band behind the day. */
  band: string;
  bandRadius: string;
  pick: ButtonClick;
};

/** `e.fl`: the Filter panel. */
export type FlVals = {
  open: boolean;
  left: string;
  top: string;
  panelW: string;
  panelTitle: string;
  resetLabel: string;
  clear: (event?: MouseEvent<HTMLButtonElement>) => void;
  /** Chip layout (always true) vs. list layout (always false). */
  chips: boolean;
  list: boolean;
  legendGap: string;
  legendDisplay: string;
  showStatus: boolean;
  statusOpts: FlStatusOpt[];
  sprintOpts: FlSprintOpt[];
  showDue: boolean;
  dueOpts: FlDueOpt[];
  isCustom: boolean;
  rangeMargin: string;
  rangeBorder: string;
  rangeFg: string;
  rangeLabel: string;
  toggleCal: ButtonClick;
  showPrio: boolean;
  prioOpts: FlPrioOpt[];
  showDept: boolean;
  deptOpts: FlDeptOpt[];
  showAsg: boolean;
  asgOpts: FlAsgOpt[];
  showSubs: boolean;
  subsOpts: FlRadioOpt[];
  showProject: boolean;
  projSortOpts: FlRadioOpt[];
  calOpen: boolean;
  calLeft: string;
  calTop: string;
  fromLabel: string;
  toLabel: string;
  fromActive: boolean;
  toActive: boolean;
  fromBorder: string;
  toBorder: string;
  fromFg: string;
  toFg: string;
  pickFrom: ButtonClick;
  pickTo: ButtonClick;
  calHint: string;
  monthLabel: string;
  /** Also called from the calendar's keyboard (Page Up, ← past the month). */
  prevMonth: (event: SyntheticEvent) => void;
  nextMonth: (event: SyntheticEvent) => void;
  days: FlDay[];
  closeCal: ButtonClick;
};

export type FilterPanelVals = {
  fl: FlVals;
  stop: (event: MouseEvent) => void;
};

type FpOptionBase = {
  id?: string;
  label: string;
  showText: boolean;
  sel: boolean;
  selStr: "true" | "false";
  rowBg: string;
  pick: ButtonClick;
};

/** Status: a coloured badge, no text. */
export type FpChipOption = FpOptionBase & { isChip: true; isFlag: false; isAv: false; bg: string; fg: string };
/** Priority: a flag. */
export type FpFlagOption = FpOptionBase & { isChip: false; isFlag: true; isAv: false; color: string };
/** Assignee / manager: an avatar (id = the member). */
export type FpAvatarOption = FpOptionBase & { isChip: false; isFlag: false; isAv: true; ini: string; bg: string; fg: string };
/** Department: text only. */
export type FpTextOption = FpOptionBase & { isChip: false; isFlag: false; isAv: false };

export type FpOption = FpChipOption | FpFlagOption | FpAvatarOption | FpTextOption;

/** `e.fp`: the field popover. Closed, the model sends only `{ open: false }`. */
export type FpVals = {
  open: boolean;
  /** The field button that opened it. */
  anchor?: HTMLElement | null;
  /** taskId:field, re-places the popover when it changes. */
  key?: string;
  placement?: "auto" | "above";
  showTitle?: boolean;
  title?: string;
  options?: FpOption[];
};

export type FilterPopoverVals = {
  fp: FpVals;
  stop: (event: MouseEvent) => void;
};

/** A Group by / Sort by choice. */
export type OptMenuItem = {
  id: string;
  label: string;
  isDefault: boolean;
  checked: boolean;
  checkedStr: "true" | "false";
  rowBg: string;
  pick: ButtonClick;
};

export type OptMenuSection = {
  title: string;
  opts: OptMenuItem[];
  /** The header's "Reset" link (none when already on the default sort). */
  reset?: ButtonClick | null;
};

/** The `e.mt` fields the Group / Sort menu reads. */
export type OptMenuVals = {
  closeOpt: () => void;
  optOpen: boolean;
  optLeft: string;
  optTop: string;
  optTitle: string;
  optSections: OptMenuSection[];
};

export type MyTasksOptionsMenuVals = {
  mt: OptMenuVals;
  stop: (event: MouseEvent) => void;
};
