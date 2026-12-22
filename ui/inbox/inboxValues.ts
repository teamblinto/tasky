// The Inbox's view values under the prototype's names (TaskyModelBase.js
// 12227-12658, with TM:2355-2560): the tabs, the day groups, each row's
// read / clear actions, the toolbar, the empty states and the conversation
// `cv`. The conversation's comments and composer are the task detail's
// (ui/tasks/detailValues.ts via taskValues.threadOf), so replying, liking,
// editing and attachments work as in Phase 6. Read state is the server's
// (lib/inbox.ts mutations); the list is GET /api/w/:ws/inbox.
import type { KeyboardEvent } from "react";
import { formatDate, formatTime } from "@/lib/dateFormat";
import { inboxCount, inboxMutation, shownNotes, tabNotes, type InboxArgs, type InboxMutationName, type InboxNote, type InboxTab } from "@/lib/inbox";
import type { ShellRoute } from "@/lib/routes";
import { taskContext } from "@/lib/selectors/tasks";
import type { Mutation } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import { AI_PERSON, flashComment, IB_COMPOSER, focusComposer, type DtVals } from "@/ui/tasks/detailValues";
import type { UiState } from "@/ui/shell/viewModel";

type Ev = { stopPropagation?: () => void; preventDefault?: () => void } | undefined | null;
const stop = (e: Ev) => e?.stopPropagation?.();

export type InboxDeps = {
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  getServer: () => Snapshot;
  mutate: (m: Mutation<Snapshot>) => void;
  /** Opens a route (the URL follows), asking first when changes aren't saved. */
  open: (route: Partial<ShellRoute>) => void;
  /** Opens a task over the Inbox (task detail). */
  openTask: (id: string) => void;
  /** The task's comment thread and composer (taskValues.threadOf). */
  threadOf: (taskId: string) => DtVals | { open: false };
  today: string;
};

/** Built-in status circles and labels (`Bc`, Base:12200-12226). */
const BUILTIN: Record<string, { c: string; f: string; l: string }> = {
  todo: { c: "#9CA3AF", f: "transparent", l: "To Do" },
  progress: { c: "#0091FF", f: "transparent", l: "In Progress" },
  review: { c: "#F59E0B", f: "transparent", l: "In Review" },
  blocked: { c: "#DC2626", f: "transparent", l: "Blocked" },
  done: { c: "#16A34A", f: "#16A34A", l: "Complete" },
};
const FORMER_ROW = { name: "Former member", ini: "?", bg: "#F3F4F6", fg: "#6B7280" };
const CLAUDE = { name: AI_PERSON[0], ini: AI_PERSON[1], bg: AI_PERSON[2], fg: AI_PERSON[3] };
const RUNNER = { name: "Tasky", ini: "T", bg: "#F3F4F6", fg: "#374151" };
const REMINDER = { name: "Reminder", ini: "!", bg: "#FEF3C7", fg: "#92400E" };
const FORMER_MSG = { name: "Former member", ini: "?", bg: "#DBEAFE", fg: "#1E40AF" };

/** The Inbox conversation's comment anchors (model/links.js commentAnchorId "thread"). */
export const threadAnchorId = (noteId: string, index: number) => `comment-thread-${noteId}-${index}`;

const TABS: [InboxTab, string][] = [
  ["all", "All"],
  ["unread", "Unread"],
  ["cleared", "Cleared"],
];

export function inboxValues(server: Snapshot, ui: UiState, d: InboxDeps) {
  const count = inboxCount(server);
  if (ui.page !== "inbox") return { pgInbox: false as const, inboxCount: count };
  const ctx = taskContext(server, d.today);
  const prefs = ctx.prefs;
  const me = server.me.id;
  const act = <N extends InboxMutationName>(name: N, args: InboxArgs<N>) => d.mutate(inboxMutation(me, name, args));
  const tab = ui.ibTab;

  // Status circles for every status in use (`Bc` with the workspace's lists over it).
  const circles: Record<string, { c: string; f: string; l: string }> = { ...BUILTIN };
  for (const s of ctx.statusList()) if (!(BUILTIN[s.id] && BUILTIN[s.id].c === s.color && BUILTIN[s.id].l === s.label)) circles[s.id] = { c: s.color, f: s.id === "done" ? s.color : "transparent", l: s.label };
  const people = new Map(server.people.map((p) => [p.id, p]));
  const personOf = ({ who: uid, reminder, ai, runner }: InboxNote, fallback: typeof FORMER_ROW) => {
    if (runner) return RUNNER;
    if (ai) return CLAUDE;
    if (reminder) return REMINDER;
    if (!uid || !people.has(uid)) return fallback;
    const [name, ini, bg, fg] = ctx.person(uid);
    return { name, ini, bg, fg };
  };

  // Day heading, time and due-date highlight in the person's format (Base:12227-12241).
  const notes = shownNotes(server).map((n) => ({
    ...n,
    day: formatDate(n.createdAt, prefs, { relative: true, today: d.today }),
    time: formatTime(n.createdAt, prefs),
    hl: n.hlDate ? formatDate(n.hlDate, prefs, { today: d.today }) : n.hl,
  }));
  const shown = tabNotes(notes, tab) as typeof notes;
  const mark = (ids: string[], patch: { read?: boolean; cleared?: boolean }) => act("inbox.mark", { ids, ...patch });
  /** Opens a conversation, marking it read (`B`, Base:12309-12318). */
  const openNote = (n: InboxNote) => {
    if (!n.read) mark([n.id], { read: true });
    // The runner's has nothing to open.
    if (n.runner) return;
    // A sprint has no conversation: its page opens instead.
    d.open(n.sprintId ? { page: "sprints" } : { page: "inbox", inboxId: n.id });
  };

  // ---- The list, grouped by day (Base:12280-12384) ----------------------------
  const groups = new Map<string, typeof notes>();
  for (const n of shown) groups.set(n.day, [...(groups.get(n.day) ?? []), n]);
  const sections = [...groups].map(([label, items]) => ({
    id: label,
    label,
    items: items.map((u, p) => {
      const h = personOf(u, FORMER_ROW);
      const task = server.tasks[u.taskId];
      const name = (u.sprintId ? server.sprints.find((s) => s.id === u.sprintId)?.name : u.runner ? "Tasky AI" : task?.name) ?? "Task";
      const status = task?.status ?? "todo";
      // No task, so no status circle.
      const j = u.runner ? { c: "transparent", f: "transparent", l: "" } : (circles[status] ?? circles.todo);
      const read = u.read;
      const cleared = u.cleared;
      return {
        id: u.id,
        task: name,
        /** Nothing to open, so the row shows all of its text. */
        wrap: !!u.runner,
        aria: `${name}, ${h.name} ${u.pre}${u.hl} ${u.post}`,
        who: h.name,
        initials: h.ini,
        avBg: h.bg,
        avFg: h.fg,
        pre: u.pre,
        hl: u.hl,
        post: u.post,
        hlColor: read ? "#6B9FCC" : "#0070C9",
        time: u.time,
        statusColor: j.c,
        statusFill: j.f,
        statusLabel: j.l,
        isDone: status === "done",
        unread: !read,
        titleWeight: read ? 500 : 600,
        titleColor: read ? "#6B7280" : "#111827",
        msgColor: read ? "#9CA3AF" : "#4B5563",
        whoColor: read ? "#6B7280" : "#111827",
        timeColor: read ? "#9CA3AF" : "#374151",
        avOpacity: read ? 0.6 : 1,
        isReadIcon: read,
        isUnreadIcon: !read,
        bg: "#FFFFFF",
        border: p === items.length - 1 ? "0" : "1px solid #F3F4F6",
        cleared,
        notCleared: !cleared,
        clearLabel: cleared ? "Unclear" : "Clear",
        clearBg: cleared ? "#F3F4F6" : "#0070C9",
        clearFg: cleared ? "#374151" : "#FFFFFF",
        readLabel: read ? "Mark as unread" : "Mark as read",
        open: (e?: Ev) => {
          stop(e);
          openNote(u);
        },
        key: (e: KeyboardEvent<HTMLElement>) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            openNote(u);
          }
        },
        toggleRead: (e?: Ev) => {
          stop(e);
          mark([u.id], { read: !read });
        },
        clear: (e?: Ev) => {
          stop(e);
          mark([u.id], { cleared: !cleared });
        },
      };
    }),
  }));

  const tabs = TABS.map(([id, label]) => {
    const sel = tab === id;
    const n = id === "unread" ? count : 0;
    return {
      id,
      label,
      selStr: sel ? ("true" as const) : ("false" as const),
      line: sel ? "#0091FF" : "transparent",
      fg: sel ? "#111827" : "#6B7280",
      weight: sel ? 600 : 500,
      hasCount: n > 0,
      count: n,
      countBg: "#0091FF",
      countFg: "#FFFFFF",
      pick: () => d.setUi({ ibTab: id }),
    };
  });

  // ---- The conversation (`cv`, Base:12420-12615) ---------------------------------
  const cur = ui.inboxId ? notes.find((n) => n.id === ui.inboxId && !n.sprintId && !n.runner) : undefined;
  let cv: ReturnType<typeof conversation> | { open: false } = { open: false };
  function conversation(kt: (typeof notes)[number]) {
    const task = server.tasks[kt.taskId];
    const project = task ? server.projects.find((p) => p.id === task.projectId) : undefined;
    const st = circles[task?.status ?? "todo"] ?? circles.todo;
    // Previous / Next walk the current tab's list (plus this one).
    const ids = new Set(shown.map((n) => n.id));
    const list = notes.filter((n) => !n.sprintId && !n.runner && (ids.has(n.id) || n.id === kt.id));
    const at = list.findIndex((n) => n.id === kt.id);
    const go = (n: InboxNote | undefined) => n && openNote(n);
    const th = d.threadOf(kt.taskId);
    const comments = th.open ? th.comments : [];
    const back = () => d.open({ page: "inbox" });
    const clearedNow = kt.cleared;
    // A task notification whose thread is empty: a synthetic message (Base:12447-12467).
    const actor = personOf(kt, FORMER_MSG);
    const synthetic =
      !comments.length && kt.kind === "task" && !!server.details?.[kt.taskId]
        ? [
            {
              id: `n:${kt.id}`,
              anchor: threadAnchorId(kt.id, 0),
              who: actor.name,
              photo: people.get(kt.who)?.image ?? null,
              initials: actor.ini,
              avBg: actor.bg,
              avFg: actor.fg,
              time: kt.day && kt.time ? `${kt.day}, ${kt.time}` : kt.time || kt.day || "",
              timeISO: new Date(kt.createdAt).toISOString(),
              timeTooltip: "",
              editedTag: "",
              // Plain text: RichText escapes it (toRichHtml).
              text: `${actor.name === "Former member" ? "" : actor.name} ${kt.pre}${kt.hl}${kt.post}`,
              hasText: true,
              border: "#BFE0FF",
              synthetic: true,
            },
          ]
        : [];
    const thread = comments.map((c, ix) => ({
      ...c,
      anchor: threadAnchorId(kt.id, ix),
      photo: people.get(server.details?.[kt.taskId]?.comments[ix]?.author ?? "")?.image ?? null,
      border: "#EEF0F3",
      synthetic: false,
      replyJump: (e?: Ev) => {
        stop(e);
        const target = server.details?.[kt.taskId]?.comments.findIndex((x) => x.id === server.details?.[kt.taskId]?.comments[ix]?.replyTo) ?? -1;
        if (target >= 0) flashComment(threadAnchorId(kt.id, target));
      },
      reply: (e?: Ev) => {
        c.reply(e);
        focusComposer(IB_COMPOSER);
      },
    }));
    const first = (actor.name === "Former member" ? "them" : actor.name).split(" ")[0];
    const replyHint = kt.reminder ? "Write a comment…" : `Reply to ${first}…`;
    return {
      open: true as const,
      /** The task detail's composer and comment values (null until its detail is read). */
      dt: th.open ? th : null,
      editorKey: kt.id,
      workspace: (task && ctx.spaceOfProject[ctx.projectName(task.projectId)]) || "Workspace",
      project: project?.name ?? "",
      task: task?.name ?? "Task",
      statusColor: st.c,
      statusFill: st.f,
      synthetic,
      thread,
      back,
      prev: () => go(list[at - 1]),
      next: () => go(list[at + 1]),
      noPrev: at <= 0,
      noNext: at < 0 || at >= list.length - 1,
      prevColor: at <= 0 ? "#D1D5DB" : "#374151",
      nextColor: at < 0 || at >= list.length - 1 ? "#D1D5DB" : "#374151",
      openTask: (e?: Ev) => {
        stop(e);
        d.openTask(kt.taskId);
      },
      markUnread: () => {
        mark([kt.id], { read: false });
        back();
      },
      cleared: clearedNow,
      notCleared: !clearedNow,
      clearLabel: clearedNow ? "Unclear" : "Clear",
      clearBg: clearedNow ? "#F3F4F6" : "#0070C9",
      clearFg: clearedNow ? "#374151" : "#FFFFFF",
      clear: () => {
        mark([kt.id], { cleared: !clearedNow });
        back();
      },
      replyHint,
    };
  }
  if (cur) cv = conversation(cur);

  return {
    pgInbox: true as const,
    inboxCount: count,
    cv,
    cvClosed: !cv.open,
    tabs,
    sections,
    listEmpty: shown.length === 0,
    emptyTitle: tab === "cleared" ? "Nothing cleared yet" : tab === "unread" ? "No unread notifications" : "You're all caught up",
    emptyText: tab === "cleared" ? "Notifications you clear will show here." : "New mentions, assignments and updates will show up here.",
    canClearAll: tab !== "cleared" && shown.length > 0,
    ibClearAll: () => {
      mark(
        shown.map((n) => n.id),
        { cleared: true },
      );
      if (d.getUi().inboxId) d.open({ page: "inbox" });
    },
    markAllRead: () => act("inbox.markAllRead", {}),
    canDeleteCleared: tab === "cleared" && notes.some((n) => n.cleared),
    deleteCleared: () => {
      act("inbox.deleteCleared", {});
      if (d.getUi().inboxId) d.open({ page: "inbox" });
    },
  };
}

export type InboxVals = ReturnType<typeof inboxValues>;
export type InboxPage = Extract<InboxVals, { pgInbox: true }>;
export type CvVals = Extract<InboxPage["cv"], { open: true }>;
