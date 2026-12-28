"use client";

// The workspace app (prototype TaskyDemo.jsx WorkspaceApp + AppRoot.jsx):
// the client store hydrated from the server's snapshot, URL <-> page sync
// with history.pushState and usePathname (spike S7 passed), the
// unsaved-changes guard, the global keyboard layer, the tab title and the
// global DOM primitives. Demo-only parts (DemoControls, account switching,
// localStorage) are gone; the profile control replaces them (O16).
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { pathFromRoute, routeFromPath, sharedNoteFromUrl, splitWorkspacePath, workspaceUrl, type Page, type ShellRoute } from "@/lib/routes";
import { isTypingTarget, isWidgetTarget } from "@/lib/shortcuts";
import { shownNotes } from "@/lib/inbox";
import { latestReads, liveQueue, runSignals } from "@/lib/live";
import { detailMutation, mergeDetail, type TaskDetail } from "@/lib/taskDetail";
import { subtreeIds } from "@/lib/tasks";
import { taskUiFromPrefs } from "@/lib/selectors/tasks";
import { httpTransport, Store } from "@/lib/store";
import { withUndo } from "./undo";
import type { Snapshot } from "@/server/snapshot";
import { placeValues } from "@/ui/places/placeValues";
import { taskActs } from "@/ui/tasks/taskActs";
import { MoveConfirm } from "@/ui/runs/MoveConfirm";
import { taskValues } from "@/ui/tasks/taskValues";
import { ctDirty, newCtDraft } from "@/ui/tasks/dialogValues";
import { flashComment, type DraftSource } from "@/ui/tasks/detailValues";
import { textDrafts } from "@/ui/tasks/textDrafts";
import { sedDirty } from "@/ui/places/statusEditorValues";
import { todayIso } from "@/lib/dates";
import { sprintValues } from "@/ui/sprints/sprintValues";
import { useModalFocus } from "@/ui/hooks/useModalFocus";
import { ImageLightbox } from "@/ui/ImageLightbox";
import { PopoverClamp } from "@/ui/PopoverClamp";
import { ShortcutsDialog } from "@/ui/ShortcutsDialog";
import { Tooltip } from "@/ui/Tooltip";
import { AppShell } from "./AppShell";
import { ErrorBoundary } from "./ErrorBoundary";
import { SyncNotice } from "./SyncNotice";
import type { Shell } from "./types";
import { UnsavedChangesDialog, type LeaveRequest } from "./UnsavedChangesDialog";
import { uploadFile, type FileDeps } from "@/ui/files";
import { PAGE_TITLES, SG_UI, shellValues, type UiState } from "./viewModel";
import { noteValues, type NoteDeps } from "@/ui/notes/notesValues";
import { htmlToDocUpdate } from "@/ui/editor/compose";
import { collabAtRisk, collabClosed, collabDocEmpty, collabUnsynced, waitCollabSynced } from "@/ui/editor/collab";
import type { NoteView } from "@/lib/notes";
import { personalOf } from "@/lib/settings";
import { layoutFromPrefs, sendPrefs, startPrefsSync } from "./prefsSync";
import { anyDirty, DRAFT_TABS, currentOf, saveError, saveMutation, savedOf } from "@/ui/settings/settingsModel";
import { settingsValues } from "@/ui/settings/settingsValues";
import { squareJpeg } from "@/ui/settings/squareImage";
import { inboxValues } from "@/ui/inbox/inboxValues";
import { useInbox } from "@/ui/inbox/useInbox";
import { openEntry, openLog, TIME_UI, timeValues } from "@/ui/time/timeValues";
import { timesheetValues } from "@/ui/time/timesheetValues";
import { workloadValues } from "@/ui/time/workloadValues";
import { workWeekValues } from "@/ui/time/workWeekValues";
import { teamValues } from "@/ui/time/teamValues";
import type { TimeViewDeps } from "@/ui/time/viewDeps";
import { timeViewsFromPrefs } from "@/lib/selectors/timeViews";
import { dropPush, syncPush } from "@/lib/pwa/push";
import { SearchDialog } from "@/ui/search/SearchDialog";
import { searchValues } from "@/ui/search/searchValues";
import type { ViewId } from "@/ui/tasks/ViewSwitch";

const ROLE_LABELS = { owner: "Owner", manager: "Manager", member: "Member", guest: "Guest" } as const;

/** Shown (laid out, not in a hidden or inert part of the page). */
const isShown = (el: Element) => el.getClientRects().length > 0 && !el.closest("[hidden], [inert]");

/** Whether a modal dialog covers the header search. */
const searchCovered = () =>
  [...document.querySelectorAll('[aria-modal="true"]')].some((el) => isShown(el) && !el.matches('.zt-task-detail[data-mode="inline"]'));

const focusSearch = () => document.querySelector<HTMLInputElement>('input[aria-label="Search"]')?.focus();

// J / K / ↓ / ↑: list rows, board cards and the Dashboard's rows (AppRoot.jsx:15-18, 347-364).
const TASK_ROW = '[data-task-id][role="button"]';
const NAV_ROW = `${TASK_ROW}, [data-nav-row]`;
const rowKey = (el: HTMLElement) => el.dataset.taskId || el.dataset.navRow || "";
let lastTask = "";
/** Focuses the next (`dir` 1) or previous (-1) task row; false when there is none. */
function moveTask(dir: 1 | -1): boolean {
  const rows = [...document.querySelectorAll<HTMLElement>(NAV_ROW)].filter((el) => isShown(el) && !el.closest(".zt-task-detail"));
  if (!rows.length) return false;
  const cur = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(NAV_ROW) ?? null;
  let i = cur ? rows.indexOf(cur) : -1;
  if (i < 0 && lastTask) i = rows.findIndex((el) => rowKey(el) === lastTask);
  const next = rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + dir))];
  lastTask = rowKey(next);
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest" });
  return true;
}

/** The open route; an open task only while it exists (pathFromState's isRealTask). */
const routeOf = (ui: UiState, tasks: Snapshot["tasks"]): ShellRoute => ({
  page: ui.page,
  setTab: ui.setTab,
  teamId: ui.teamId,
  projectId: ui.projectId,
  spaceId: ui.spaceId,
  projectNotes: ui.projectNotes,
  detailId: ui.detailId && tasks[ui.detailId] ? ui.detailId : null,
  noteId: ui.noteId,
  inboxId: ui.inboxId,
});
/** What closing or switching the task clears (TMB:3981-4000; TM:2567-2575). */
const TASK_RESET: Partial<UiState> = { menu: null, subAdding: false, subDraft: "", renameId: null, renameDraft: null, lk: null, lkEdit: null, cmEdit: null };
/** Every route field, so opening one page clears the last one's ids. */
const fullRoute = (route: Partial<ShellRoute>): Partial<UiState> => ({
  page: route.page ?? "dashboard",
  setTab: route.setTab ?? null,
  teamId: route.teamId ?? null,
  projectId: route.projectId ?? null,
  spaceId: route.spaceId ?? null,
  projectNotes: !!route.projectNotes,
  detailId: route.detailId ?? null,
  noteId: route.noteId ?? null,
  inboxId: route.inboxId ?? null,
  // Another page closes someone else's shared note (TaskyModel.js:938-942).
  sharedNote: null,
});
/** Refetched tasks in, gone ones out (GET /api/w/:ws/tasks). */
const mergeTasks = (s: Snapshot, tasks: Snapshot["tasks"], missing: string[]): Snapshot => {
  const next = { ...s.tasks, ...tasks };
  for (const id of missing) delete next[id];
  return { ...s, tasks: next };
};
/** Only tasks of projects the snapshot still lists. */
const dropHiddenTasks = (s: Snapshot): Snapshot => {
  const live = new Set(s.projects.map((p) => p.id));
  return Object.values(s.tasks).every((t) => live.has(t.projectId)) ? s : { ...s, tasks: Object.fromEntries(Object.entries(s.tasks).filter(([, t]) => live.has(t.projectId))) };
};
const placesOf = (s: Snapshot) => ({ projects: s.projects.map((p) => p.id), spaces: s.spaces.map((x) => x.id), tasks: s.tasks, notes: s.notes, inbox: s.inbox?.map((n) => n.id), teams: s.wsSettings.teams.map((t) => t.id) });
/** Refetched notes in (GET ?only=notes): all of this person's, so gone ones drop out. */
const mergeNotes = (s: Snapshot, notes: Record<string, NoteView>): Snapshot => ({ ...s, notes });
/** A shared note's read (GET /api/w/:ws/notes/:id?owner=): the dialog's state. */
async function readShared(slug: string, id: string, owner: string): Promise<Pick<NonNullable<UiState["sharedNote"]>, "loading" | "error" | "note">> {
  try {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/notes/${encodeURIComponent(id)}?owner=${encodeURIComponent(owner)}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as { note?: { title: string; html: string }; error?: string };
    if (body.note) return { loading: false, error: "", note: { title: body.note.title, body: body.note.html } };
    // TaskyDemo.jsx:255-272's two messages.
    return { loading: false, error: body.error === "unshared" ? "This note isn’t shared." : "This note doesn’t exist or was deleted.", note: null };
  } catch {
    return { loading: false, error: "This note doesn’t exist or was deleted.", note: null };
  }
}

export function WorkspaceApp({ snapshot }: { snapshot: Snapshot }) {
  const router = useRouter();
  const pathname = usePathname();
  const slug = snapshot.workspace.slug;

  // This tab's id: the server echoes it on events our own writes caused.
  const [tab] = useState(() => Math.random().toString(36).slice(2, 6));
  const [store] = useState(() => {
    const prefs = (snapshot.membership.prefs ?? {}) as Partial<Record<"collapsed" | "favSecOpen" | "wsSecOpen", unknown>>;
    const layout = layoutFromPrefs(snapshot.membership.prefs);
    const route = routeFromPath(splitWorkspacePath(pathname).segments, snapshot.membership.role, {
      workspacesTab: snapshot.canCreateWorkspace || snapshot.myWorkspaces.length > 1,
      places: placesOf(snapshot),
    }) ?? { page: "dashboard" as Page, setTab: null, teamId: null };
    const ui: UiState = {
      ...(fullRoute(route) as Pick<UiState, "page" | "setTab" | "teamId" | "projectId" | "spaceId" | "projectNotes" | "detailId" | "noteId" | "inboxId" | "sharedNote">),
      projectTabs: route.projectId ? { ...layout.projectTabs, [route.projectId]: route.projectNotes ? "notes" : "tasks" } : layout.projectTabs,
      ...taskUiFromPrefs(snapshot.membership.prefs),
      mtDraft: "",
      mtDraftTask: { priority: snapshot.settings.defPrio, assignee: snapshot.me.id, due: "", time: "", start: "", startTime: "" },
      dash: { dragId: null, dragSrc: null, overId: null, overAfter: false, zoneOver: false },
      fView: null,
      closed: route.spaceId ? { ...layout.closed, [route.spaceId]: false } : layout.closed,
      fdSecClosed: layout.fdSecClosed,
      pjSecClosed: layout.pjSecClosed,
      spRen: null,
      spx: null,
      projectShare: null,
      collapsed: prefs.collapsed === true,
      favSecOpen: prefs.favSecOpen === true,
      // Opening a space's page opens Spaces (routes.js:331-342).
      wsSecOpen: prefs.wsSecOpen !== false || !!route.spaceId,
      menu: null,
      searchOpen: false,
      searchQuery: "",
      searchIndex: 0,
      shortcutsOpen: false,
      ct: null,
      ctTried: false,
      ctBase: null,
      lk: null,
      lkEdit: null,
      dp: { view: { y: 2000, m: 0 }, timeOpen: false, rpOpen: false, rpDraft: null, rpDD: null },
      sed: null,
      actHidden: (snapshot.membership.prefs as { actHidden?: unknown } | null)?.actHidden === true,
      subsClosed: false,
      subAdding: false,
      subDraft: "",
      subNew: { priority: snapshot.settings.defPrio, assignee: snapshot.me.id, due: "", time: "", start: "", startTime: "" },
      textDrafts: {},
      textDraftError: "",
      cDrafts: {},
      cReply: null,
      cFiles: {},
      cNext: {},
      cmEdit: null,
      kc: null,
      pnc: null,
      noteError: "",
      noteDrafts: {},
      noteDraftError: "",
      noteSharing: false,
      noteLinkError: null,
      settingsDrafts: {},
      sgUi: SG_UI,
      ibTab: "all",
      time: TIME_UI,
      tv: timeViewsFromPrefs(snapshot.membership.prefs),
    };
    // Someone else's shared note: over the Notes page (TaskyDemo.jsx openSharedNote).
    const shared = sharedNoteFromUrl(splitWorkspacePath(pathname).segments, typeof window === "undefined" ? "" : window.location.search, snapshot.me.id);
    if (shared) Object.assign(ui, fullRoute({ page: "notes" }), { sharedNote: { ...shared, loading: true, error: "", note: null } });
    // A committed delete with a batch offers the Undo toast (Phase 13, ui/shell/undo.ts).
    const created: Store<Snapshot, UiState> = new Store<Snapshot, UiState>(snapshot, ui, withUndo(httpTransport(slug, tab), () => created));
    return created;
  });
  const view = useSyncExternalStore(store.subscribe, store.getView, store.getView);
  const ui = view.ui;
  // The role is live: a change (Settings → Team) arrives as a refetched snapshot.
  const role = view.server.membership.role;
  // Settings → Workspaces shows to people who can create or switch workspaces.
  const workspacesTab = view.server.canCreateWorkspace || view.server.myWorkspaces.length > 1;
  // Saved per person (me.prefs): the sidebar's layout and the task lists' choices.
  useEffect(() => startPrefsSync(store, sendPrefs(slug, tab)), [store, slug, tab]);
  // A new role may close the page on screen (Team, a workspace Settings tab): fall back as a fresh load would.
  const shownRole = useRef(role);
  useEffect(() => {
    if (shownRole.current === role) return;
    shownRole.current = role;
    const now = store.getView();
    const route = routeFromPath(splitWorkspacePath(window.location.pathname).segments, role, { workspacesTab, places: placesOf(now.server) });
    if (!route) store.setUi({ ...fullRoute({ page: "dashboard" }), menu: null });
    else if (route.page !== now.ui.page || route.setTab !== now.ui.setTab) store.setUi({ ...fullRoute(route), menu: null });
  }, [role, workspacesTab, store]);
  // The ⋯ / + button that opened the space menu (positions the popover).
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  /** The UI change that opens `route`: a space's page also opens it in Spaces; a project's remembers its tab. */
  const openRoute = useCallback(
    (route: Partial<ShellRoute>): Partial<UiState> => {
      const now = store.getView().ui;
      return {
        ...fullRoute(route),
        ...(route.page === "space" && route.spaceId ? { wsSecOpen: true, closed: { ...now.closed, [route.spaceId]: false } } : {}),
        ...(route.page === "project" && route.projectId ? { projectTabs: { ...now.projectTabs, [route.projectId]: route.projectNotes ? "notes" : "tasks" } } : {}),
      };
    },
    [store],
  );
  // The open project or space is gone (deleted, moved out of reach, unshared): the dashboard instead.
  const placeGone =
    (ui.page === "project" && !view.server.projects.some((p) => p.id === ui.projectId)) || (ui.page === "space" && !view.server.spaces.some((x) => x.id === ui.spaceId));
  useEffect(() => {
    if (placeGone) store.setUi({ ...fullRoute({ page: "dashboard" }), menu: null });
  }, [placeGone, store]);

  /**
   * Reads a task's detail (lib/taskDetail.ts) into the store; a task that can't
   * be opened leaves it. False when the server couldn't answer.
   */
  const [detailReads] = useState(latestReads);
  const [signals] = useState(runSignals);
  const loadDetail = useCallback(
    async (id: string) => {
      const newest = detailReads.start(id);
      let read = true;
      await store.reread(async () => {
        const res = await fetch(`/api/w/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(id)}`, { cache: "no-store" });
        read = res.ok || res.status === 404;
        if (!read) return null;
        const detail = res.ok ? ((await res.json()) as { detail: TaskDetail }).detail : null;
        return newest() ? (s) => mergeDetail(s, { taskId: id, detail }) : null;
      });
      return read;
    },
    [slug, store, detailReads],
  );

  const loadInbox = useInbox(store, slug, view.server, ui, loadDetail);

  // ---- Live updates (architecture.md §6) ------------------------------
  useEffect(() => {
    const base = `/api/w/${encodeURIComponent(slug)}/snapshot`;
    // Set when the stream opens: what happened before that never arrived.
    let missed = false;
    /** Reads these details; the ones the server couldn't answer are left for another try. */
    const readDetails = async (ids: Iterable<string>) => {
      const left: string[] = [];
      for (const id of ids) if (!(await loadDetail(id).catch(() => false))) left.push(id);
      return left.length ? { details: left } : undefined;
    };
    const live = liveQueue({
      tab,
      run: signals.emit,
      busy: () => document.body.classList.contains("zt-sorting") || isTypingTarget(document.activeElement),
      refetch: async (what) => {
        // The Inbox isn't in the snapshot: read it on its own events and with every full snapshot.
        if (what === "snapshot") void loadInbox().catch(() => undefined);
        if (what === "inbox") return (await loadInbox()) ? undefined : what;
        if (typeof what === "object" && "details" in what) {
          // Only details this tab holds or is reading (an open task): the rest load when opened.
          const held = what.details.filter((id) => detailReads.has(id) || store.getView().server.details?.[id]);
          return readDetails(held);
        }
        if (typeof what === "object" && "notes" in what) {
          let got = false;
          await store.reread(async () => {
            const res = await fetch(`${base}?only=notes`, { cache: "no-store" });
            if (res.status === 401 || res.status === 403) window.location.reload();
            if (!res.ok) return null;
            got = true;
            const part = (await res.json()) as { notes: Snapshot["notes"] };
            return (s) => mergeNotes(s, part.notes);
          });
          if (!got) return what;
          // Someone else's shared note being read: read it again (it has no socket, §7.4).
          const open = store.getView().ui.sharedNote;
          if (open && what.notes.includes(open.id)) {
            const next = await readShared(slug, open.id, open.owner);
            const now = store.getView().ui.sharedNote;
            if (now && now.id === open.id && now.owner === open.owner) store.setUi({ sharedNote: { ...now, ...next } });
          }
          return;
        }
        const url =
          typeof what === "object"
            ? `/api/w/${encodeURIComponent(slug)}/tasks?ids=${what.tasks.slice(0, 500).map(encodeURIComponent).join(",")}`
            : what === "places"
              ? `${base}?only=places`
              : base;
        let read = false;
        await store.reread(async () => {
          const res = await fetch(url, { cache: "no-store" });
          // Signed out or no longer a member: the page itself shows the no-access message.
          if (res.status === 401 || res.status === 403) window.location.reload();
          // Anything else: tried again in a while (lib/live.ts).
          if (!res.ok) return null;
          read = true;
          if (typeof what === "object") {
            const part = (await res.json()) as { tasks: Snapshot["tasks"]; missing: string[] };
            return (s) => mergeTasks(s, part.tasks, part.missing);
          }
          const part = (await res.json()) as Partial<Snapshot>;
          // A project that left the places takes its tasks with it.
          return (s) => (what === "places" ? dropHiddenTasks({ ...s, ...part }) : { ...s, ...part });
        });
        if (!read) return what;
        if (what !== "snapshot" || !missed) return;
        // The snapshot carries no details: read the open one again, and drop the rest so they load when next opened.
        missed = false;
        const { ui, server } = store.getView();
        const talk = ui.page === "inbox" ? shownNotes(server).find((n) => n.id === ui.inboxId)?.taskId : null;
        const open = new Set([ui.detailId, talk].filter((id): id is string => !!id));
        for (const id of new Set([...Object.keys(server.details ?? {}), ...detailReads.keys()])) {
          if (open.has(id)) continue;
          detailReads.forget(id);
          store.hydrate((s) => mergeDetail(s, { taskId: id, detail: null }));
        }
        return readDetails(open);
      },
    });
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      source = new EventSource(`/api/events?ws=${encodeURIComponent(slug)}`);
      // Every (re)connect re-reads the snapshot: events missed meanwhile aren't replayed.
      source.onopen = () => {
        missed = true;
        live.resync();
        signals.emit(null);
      };
      source.onmessage = (message) => live.push(JSON.parse(message.data as string));
      source.onerror = () => {
        // CLOSED: the server refused the stream (e.g. 403). Re-read (which handles a lost workspace), then try again.
        if (source.readyState !== EventSource.CLOSED) return;
        live.resync();
        retry = setTimeout(connect, 5000);
      };
    };
    connect();
    // A task this tab may show wrong (refused as moved, or its change discarded):
    // read it, and the subtasks that move with it.
    store.onStale((ids) => {
      const { tasks } = store.getView().server;
      live.reread([...new Set(ids.flatMap((id) => subtreeIds(tasks, id)))]);
    });
    return () => {
      source.close();
      clearTimeout(retry);
      live.stop();
    };
  }, [slug, store, tab, loadDetail, loadInbox, detailReads, signals]);

  // Opening the workspace: "/" comes back to it next time (a POST, never a GET side effect).
  // Bookkeeping only: a failure here never shows the SyncNotice.
  useEffect(() => {
    void fetch(`/api/w/${encodeURIComponent(slug)}/m/workspace.visit`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
  }, [slug]);

  // Push already on in this browser: keep the server's copy right (a new session, new keys).
  const pushKey = snapshot.pushKey;
  useEffect(() => {
    if (pushKey) void syncPush(pushKey).catch(() => undefined);
  }, [pushKey]);

  // Back online: changes that couldn't be sent go now.
  useEffect(() => {
    const online = () => {
      if (store.hasFailed()) void store.reconnected();
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [store]);

  // ---- Unsaved-changes guard (TaskyDemo.jsx:276-348) -------------------
  const [leaveRequest, setLeaveRequest] = useState<(LeaveRequest & { action: () => void }) | null>(null);
  const leaveRef = useRef(leaveRequest);
  useEffect(() => {
    leaveRef.current = leaveRequest;
  });
  /** Editors that register their own unsaved state (the estimate editor, drafts.js register). */
  const [sources] = useState(() => new Map<string, DraftSource>());
  /** The task detail's open drafts: text fields, the subtask name, a link form, a comment edit (drafts.js sources). */
  const detailDirty = useCallback(() => {
    const now = store.getView().ui;
    const s = store.getView().server;
    const editing = now.cmEdit && s.details?.[now.cmEdit.taskId]?.comments.find((c) => c.id === now.cmEdit!.cid);
    return (
      Object.keys(now.textDrafts).length > 0 ||
      Object.keys(now.noteDrafts).length > 0 ||
      (now.subAdding && !!now.subDraft.trim()) ||
      (!!now.lk && now.lk.scope.startsWith("dt:") && !!now.lk.url.trim()) ||
      (!!now.lkEdit && now.lkEdit.scope.startsWith("dt:")) ||
      (!!editing && editing.html !== now.cmEdit!.text) ||
      [...sources.values()].some((x) => x.dirty())
    );
  }, [store, sources]);
  /**
   * Changes not saved yet: mutations the server refused, an open Create task
   * draft with something in it, edits in the status editor, and the task
   * detail's drafts (drafts.js sources, `_ct`, `sed`, text drafts). Unsent
   * comments never count (keepCommentDrafts). Writes still in flight don't
   * either: moving to another page inside the app doesn't stop them (closing
   * the tab does, so beforeunload counts them).
   */
  const unsaved = useCallback(() => {
    const now = store.getView().ui;
    // Shared documents only while their changes haven't reached the server (§7.7b, O7).
    return store.hasFailed() || ctDirty(now) || sedDirty(now.sed) || detailDirty() || collabAtRisk() || anyDirty(now.settingsDrafts);
  }, [store, detailDirty]);
  /** Runs `action` now, or asks first when changes aren't saved yet. Priority 2: leaving the page. */
  const confirmLeave = useCallback(
    (action: () => void, priority = 2) => {
      if (!unsaved()) {
        action();
        return true;
      }
      const pending = leaveRef.current;
      if (pending && (pending.busy || pending.priority > priority)) return false;
      setLeaveRequest({ action, priority, busy: false, error: "" });
      return false;
    },
    [unsaved],
  );

  // ---- URL <-> open page (TaskyDemo.jsx:199-252; S7) --------------------
  // Someone else's shared note keeps its own link (with ?owner=) while open (TaskyDemo.jsx:185-196).
  const statePath = ui.sharedNote
    ? `${workspaceUrl(slug, `/notes/${encodeURIComponent(ui.sharedNote.id)}`)}?owner=${encodeURIComponent(ui.sharedNote.owner)}`
    : workspaceUrl(slug, pathFromRoute(routeOf(ui, view.server.tasks)));
  const synced = useRef<string | null>(null);
  // App -> URL: a new page adds a history entry.
  useEffect(() => {
    if (statePath === synced.current) return;
    const first = synced.current === null;
    synced.current = statePath;
    const here = window.location.pathname + window.location.search;
    if (statePath !== here) window.history[first ? "replaceState" : "pushState"](null, "", statePath + (first ? window.location.hash : ""));
  });
  // Back and Forward, counted: usePathname alone misses a Back that arrives
  // before the router has rendered our own pushState.
  const [traversals, setTraversals] = useState(0);
  useEffect(() => {
    const popped = () => setTraversals((n) => n + 1);
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
  }, []);
  // URL -> app: Back/Forward or a link changed the URL; open that page.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const path = window.location.pathname;
    const here = path + window.location.search;
    if (path === synced.current || here === synced.current) return;
    const { workspace, segments } = splitWorkspacePath(path);
    if (workspace !== slug) return; // leaving the workspace
    const shared = sharedNoteFromUrl(segments, window.location.search, store.getView().server.me.id);
    if (shared) {
      confirmLeave(() => store.setUi({ ...openRoute({ page: "notes" }), menu: null, sharedNote: { ...shared, loading: true, error: "", note: null } }));
      return;
    }
    const route = routeFromPath(segments, role, { workspacesTab, places: placesOf(store.getView().server) });
    if (!route) {
      // A page that doesn't exist (any more): the dashboard in its place.
      window.history.replaceState(null, "", workspaceUrl(slug));
      synced.current = workspaceUrl(slug);
      store.setUi({ ...fullRoute({ page: "dashboard" }), menu: null });
      return;
    }
    const restore = synced.current;
    // A task link inside the app opens over the current page (routes.js:277-284).
    const opened = route.detailId
      ? confirmLeave(() => store.setUi({ ...TASK_RESET, detailId: route.detailId }))
      : confirmLeave(() => store.setUi({ ...openRoute(route), menu: null }));
    // Kept on the page by the prompt: return to it with a new entry (Back still reaches the other).
    if (!opened && restore && window.location.pathname !== restore) window.history.pushState(null, "", restore);
    // `pathname` and `traversals` only say when to look: links and router navigation, Back and Forward.
  }, [pathname, traversals, slug, role, workspacesTab, store, confirmLeave, openRoute]);

  // Back/Forward into another workspace while changes are unsaved: veto it
  // and ask first (Navigation API, TaskyDemo.jsx:327-348).
  useEffect(() => {
    const nav = (window as unknown as { navigation?: EventTarget & { traverseTo(key: string): unknown } }).navigation;
    if (!nav?.addEventListener) return;
    let allowed: string | null = null;
    const onNavigate = (event: Event) => {
      const e = event as Event & { navigationType: string; cancelable: boolean; destination: { url: string; key: string } };
      if (e.navigationType !== "traverse" || !e.cancelable) return;
      if (allowed && allowed === e.destination.key) {
        allowed = null;
        return;
      }
      const target = splitWorkspacePath(new URL(e.destination.url).pathname).workspace;
      if (target === slug || !unsaved()) return;
      e.preventDefault();
      const key = e.destination.key;
      confirmLeave(() => {
        allowed = key;
        nav.traverseTo(key);
      });
    };
    nav.addEventListener("navigate", onNavigate);
    return () => nav.removeEventListener("navigate", onNavigate);
  }, [slug, unsaved, confirmLeave]);

  // Closing or reloading the tab with unsaved changes: the browser asks.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (unsaved() || store.hasUnsaved()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved, store]);

  const stay = () => {
    if (leaveRef.current?.busy) return;
    setLeaveRequest(null);
    const url = synced.current;
    if (url && window.location.pathname !== url) window.history.pushState(null, "", url);
  };
  const leave = async (save: boolean) => {
    const request = leaveRef.current;
    if (!request || request.busy) return;
    if (!save) {
      store.discard();
      // The dialogs' drafts go too (DraftManager.discard).
      latest.current.drafts.discardAll();
      for (const src of sources.values()) src.discard();
      store.setUi({ ct: null, ctBase: null, ctTried: false, lk: null, lkEdit: null, sed: null, menu: null, subAdding: false, subDraft: "", cmEdit: null, renameId: null, renameDraft: null, noteDrafts: {}, noteDraftError: "", settingsDrafts: {} });
      setLeaveRequest(null);
      request.action();
      return;
    }
    // Save runs the dialogs' own Create / Save first; one that can't (a
    // missing name or project) stays open with its errors.
    const now = store.getView().ui;
    if (ctDirty(now) && !latest.current.v.createTask()) {
      setLeaveRequest(null);
      return;
    }
    if (sedDirty(store.getView().ui.sed)) {
      const sed = latest.current.v.sed;
      if (!sed.open || sed.saveOff) {
        setLeaveRequest(null);
        return;
      }
      setLeaveRequest({ ...request, busy: true, error: "" });
      // A workflow's save is waited for; refused, the editor stays with its error.
      if (!(await sed.save())) {
        setLeaveRequest(null);
        return;
      }
    }
    // The task detail's drafts (drafts.js save: each source in turn).
    const dt = latest.current.v.dt;
    const after = store.getView().ui;
    if (dt.open && after.subAdding && after.subDraft.trim()) dt.saveSub();
    if (dt.open && after.cmEdit) dt.comments.find((c) => c.editing)?.saveEdit();
    if (dt.open && after.lk?.scope.startsWith("dt:") && after.lk.url.trim()) dt.lkAdd();
    for (const src of sources.values()) if (src.dirty()) src.save();
    // Settings: every tab's drafts (drafts.js:350-366); a tab that can't be saved keeps the page.
    {
      const s = store.getView();
      const saved = savedOf(s.server);
      const bad = DRAFT_TABS.map((t) => (s.ui.settingsDrafts[t] ? saveError(t, currentOf(saved, s.ui.settingsDrafts, t)) : "")).find(Boolean);
      if (bad) {
        setLeaveRequest({ ...request, busy: false, error: bad });
        return;
      }
      for (const t of DRAFT_TABS) {
        const draft = s.ui.settingsDrafts[t];
        if (draft && Object.keys(draft).length) void store.mutate(saveMutation(t, draft));
      }
      if (anyDirty(s.ui.settingsDrafts)) store.setUi({ settingsDrafts: {} });
    }
    const notesSaved = Object.keys(store.getView().ui.noteDrafts).every((id) => latest.current.v.nb.commitTitle(id));
    const textsSaved = latest.current.drafts.commitAll() && notesSaved;
    if (!textsSaved || detailDirty()) {
      setLeaveRequest({ ...request, busy: false, error: "Complete the required fields before saving, or stay here to finish editing." });
      return;
    }
    setLeaveRequest({ ...request, busy: true, error: "" });
    // Shared documents: wait for the server to acknowledge them, up to 10 s (§7.7).
    const [saved, synced] = await Promise.all([store.retry(), collabUnsynced() ? waitCollabSynced(10_000) : Promise.resolve(true)]);
    if (saved && synced) {
      setLeaveRequest(null);
      request.action();
    } else {
      setLeaveRequest({ ...request, busy: false, error: "Your changes couldn’t be saved. Try again, or discard them." });
    }
  };

  // ---- Actions ----------------------------------------------------------
  const go = useCallback(
    (page: Page | "trash") =>
      confirmLeave(() =>
        store.setUi(page === "trash" ? { ...fullRoute({ page: "settings", setTab: "trash" }), menu: null } : { ...fullRoute({ page, setTab: page === "settings" ? "profile" : null }), menu: null }),
      ),
    [store, confirmLeave],
  );
  const signOut = () =>
    confirmLeave(() => {
      // The server forgets this browser with the session; the browser forgets it too.
      void dropPush()
        .then(() => fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))
        .catch(() => undefined)
        .then(() => router.replace("/login"));
    });
  const openShortcuts = () => store.setUi({ menu: null, shortcutsOpen: true });

  const base = useMemo(() => shellValues(view.server, ui), [view.server, ui]);
  const openPage = useCallback(
    (route: Partial<ShellRoute>, now = false) => {
      const show = () => store.setUi({ ...openRoute(route), menu: null });
      if (now) show();
      else confirmLeave(show);
    },
    [confirmLeave, openRoute, store],
  );
  // A change that would cancel Claude's work, waiting for the person's answer.
  const [moveAsk, setMoveAsk] = useState<{ go: () => void; cancelOnly?: boolean; place?: boolean } | null>(null);
  const closeMoveAsk = useCallback(() => setMoveAsk(null), []);
  const places = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- the acts read refs (confirmLeave's leaveRef) only when called from event handlers, never while rendering
      placeValues(view.server, ui, {
        getUi: () => store.getView().ui,
        setUi: (patch) => store.setUi(patch),
        mutate: (m) => void store.mutate(m),
        open: openPage,
        anchor: menuAnchor,
        setAnchor: setMenuAnchor,
        workspaceSlug: slug,
        confirmMove: (go) => setMoveAsk({ go, place: true }),
      }),
    [view.server, ui, store, openPage, menuAnchor, slug],
  );
  /**
   * A task write, then the open task's detail read again once it commits:
   * its Activity shows your own changes (and a subtask's) as the prototype's
   * did at once. Other people's arrive through live events.
   */
  const mutateTask = useCallback(
    (m: Parameters<typeof store.mutate>[0]) =>
      store.mutate(m).then((ok) => {
        const open = store.getView().ui.detailId;
        if (ok && open && store.getView().server.details?.[open]) void loadDetail(open);
        return ok;
      }),
    [store, loadDetail],
  );
  // A move may end the run a panel shows, and our own run events are skipped:
  // read it again after any task write of ours, a retried one too.
  useEffect(
    () =>
      store.onCommit((name) => {
        if (name.startsWith("task.")) signals.emit(null);
      }),
    [store, signals],
  );
  const files = useMemo<FileDeps>(() => ({ upload: (target, body, name) => uploadFile(slug, tab, target, body, name), reloadDetail: loadDetail }), [slug, tab, loadDetail]);
  const acts = useMemo(() => taskActs(() => store.getView().server, mutateTask, (go) => setMoveAsk({ go })), [store, mutateTask]);
  const [drafts] = useState(() =>
    textDrafts({ getUi: () => store.getView().ui, setUi: (patch) => store.setUi(patch), getServer: () => store.getView().server, acts, mutate: (m) => void store.mutate(m) }),
  );
  useEffect(() => () => drafts.stop(), [drafts]);
  /** Opens a task over the page (asks first when changes aren't saved). */
  const openTask = useCallback(
    (id: string) => confirmLeave(() => store.setUi({ menu: null, subAdding: false, subDraft: "", renameId: null, renameDraft: null, lk: null, lkEdit: null, cmEdit: null, detailId: id })),
    [confirmLeave, store],
  );
  const unsavedApi = useMemo(
    () => ({
      register: (key: string, source: DraftSource) => {
        sources.set(key, source);
        return () => void sources.delete(key);
      },
      requestClose: (close: () => void) => {
        if ([...sources.values()].some((x) => x.dirty())) setLeaveRequest({ action: close, priority: 1, busy: false, error: "" });
        else close();
      },
    }),
    [sources],
  );
  const [taskAnchor, setTaskAnchor] = useState<HTMLElement | null>(null);
  const [drag] = useState<{ current: { src: "prio" | "mine"; id: string } | null }>(() => ({ current: null }));
  const [refs] = useState<{ date: HTMLElement | null; ctProj: HTMLElement | null }>(() => ({ date: null, ctProj: null }));
  const tasks = useMemo(
    () =>
      taskValues(view.server, ui, {
        acts,
        getUi: () => store.getView().ui,
        setUi: (patch) => store.setUi(patch),
        getServer: () => store.getView().server,
        anchor: taskAnchor,
        setAnchor: setTaskAnchor,
        drag,
        refs,
        workspaceSlug: slug,
        today: todayIso(),
        mutate: (m) => void store.mutate(m),
        confirmLeave,
         
        openPage: (route) => openPage(route),
        unsaved: unsavedApi,
        drafts,
        setTaskLinks: (id, links) => void store.mutate(detailMutation(store.getView().server.me.id, "task.setLinks", { id, links })),
        openTask,
        files,
        runs: { signals, confirmCancel: (go) => setMoveAsk({ go, cancelOnly: true }), saved: (id) => store.saved().tasks[id] },
      }),
    [view.server, ui, acts, store, taskAnchor, drag, refs, slug, confirmLeave, openPage, unsavedApi, drafts, openTask, files, signals],
  );
  // ---- Notes (Phase 8) ---------------------------------------------------
  const [noteAnchor, setNoteAnchor] = useState<HTMLElement | null>(null);
  const { nb, pjn } = useMemo(() => {
    const deps: NoteDeps = {
      getUi: () => store.getView().ui,
      setUi: (patch) => store.setUi(patch),
      getServer: () => store.getView().server,
      mutate: (m) => store.mutate(m),
      confirmLeave,
      open: (route) => openPage(route),
      workspaceSlug: slug,
      anchor: noteAnchor,
      setAnchor: setNoteAnchor,
      composeBody: htmlToDocUpdate,
      closeDoc: (name) => collabClosed(name),
      docEmpty: collabDocEmpty,
      upload: (noteId, body, name) => uploadFile(slug, tab, { ownerType: "note", ownerId: noteId, inline: true }, body, name),
      prefs: personalOf(view.server.membership.profile),
    };
    return {
      // eslint-disable-next-line react-hooks/refs -- as placeValues: confirmLeave's leaveRef is read only from event handlers, never while rendering
      nb: noteValues(view.server, ui, deps, "personal", null),
      // eslint-disable-next-line react-hooks/refs -- as placeValues: confirmLeave's leaveRef is read only from event handlers, never while rendering
      pjn: noteValues(view.server, ui, deps, "project", ui.page === "project" ? ui.projectId : null),
    };
  }, [view.server, ui, store, confirmLeave, openPage, slug, noteAnchor, tab]);
  // Switching a project from Notes to its tasks saves the composer (projectNotes.js).
  const pjv = useMemo(
    () => ({
      ...places.pjv,
      pickView: (view: ViewId) => {
        void pjn.saveComposer();
        places.pjv.pickView(view);
      },
    }),
    [places.pjv, pjn],
  );

  // ---- Settings (Phase 9) -----------------------------------------------
  const [sgAnchor, setSgAnchor] = useState<HTMLElement | null>(null);
  const sg = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- as placeValues: confirmLeave's leaveRef is read only from event handlers, never while rendering
      settingsValues(view.server, ui, {
        store,
        open: (route) => openPage(route),
        switchTo: (to) => confirmLeave(() => router.push(workspaceUrl(to))),
        createWorkspace: () => confirmLeave(() => router.push("/create-workspace")),
        uploadAvatar: async (file) => {
          const jpeg = await squareJpeg(file);
          return jpeg ? uploadFile(slug, tab, { ownerType: "avatar", ownerId: store.getView().server.me.id }, jpeg, "avatar.jpg") : null;
        },
        uploadLogo: async (file) => {
          const jpeg = await squareJpeg(file);
          return jpeg ? uploadFile(slug, tab, { ownerType: "logo", ownerId: store.getView().server.workspace.id }, jpeg, "logo.jpg") : null;
        },
        uploadTeamPhoto: async (file) => {
          const jpeg = await squareJpeg(file);
          return jpeg ? uploadFile(slug, tab, { ownerType: "teamphoto", ownerId: store.getView().server.workspace.id }, jpeg, "team.jpg") : "";
        },
        anchor: sgAnchor,
        setAnchor: setSgAnchor,
        copyText: (text) => void navigator.clipboard?.writeText(text).catch(() => {}),
        origin: typeof window === "undefined" ? "" : window.location.origin,
        host: typeof window === "undefined" ? "" : window.location.host,
      }),
    [view.server, ui, store, openPage, confirmLeave, router, slug, tab, sgAnchor],
  );

  // ---- Inbox (Phase 10) ---------------------------------------------------
  // eslint-disable-next-line react-hooks/refs -- as placeValues: confirmLeave's leaveRef is read only from event handlers, never while rendering
  const ib = inboxValues(view.server, ui, {
    getUi: () => store.getView().ui,
    setUi: (patch) => store.setUi(patch),
    getServer: () => store.getView().server,
    mutate: (m) => void store.mutate(m),
    open: (route) => openPage(route),
    openTask,
    threadOf: tasks.threadOf,
    today: todayIso(),
  });
  // eslint-disable-next-line react-hooks/refs -- openTask reads its refs only from event handlers, never while rendering
  const asp = useMemo(() => sprintValues(view.server, ui.page, { mutate: (m) => void store.mutate(m), openTask, today: todayIso() }), [view.server, ui.page, store, openTask]);
  // ---- Time tracking (Phase 11) -----------------------------------------
  const time = useMemo(
    () =>
      timeValues(
        view.server,
        ui,
        { getServer: () => store.getView().server, getUi: () => store.getView().ui, setUi: (patch) => store.setUi(patch), mutate: (m) => store.mutate(m) },
        base.datePrefs,
        unsavedApi.requestClose,
      ),
    [view.server, ui, store, base.datePrefs, unsavedApi],
  );
  // Timesheet, Workload, the week picker and the Team page (Phase 11 C).
  const timeViews = useMemo(() => {
    const timeDeps = { getServer: () => store.getView().server, getUi: () => store.getView().ui, setUi: (patch: Partial<UiState>) => store.setUi(patch), mutate: (m: Parameters<typeof store.mutate>[0]) => store.mutate(m) };
    const deps: TimeViewDeps = { ...timeDeps, openTask, openLog: (id, el, date, draft) => openLog(timeDeps, id, el, date, draft), editEntry: (e) => openEntry(timeDeps, e, unsavedApi.requestClose), prefs: base.datePrefs, today: todayIso() };
    return { ts: timesheetValues(view.server, ui, deps), wl: workloadValues(view.server, ui, deps), wp: workWeekValues(view.server, ui, deps), tp: teamValues(view.server, ui, deps) };
  }, [view.server, ui, store, openTask, base.datePrefs, unsavedApi]);

  // eslint-disable-next-line react-hooks/refs -- openPage and openTask read refs (confirmLeave's leaveRef) only when called from event handlers, never while rendering
  const search = searchValues(view.server, ui, {
    getServer: () => store.getView().server,
    getUi: () => store.getView().ui,
    setUi: (patch) => store.setUi(patch),
    openPage: (route) => openPage(route),
    openTask,
    focusInput: focusSearch,
  });
  const v: Omit<Shell, "mobileNav"> = {
    ...base,
    ...time,
    ...timeViews,
    sg,
    ib,
    asp,
    ...places,
    ...tasks,
    pjv,
    nb,
    pjn,
    myEmail: view.server.me.email,
    roleLabel: ROLE_LABELS[role],
    unsaved: unsavedApi,
    search,
    go,
    goSettings: (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      go("settings");
    },
    goDevice: () => openPage({ page: "settings", setTab: "notif" }),
    toggleSidebar: () => store.setUi((s) => ({ collapsed: !s.collapsed })),
    toggleFavSec: () => store.setUi((s) => ({ favSecOpen: !s.favSecOpen })),
    toggleWsSec: () => store.setUi((s) => ({ wsSecOpen: !s.wsSecOpen })),
    // Create task (`NE`, TMB:6727): a new draft, on a project page in that project.
    openCreate: () => {
      const s = store.getView();
      if (!shellValues(s.server, s.ui).canCreateTask) return;
      const draft = newCtDraft(s.server, s.ui.page === "project" && s.ui.projectId ? s.ui.projectId : "");
      store.setUi({ ct: draft, ctBase: JSON.stringify(draft), ctTried: false, menu: null, lk: null, lkEdit: null });
    },
    openShortcuts,
    closeMenus: () => {
      if (store.getView().ui.menu) store.setUi({ menu: null });
    },
    signOut,
    myWorkspaces: {
      list: view.server.myWorkspaces.map((w) => ({
        slug: w.slug,
        name: w.slug === slug ? base.coName : w.name,
        logo: w.logo,
        current: w.slug === slug,
        switchTo: () => confirmLeave(() => router.push(workspaceUrl(w.slug))),
      })),
    },
  };

  // ---- Keyboard layer (AppRoot.jsx:207-500) -----------------------------
  const latest = useRef({ v, leaveRequest, drafts });
  useEffect(() => {
    latest.current = { v, leaveRequest, drafts };
  });
  useEffect(() => {
    // Mod+K and the Escape order: one layer per press.
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || latest.current.leaveRequest) return;
      const target = event.target as HTMLElement;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !target.closest?.("[data-rte],.zt-fbar")) {
        event.preventDefault();
        if (!searchCovered()) {
          focusSearch();
          store.setUi({ searchOpen: true, searchIndex: 0, menu: null });
        }
        return;
      }
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        const s = store.getView().ui;
        let closed = true;
        if (s.shortcutsOpen) store.setUi({ shortcutsOpen: false });
        else if (s.menu) store.setUi({ menu: null });
        else if (s.searchOpen) store.setUi({ searchOpen: false });
        // Not while it is saving: the answer would be lost.
        else if (s.sed) store.setUi(s.sed.wf?.saving ? {} : { sed: null });
        else if (s.spx) store.setUi({ spx: null });
        else if (s.projectShare) store.setUi({ projectShare: null });
        else if (s.ct) store.setUi({ ct: null, ctBase: null, ctTried: false, lk: null, lkEdit: null });
        else if (s.sharedNote && s.page === "notes") latest.current.v.nb.closeSharedNote();
        else if (s.noteId && (latest.current.v.nb.editOpen || latest.current.v.pjn.editOpen)) {
          // Like Close: the title saves on blur first (AppRoot.jsx:276-290).
          const a = document.activeElement as HTMLElement | null;
          if (a?.closest?.('[aria-label="Edit note"]')) a.blur();
          (latest.current.v.nb.editOpen ? latest.current.v.nb : latest.current.v.pjn).closeEdit();
        } else if (latest.current.v.nb.cOpen || latest.current.v.pjn.cOpen) {
          // The composer closes and keeps its note (AppRoot.jsx:291-296).
          void (latest.current.v.nb.cOpen ? latest.current.v.nb : latest.current.v.pjn).saveComposer();
        }
        else if (s.detailId && latest.current.v.dt.open) {
          // Like the X button: the field being edited saves (on blur) first,
          // so closing doesn't ask about unsaved changes (AppRoot.jsx:264-276).
          const a = document.activeElement as HTMLElement | null;
          if (a?.closest?.(".zt-task-detail")) a.blur();
          latest.current.v.dt.close();
        } else closed = false;
        if (closed) event.preventDefault();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest?.("[data-global-search]") && store.getView().ui.searchOpen) store.setUi({ searchOpen: false });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [store]);
  useEffect(() => {
    // Single keys and G sequences. Never while typing, with Ctrl / Alt / ⌘,
    // or while a menu or dialog is open (? still toggles the list).
    let gAt = 0;
    /** What's over the page: nothing, only the task panel ("task": E, M and / still work), or something else. */
    const overlay = (): "task" | "other" | null => {
      const s = store.getView().ui;
      if (s.shortcutsOpen || s.menu || s.searchOpen || s.spx || s.sed || s.ct || [...document.querySelectorAll('[role="menu"], [role="listbox"]')].some(isShown)) return "other";
      const open = [...document.querySelectorAll('[aria-modal="true"], [role="dialog"], [role="alertdialog"]')].filter(isShown);
      if (!open.length) return null;
      return open.every((el) => el.matches(".zt-task-detail")) ? "task" : "other";
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || latest.current.leaveRequest || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target) || isWidgetTarget(event.target)) {
        gAt = 0;
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        gAt = 0;
        const s = store.getView().ui;
        store.setUi(s.shortcutsOpen ? { shortcutsOpen: false } : { menu: null, shortcutsOpen: true });
        return;
      }
      // "/" may need Shift (German, French… keyboards).
      if (overlay() === "other" || (event.shiftKey && event.key !== "/") || event.key === "Escape") {
        gAt = 0;
        return;
      }
      const k = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const shell = latest.current.v;
      if (overlay() === "task") {
        gAt = 0;
        if (k === "e") {
          // E: edit the title, caret at the end (AppRoot.jsx:432-439).
          const title = document.querySelector<HTMLInputElement>('.zt-task-detail input[aria-label="Task name"]');
          if (title) {
            event.preventDefault();
            title.focus();
            title.setSelectionRange?.(title.value.length, title.value.length);
          }
        } else if (k === "m") {
          // M: write a comment, showing Activity first (AppRoot.jsx:440-446).
          event.preventDefault();
          if (shell.dt.open && shell.dt.actHidden) shell.dt.toggleAct();
          requestAnimationFrame(() => document.querySelector<HTMLElement>('.zt-task-detail [data-rte="dt-comment"][contenteditable="true"]')?.focus());
        } else if (k === "/" && !searchCovered()) {
          event.preventDefault();
          focusSearch();
          store.setUi({ searchOpen: true, searchIndex: 0, menu: null });
        }
        return;
      }
      // G then a letter, within a second: go to a page.
      if (gAt && Date.now() - gAt < 1000) {
        gAt = 0;
        const page = ({ d: "dashboard", i: "inbox", m: "mytasks", r: "managing", t: "timesheet", w: "workload" } as const)[k as "d"];
        if (page) {
          event.preventDefault();
          shell.go(page);
        }
        return;
      }
      gAt = 0;
      if (k === "g") gAt = Date.now();
      else if (k === "/") {
        event.preventDefault();
        focusSearch();
        store.setUi({ searchOpen: true, searchIndex: 0, menu: null });
      } else if (k === "c") {
        if (shell.canCreateTask) {
          // Not typed into the dialog's name field, which takes focus at once.
          event.preventDefault();
          shell.openCreate();
        }
      } else if (k === "n") {
        // New note (AppRoot.jsx:365-396): on a project's Notes tab, its
        // composer; anywhere else the Notes page's.
        event.preventDefault();
        if (shell.pjn.show) {
          if (!shell.pjn.cOpen) shell.pjn.openComposer();
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-rte="note-composer"][contenteditable="true"]')?.focus());
          return;
        }
        const s = store.getView().ui;
        if (s.page !== "notes" || s.sharedNote || s.noteId) shell.go("notes");
        requestAnimationFrame(() => {
          if (store.getView().ui.page !== "notes") return; // kept by the unsaved prompt
          if (!latest.current.v.nb.cOpen) latest.current.v.nb.openComposer();
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-rte="note-composer"][contenteditable="true"]')?.focus());
        });
      } else if (k === "j" || k === "k") {
        if (moveTask(k === "j" ? 1 : -1)) event.preventDefault();
      } else if (k === "ArrowDown" || k === "ArrowUp") {
        // Arrows only from a task row or with nothing focused (other controls keep theirs).
        const a = document.activeElement;
        if ((!a || a === document.body || a.matches(NAV_ROW)) && moveTask(k === "ArrowDown" ? 1 : -1)) event.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store]);

  // ---- Tab title, e.g. "My Tasks · Noor Studio" (TaskyDemo.jsx:505-528) ---
  const documentTitle = `${places.placeTitle ?? PAGE_TITLES[ui.page] ?? "Dashboard"} · ${view.server.workspace.company.trim() || view.server.workspace.name}`;
  useEffect(() => {
    // Next puts its own <title> back after a route change; keep ours.
    const apply = () => {
      if (document.title !== documentTitle) document.title = documentTitle;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [documentTitle]);

  // ---- Task detail: read it when it opens; close it when the task is gone ---
  const detailId = ui.detailId;
  const detailTaskLive = !!detailId && !!view.server.tasks[detailId];
  useEffect(() => {
    if (detailId && detailTaskLive && !store.getView().server.details?.[detailId]) void loadDetail(detailId);
  }, [detailId, detailTaskLive, loadDetail, store]);
  useEffect(() => {
    if (detailId && !detailTaskLive) store.setUi({ detailId: null, subAdding: false, subDraft: "", cmEdit: null });
  }, [detailId, detailTaskLive, store]);
  // A #comment- link: scroll to the comment and flash it once it renders (AppRoot.jsx:157-185).
  useEffect(() => {
    if (!window.location.hash.startsWith("#comment-")) return;
    const id = window.location.hash.slice(1);
    const find = () => {
      // Another page opened (its URL drops the anchor): stop waiting.
      if (window.location.hash.slice(1) !== id) return observer.disconnect();
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({ block: "center" });
        flashComment(id);
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(find);
    observer.observe(document.body, { childList: true, subtree: true });
    // Or give up when the comment never shows (deleted, or no access).
    const timer = setTimeout(() => observer.disconnect(), 5000);
    find();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  // ---- Notes: read a shared note; close an editor whose note is gone ----
  const shared = ui.sharedNote;
  useEffect(() => {
    if (!shared?.loading) return;
    let live = true;
    void readShared(slug, shared.id, shared.owner).then((next) => {
      const now = store.getView().ui.sharedNote;
      if (live && now && now.id === shared.id && now.owner === shared.owner) store.setUi({ sharedNote: { ...now, ...next } });
    });
    return () => {
      live = false;
    };
  }, [shared?.loading, shared?.id, shared?.owner, slug, store]);
  const noteGone = !!ui.noteId && !view.server.notes?.[ui.noteId];
  useEffect(() => {
    // Deleted, moved out of reach, or its project unshared: the editor closes (its socket was closed, §7.4).
    if (noteGone) store.setUi({ noteId: null, menu: null, noteDraftError: "" });
  }, [noteGone, store]);

  useModalFocus();

  return (
    <>
      <Tooltip />
      <ImageLightbox />
      <ErrorBoundary pending={view.sync.pending}>
        <AppShell v={v} page={ui.page === "settings" && ui.setTab === "trash" ? "settings" : ui.page} />
        <SearchDialog s={search} collapsed={ui.collapsed} />
        <ShortcutsDialog open={ui.shortcutsOpen} onClose={() => store.setUi({ shortcutsOpen: false })} canCreate={!!base.canCreateTask} />
        <PopoverClamp />
      </ErrorBoundary>
      {moveAsk && (
        <MoveConfirm
          cancelOnly={moveAsk.cancelOnly}
          place={moveAsk.place}
          onConfirm={() => {
            closeMoveAsk();
            moveAsk.go();
          }}
          onClose={closeMoveAsk}
        />
      )}
      <SyncNotice sync={view.sync} retry={() => void store.retry()} discard={() => store.discard()} />
      <UnsavedChangesDialog request={leaveRequest} save={() => void leave(true)} exit={() => void leave(false)} stay={stay} />
    </>
  );
}
