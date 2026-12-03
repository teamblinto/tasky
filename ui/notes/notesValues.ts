// The notes' view values: the prototype's `nb` (the Notes page, personal
// notes: TaskyModelBase.js:5773-6457, TaskyModel.js:2138-2182) and `pjn`
// (a project's Notes tab, model/projectNotes.js), with the same names and
// literal values, so NotesView, NoteEditorDialog, NoteColorPopover,
// NoteMoreMenu and NoteProjectMenu render either one.
//
// What differs (architecture.md §7.2–7.3; parity/differences.md): the body
// of an existing note is a shared document (collab mode, no draft); the
// composer is a local editor whose text becomes the new note's document on
// close (note.create); the title stays a plain draft, committed on blur,
// after 30 s and on close, with the prototype's conflict message.
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import { formatDateTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { docName } from "@/lib/docNames";
import { createId } from "@/lib/ids";
import { noteMatches } from "@/lib/search";
import { canDeleteNote, noteBackground, NOTE_COLORS, noteMutation, personalNotes, projectNotes, type NoteArgs, type NoteMutationName, type NoteView } from "@/lib/notes";
import { isRichTextEmpty } from "@/lib/richText";
import type { ShellRoute } from "@/lib/routes";
import type { Mutation } from "@/lib/store";
import { relativeTime } from "@/lib/taskDetail";
import type { Snapshot } from "@/server/snapshot";
import { openRichTextToolbar } from "@/ui/editor/Editor";
import { flashComment } from "@/ui/tasks/detailValues";
import type { NoteDraft, NoteMenu, TextDraft, UiState } from "@/ui/shell/viewModel";

export const NOTE_BORDER = "#E0E3E7";
export const COMPOSER = "__c";
export const NOTE_DRAFT_MS = 30_000;
export const NOTE_ERRORS = {
  gone: "This note is no longer available to edit.",
  conflict: "Someone changed this field while you were editing. Your draft is kept; discard it to use the latest version.",
  /** New copy (differences.md): the composer's note didn't reach the server; nothing typed is lost. */
  create: "The note couldn’t be saved. Check your connection, then try again.",
  link: "The note could not be saved. Retry saving before copying its link.",
  copy: "Could not copy the note link.",
} as const;

type Ev = { stopPropagation?: () => void; preventDefault?: () => void; currentTarget?: EventTarget | null } | undefined;

export type NoteDeps = {
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  getServer: () => Snapshot;
  /** Store.mutate: resolves true once committed. */
  mutate: (m: Mutation<Snapshot>) => Promise<boolean>;
  /** Asks before closing when something isn't saved (priority 1: a panel). */
  confirmLeave: (action: () => void, priority?: number) => boolean;
  open: (route: Partial<ShellRoute>) => void;
  workspaceSlug: string;
  /** The ⋯ button that opened the note menu (the prototype's noteOptionsAnchor). */
  anchor: HTMLElement | null;
  setAnchor: (el: HTMLElement | null) => void;
  /** The composer's HTML as a base64 Y update (ui/editor/compose.ts). */
  composeBody: (html: string) => string;
  /** Before deleting an emptied note: releases this tab's socket on it and waits until it is closed. */
  closeDoc: (name: string) => Promise<void>;
  /** Whether this tab's copy of the document holds nothing (null when it isn't open). */
  docEmpty: (name: string) => boolean | null;
  /** An image pasted or dropped into a note, uploaded under the note's id (pending before it exists, R3). */
  upload: (noteId: string, body: Blob, name: string) => Promise<string | null>;
  prefs: DateFormatPrefs;
};

/** Initials and avatar colours (projectNotes.js personAvatar). */
function personAvatar(s: Snapshot, uid: string | null) {
  const person = uid ? s.people.find((p) => p.id === uid) : undefined;
  const name = person?.name || person?.email || "Former member";
  const known = !!person;
  const photo = person?.image || "";
  return {
    name,
    ini: known
      ? name
          .trim()
          .split(/\s+/)
          .map((w) => w[0])
          .join("")
          .slice(0, 2)
          .toUpperCase()
      : "?",
    bg: photo ? `url(${photo}) center / cover no-repeat #E6F4FF` : known ? "#E6F4FF" : "#F3F4F6",
    fg: photo ? "transparent" : known ? "#0060AD" : "#6B7280",
  };
}

const pinOf = (pinned: boolean | undefined) => ({ fill: pinned ? "#374151" : "none", label: pinned ? "Unpin note" : "Pin note" });
const emptyDraft = (projectId = ""): NoteDraft => ({ id: createId(), title: "", body: "", color: "#FFFFFF", colorChanged: false, pinned: false, projectId });
const draftEmpty = (d: Pick<NoteDraft, "title" | "body">) => !d.title.trim() && isRichTextEmpty(d.body);

/** Where a note popover opens: under the button, or above it near the bottom (TMB:5823-5853; projectNotes.js popoverAt). */
function popoverAt(el: HTMLElement, width: number, height: number) {
  const root = el.closest("[data-zt-root]") ?? document.body;
  const at = el.getBoundingClientRect();
  const box = root.getBoundingClientRect();
  const vh = window.innerHeight || 900;
  const up = at.bottom + 4 + height > vh - 8 && at.top - 4 - height >= 8;
  return {
    left: Math.min(at.left - box.left, (window.innerWidth || 1440) - width - 8),
    top: up ? null : at.bottom - box.top + 4,
    bottom: up ? box.bottom - at.top + 4 : null,
  };
}

/** Shows a note card for a moment (commentReplies.js flashNoteCard). */
export function flashNoteCard(id: string) {
  if (typeof window === "undefined") return;
  window.setTimeout(() => flashComment(`zt-note-${id}`), 60);
}

/** A workspace link (links.js buildWorkspaceLink). */
function workspaceLink(slug: string, path: string, owner?: string) {
  const url = new URL(window.location.href);
  url.pathname = `/${slug}${path}`;
  url.search = "";
  url.hash = "";
  if (owner) url.searchParams.set("owner", owner);
  return url.href;
}

/**
 * One controller for both kinds: `kind` "personal" is the Notes page (`nb`),
 * "project" a project's Notes tab (`pjn`, `pid` its project).
 */
export function noteValues(s: Snapshot, ui: UiState, d: NoteDeps, kind: "personal" | "project", pid: string | null) {
  const me = s.me.id;
  const role = s.membership.role;
  const personal = kind === "personal";
  const show = personal ? ui.page === "notes" : !!pid && ui.page === "project" && ui.projectNotes && ui.projectId === pid && !ui.detailId;
  const list = personal ? personalNotes(s, me) : pid ? projectNotes(s, pid) : [];
  const draftKey = personal ? "kc" : "pnc";
  const rawDraft = personal ? ui.kc : ui.pnc && ui.pnc.pid === pid ? ui.pnc : null;
  const draft: NoteDraft | null = show ? rawDraft : null;
  const menuTypes = personal ? (["kcolor", "kproj", "nmenu"] as const) : (["pncolor", "pncolor", "pnmenu"] as const);
  const menu = ui.menu && typeof ui.menu === "object" && "type" in ui.menu && (menuTypes as readonly string[]).includes(ui.menu.type) ? (ui.menu as NoteMenu) : null;
  const editing = show && ui.noteId ? (list.find((n) => n.id === ui.noteId) ?? null) : null;
  const noteOf = (id: string | undefined) => (id && id !== COMPOSER ? (d.getServer().notes?.[id] ?? null) : null);
  const run = <N extends NoteMutationName>(name: N, args: NoteArgs<N>, extra?: { html?: string }, opts: { dropOnFail?: boolean } = {}) =>
    d.mutate({ ...noteMutation(me, name, args, extra), ...(opts.dropOnFail ? { dropOnFail: true } : {}) });
  const projectName = (id: string | null) => (id ? (s.projects.find((p) => p.id === id)?.name ?? "") : "");
  const fullDate = (dt: Date) => formatDateTime(dt, d.prefs);
  const getDraft = (): NoteDraft | null => {
    const u = d.getUi();
    return personal ? u.kc : u.pnc && u.pnc.pid === pid ? u.pnc : null;
  };
  const setDraft = (patch: Partial<NoteDraft> | null) => {
    const cur = getDraft();
    if (patch === null) d.setUi({ [draftKey]: null, noteError: "" } as Partial<UiState>);
    else if (cur) d.setUi({ [draftKey]: { ...cur, ...patch } } as Partial<UiState>);
  };

  /**
   * Saves the composer's note when it has a title or text, and closes it
   * (sf, TMB:5863-5892; saveProjectNoteComposer). The note shows at once;
   * if the server refuses it, the composer opens again with the text and an
   * error (architecture.md §7.2: nothing is lost). Resolves to the new id.
   */
  const saveComposer = (): Promise<string | null> => {
    const c = getDraft();
    if (!c) return Promise.resolve(null);
    d.setUi({ [draftKey]: null, noteError: "", menu: null } as Partial<UiState>);
    if (draftEmpty(c)) return Promise.resolve(null);
    const args: NoteArgs<"note.create"> = {
      id: c.id,
      kind,
      projectId: personal ? c.projectId : (pid ?? ""),
      title: c.title,
      color: c.color as NoteArgs<"note.create">["color"],
      pinned: c.pinned,
      body: d.composeBody(c.body),
    };
    return run("note.create", args, { html: c.body }, { dropOnFail: true }).then((ok) => {
      if (ok) return c.id;
      // Back in the composer, unless another one was opened meanwhile. Same
      // id: its images were uploaded under it (pending until the note exists).
      if (!getDraft()) d.setUi({ [draftKey]: c, noteError: NOTE_ERRORS.create } as Partial<UiState>);
      return null;
    });
  };

  // ---- Title drafts (drafts.js editText / commitText, kind "note" / "pnote") ----
  const timers = noteDraftTimers;
  const commitTitle = (id: string): boolean => {
    const u = d.getUi();
    const draft = u.noteDrafts[id];
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (!draft) return true;
    const note = d.getServer().notes?.[id];
    if (!note) {
      d.setUi({ noteDraftError: NOTE_ERRORS.gone });
      return false;
    }
    if (note.title !== draft.base && note.title !== draft.value) {
      d.setUi({ noteDraftError: NOTE_ERRORS.conflict });
      return false;
    }
    const rest = { ...u.noteDrafts };
    delete rest[id];
    d.setUi({ noteDrafts: rest, noteDraftError: "" });
    if (note.title !== draft.value) {
      const saving = run("note.update", { id, patch: { title: draft.value } });
      titleSaves.set(id, saving);
      void saving.finally(() => titleSaves.get(id) === saving && titleSaves.delete(id));
    }
    return true;
  };
  const editTitle = (id: string, value: string) => {
    const u = d.getUi();
    const note = d.getServer().notes?.[id];
    const base = u.noteDrafts[id]?.base ?? note?.title ?? "";
    const next = { ...u.noteDrafts };
    clearTimeout(timers.get(id));
    if (value === base) delete next[id];
    else {
      next[id] = { value, base, editedAt: Date.now() } satisfies TextDraft;
      timers.set(
        id,
        setTimeout(() => commitTitle(id), NOTE_DRAFT_MS),
      );
    }
    d.setUi({ noteDrafts: next });
  };

  /** Opens note `id` in the editor (the composer saves first, TMB:5978-5984). */
  const openNote = (id: string) => {
    if (getDraft()) void saveComposer();
    d.setUi({ noteId: id, menu: null, noteDraftError: "" });
  };

  const openColors = (target: string) => (event: Ev) => {
    event?.stopPropagation?.();
    const m = d.getUi().menu as NoteMenu | null;
    const type = personal ? "kcolor" : "pncolor";
    if (m && typeof m === "object" && m.type === type && m.target === target) return d.setUi({ menu: null });
    // projectNotes.js uses the same size for its colour popover (380 × 140).
    d.setUi({ menu: { type, target, ...popoverAt(event!.currentTarget as HTMLElement, 380, 140) } });
  };
  const openProjects = (target: string) => (event: Ev) => {
    event?.stopPropagation?.();
    const m = d.getUi().menu as NoteMenu | null;
    if (m && typeof m === "object" && m.type === "kproj" && m.target === target) return d.setUi({ menu: null });
    d.setUi({ menu: { type: "kproj", target, ...popoverAt(event!.currentTarget as HTMLElement, 240, 310) } });
  };
  const openMore = (target: string) => (event: Ev) => {
    event?.stopPropagation?.();
    d.setAnchor((event?.currentTarget as HTMLElement) ?? null);
    const m = d.getUi().menu as NoteMenu | null;
    const type = personal ? "nmenu" : "pnmenu";
    d.setUi({ menu: m && typeof m === "object" && m.type === type && m.target === target ? null : { type, target } });
  };

  const edited = (note: NoteView) => {
    const at = relativeTime(note.updatedAt ?? note.createdAt, Date.now(), fullDate);
    if (personal) return { label: at.time, long: at.time === "Just now" ? "just now" : at.time, tip: at.timeTooltip ? `Edited ${at.timeTooltip}` : "" };
    const by = note.updatedBy || note.by;
    return { label: at.time, long: at.time === "Just now" ? "just now" : at.time, tip: at.timeTooltip ? `Edited${by ? ` by ${personAvatar(s, by).name}` : ""}, ${at.timeTooltip}` : "" };
  };

  const card = (note: NoteView) => {
    const time = edited(note);
    const pin = pinOf(note.pinned);
    const author = personal ? null : personAvatar(s, note.by);
    return {
      id: note.id,
      title: note.title || "",
      body: note.html || "",
      hasBody: !!(note.html || "").trim(),
      hasProject: personal && !!projectName(note.projectId),
      project: personal ? projectName(note.projectId) : "",
      bg: noteBackground(note),
      border: NOTE_BORDER,
      updated: time.label,
      updatedTip: time.tip,
      author,
      authorTip: author ? `Added by ${author.name}` : "",
      pinCls: note.pinned ? "zt-kpinned" : "zt-kpin",
      pinFill: pin.fill,
      pinLabel: pin.label,
      togglePin: (event: MouseEvent) => {
        event.stopPropagation();
        void run("note.update", { id: note.id, patch: { pinned: !note.pinned } });
      },
      open: (event: MouseEvent) => {
        event.stopPropagation();
        // A link in the note's text opens the link, not the note.
        if ((event.target as HTMLElement | null)?.closest?.("a[href]")) return;
        openNote(note.id);
      },
      key: (event: KeyboardEvent) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          openNote(note.id);
        }
      },
      openColor: openColors(note.id),
      openProject: personal ? openProjects(note.id) : null,
      openMore: openMore(note.id),
    };
  };
  type Card = ReturnType<typeof card>;
  // Dealt round-robin into 3 columns (NotesView re-deals them for narrow screens).
  const columns = (notes: NoteView[]) => {
    const cols: Card[][] = [[], [], []];
    notes.forEach((n, i) => cols[i % 3].push(card(n)));
    return cols.map((items) => ({ items }));
  };
  const sections: { label: string; showLabel: boolean; cols: { items: Card[] }[] }[] = [];
  // The Notes page shows the notes matching the header search (TMB:5948-5966; Phase 14).
  const shown = personal ? list.filter((n) => noteMatches(n, projectName(n.projectId), ui.searchQuery)) : list;
  if (show) {
    const pinned = shown.filter((n) => n.pinned);
    const others = shown.filter((n) => !n.pinned);
    if (pinned.length) sections.push({ label: "Pinned", showLabel: true, cols: columns(pinned) });
    if (others.length) sections.push({ label: "Others", showLabel: pinned.length > 0, cols: columns(others) });
  }

  const cPin = pinOf(draft?.pinned);
  const eTitleDraft = editing ? ui.noteDrafts[editing.id] : undefined;
  const editTime = editing ? edited(editing) : null;
  const ePin = pinOf(editing?.pinned);
  const target = menu?.target;
  const targetNote = target && target !== COMPOSER ? (s.notes?.[target] ?? null) : null;
  const currentColor = target === COMPOSER ? (draft?.color ?? "#FFFFFF") : (targetNote?.color ?? "#FFFFFF");
  const currentProject = target === COMPOSER ? (draft?.projectId ?? "") : (targetNote?.projectId ?? "");
  const pickColor = (color: string) => (event?: Ev) => {
    event?.stopPropagation?.();
    const m = d.getUi().menu as NoteMenu | null;
    if (!m || typeof m !== "object") return;
    if (m.target === COMPOSER) setDraft({ color, colorChanged: true });
    else void run("note.update", { id: m.target, patch: { color: color as NoteArgs<"note.update">["patch"]["color"] } });
    d.setUi({ menu: null });
  };
  const pickProject = (projectId: string) => (event?: Ev) => {
    event?.stopPropagation?.();
    const m = d.getUi().menu as NoteMenu | null;
    if (!m || typeof m !== "object") return;
    if (m.target === COMPOSER) setDraft({ projectId });
    else void run("note.update", { id: m.target, patch: { projectId } });
    d.setUi({ menu: null });
  };
  const copied = !!menu?.copied && menu.type === (personal ? "nmenu" : "pnmenu");

  /**
   * Copy link (TMB:6270-6335; projectNotes.js:489-525): the composer's note
   * is saved first; a personal note is shared; its edits are stored before
   * the link goes out (the server flushes the live document). "Link
   * copied" for a moment, or the note flashes when the menu closed.
   */
  const copyNoteLink = async () => {
    const t = (d.getUi().menu as NoteMenu | null)?.target;
    if (!t) return;
    if (t !== COMPOSER && !commitTitle(t)) return;
    const id = t === COMPOSER ? await saveComposer() : t;
    if (!id) {
      if (t === COMPOSER && getDraft()) d.setUi({ noteLinkError: NOTE_ERRORS.link });
      return;
    }
    const note = d.getServer().notes?.[id];
    d.setUi({ noteSharing: true, noteLinkError: null });
    try {
      if (personal) {
        if (!note?.shared && !(await run("note.share", { id, shared: true }, undefined, { dropOnFail: true }))) throw new Error(NOTE_ERRORS.link);
      }
      const link = personal ? workspaceLink(d.workspaceSlug, `/notes/${encodeURIComponent(id)}`, me) : `${workspaceLink(d.workspaceSlug, `/projects/${encodeURIComponent(pid ?? "")}`)}/notes/${encodeURIComponent(id)}`;
      await navigator.clipboard.writeText(link);
      const m = d.getUi().menu as NoteMenu | null;
      if (m && typeof m === "object" && m.type === (personal ? "nmenu" : "pnmenu") && m.target === id) {
        d.setUi({ menu: { ...m, copied: true } });
        setTimeout(() => {
          const now = d.getUi().menu as NoteMenu | null;
          if (now && typeof now === "object" && now.copied) d.setUi({ menu: null });
        }, 900);
      } else flashNoteCard(id);
    } catch (error) {
      d.setUi({ noteLinkError: (error as Error)?.message === NOTE_ERRORS.link ? NOTE_ERRORS.link : NOTE_ERRORS.copy });
    } finally {
      d.setUi({ noteSharing: false });
    }
  };

  /**
   * Close (NoteEditorDialog.jsx:145-151): the title draft saves first; the
   * dialog closes at once (§7.7: the text is already on its way; offline
   * edits keep syncing in the background, ui/editor/collab.ts). Only a title
   * draft that couldn't be saved (a conflict) asks first.
   */
  const closeEditor = (event?: Ev) => {
    event?.stopPropagation?.();
    const id = d.getUi().noteId;
    const note = id ? d.getServer().notes?.[id] : null;
    if (id) commitTitle(id);
    const close = () => {
      // Read before the editor unmounts: this tab's copy of the text.
      const name = note ? docName(s.workspace.id, "note", note.id) : "";
      const empty = note ? d.docEmpty(name) : null;
      d.setUi({ noteId: null, menu: null, noteDraftError: "" });
      if (!note) return;
      // Closing an emptied note deletes it (architecture.md §7.2): if this
      // tab's copy of the text is empty, ask the server, which decides with
      // the stored title and every connection in view, once this tab's
      // socket is closed and its title has reached it. (Not this tab's copy
      // of the title: live refetches wait while the editor has focus, so a
      // title emptied in another tab may not be here yet.)
      const saved = d.getServer().notes?.[note.id];
      if (!saved || !canDeleteNote(saved, me, role)) return;
      if (empty === false || (empty === null && !isRichTextEmpty(saved.html))) return;
      void Promise.all([d.closeDoc(name), titleSaves.get(note.id)]).then(() => run("note.closeEmpty", { id: note.id }, undefined, { dropOnFail: true }));
    };
    if (id && d.getUi().noteDrafts[id]) d.confirmLeave(close, 1);
    else close();
  };

  const vals = {
    show,
    linkError: ui.noteLinkError,
    mainClick: () => {
      if (getDraft()) void saveComposer();
      else if (d.getUi().menu) d.setUi({ menu: null });
    },
    // ---- Composer ----
    cOpen: !!draft,
    cClosed: !draft,
    cError: draft ? ui.noteError : "",
    composerKey: draft?.id ?? (personal ? "draft-note" : `draft-pnote:${pid}`),
    cBg: draft?.color || "#FFFFFF",
    openComposer: (event?: Ev) => {
      event?.stopPropagation?.();
      if (!personal && !pid) return;
      d.setUi({ [draftKey]: personal ? emptyDraft() : { ...emptyDraft(), pid }, noteError: "", menu: null } as Partial<UiState>);
    },
    cTitle: draft?.title ?? "",
    cBody: draft?.body ?? "",
    cSetTitle: (event: ChangeEvent<HTMLInputElement>) => setDraft({ title: event.target.value }),
    cSetBody: (html: string) => setDraft({ body: html }),
    cTogglePin: (event: MouseEvent) => {
      event.stopPropagation();
      const c = getDraft();
      if (c) setDraft({ pinned: !c.pinned });
    },
    cPinFill: cPin.fill,
    cPinLabel: cPin.label,
    cHasProject: personal && !!projectName(draft?.projectId ?? null),
    cProject: personal ? projectName(draft?.projectId ?? null) : "",
    cOpenColor: openColors(COMPOSER),
    cOpenProject: personal ? openProjects(COMPOSER) : null,
    cOpenMore: openMore(COMPOSER),
    cUpload: (body: Blob, name: string) => (draft ? d.upload(draft.id, body, name) : Promise.resolve(null)),
    cFormat: (event: MouseEvent) => openRichTextToolbar('[data-rte="note-composer"]', event.currentTarget as HTMLElement),
    cClose: (event?: Ev) => {
      event?.stopPropagation?.();
      void saveComposer();
    },
    saveComposer,
    // ---- Cards ----
    sections,
    empty: show && !shown.length,
    emptyText: !personal ? "Notes added here are shared with everyone on this project" : list.length ? "No notes match your search" : "Notes you add appear here",
    isShared: (id: string) => personal && !!s.notes?.[id]?.shared,
    // ---- Editor ----
    editOpen: !!editing,
    eId: editing?.id ?? "",
    eDoc: editing ? docName(s.workspace.id, "note", editing.id) : "",
    eHtml: editing?.html ?? "",
    closeEdit: closeEditor,
    editBg: (event: MouseEvent) => {
      event.stopPropagation();
      if (d.getUi().menu) d.setUi({ menu: null });
    },
    eBg: editing ? noteBackground(editing) : "#FFFFFF",
    eBorder: editing ? NOTE_BORDER : "#E5E7EB",
    eTitle: editing ? (eTitleDraft?.value ?? editing.title) : "",
    eSetTitle: (event: ChangeEvent<HTMLInputElement>) => editing && editTitle(editing.id, event.target.value),
    saveTitle: () => editing && commitTitle(editing.id),
    textError: ui.noteDraftError,
    eTogglePin: (event: MouseEvent) => {
      event.stopPropagation();
      if (editing) void run("note.update", { id: editing.id, patch: { pinned: !editing.pinned } });
    },
    ePinFill: ePin.fill,
    ePinLabel: ePin.label,
    eHasProject: personal && !!editing && !!projectName(editing.projectId),
    eProject: personal && editing ? projectName(editing.projectId) : "",
    eAuthor: !personal && editing ? { ...personAvatar(s, editing.by) } : null,
    eShared: personal && !!editing?.shared,
    eUpdated: editTime?.long ?? "",
    eUpdatedTip: editTime?.tip || undefined,
    eUpload: (body: Blob, name: string) => (editing ? d.upload(editing.id, body, name) : Promise.resolve(null)),
    eFormat: (event: MouseEvent) => openRichTextToolbar('[data-rte="note-editor"]', event.currentTarget as HTMLElement),
    eOpenColor: editing ? openColors(editing.id) : null,
    eOpenProject: personal && editing ? openProjects(editing.id) : null,
    eOpenMore: editing ? openMore(editing.id) : null,
    // ---- ⋯ menu ----
    moreOpen: !!menu && menu.type === (personal ? "nmenu" : "pnmenu"),
    moreAnchor: d.anchor,
    copyTip: personal ? "Shares the note: anyone in the workspace with the link can view it" : undefined,
    copyLabel: copied ? "Link copied" : "Copy link",
    copyFg: copied ? "#067647" : undefined,
    canCopyNote: !ui.noteSharing && (target !== COMPOSER || (!!draft && !draftEmpty(draft))),
    copyNoteLink: () => void copyNoteLink(),
    canUnshare: personal && !!targetNote?.shared,
    unshareNote: () => {
      const t = (d.getUi().menu as NoteMenu | null)?.target;
      d.setUi({ menu: null });
      if (t && t !== COMPOSER) void run("note.share", { id: t, shared: false });
    },
    canDuplicateNote: target !== COMPOSER,
    duplicateNote: () => {
      const t = (d.getUi().menu as NoteMenu | null)?.target;
      d.setUi({ menu: null });
      if (!t || t === COMPOSER || !noteOf(t)) return;
      // The copy takes the editor's unsaved title too (TM:2161-2169).
      if (!commitTitle(t)) return;
      const newId = createId();
      void run("note.duplicate", { id: t, newId }).then((ok) => ok && flashNoteCard(newId));
      flashNoteCard(newId);
    },
    canDeleteNote: target === COMPOSER || (!!targetNote && canDeleteNote(targetNote, me, role)),
    deleteNote: () => {
      const t = (d.getUi().menu as NoteMenu | null)?.target;
      if (t === COMPOSER) return setDraft(null), d.setUi({ menu: null });
      const n = noteOf(t);
      d.setUi({ menu: null, ...(n && d.getUi().noteId === n.id ? { noteId: null } : {}) });
      if (!n || !canDeleteNote(n, me, role)) return;
      // Its title draft goes with it.
      const drafts = { ...d.getUi().noteDrafts };
      delete drafts[n.id];
      d.setUi({ noteDrafts: drafts });
      void run("note.delete", { id: n.id });
    },
    // ---- Colour and project popovers ----
    colorOpen: !!menu && menu.type === (personal ? "kcolor" : "pncolor"),
    projOpen: personal && !!menu && menu.type === "kproj",
    popLeft: menu?.left != null ? `${menu.left}px` : "0px",
    popTop: menu ? (menu.top == null ? "auto" : `${menu.top}px`) : "0px",
    popBottom: menu && menu.bottom != null ? `${menu.bottom}px` : "auto",
    colors: NOTE_COLORS.map(([name, bg]) => ({ name, bg, on: currentColor === bg, pick: pickColor(bg) })),
    projSpaces: personal
      ? [...s.spaces]
          .sort((a, b) => a.position - b.position)
          .map((sp) => ({
            id: sp.id,
            name: sp.name,
            projects: s.projects
              .filter((p) => p.spaceId === sp.id)
              .sort((a, b) => a.position - b.position)
              .map((p) => {
                const checked = currentProject === p.id;
                return { id: p.id, name: p.name, checked, checkedStr: checked ? ("true" as const) : ("false" as const), rowBg: checked ? "#F0F7FF" : "transparent", pick: pickProject(p.id) };
              }),
          }))
      : [],
    clearProject: pickProject(""),
    // ---- Someone else's shared note (Notes page only) ----
    sharedNote: personal && show ? ui.sharedNote : null,
    closeSharedNote: () => d.setUi({ sharedNote: null, menu: null }),
    /** Saves an open title draft (the unsaved prompt's Save, Copy link, Make a copy). */
    commitTitle,
  };
  return vals;
}

/** Each title draft's 30 s timer, by note id (one tab, one set). */
const noteDraftTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Title saves in flight, by note id (close-empty waits for its own). */
const titleSaves = new Map<string, Promise<boolean>>();

export type NoteVals = ReturnType<typeof noteValues>;
