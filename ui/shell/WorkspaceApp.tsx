"use client";

// The workspace app (prototype TaskyDemo.jsx WorkspaceApp + AppRoot.jsx):
// the client store hydrated from the server's snapshot, URL <-> page sync
// with history.pushState and usePathname (spike S7 passed), the
// unsaved-changes guard, the global keyboard layer, the tab title and the
// global DOM primitives. Demo-only parts (DemoControls, account switching,
// localStorage) are gone; the profile control replaces them (O16).
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { pathFromRoute, routeFromPath, splitWorkspacePath, workspaceUrl, type Page, type ShellRoute } from "@/lib/routes";
import { isTypingTarget, isWidgetTarget } from "@/lib/shortcuts";
import { liveQueue } from "@/lib/live";
import { mergeDetail, type TaskDetail } from "@/lib/taskDetail";
import { taskUiFromPrefs } from "@/lib/selectors/tasks";
import { httpTransport, Store } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import { placeValues } from "@/ui/places/placeValues";
import { taskActs } from "@/ui/tasks/taskActs";
import { taskValues } from "@/ui/tasks/taskValues";
import { ctDirty, newCtDraft } from "@/ui/tasks/dialogValues";
import { sedDirty } from "@/ui/places/statusEditorValues";
import { todayIso } from "@/lib/dates";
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
import { PAGE_TITLES, shellValues, type UiState } from "./viewModel";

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

const routeOf = (ui: UiState): ShellRoute => ({ page: ui.page, setTab: ui.setTab, teamId: ui.teamId, projectId: ui.projectId, spaceId: ui.spaceId, projectNotes: ui.projectNotes });
/** Every route field, so opening one page clears the last one's ids. */
const fullRoute = (route: Partial<ShellRoute>): Partial<UiState> => ({
  page: route.page ?? "dashboard",
  setTab: route.setTab ?? null,
  teamId: route.teamId ?? null,
  projectId: route.projectId ?? null,
  spaceId: route.spaceId ?? null,
  projectNotes: !!route.projectNotes,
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
const placesOf = (s: Snapshot) => ({ projects: s.projects.map((p) => p.id), spaces: s.spaces.map((x) => x.id) });

export function WorkspaceApp({ snapshot }: { snapshot: Snapshot }) {
  const router = useRouter();
  const pathname = usePathname();
  const slug = snapshot.workspace.slug;
  const role = snapshot.membership.role;
  // Settings → Workspaces shows to people who can create or switch workspaces.
  const workspacesTab = snapshot.canCreateWorkspace || snapshot.myWorkspaces.length > 1;

  // This tab's id: the server echoes it on events our own writes caused.
  const [tab] = useState(() => Math.random().toString(36).slice(2, 6));
  const [store] = useState(() => {
    const prefs = (snapshot.membership.prefs ?? {}) as Partial<Record<"collapsed" | "favSecOpen" | "wsSecOpen", unknown>>;
    const route = routeFromPath(splitWorkspacePath(pathname).segments, role, { workspacesTab, places: placesOf(snapshot) }) ?? { page: "dashboard" as Page, setTab: null, teamId: null };
    const ui: UiState = {
      ...(fullRoute(route) as Pick<UiState, "page" | "setTab" | "teamId" | "projectId" | "spaceId" | "projectNotes">),
      projectTabs: route.projectId ? { [route.projectId]: route.projectNotes ? "notes" : "tasks" } : {},
      ...taskUiFromPrefs(snapshot.membership.prefs),
      mtDraft: "",
      mtDraftTask: { priority: snapshot.settings.defPrio, assignee: snapshot.me.id, due: "", time: "", start: "", startTime: "" },
      dash: { dragId: null, dragSrc: null, overId: null, overAfter: false, zoneOver: false },
      fView: null,
      closed: route.spaceId ? { [route.spaceId]: false } : {},
      fdSecClosed: false,
      pjSecClosed: false,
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
      shortcutsOpen: false,
      ct: null,
      ctTried: false,
      ctBase: null,
      lk: null,
      lkEdit: null,
      dp: { view: { y: 2000, m: 0 }, timeOpen: false, rpOpen: false, rpDraft: null, rpDD: null },
      sed: null,
    };
    return new Store<Snapshot, UiState>(snapshot, ui, httpTransport(slug, tab));
  });
  const view = useSyncExternalStore(store.subscribe, store.getView, store.getView);
  const ui = view.ui;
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

  /** Reads a task's detail (lib/taskDetail.ts) into the store; a task that can't be opened leaves it. */
  const loadDetail = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/w/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(id)}`, { cache: "no-store" });
      if (res.status === 404) return store.hydrate((s) => mergeDetail(s, { taskId: id, detail: null }));
      if (!res.ok) return;
      const { detail } = (await res.json()) as { detail: TaskDetail };
      store.hydrate((s) => mergeDetail(s, { taskId: id, detail }));
    },
    [slug, store],
  );

  // ---- Live updates (architecture.md §6) ------------------------------
  useEffect(() => {
    const base = `/api/w/${encodeURIComponent(slug)}/snapshot`;
    const live = liveQueue({
      tab,
      busy: () => document.body.classList.contains("zt-sorting") || isTypingTarget(document.activeElement),
      refetch: async (what) => {
        if (typeof what === "object" && "details" in what) {
          // Only details this tab holds (an open task): the rest load when opened.
          const held = what.details.filter((id) => store.getView().server.details?.[id]);
          for (const id of held) await loadDetail(id);
          return;
        }
        const url =
          typeof what === "object"
            ? `/api/w/${encodeURIComponent(slug)}/tasks?ids=${what.tasks.slice(0, 500).map(encodeURIComponent).join(",")}`
            : what === "places"
              ? `${base}?only=places`
              : base;
        const res = await fetch(url, { cache: "no-store" });
        // Signed out or no longer a member: the page itself shows the no-access message.
        if (res.status === 401 || res.status === 403) return window.location.reload();
        // Anything else: the next event or reconnect tries again.
        if (!res.ok) return;
        if (typeof what === "object") {
          const part = (await res.json()) as { tasks: Snapshot["tasks"]; missing: string[] };
          store.hydrate((s) => mergeTasks(s, part.tasks, part.missing));
          return;
        }
        const part = (await res.json()) as Partial<Snapshot>;
        // A project that left the places takes its tasks with it.
        store.hydrate((s) => (what === "places" ? dropHiddenTasks({ ...s, ...part }) : { ...s, ...part }));
      },
    });
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      source = new EventSource(`/api/events?ws=${encodeURIComponent(slug)}`);
      // Every (re)connect re-reads the snapshot: events missed meanwhile aren't replayed.
      source.onopen = () => live.resync();
      source.onmessage = (message) => live.push(JSON.parse(message.data as string));
      source.onerror = () => {
        // CLOSED: the server refused the stream (e.g. 403). Re-read (which handles a lost workspace), then try again.
        if (source.readyState !== EventSource.CLOSED) return;
        live.resync();
        retry = setTimeout(connect, 5000);
      };
    };
    connect();
    return () => {
      source.close();
      clearTimeout(retry);
      live.stop();
    };
  }, [slug, store, tab, loadDetail]);

  // Opening the workspace: "/" comes back to it next time (a POST, never a GET side effect).
  // Bookkeeping only: a failure here never shows the SyncNotice.
  useEffect(() => {
    void fetch(`/api/w/${encodeURIComponent(slug)}/m/workspace.visit`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
  }, [slug]);

  // ---- Unsaved-changes guard (TaskyDemo.jsx:276-348) -------------------
  const [leaveRequest, setLeaveRequest] = useState<(LeaveRequest & { action: () => void }) | null>(null);
  const leaveRef = useRef(leaveRequest);
  useEffect(() => {
    leaveRef.current = leaveRequest;
  });
  /**
   * Changes not saved yet: mutations the server hasn't confirmed, an open
   * Create task draft with something in it, or edits in the status editor
   * (drafts.js sources, `_ct` and `sed`).
   */
  const unsaved = useCallback(() => {
    const now = store.getView().ui;
    return store.hasUnsaved() || ctDirty(now) || sedDirty(now.sed);
  }, [store]);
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
  const statePath = workspaceUrl(slug, pathFromRoute(routeOf(ui)));
  const synced = useRef<string | null>(null);
  // App -> URL: a new page adds a history entry.
  useEffect(() => {
    if (statePath === synced.current) return;
    const first = synced.current === null;
    synced.current = statePath;
    const here = window.location.pathname + window.location.search;
    if (statePath !== here) window.history[first ? "replaceState" : "pushState"](null, "", statePath + (first ? window.location.hash : ""));
  });
  // URL -> app: Back/Forward or a link changed the URL; open that page.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (pathname === synced.current) return;
    const { workspace, segments } = splitWorkspacePath(pathname);
    if (workspace !== slug) return; // leaving the workspace
    const route = routeFromPath(segments, role, { workspacesTab, places: placesOf(store.getView().server) });
    if (!route) {
      // A page that doesn't exist (any more): the dashboard in its place.
      window.history.replaceState(null, "", workspaceUrl(slug));
      synced.current = workspaceUrl(slug);
      store.setUi({ ...fullRoute({ page: "dashboard" }), menu: null });
      return;
    }
    const restore = synced.current;
    const opened = confirmLeave(() => store.setUi({ ...openRoute(route), menu: null }));
    // Kept on the page by the prompt: return to it with a new entry (Back still reaches the other).
    if (!opened && restore && window.location.pathname !== restore) window.history.pushState(null, "", restore);
  }, [pathname, slug, role, workspacesTab, store, confirmLeave, openRoute]);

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
      if (unsaved()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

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
      store.setUi({ ct: null, ctBase: null, ctTried: false, lk: null, lkEdit: null, sed: null, menu: null });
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
      sed.save();
    }
    setLeaveRequest({ ...request, busy: true, error: "" });
    if (await store.retry()) {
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
      void fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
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
      }),
    [view.server, ui, store, openPage, menuAnchor, slug],
  );
  const acts = useMemo(() => taskActs(() => store.getView().server, (m) => void store.mutate(m)), [store]);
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
      }),
    [view.server, ui, acts, store, taskAnchor, drag, refs, slug],
  );
  const v: Omit<Shell, "mobileNav"> = {
    ...base,
    ...places,
    ...tasks,
    myEmail: view.server.me.email,
    roleLabel: ROLE_LABELS[role],
    search: {
      open: false, // results arrive with Phase 14
      query: ui.searchQuery,
      activeId: undefined,
      setQuery: (event) => store.setUi({ searchQuery: event.target.value, searchOpen: true }),
      focus: () => store.setUi({ searchOpen: true, menu: null }),
      clear: (event) => {
        event.preventDefault();
        store.setUi({ searchQuery: "" });
        focusSearch();
      },
      close: () => store.setUi({ searchOpen: false, searchQuery: "" }),
      key: (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        store.setUi({ searchOpen: false });
        event.currentTarget.blur();
      },
    },
    go,
    goSettings: (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      go("settings");
    },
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
      list: snapshot.myWorkspaces.map((w) => ({
        slug: w.slug,
        name: w.slug === slug ? base.coName : w.name,
        logo: "",
        current: w.slug === slug,
        switchTo: () => confirmLeave(() => router.push(workspaceUrl(w.slug))),
      })),
    },
  };

  // ---- Keyboard layer (AppRoot.jsx:207-500) -----------------------------
  const latest = useRef({ v, leaveRequest });
  useEffect(() => {
    latest.current = { v, leaveRequest };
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
          store.setUi({ searchOpen: true, menu: null });
        }
        return;
      }
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        const s = store.getView().ui;
        let closed = true;
        if (s.shortcutsOpen) store.setUi({ shortcutsOpen: false });
        else if (s.menu) store.setUi({ menu: null });
        else if (s.searchOpen) store.setUi({ searchOpen: false });
        else if (s.sed) store.setUi({ sed: null });
        else if (s.spx) store.setUi({ spx: null });
        else if (s.projectShare) store.setUi({ projectShare: null });
        else if (s.ct) store.setUi({ ct: null, ctBase: null, ctTried: false, lk: null, lkEdit: null });
        else closed = false;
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
    const overlay = (): "other" | null => {
      const s = store.getView().ui;
      if (s.shortcutsOpen || s.menu || s.searchOpen || s.spx || s.sed || s.ct || [...document.querySelectorAll('[role="menu"], [role="listbox"]')].some(isShown)) return "other";
      return [...document.querySelectorAll('[aria-modal="true"], [role="dialog"], [role="alertdialog"]')].some(isShown) ? "other" : null;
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
        store.setUi({ searchOpen: true, menu: null });
      } else if (k === "c") {
        if (shell.canCreateTask) {
          // Not typed into the dialog's name field, which takes focus at once.
          event.preventDefault();
          shell.openCreate();
        }
      } else if (k === "n") {
        // New note (Phase 8 opens the composer): the Notes page.
        event.preventDefault();
        shell.go("notes");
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

  useModalFocus();

  return (
    <>
      <Tooltip />
      <ImageLightbox />
      <ErrorBoundary pending={view.sync.pending}>
        <AppShell v={v} page={ui.page === "settings" && ui.setTab === "trash" ? "settings" : ui.page} />
        <ShortcutsDialog open={ui.shortcutsOpen} onClose={() => store.setUi({ shortcutsOpen: false })} canCreate={!!base.canCreateTask} />
        <PopoverClamp />
      </ErrorBoundary>
      <SyncNotice sync={view.sync} retry={() => void store.retry()} discard={() => store.discard()} />
      <UnsavedChangesDialog request={leaveRequest} save={() => void leave(true)} exit={() => void leave(false)} stay={stay} />
    </>
  );
}
