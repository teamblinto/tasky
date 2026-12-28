// The shell's view values: the prototype's renderVals fields the Sidebar,
// Topbar and WorkspaceSwitcher read (TaskyModelBase.js:300-350,
// 12660-12945, TaskyModel.js:2782-2785), with the same names and literal
// values, computed from the snapshot and the UI state. Later phases add
// their own selectors next to this one.
import type { PendingFile } from "@/ui/files";
import type { Page, SettingsTab, ShellRole } from "@/lib/routes";
import type { Snapshot } from "@/server/snapshot";
import { fileUrl, personalOf } from "@/lib/settings";
import type { SettingsDrafts } from "@/ui/settings/settingsModel";
import type { TaskUi } from "@/lib/selectors/tasks";
import type { ProjectShare, SpMenu, SpRen, Spx } from "@/ui/places/placeValues";
import type { RepeatDraft } from "@/lib/repeat";
import type { Status, StatusGroup } from "@/lib/tasks";
import type { StatusPlace } from "@/lib/statusEditor";
import type { WorkflowProject, WorkflowStage } from "@/lib/workflow";
import { inboxCount, type InboxTab } from "@/lib/inbox";
import type { TimeMenu, TimeUi } from "@/ui/time/timeValues";
import type { TimeViewsUi } from "@/lib/selectors/timeViews";

/**
 * The time views' popovers: the week picker (`tswk`, keyed by the page's week
 * offset) and the Timesheet's "Add task" picker (`tspick`), B2 §0.6, §1.9.
 */
export type TimeViewMenu =
  | { type: "tswk"; key: "tsWeek" | "wlWeek" | "tpWeek"; left: number; top: number }
  | { type: "tspick"; left: number; top?: number; bottom?: number; maxH: number };

/** The task screens' open menu (the prototype's `menu` types for them). */
export type TaskMenu =
  | { type: "field"; field: "status" | "priority" | "assignee" | "pm" | "dept"; id: string }
  /** A task ⋯ menu: from a list row or board card ("mt"), the detail header ("dt") or a subtask row ("sub"). */
  | { type: "sub"; id: string; from: "mt" | "dt" | "sub"; move: boolean; statusItem: boolean; copied?: boolean }
  | { type: "more"; id: string; sub: boolean; left: number; top: number }
  | { type: "filter"; only?: string; left: number; top: number; cal: boolean; calField?: "from" | "to" }
  | { type: "mtopt"; field: "group"; left: number; top: number }
  /** DatePickerPopover on a task's start or due date; `from`: the chip that opened it (TMB:807-850). */
  | { type: "due"; id: string; field: "start" | "due"; from: "start" | "due" }
  /** Create task → "Create in" project menu. */
  | { type: "ctproj" }
  /** A link card's ⋯ menu (LinkMenu, TMB:2958-3050). */
  | { type: "lkm"; scope: string; idx: number; url: string; title: string; left: number; top: number; copied?: boolean }
  /** ConvertTaskDialog: pick a parent for task `id` (TM:2098-2135). */
  | { type: "convert"; id: string; query: string; error?: string }
  /** A comment's ⋯ menu (CommentMenu, TMB:633-760): by comment id, with its index for the link. */
  | { type: "cmenu"; taskId: string; cid: string; ix: number; left: number; top: number; copied?: boolean };

/**
 * A note menu or popover (the prototype's `menu` types kcolor / kproj /
 * nmenu on the Notes page, pncolor / pnmenu on a project's Notes tab):
 * `target` is a note id or "__c", the open composer.
 */
export type NoteMenu = {
  type: "kcolor" | "kproj" | "nmenu" | "pncolor" | "pnmenu";
  target: string;
  left?: number;
  top?: number | null;
  bottom?: number | null;
  copied?: boolean;
};

/**
 * A Settings menu or popover (the prototype's `menu` types memmenu,
 * rolepick, dmenu, dcolor, teammenu, teampick and sgtime). A member is named
 * by their row key (email, or user id in a guest's list); a department by
 * its row; a team by id ("default": the default team).
 */
export type SettingsMenu =
  | { type: "memmenu"; key: string; confirm?: boolean; sent?: boolean }
  | { type: "rolepick"; key: string }
  | { type: "dmenu"; ix: number; confirm?: boolean }
  | { type: "dcolor"; tgt: "dept"; ix: number | "new" }
  | { type: "dcolor"; tgt: "team"; id: string }
  | { type: "teammenu"; id: string; confirm?: boolean }
  | { type: "teampick"; id: string }
  | { type: "sgtime"; key: "workStart" | "workEnd" };

/** The Settings page's own UI state (the prototype's sg* keys): never saved, never a draft. */
export type SgUi = {
  /** Team and roles sub-tab. */
  tmTab: "members" | "teams";
  /** The invite row: email, role, and its error. */
  tmNew: string;
  tmRole: "manager" | "member" | "guest";
  tmErr: string;
  /** Departments' add row: name and picked colour ("" = the next in turn). */
  newDept: string;
  newDeptCol: string;
  /** Teams: the create row, the expanded team, the team being renamed, and the people picker's search. */
  newTeam: string;
  teamOpen: string | null;
  teamEdit: string | null;
  pkQ: string;
  /** Team photos being uploaded, or why the last try failed, by team id. */
  teamUploads: Record<string, { busy: boolean; error: string }>;
  /** Work schedule: the "Different break on" panel opened with no day picked yet. */
  brShow: boolean;
};

export const SG_UI: SgUi = { tmTab: "members", tmNew: "", tmRole: "member", tmErr: "", newDept: "", newDeptCol: "", newTeam: "", teamOpen: null, teamEdit: null, pkQ: "", teamUploads: {}, brShow: false };

/** A note composer (the prototype's `keep._c` / `pnc`): local until it closes. */
export type NoteDraft = { id: string; title: string; body: string; color: string; colorChanged: boolean; pinned: boolean; projectId: string };

/** Someone else's shared note being read (SharedNoteDialog): no socket, refetched on its events. */
export type SharedNoteState = { id: string; owner: string; loading: boolean; error: string; note: { title: string; body: string } | null };

/** The subtask quick-add's fields (the prototype's `tasks._new`, `ms()`). */
export type SubNew = { priority: string; assignee: string; due: string; time: string; start: string; startTime: string };

/**
 * A text field being edited (drafts.js editText): its value and the saved
 * value it started from. Kept until committed (blur, or 30 s after the last
 * keystroke) or discarded.
 */
export type TextDraft = { value: string; base: string; editedAt: number };

/**
 * The Create task dialog's draft (the prototype's `tasks._ct`, TMB:6458).
 * It stays in this browser until created (docs/differences.md #19).
 */
export type CtDraft = {
  name: string;
  descHtml: string;
  projectId: string;
  status: string;
  priority: string;
  assignee: string;
  pm: string;
  dept: string;
  due: string;
  start: string;
  startTime: string;
  time: string;
  estimate: Record<string, unknown>;
  repeat: Record<string, unknown> | null;
  links: { url: string; title: string }[];
  blockNote: string;
  /** An open sprint to create it in, or "" (none). */
  sprintId: string;
  /** The task's id once created (R3): its description's images upload under it before then. */
  id: string;
  /** Files to attach once the task is created (differences.md #19). */
  files: PendingFile[];
};

/** The date picker's own state: the month shown, the time list, the Repeat panel and its dropdowns. */
export type DpState = { view: { y: number; m: number }; timeOpen: boolean; rpOpen: boolean; rpDraft: RepeatDraft | null; rpDD: "freq" | "when" | "end" | null };

/** The status editor's working copy (`sed`, TMB:11299-11318, 11729-12175). */
export type SedState = {
  place: StatusPlace;
  /** It has (or will have) its own list; false: it inherits, and Apply deletes its own. */
  custom: boolean;
  list: Status[];
  /** Its own list as it was when "Inherit" was picked, for switching back. */
  kept: Status[] | null;
  /** The template list is open; the saved template whose delete waits for a second click; the name being typed for a new one. */
  tplOpen: boolean;
  tplDel: string;
  tplName: string | null;
  /** The open "Add status" row's category, name and colour. */
  addG: StatusGroup | null;
  nn: string;
  nc: string;
  /** The colour popover: the row (index) or "new", and where it shows. */
  cp: { ix: number | "new"; left: number; top: number } | null;
  /** `custom`, the list and the workflow as it opened (JSON): the unsaved-changes check compares with it. */
  base: string;
  /** A project's AI workflow (ui/places/StageSettings.tsx); null for a space, folder or the workspace. */
  wf: SedWorkflow | null;
};

export type SedWorkflow = {
  load: "loading" | "ready" | "error";
  /** The read worked, but the list the editor opened with is older than the workflow. */
  behind: boolean;
  enabled: boolean;
  /** Opened by "Set up workflow": the switch goes on once it has loaded. */
  turnOn: boolean;
  /** It was on when opened, so turning it off is saved with `workflow.save` too. */
  wasOn: boolean;
  project: WorkflowProject;
  /** Why the repository's queue is stopped; null when it runs. */
  stopped: string | null;
  /** A guest can open this project, which has a repository. */
  guest: boolean;
  /** By status id; a status without one is manual. */
  stages: Record<string, WorkflowStage>;
  /** The status whose stage fields are open. */
  open: string | null;
  /** Turning it on took the list off "Inherit"; turning it off again puts that back. */
  wasInherited: boolean;
  copyOpen: boolean;
  /** The project being copied from, while its workflow loads; "" otherwise. */
  copying: string;
  /** Bumped when a copy or the template replaces the values, to remount the fields. */
  gen: number;
  saving: boolean;
  error: string;
};

/** Dashboard drag state (Priority List and My Tasks card, TMB:891-1110). */
export type DashDrag = { dragId: string | null; dragSrc: "prio" | "mine" | null; overId: string | null; overAfter: boolean; zoneOver: boolean };

export type UiState = Omit<TaskUi, "page" | "projectId" | "mtView"> & {
  /** The list's inline add: the typed name, and the new task's fields (TMB:5318-5331). */
  mtDraft: string;
  mtDraftTask: { priority: string; assignee: string; due: string; time: string; start: string; startTime: string };
  dash: DashDrag;
  /** The filter calendar's month ({y, m}), when moved off the start date's. */
  fView: { y: number; m: number } | null;
  page: Page;
  setTab: SettingsTab | null;
  teamId: string | null;
  /** The open project / space page (page "project" / "space"). */
  projectId: string | null;
  spaceId: string | null;
  /** The project page shows its Notes tab. */
  projectNotes: boolean;
  /** Each project's last tab (the prototype's projTab). */
  projectTabs: Record<string, "tasks" | "notes">;
  /** List, board or (project page) workflow, per list page (mtView). */
  mtView: TaskUi["mtView"];
  collapsed: boolean;
  favSecOpen: boolean;
  wsSecOpen: boolean;
  /** Collapsed spaces and folders in the sidebar, by id. */
  closed: Record<string, boolean>;
  fdSecClosed: boolean;
  pjSecClosed: boolean;
  /** Inline rename of a space, folder or project. */
  spRen: SpRen | null;
  /** The Create space / folder / project dialog. */
  spx: Spx | null;
  /** The Share dialog. */
  projectShare: ProjectShare | null;
  /** One app menu at a time (the prototype's `menu`). */
  menu: string | SpMenu | TaskMenu | NoteMenu | SettingsMenu | TimeMenu | TimeViewMenu | null;
  searchOpen: boolean;
  searchQuery: string;
  /** The highlighted search result (over every group). */
  searchIndex: number;
  shortcutsOpen: boolean;
  /** Create task: the draft (null: closed), and whether Create was tried with errors. */
  ct: CtDraft | null;
  ctTried: boolean;
  /** The draft as it opened (JSON): the unsaved-changes check compares with it. */
  ctBase: string | null;
  /** The open "Add link" form (`lkOpen` scope, e.g. "ct") and an inline link edit. */
  lk: { scope: string; url: string; title: string } | null;
  lkEdit: { scope: string; idx: number; url: string; title: string } | null;
  dp: DpState;
  sed: SedState | null;
  /** The task open in the detail panel (/tasks/{id}). */
  detailId: string | null;
  /** Activity hidden in the detail (saved per person, ui/shell/prefsSync.ts). */
  actHidden: boolean;
  /** The detail's Subtasks section collapsed. */
  subsClosed: boolean;
  /** The subtask quick-add: open, its typed name, and its fields. */
  subAdding: boolean;
  subDraft: string;
  subNew: SubNew;
  /** Text drafts by "<taskId>:<field>" (name, desc, blockNote), and the last commit's error. */
  textDrafts: Record<string, TextDraft>;
  textDraftError: string;
  /** Unsent comments by task (never prompted about, drafts.js keepCommentDrafts). */
  cDrafts: Record<string, string>;
  /** The comment being replied to, in that task's composer. */
  cReply: { taskId: string; id: string } | null;
  /** Files waiting in a task's composer until the comment is sent (TM:2465-2510). */
  cFiles: Record<string, PendingFile[]>;
  /** The id the next comment in a task's composer will have (R3): its images upload under it first. */
  cNext: Record<string, string>;
  /** A comment being edited inline. */
  cmEdit: { taskId: string; cid: string; text: string } | null;
  /** The Notes page's composer, and a project Notes tab's (with its project). */
  kc: NoteDraft | null;
  pnc: (NoteDraft & { pid: string }) | null;
  /** The composer's note was refused: shown in the reopened composer. */
  noteError: string;
  /** The note open in the editor (/notes/{id}, /projects/{p}/notes/{id}). */
  noteId: string | null;
  /** Note title drafts by note id (drafts.js kind "note" / "pnote"), and the last commit's error. */
  noteDrafts: Record<string, TextDraft>;
  noteDraftError: string;
  /** Copy link: in progress, and its error. */
  noteSharing: boolean;
  noteLinkError: string | null;
  /** Someone else's shared note (/notes/{id}?owner={uid}). */
  sharedNote: SharedNoteState | null;
  /** Settings: each tab's unsaved changes (ui/settings/settingsModel.ts). */
  settingsDrafts: SettingsDrafts;
  sgUi: SgUi;
  /** The Inbox conversation open (/inbox/{id}), and the list's tab (Phase 10). */
  inboxId: string | null;
  ibTab: InboxTab;
  /** The timer and Log time (ui/time/timeValues.ts). */
  time: TimeUi;
  /** Timesheet, Workload, Team and the Time report (lib/selectors/timeViews.ts). */
  tv: TimeViewsUi;
};

export const NAV_PAGES = ["mytasks", "managing", "notes", "timesheet", "workload", "sprints", "team", "settings", "trash"] as const;
export type NavPage = (typeof NAV_PAGES)[number];
export type NavItem = { bg: string; fg: string; w: number; current: "page" | undefined };

export const PAGE_TITLES: Partial<Record<Page, string>> = {
  dashboard: "Dashboard",
  inbox: "Inbox",
  mytasks: "My Tasks",
  managing: "Managed by Me",
  notes: "Notes",
  timesheet: "Timesheet",
  workload: "Workload",
  sprints: "Sprints",
  team: "Team",
  settings: "Settings",
};


export function shellValues(snapshot: Snapshot, ui: UiState) {
  const role: ShellRole = snapshot.membership.role;
  const limited = role === "member" || role === "guest";
  const own = personalOf(snapshot.membership.profile, { name: snapshot.me.name, title: snapshot.membership.title, prefs: snapshot.membership.prefs });
  const company = snapshot.workspace.company.trim();
  const myName = own.name;
  const myPhoto = own.avatar ? fileUrl(own.avatar) : snapshot.me.image || "";
  let myIni =
    (myName || "Me")
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "ME";
  if (myIni.length < 2) myIni = (myName || "Me").trim().slice(0, 2).toUpperCase();
  const collapsed = ui.collapsed;
  const navTip = Object.fromEntries(Object.entries(PAGE_TITLES).map(([page, title]) => [page, collapsed ? title! : ""])) as Record<string, string>;
  const nv = Object.fromEntries(
    NAV_PAGES.map((page) => {
      const on = ui.page === page;
      return [page, { bg: on ? "#F1F3F5" : "transparent", fg: on ? "#111827" : "#374151", w: 500, current: on ? "page" : undefined } satisfies NavItem];
    }),
  ) as Record<NavPage, NavItem>;
  const noSharedProjects = role === "guest" && snapshot.projects.length === 0;
  const navHidden = own.navHidden;
  return {
    role,
    coName: company || "Set agency name",
    coIni: (company || "W")
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase(),
    coPhoto: snapshot.workspace.logo,
    coHasPhoto: !!snapshot.workspace.logo,
    myName,
    myTitle: own.title || "No job title",
    myPhoto,
    myHasPhoto: !!myPhoto,
    myNoPhoto: !myPhoto,
    myIni,
    datePrefs: { dateFmt: own.dateFmt, time24: own.time24 },
    collapsed,
    expandedSidebar: !collapsed,
    collapsedCls: collapsed ? "zt-collapsed" : "",
    toggleLabel: collapsed ? "Expand sidebar" : "Collapse sidebar",
    navTip,
    nv,
    navHidden,
    dashCurrent: ui.page === "dashboard" ? "page" : "false",
    inboxCurrent: ui.page === "inbox" ? "page" : "false",
    dashBg: ui.page === "dashboard" ? "#F1F3F5" : "transparent",
    dashFg: ui.page === "dashboard" ? "#111827" : "#374151",
    dashW: 500,
    inboxBg: ui.page === "inbox" ? "#F1F3F5" : "transparent",
    inboxFg: ui.page === "inbox" ? "#111827" : "#374151",
    inboxW: 500,
    inboxCount: inboxCount(snapshot),
    hasInboxCount: inboxCount(snapshot) > 0,
    showTeamNav: !limited,
    canNewSpace: !limited,
    favOpen: ui.favSecOpen,
    favOpenStr: ui.favSecOpen ? "true" : "false",
    favChev: ui.favSecOpen ? "rotate(0deg)" : "rotate(-90deg)",
    wsOpen: ui.wsSecOpen,
    wsOpenStr: ui.wsSecOpen ? "true" : "false",
    wsChev: ui.wsSecOpen ? "rotate(0deg)" : "rotate(-90deg)",
    noSharedProjects,
    canCreateTask: !(role === "guest") || snapshot.projects.length > 0,
    navigationKey: [ui.page, ui.teamId, ui.setTab, ui.projectId, ui.spaceId, ui.projectNotes].join("/"),
  };
}

export type ShellValues = ReturnType<typeof shellValues>;
