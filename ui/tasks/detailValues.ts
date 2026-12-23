// Task detail's view values under the prototype's names: `dt` (`Tl`,
// TMB:3297-4069, with TM:2028-2030, 2296-2349, 2445-2455, 2517-2523,
// 2567-2635, 2855-2857, 2906-2909), ConvertTaskDialog's `convertTask`
// (TM:2078-2137), the comment menu `cmm` (TMB:633-760) and the composer's
// format button `cf` (TMB:2855-2883). Data: the snapshot's task and the
// detail read (lib/taskDetail.ts); writes go through the store's queue.
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import { estimateMinutes, formatDuration, MAX_PM_MINS, parseDurationMinutes, parseEstimateInput } from "@/lib/estimates";
import { attachmentKind, fileSizeLabel, fileUrl } from "@/lib/files";
import { docName } from "@/lib/docNames";
import { createId } from "@/lib/ids";
import { sprintMutation } from "@/lib/sprintMutations";
import { OUT_OF_SPRINT, sprintField } from "@/lib/sprints";
import { repeatDraft, repeatLong, repeatShort } from "@/lib/repeat";
import { isRichTextEmpty, toRichHtml } from "@/lib/richText";
import type { TaskContext } from "@/lib/selectors/tasks";
import type { ShellRoute } from "@/lib/routes";
import type { Mutation } from "@/lib/store";
import {
  AI_NAME,
  commentSnippet,
  describeActivity,
  detailMutation,
  parentTaskCandidates,
  relativeTime,
  showsActivity,
  type ActivityIcon,
  type DetailArgs,
  type DetailComment,
  type DetailFile,
  type DetailMutationName,
  type TaskDetail,
} from "@/lib/taskDetail";
import { DEFAULT_STATUSES, subtaskLevelLimit, subtreeDepth, taskLevel, type Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { openRichTextToolbar, type MentionPerson } from "@/ui/editor/Editor";
import type { TaskMenu, UiState } from "@/ui/shell/viewModel";
import { pendingFiles, type PendingFile } from "@/ui/files";
import { PRIORITY_COLORS } from "@/ui/palette";
import type { RunSignals } from "@/lib/live";
import { nextStage, type StageMode } from "@/lib/workflow";
import { changeView, movingTask, panelTarget } from "@/ui/runs/runValues";
import type { DialogValues } from "./dialogValues";
import type { TaskDeps } from "./taskValues";
import { taskLogged, timerField } from "@/ui/time/timeValues";

type Ev = { stopPropagation?: () => void; preventDefault?: () => void } | undefined | null;
const stop = (e: Ev) => e?.stopPropagation?.();
const prioColor = (p: string) => PRIORITY_COLORS[p as keyof typeof PRIORITY_COLORS];
type FieldName = Extract<TaskMenu, { type: "field" }>["field"];

/** What the detail needs beyond the task screens' deps. */
export type DetailDeps = TaskDeps & {
  /** What the run panel needs beyond the snapshot and the detail. */
  runs: { signals: RunSignals; confirmCancel: (go: () => void) => void; saved: (taskId: string) => Task | undefined };
  mutate: (m: Mutation<Snapshot>) => void;
  /** Runs `action`, or asks first when changes aren't saved (the guard). */
  confirmLeave: (action: () => void) => boolean;
  /** Opens a page (breadcrumb: a space or project), closing the task. */
  openPage: (route: Partial<ShellRoute>) => void;
  /** The unsaved-changes prompt for one editor (EstimateEditor's `unsaved`). */
  unsaved: { register: (key: string, source: DraftSource) => () => void; requestClose: (close: () => void) => void };
  /** Commits a text draft now (name, desc, blockNote), from the drafts module. */
  drafts: {
    edit: (taskId: string, field: TextField, value: string) => void;
    commit: (key: string) => boolean;
    value: (taskId: string, field: TextField, saved: string) => string;
  };
};
export type DraftSource = { dirty: () => boolean; save: () => unknown; discard: () => void };
/** Fields edited as drafts; the description is collaborative (Phase 8). */
export type TextField = "name" | "blockNote";

/**
 * The status a task moves to with the arrow (`jl`, TMB:2651-2657): the next in
 * the list; Blocked → To Do; none after Complete. With `modes` (a project with
 * a workflow) the next stage on the path.
 */
export function nextStatus(list: { id: string }[], status: string, modes?: Record<string, StageMode>): string | null {
  if (status === "blocked") return "todo";
  if (modes) return nextStage(list, modes, status);
  if (status === "done") return null;
  const i = list.findIndex((s) => s.id === status);
  return i >= 0 && list[i + 1] ? list[i + 1].id : null;
}

const STATUS_DIV: Record<string, string> = { todo: "#E5E7EB", progress: "#CCE7FF", review: "#FDE68A", blocked: "#FECACA", done: "#BBF7D0" };

/** Breadcrumb segments longer than 15 characters are cut (TDV:16-22). */
export const CRUMB_MAX = 15;
export function shortCrumb(name: string): string {
  const chars = Array.from(String(name ?? ""));
  return chars.length > CRUMB_MAX ? chars.slice(0, CRUMB_MAX).join("").trimEnd() + "…" : chars.join("");
}

/** Comment anchors are by position, as in the prototype's links (links.js commentAnchorId). */
export const commentAnchorId = (taskId: string, index: number) => `comment-task-${taskId}-${index}`;

/** Scrolls to a comment and lights it up (commentReplies.js flashComment). */
export function flashComment(id: string | undefined) {
  const el = id ? document.getElementById(id) : null;
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove("zt-comment-flash");
  void el.offsetWidth; // restart the animation
  el.classList.add("zt-comment-flash");
  el.addEventListener("animationend", () => el.classList.remove("zt-comment-flash"), { once: true });
}

/** Focuses a comment composer with the caret at the end (commentReplies.js focusComposer). */
export function focusComposer(selector: string) {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el || el.getAttribute("contenteditable") !== "true") return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
}

const DT_COMPOSER = '[data-rte="dt-comment"]';
/** The Inbox conversation's composer (InboxView.jsx `ib-reply`, Phase 10). */
export const IB_COMPOSER = '[data-rte="ib-reply"]';

/** How Claude shows as an author: name, initials, avatar colours. */
export const AI_PERSON = [AI_NAME, "C", "#F3F4F6", "#374151"] as const;

/** A sent comment's file (TaskyModel.js:2467-2471 fileRow): images get a thumbnail. */
const fileRow = (f: DetailFile) => {
  const url = fileUrl(f.id);
  return { id: f.id, name: f.name, sizeLabel: fileSizeLabel(f.size), kind: attachmentKind(f.type, f.name), url, thumb: /^image\//.test(f.type) ? url : "" };
};

export function detailValues(
  server: Snapshot,
  ui: UiState,
  d: DetailDeps,
  ctx: TaskContext,
  helpers: {
    openField: (id: string, field: FieldName) => (e: MouseEvent) => void;
    openDate: (id: string, field?: "start" | "due") => (e: MouseEvent) => void;
    linkForm: DialogValues["linkForm"];
    linkRow: DialogValues["linkRow"];
  },
  /** The composer Reply focuses: the open task's, else the Inbox's (its thread is this task's, `ui.detailId` set by the caller). */
  composer?: string,
) {
  const COMPOSER = composer ?? (ui.detailId && server.tasks[ui.detailId] ? DT_COMPOSER : IB_COMPOSER);
  const me = server.me.id;
  const menu = ui.menu && typeof ui.menu === "object" && ui.menu.type !== "spmenu" ? (ui.menu as TaskMenu) : null;
  const closeMenu = () => d.setUi({ menu: null });
  const act = <N extends DetailMutationName>(name: N, args: DetailArgs<N>) => d.mutate(detailMutation(me, name, args));
  const id = ui.detailId;
  const task = id ? server.tasks[id] : undefined;
  const detail: TaskDetail | undefined = id ? server.details?.[id] : undefined;

  // ---- ConvertTaskDialog (`convertTask`) ----------------------------------
  const conv = menu?.type === "convert" ? menu : null;
  const convTask = conv ? server.tasks[conv.id] : undefined;
  const lvMax = subtaskLevelLimit(server.settings.subtaskLevels);
  const convertTask = {
    anchor: d.anchor,
    open: !!conv && !!convTask,
    name: convTask?.name ?? "",
    project: convTask ? ctx.projectName(convTask.projectId) : "",
    query: conv?.query ?? "",
    error: conv?.error ?? "",
    choices: conv && convTask
      ? parentTaskCandidates(server.tasks, conv.id, conv.query, lvMax).map((pid) => ({
          id: pid,
          name: server.tasks[pid].name,
          parent: server.tasks[server.tasks[pid].parent]?.name ?? "",
          pick: () => {
            const now = d.getServer().tasks;
            // Still a valid parent? Else say so and stay (TM:570-604).
            if (!parentTaskCandidates(now, conv.id, "", lvMax).includes(pid)) {
              const m = d.getUi().menu;
              if (m && typeof m === "object" && m.type === "convert") d.setUi({ menu: { ...m, error: "This task is no longer available as a parent. Choose another task." } });
              return;
            }
            d.acts.setParent(conv.id, pid);
            closeMenu();
          },
        }))
      : [],
    levelNote:
      conv && convTask && parentTaskCandidates(server.tasks, conv.id, conv.query).length > parentTaskCandidates(server.tasks, conv.id, conv.query, lvMax).length
        ? `Subtasks can only go ${lvMax} ${lvMax === 1 ? "level" : "levels"} deep, so tasks too deep for this one aren't listed.`
        : "",
    search: (e: ChangeEvent<HTMLInputElement>) => {
      const m = d.getUi().menu;
      if (m && typeof m === "object" && m.type === "convert") d.setUi({ menu: { ...m, query: e.target.value, error: "" } });
    },
    close: () => closeMenu(),
  };
  /** Whether "Convert to subtask" is offered: a top-level task whose subtree fits under one more level (TM:2083-2086). */
  const canConvert = (tid: string) => {
    const t = server.tasks[tid];
    return !!t && !t.parent && 1 + subtreeDepth(server.tasks, tid) <= lvMax;
  };

  // ---- Comment menu (`cmm`) ------------------------------------------------
  const cm = menu?.type === "cmenu" ? menu : null;
  const cmComment = cm ? server.details?.[cm.taskId]?.comments.find((c) => c.id === cm.cid) : undefined;
  const limited = server.membership.role === "member" || server.membership.role === "guest";
  const mineComment = !!cmComment && cmComment.author === me;
  const cmm = {
    open: !!cm && !!cmComment,
    left: cm ? `${cm.left}px` : "0px",
    top: cm ? `${cm.top}px` : "0px",
    canReply: !!cmComment,
    reply: (e?: Ev) => {
      stop(e);
      if (!cm || !cmComment) return;
      d.setUi({ menu: null, cReply: { taskId: cm.taskId, id: cmComment.id } });
      focusComposer(COMPOSER);
    },
    canEdit: mineComment,
    canDel: !!cmComment && (mineComment || !limited),
    copyLabel: cm?.copied ? "Link copied" : "Copy link",
    copy: (e?: Ev) => {
      stop(e);
      if (!cm) return;
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = commentAnchorId(cm.taskId, cm.ix);
      try {
        void navigator.clipboard?.writeText(url.href).catch(() => undefined);
      } catch {
        // Clipboard refused: the label still changes, as in the prototype.
      }
      d.setUi({ menu: { ...cm, copied: true } });
      setTimeout(() => {
        const m = d.getUi().menu;
        if (m && typeof m === "object" && m.type === "cmenu" && m.copied) d.setUi({ menu: null });
      }, 900);
    },
    edit: (e?: Ev) => {
      stop(e);
      if (!cm || !cmComment || !mineComment) return;
      d.setUi({ menu: null, cmEdit: { taskId: cm.taskId, cid: cmComment.id, text: cmComment.html } });
    },
    // No confirmation: Undo puts it back (Phase 13).
    del: (e?: Ev) => {
      stop(e);
      if (!cm || !cmComment) return;
      act("comment.delete", { id: cmComment.id });
      d.setUi({ menu: null, cmEdit: null });
    },
  };

  // ---- The composer's format (+) button (`cf`) ------------------------------
  const cf = {
    openMenuDt: (e: MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      if (d.getUi().menu) closeMenu();
      openRichTextToolbar(COMPOSER, e.currentTarget);
    },
    btnBgDt: "transparent",
    openMenuIb: (e: MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      if (d.getUi().menu) closeMenu();
      openRichTextToolbar(IB_COMPOSER, e.currentTarget);
    },
    btnBgIb: "transparent",
  };

  if (!id || !task) return { dt: { open: false as const }, convertTask, cmm, cf, canConvert };

  // ---- Layout (`ga`, TMB:3356-3394) -------------------------------------------
  const inline = ui.page === "mytasks" || ui.page === "project" || ui.page === "managing";
  const project = server.projects.find((p) => p.id === task.projectId);
  const pageProject = ui.page === "project" ? server.projects.find((p) => p.id === ui.projectId) : undefined;
  const chips = ctx.statusList(task.projectId);
  const chip = chips.find((s) => s.id === task.status) ?? { id: task.status, label: "Previous status", bg: "#F3F4F6", fg: "#374151", color: "#9CA3AF" };
  const modes = project?.workflow?.enabled ? project.workflow.stages : undefined;
  const next = nextStatus(chips, task.status, modes);
  const circles = ctx.circles(chips);
  const overdue = task.status !== "done" && !!task.due && task.due < d.today;
  const assignee = ctx.person(task.assignee || me);
  const pm = ctx.person(task.pm || me);
  const dept = ctx.depts[task.dept] ?? ctx.depts.x;
  const rule = repeatDraft(task.repeat);
  const dateLabel = (iso: string, hhmm: string) => ctx.dateLabel(iso) + (hhmm ? ", " + ctx.timeLabel(hhmm) : "");
  const dmy = typeof ctx.prefs === "object" && ctx.prefs?.dateFmt === "dmy";

  /** Opens another task here (a subtask, a breadcrumb), asking first if changes aren't saved. */
  const openTask = (tid: string) => d.confirmLeave(() => d.setUi({ detailId: tid, menu: null, subAdding: false, subDraft: "", renameId: null, renameDraft: null, lk: null, lkEdit: null, cmEdit: null }));
  const close = (e?: Ev) => {
    stop(e);
    d.confirmLeave(() => d.setUi({ detailId: null, menu: null, subAdding: false, subDraft: "", renameId: null, renameDraft: null, lk: null, lkEdit: null, cmEdit: null }));
  };

  // ---- Breadcrumb (TM:2567-2613) ------------------------------------------------
  const space = project ? server.spaces.find((s) => s.id === project.spaceId) : undefined;
  const folder = project?.folderId ? server.folders.find((f) => f.id === project.folderId) : undefined;
  const chain: string[] = [];
  for (let t: Task | undefined = task, n = 0; t && n < 50; t = t.parent ? server.tasks[t.parent] : undefined, n++) chain.unshift(t.id);
  const toPage = (route: Partial<ShellRoute>) => (e: MouseEvent) => {
    stop(e);
    d.openPage(route);
  };
  const breadcrumbs = [
    ...(space ? [{ key: `space:${space.id}`, name: space.name, current: false, open: toPage({ page: "space", spaceId: space.id }) }] : []),
    // A folder has no page of its own: it opens its space.
    ...(space && folder ? [{ key: `folder:${folder.id}`, name: folder.name, current: false, open: toPage({ page: "space", spaceId: space.id }) }] : []),
    ...(project ? [{ key: `project:${project.id}`, name: project.name, current: false, open: toPage({ page: "project", projectId: project.id }) }] : []),
    ...chain.map((tid) => ({
      key: `task:${tid}`,
      name: d.drafts.value(tid, "name", server.tasks[tid].name),
      current: tid === id,
      open: (e: MouseEvent) => {
        stop(e);
        if (tid !== d.getUi().detailId) openTask(tid);
      },
    })),
  ];

  // ---- Subtasks (TMB:3486-3767) ----------------------------------------------------
  const kids = ctx.kids(id);
  const levels = lvMax;
  const canAddSub = taskLevel(server.tasks, id) + 1 <= levels;
  const sn = ui.subNew;
  const snAv = ctx.person(sn.assignee || me);
  const subDraft = ui.subDraft || "";
  const startSub = (e?: Ev) => {
    stop(e);
    if (!canAddSub) return;
    d.setUi({ subAdding: true, subDraft: "", subNew: { priority: server.settings.defPrio, assignee: me, due: "", time: "", start: "", startTime: "" }, menu: null });
  };
  const cancelSub = (e?: Ev) => {
    stop(e);
    d.setUi({ subAdding: false, subDraft: "", menu: null });
  };
  const saveSub = (e?: Ev) => {
    stop(e);
    const now = d.getUi();
    const name = (now.subDraft || "").trim();
    const parent = d.getServer().tasks[id];
    if (!name || !parent || taskLevel(d.getServer().tasks, id) + 1 > levels) return;
    const n = now.subNew;
    d.acts.create({
      id: createId(),
      projectId: parent.projectId,
      parent: id,
      name,
      status: "todo",
      priority: n.priority as Task["priority"] as "Normal",
      assignee: n.assignee,
      pm: me,
      dept: parent.dept,
      due: n.due,
      start: n.start,
      startTime: n.startTime,
      time: n.time,
      estimate: {},
      repeat: null,
      descHtml: "",
      links: [],
    });
    d.setUi({ subAdding: false, subDraft: "", subsClosed: false, menu: null });
  };
  const subs = kids.map((sid) => {
    const p = server.tasks[sid];
    const [statusColor, statusFill] = circles[p.status] ?? circles.todo ?? ["#9CA3AF", "transparent"];
    const av = ctx.person(p.assignee || me);
    const late = !!p.due && p.status !== "done" && p.due < d.today;
    const flags = detail?.subFlags[sid];
    const moreOn = menu?.type === "sub" && menu.id === sid;
    return {
      id: sid,
      readOnly: false,
      name: d.drafts.value(sid, "name", p.name),
      statusColor,
      statusFill,
      statusLabel: (chips.find((s) => s.id === p.status) ?? ctx.statusList().find((s) => s.id === p.status))?.label ?? "Previous status",
      assigneeName: av[0],
      avIni: av[1],
      avBg: av[2],
      avFg: av[3],
      priority: p.priority,
      prioColor: prioColor(p.priority),
      due: p.due ? dateLabel(p.due, p.time) : "",
      hasDue: !!p.due,
      noDue: !p.due,
      dueColor: late ? "#B91C1C" : "#374151",
      dueWeight: late ? 600 : 400,
      nameColor: p.status === "done" ? "#9CA3AF" : "#111827",
      hasDesc: !!flags?.desc,
      hasLinks: !!flags?.links,
      openStatus: helpers.openField(sid, "status"),
      openAssignee: helpers.openField(sid, "assignee"),
      openPrio: helpers.openField(sid, "priority"),
      openDue: helpers.openDate(sid, "due"),
      open: (e: MouseEvent) => {
        stop(e);
        if (d.getUi().renameId !== sid) openTask(sid);
      },
      key: (e: KeyboardEvent<HTMLElement>) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          openTask(sid);
        }
      },
      renaming: ui.renameId === sid,
      notRenaming: ui.renameId !== sid,
      draft: d.drafts.value(sid, "name", ui.renameDraft ?? p.name),
      // Inline rename uses the text-draft path (TM:2747-2763).
      typeName: (e: ChangeEvent<HTMLInputElement>) => {
        d.drafts.edit(sid, "name", e.target.value);
        d.setUi({ renameDraft: e.target.value });
      },
      saveName: () => {
        if (d.getUi().renameId !== sid) return;
        if (d.drafts.commit(`${sid}:name`)) d.setUi({ renameId: null, renameDraft: null });
      },
      nameKey: (e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          d.setUi({ renameId: null, renameDraft: null, textDrafts: Object.fromEntries(Object.entries(d.getUi().textDrafts).filter(([k]) => k !== `${sid}:name`)) });
        }
      },
      moreBg: moreOn ? "#E5E7EB" : "transparent",
      moreFg: moreOn ? "#111827" : "#6B7280",
      openMenu: (e: MouseEvent) => {
        stop(e);
        const cur = d.getUi().menu;
        if (cur && typeof cur === "object" && cur.type === "sub" && cur.id === sid) return closeMenu();
        d.setAnchor(e.currentTarget as HTMLElement);
        d.setUi({ menu: { type: "sub", id: sid, from: "sub", move: false, statusItem: false } });
      },
    };
  });
  const openKids = kids.filter((k) => server.tasks[k].status !== "done").length;

  // ---- Activity feed (TM:2296-2349) ---------------------------------------------------
  const prefs = ctx.prefs;
  const now = Date.now();
  const nameOf = (uid: string) => (uid === me ? server.me.name : server.people.find((p) => p.id === uid)?.name || "Former member");
  const fmt = {
    person: nameOf,
    status: (sid: string) => chips.find((s) => s.id === sid)?.label || DEFAULT_STATUSES.find((s) => s.id === sid)?.name || "Previous status",
    date: (iso: string) => formatDate(iso, prefs),
    duration: (mins: number) => formatDuration(Math.round(mins || 0)),
    project: (pid: string) => server.projects.find((p) => p.id === pid)?.name || "",
  };
  const fullDate = (dt: Date) => formatDateTime(dt, prefs);
  const startedBy = (run: DetailComment["run"]) => (run ? `Started by ${nameOf(run.startedBy)}` : "");
  const authorOf = (c: DetailComment) => (c.run ? AI_PERSON : ctx.person(c.author));
  const comments = detail?.comments ?? [];
  const posOf = new Map(comments.map((c, i) => [c.id, i]));
  const likedByLabel = (likes: string[]) => {
    let names = [...(likes.includes(me) ? ["you"] : []), ...likes.filter((u) => u !== me).map((u) => server.people.find((p) => p.id === u)?.name || "Someone")];
    if (!names.length) return "";
    if (names.length > 3) names = [...names.slice(0, 2), `${names.length - 2} others`];
    return `Liked by ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`;
  };
  const cmEdit = ui.cmEdit && ui.cmEdit.taskId === id ? ui.cmEdit : null;
  const commentRows = comments.map((c, ix) => {
    const av = authorOf(c);
    const editing = !!cmEdit && cmEdit.cid === c.id;
    const menuOn = cm?.cid === c.id;
    const liked = c.likes.includes(me);
    const likedBy = likedByLabel(c.likes);
    const at = c.replyTo ? (posOf.get(c.replyTo) ?? -1) : -1;
    const anchor = commentAnchorId(id, ix);
    return {
      id: c.id,
      who: av[0],
      startedBy: startedBy(c.run),
      initials: av[1],
      avBg: av[2],
      avFg: av[3],
      ...relativeTime(c.createdAt, now, fullDate),
      text: c.html,
      hasText: !isRichTextEmpty(c.html),
      files: c.files.map(fileRow),
      anchor,
      editing,
      notEditing: !editing,
      editText: editing ? cmEdit!.text : "",
      editedTag: c.edited ? " · Edited" : "",
      moreBg: menuOn ? "#F3F4F6" : "transparent",
      setEdit: (html: string) => {
        const e0 = d.getUi().cmEdit;
        if (e0) d.setUi({ cmEdit: { ...e0, text: html } });
      },
      saveEdit: (e?: Ev) => {
        stop(e);
        const e0 = d.getUi().cmEdit;
        const live = d.getServer().details?.[id]?.comments.find((x) => x.id === c.id);
        // Deleted meanwhile: nothing left to edit.
        if (!e0 || !live) return d.setUi({ cmEdit: null });
        if (isRichTextEmpty(e0.text) || live.author !== me) return;
        act("comment.edit", { id: c.id, html: toRichHtml(e0.text) });
        d.setUi({ cmEdit: null });
      },
      cancelEdit: (e?: Ev) => {
        stop(e);
        d.setUi({ cmEdit: null });
      },
      editKey: (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          d.setUi({ cmEdit: null });
        }
      },
      openMenu: (e: MouseEvent<HTMLElement>) => {
        stop(e);
        if (menuOn) return closeMenu();
        const el = e.currentTarget;
        const root = el.closest("[data-zt-root]") ?? document.body;
        const r = el.getBoundingClientRect();
        const o = root.getBoundingClientRect();
        const left = Math.max(8, Math.min(r.right - o.left - 200, (window.innerWidth || 1440) - 212));
        d.setUi({ menu: { type: "cmenu", taskId: id, cid: c.id, ix, left, top: r.bottom - o.top + 4 } });
      },
      likedStr: liked ? ("true" as const) : ("false" as const),
      likeLabel: (liked ? "Unlike" : "Like") + (likedBy ? `. ${likedBy}` : ""),
      likedBy,
      likeText: c.likes.length ? String(c.likes.length) : "Like",
      likeBg: liked ? "#F9FAFB" : "#FFFFFF",
      likeBorder: "#E5E7EB",
      likeColor: liked ? "#374151" : "#6B7280",
      likeStroke: liked ? "#F59E0B" : "#6B7280",
      likeCuff: liked ? "#F59E0B" : "#6B7280",
      likeCuffW: 1.8,
      likeFill: "none",
      like: (e?: Ev) => {
        stop(e);
        act("comment.like", { id: c.id, liked: !liked });
      },
      canReply: true,
      reply: (e?: Ev) => {
        stop(e);
        d.setUi({ menu: null, cReply: { taskId: id, id: c.id } });
        focusComposer(COMPOSER);
      },
      replyLabel: `Reply to ${av[0]}`,
      isReply: !!c.replyTo,
      replyFound: at >= 0,
      replyGone: !!c.replyTo && at < 0,
      replyWho: at >= 0 ? authorOf(comments[at])[0] : "",
      replySnippet: at >= 0 ? commentSnippet(comments[at].html) : "",
      replyJumpLabel: at >= 0 ? `Go to ${authorOf(comments[at])[0]}'s comment` : "",
      replyJump: (e?: Ev) => {
        stop(e);
        if (at >= 0) flashComment(commentAnchorId(id, at));
      },
    };
  });
  type FeedItem = { key: string; at: number; order: number; idx?: number; event?: { icon: ActivityIcon; actor: string; startedBy: string; text: string; id: string; type: string; time: string; timeTooltip: string; timeISO: string | undefined } };
  const feed: FeedItem[] = [];
  comments.forEach((c, idx) => feed.push({ key: `c:${c.id}`, idx, at: c.createdAt, order: feed.length }));
  for (const a of detail?.activity ?? []) {
    if (!showsActivity(a)) continue;
    const line = describeActivity(a, fmt);
    if (line) feed.push({ key: `h:${a.id}`, at: a.at, order: feed.length, event: { ...line, startedBy: startedBy(a.run), id: a.id, type: a.type, ...relativeTime(a.at, now, fullDate) } });
  }
  feed.sort((x, y) => x.at - y.at || x.order - y.order);
  const creator = detail?.createdBy ? server.people.find((p) => p.id === detail.createdBy) : undefined;

  // ---- Composer (TMB:3308-3350; TM:2357-2445) ---------------------------------------------
  const draft = ui.cDrafts[id] ?? "";
  const reply = ui.cReply && ui.cReply.taskId === id ? ui.cReply : null;
  const replyAt = reply ? (posOf.get(reply.id) ?? -1) : -1;
  const cancelReply = (e?: Ev) => {
    stop(e);
    d.setUi({ cReply: null });
    focusComposer(COMPOSER);
  };
  /** The id the next comment here will have: its images and files upload under it first (R3). */
  const nextCommentId = () => {
    const now = d.getUi();
    const known = now.cNext[id];
    if (known) return known;
    const fresh = createId();
    d.setUi({ cNext: { ...now.cNext, [id]: fresh } });
    return fresh;
  };
  const pending = ui.cFiles[id] ?? [];
  const setPending = (list: PendingFile[]) => {
    const all = { ...d.getUi().cFiles };
    if (list.length) all[id] = list;
    else delete all[id];
    d.setUi({ cFiles: all });
  };
  const addFiles = (files: FileList | File[]) => {
    const added = pendingFiles(files);
    if (added.length) setPending([...(d.getUi().cFiles[id] ?? []), ...added]);
  };
  /** Sends the comment: its files upload first, under its id, then the comment (a files-only one too). */
  const send = () => {
    const nowUi = d.getUi();
    const text = nowUi.cDrafts[id] ?? "";
    const files = nowUi.cFiles[id] ?? [];
    if (isRichTextEmpty(text) && !files.length) return;
    const r = nowUi.cReply && nowUi.cReply.taskId === id && d.getServer().details?.[id]?.comments.some((c) => c.id === nowUi.cReply!.id) ? nowUi.cReply.id : undefined;
    const cid = nextCommentId();
    const nextUi = d.getUi();
    const rest = { ...nextUi.cFiles };
    delete rest[id];
    d.setUi({ cDrafts: { ...nextUi.cDrafts, [id]: "" }, cFiles: rest, cNext: { ...nextUi.cNext, [id]: createId() }, cReply: nextUi.cReply && nextUi.cReply.taskId === id ? null : nextUi.cReply });
    const create = () => act("comment.create", { id: cid, taskId: id, html: toRichHtml(text), ...(r ? { replyTo: r } : {}) });
    if (!files.length || !d.files) return create();
    const up = d.files;
    void (async () => {
      for (const f of files) {
        if (await up.upload({ ownerType: "comment", ownerId: cid }, f.file, f.name)) continue;
        // Refused or offline: the draft and its files come back, nothing is sent.
        const back = d.getUi();
        return d.setUi({ cDrafts: { ...back.cDrafts, [id]: back.cDrafts[id] || text }, cFiles: { ...back.cFiles, [id]: [...files, ...(back.cFiles[id] ?? [])] } });
      }
      create();
    })();
  };

  // ---- Estimate (2.4.1) and manager time (managerTime.js) -----------------------------------
  const est = task.estimate as { estimate?: string; estimateDays?: Record<string, number>; estimateWork?: number; estimateWorkDays?: Record<string, number> };
  const estMins = estimateMinutes(est);
  const pmId = task.pm || me;
  const asgId = task.assignee || me;
  const pmPerson = server.people.find((p) => p.id === pmId);
  const asgPerson = server.people.find((p) => p.id === asgId);
  const firstOf = (name: string) => name.split(/\s+/)[0] || name;
  const pmName = pmPerson?.name || "Former member";
  const mgr = pmId !== asgId
    ? {
        show: true,
        name: pmName,
        first: firstOf(pmName),
        photo: pmPerson?.image ?? "",
        assigneeFirst: firstOf(asgPerson?.name || "Former member"),
        assigneePhoto: asgPerson?.image ?? "",
        estimate: detail?.pmEstimate ?? "",
        days: detail?.pmEstimate ? detail.pmEstimateDays : undefined,
        canEdit: pmId === me || server.membership.role === "owner" || server.membership.role === "manager",
        /** The total as typed, or (`days`, a task over several days) the minutes per day. */
        saveEstimate: (text: string, days?: Record<string, number>) => {
          if (days) {
            const total = Object.values(days).reduce((a, b) => a + b, 0);
            if (total > MAX_PM_MINS) return false;
            act("task.setPmEstimate", { id, pmEstimate: formatDuration(total), pmEstimateDays: days });
            return true;
          }
          const raw = text.trim();
          if (raw && raw !== "0" && parseEstimateInput(raw) === null) return false;
          const mins = parseDurationMinutes(raw);
          if (raw && raw !== "0" && (!mins || mins > MAX_PM_MINS)) return false;
          act("task.setPmEstimate", { id, pmEstimate: raw && raw !== "0" ? formatDuration(mins) || "0h" : "" });
          return true;
        },
      }
    : { show: false as const };
  const logged = taskLogged(server, id);

  // ---- Sprint and Outcome (sprints.js:678-760) --------------------------------------------------
  const active = server.sprints.find((s) => s.status === "active");
  const current = task.sprintId ? server.sprints.find((s) => s.id === task.sprintId) : undefined;
  const field = sprintField(task, server.sprints);
  const sprint = !field
    ? { show: false as const }
    : {
        show: true as const,
        ...field,
        // The menu button shows the picked option's name.
        options: active ? [{ id: active.id, name: active.name }, { id: OUT_OF_SPRINT, name: field.value === OUT_OF_SPRINT ? field.label : `Out of sprint (${active.name})` }] : [],
        canEdit: !!active,
        set: (value: string) => d.mutate(sprintMutation("task.setSprint", { id, sprint: value })),
      };
  const isSub = !!task.parent && !!server.tasks[task.parent];
  const outcome =
    isSub || !current
      ? { show: false as const }
      : {
          show: true as const,
          value: task.outcome ? "yes" : "no",
          label: task.outcome ? "Yes" : "No",
          filled: true,
          options: [{ id: "yes", name: "Yes" }, { id: "no", name: "No" }],
          canEdit: current.status !== "done",
          set: (v: string) => d.acts.update(id, { outcome: v === "yes" ? true : null }),
        };

  const nameValue = d.drafts.value(id, "name", task.name);
  const blockValue = d.drafts.value(id, "blockNote", detail?.blockNote ?? "");
  const lk = helpers.linkForm(`dt:${id}`);
  const links = detail?.links ?? [];
  const attachments = detail?.attachments ?? [];
  const mentionPeople: MentionPerson[] = (server.projectMembers[task.projectId] ?? [])
    .map((uid) => server.people.find((p) => p.id === uid))
    .filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => ({ uid: p.id, name: p.name, email: p.email, photo: p.image, status: "active" }));

  // The run panel (ui/runs/RunPanel.tsx).
  const aiStage = modes?.[task.status] === "ai";
  const target = panelTarget({ topLevel: !task.parent, aiStage, status: task.status, run: task.run, runs: detail?.runs ?? null });
  const saved = target ? d.runs.saved(id) : undefined;
  const run = target && {
    ...target,
    taskId: id,
    aiStage,
    cardRun: task.run,
    stageName: fmt.status,
    person: nameOf,
    member: server.membership.role !== "guest",
    runner: server.aiRunner,
    moving: movingTask(saved, task),
    place: saved ? `${saved.status}|${saved.parent}|${saved.projectId}` : "",
    prefs,
    slug: d.workspaceSlug,
    signals: d.runs.signals,
    confirmCancel: d.runs.confirmCancel,
  };

  const dt = {
    open: true as const,
    run,
    change: detail?.repo ? changeView(detail.repo, task.status) : null,
    editorKey: id,
    loaded: !!detail,
    readOnly: false,
    modal: !inline,
    pTop: inline ? "64px" : "16px",
    pLeft: inline ? `${ui.collapsed ? 64 : 240}px` : "16px",
    pRight: inline ? "0px" : "16px",
    pBottom: inline ? "0px" : "16px",
    pBorder: inline ? "transparent" : "#E5E7EB",
    pRadius: inline ? "0px" : "16px",
    labelW: inline ? "112px" : "140px",
    leftLabelW: inline ? "92px" : "120px",
    actW: inline ? "clamp(300px, 30vw, 380px)" : "clamp(320px, 32vw, 420px)",
    bodyPad: inline ? "24px 32px 40px" : "24px 40px 40px",
    colGap: inline ? "32px" : "48px",
    pShadow: inline ? "none" : "0 24px 64px rgba(17, 24, 39, 0.18)",
    closeLabel: inline ? "Back to " + (ui.page === "project" ? pageProject?.name || "project" : ui.page === "managing" ? "Managed by Me" : "My Tasks") : "Close",
    close,
    bgClick: (e: MouseEvent) => {
      e.stopPropagation();
      if (d.getUi().menu) closeMenu();
    },
    breadcrumbs,
    actHidden: ui.actHidden,
    actLabel: ui.actHidden ? "Show activity" : "Hide activity",
    toggleAct: (e?: Ev) => {
      stop(e);
      d.setUi({ actHidden: !d.getUi().actHidden });
    },
    moreOpen: menu?.type === "sub" && menu.from === "dt" && menu.id === id,
    openMenu: (e: MouseEvent) => {
      stop(e);
      const cur = d.getUi().menu;
      if (cur && typeof cur === "object" && cur.type === "sub" && cur.from === "dt" && cur.id === id) return closeMenu();
      d.setAnchor(e.currentTarget as HTMLElement);
      d.setUi({ menu: { type: "sub", from: "dt", id, move: false, statusItem: false } });
    },

    // Name and text drafts (drafts.js; 2.11).
    name: nameValue,
    setName: (e: ChangeEvent<HTMLInputElement>) => d.drafts.edit(id, "name", e.target.value),
    saveName: () => d.drafts.commit(`${id}:name`),
    textError: ui.textDraftError,

    // Fields.
    statusBg: chip.bg,
    statusFg: chip.fg,
    statusLabel: chip.label,
    statusDiv: STATUS_DIV[task.status] ?? "",
    openStatus: helpers.openField(id, "status"),
    hasNext: !!next,
    nextLabel: next ? "Move to " + ((chips.find((s) => s.id === next) ?? ctx.statusList().find((s) => s.id === next))?.label ?? "") : "",
    nextStatus: (e: MouseEvent) => {
      stop(e);
      const n = nextStatus(ctx.statusList(task.projectId), d.getServer().tasks[id]?.status ?? "", modes);
      if (n) d.acts.setStatus(id, n);
      closeMenu();
    },
    assigneeName: assignee[0],
    assigneeIni: assignee[1],
    assigneeBg: assignee[2],
    assigneeFg: assignee[3],
    openAssignee: helpers.openField(id, "assignee"),
    pmName: pm[0],
    pmIni: pm[1],
    pmBg: pm[2],
    pmFg: pm[3],
    openPm: helpers.openField(id, "pm"),
    priority: task.priority,
    prioColor: prioColor(task.priority),
    openPrioF: helpers.openField(id, "priority"),
    hasDept: !!task.dept,
    noDept: !task.dept,
    deptBg: dept[0],
    deptFg: dept[1],
    deptLabel: task.dept || "Empty",
    openDept: helpers.openField(id, "dept"),
    openStart: helpers.openDate(id, "start"),
    openDue: helpers.openDate(id, "due"),
    startDateLabel: task.start ? ctx.dateLabel(task.start) : "Start",
    startTimeLabel: task.start && task.startTime ? ctx.timeLabel(task.startTime) : "",
    dueDateLabel: task.due ? ctx.dateLabel(task.due) : "Due",
    dueTimeLabel: task.due && task.time ? ctx.timeLabel(task.time) : "",
    startLabel: task.start ? dateLabel(task.start, task.startTime) : "Start",
    dueLabel: task.due ? dateLabel(task.due, task.time) : "Due",
    startColor: task.start ? "#111827" : "#9CA3AF",
    dueColor: overdue ? "#B91C1C" : task.due ? "#111827" : "#9CA3AF",
    dueWeight: overdue ? 600 : 400,
    hasRepeat: !!task.repeat,
    repeatShort: rule ? repeatShort(rule) : "",
    repeatLong: rule ? repeatLong(rule, task.due, d.today, { dmy, endLabel: (iso: string) => formatDate(iso, prefs, { style: "numeric" }) }) : "",
    hasAnyDate: !!task.start || !!task.due,
    estimate: typeof est.estimate === "string" ? est.estimate : "",
    estimateTask: { ...est, start: task.start, due: task.due, projectId: task.projectId, name: task.name },
    estimateSettings: server.settings.work,
    saveEstimateDays: (days: Record<string, number> | undefined, estimate: string, work: { estimateWork?: number; estimateWorkDays?: Record<string, number> }) => {
      const next0: Record<string, unknown> = { estimate };
      if (days !== undefined) next0.estimateDays = days;
      if (work.estimateWork !== undefined) next0.estimateWork = work.estimateWork;
      if (work.estimateWorkDays !== undefined) next0.estimateWorkDays = work.estimateWorkDays;
      d.acts.update(id, { estimate: next0 as Task["estimate"] as never });
    },
    mgr,
    // Time log: the total, the timer and Log time (Phase 11, ui/time/timeValues.ts).
    ...timerField(server, id, d),
    hasLogs: logged.count > 0,
    noLogs: logged.count === 0,
    logged: formatDuration(logged.mins),
    loggedColor: estMins && logged.mins > estMins ? "#B91C1C" : "#111827",
    sprint,
    outcome,

    // Blocked reason and description (local-mode editors).
    isBlocked: task.status === "blocked",
    blockNote: blockValue,
    setBlockNote: (html: string) => d.drafts.edit(id, "blockNote", html),
    saveBlockNote: () => d.drafts.commit(`${id}:blockNote`),
    // The description is a shared document (architecture.md §7): its stored
    // HTML shows until the document syncs; edits go through the collab
    // socket, not a draft.
    desc: detail?.desc ?? "",
    descDoc: docName(server.workspace.id, "task", id),

    // Subtasks.
    subs,
    hasSubs: kids.length > 0,
    subOpenLabel: openKids ? `${openKids} open` : "All done",
    subsOpen: !ui.subsClosed,
    subsOpenStr: ui.subsClosed ? ("false" as const) : ("true" as const),
    subsChev: ui.subsClosed ? "rotate(-90deg)" : "rotate(0deg)",
    toggleSubs: (e?: Ev) => {
      stop(e);
      d.setUi({ subsClosed: !d.getUi().subsClosed, menu: null });
    },
    subAdding: ui.subAdding,
    subNotAdding: !ui.subAdding,
    subDraft,
    canAddSub,
    subLimitTip: `Subtasks can only go ${levels}${levels === 1 ? " level" : " levels"} deep`,
    startSub,
    cancelSub,
    typeSub: (e: ChangeEvent<HTMLInputElement>) => d.setUi({ subDraft: e.target.value }),
    saveSub,
    subKey: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveSub();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelSub();
      }
    },
    newAssignee: helpers.openField("_new", "assignee"),
    newPrio: helpers.openField("_new", "priority"),
    newDue: helpers.openDate("_new", "due"),
    newAvName: snAv[0],
    newAvIni: snAv[1],
    newAvBg: snAv[2],
    newAvFg: snAv[3],
    newPrioLabel: sn.priority,
    newPrioColor: prioColor(sn.priority),
    newHasDue: !!sn.due,
    newDueLabel: sn.due ? dateLabel(sn.due, sn.time) : "",
    newDueIcon: sn.due ? "#374151" : "#9CA3AF",
    saveBg: subDraft.trim() ? "#0070C9" : "#93C5FD",
    saveCursor: subDraft.trim() ? "pointer" : "default",
    saveOffStr: subDraft.trim() ? ("false" as const) : ("true" as const),

    // Links and attachments.
    ...lk,
    links: links.map((l, i) => helpers.linkRow(`dt:${id}`, i, l)),
    hasLinks: links.length > 0,
    linkCount: links.length || "",
    attachments: attachments.map((f) => ({ ...f, url: fileUrl(f.id), sizeLabel: fileSizeLabel(f.size), remove: () => act("file.remove", { id: f.id }) })),
    attachmentCount: attachments.length || "",
    attach: (e: ChangeEvent<HTMLInputElement>) => {
      const picked = pendingFiles(e.target.files ?? []);
      e.target.value = "";
      const up = d.files;
      if (!picked.length || !up) return;
      void (async () => {
        for (const f of picked) await up.upload({ ownerType: "task", ownerId: id }, f.file, f.name);
        await up.reloadDetail(id);
      })();
    },
    /** Images in the description or the Blocked reason (R7). */
    uploadDescImage: (body: Blob, name: string) => d.files?.upload({ ownerType: "taskdesc", ownerId: id, inline: true }, body, name) ?? Promise.resolve(null),
    /** Images in the composer, under the next comment's id. */
    uploadCommentImage: (body: Blob, name: string) => d.files?.upload({ ownerType: "comment", ownerId: nextCommentId(), inline: true }, body, name) ?? Promise.resolve(null),
    /** Images in a comment being edited: its author's. */
    uploadEditImage: (body: Blob, name: string) => (cmEdit ? (d.files?.upload({ ownerType: "comment", ownerId: cmEdit.cid, inline: true }, body, name) ?? Promise.resolve(null)) : Promise.resolve(null)),

    // Activity.
    createdLabel: creator ? `${creator.name} created this task` : "Task created",
    createdDate: detail?.createdAt ? formatDate(detail.createdAt, prefs, { style: "numeric" }) : "",
    feed,
    comments: commentRows,
    mentionPeople,

    // Composer.
    draft,
    typeDraft: (html: string) => d.setUi({ cDrafts: { ...d.getUi().cDrafts, [id]: html } }),
    draftKey: (e: { key: string; shiftKey: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean }; isComposing?: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
      // Escape in an empty composer cancels the reply (TM:2435-2444).
      if (reply && replyAt >= 0 && e.key === "Escape" && isRichTextEmpty(d.getUi().cDrafts[id] ?? "")) {
        e.preventDefault();
        e.stopPropagation();
        cancelReply();
        return;
      }
      // Not while an IME is composing (Enter confirms the composition).
      if (e.key === "Enter" && !e.shiftKey && !(e.nativeEvent?.isComposing ?? e.isComposing) && e.keyCode !== 229) {
        e.preventDefault();
        send();
      }
    },
    send: (e?: Ev) => {
      stop(e);
      send();
    },
    sendBg: isRichTextEmpty(draft) && !pending.length ? "#9CC7EA" : "#0070C9",
    replying: replyAt >= 0,
    replyWho: replyAt >= 0 ? authorOf(comments[replyAt])[0] : "",
    replySnippet: replyAt >= 0 ? commentSnippet(comments[replyAt].html) : "",
    cancelReply,
    pendingFiles: pending.map((f) => ({
      ...f,
      sizeLabel: fileSizeLabel(f.size),
      kind: attachmentKind(f.type, f.name),
      remove: (e?: Ev) => {
        stop(e);
        setPending((d.getUi().cFiles[id] ?? []).filter((g) => g.id !== f.id));
      },
    })),
    addFiles,
    attachFiles: (e: ChangeEvent<HTMLInputElement>) => {
      const files = [...(e.target.files ?? [])];
      e.target.value = "";
      addFiles(files);
    },
  };
  return { dt, convertTask, cmm, cf, canConvert };
}

export type DetailValues = ReturnType<typeof detailValues>;
export type DtVals = Extract<DetailValues["dt"], { open: true }>;
export type DtComment = DtVals["comments"][number];
export type ConvertVals = DetailValues["convertTask"];
export type CmmVals = DetailValues["cmm"];
export type CfVals = DetailValues["cf"];
