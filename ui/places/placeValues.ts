// The hierarchy's view values: the prototype's renderVals fields for the
// sidebar tree and favourites (TMB:10887-11071, 11422-11497), SpaceMenu
// (`spm`, TMB:11152-11420 + TM:1905-1941), SpaceDialog (`spx`,
// TMB:11499-11730), ProjectShareDialog (`projectShare`, TM:1823-2028) and
// SpaceView (`space`, TM:2196-2212), with the same names and literal
// values. Places are keyed by id (R4); names are for display only.
import type { MouseEvent, KeyboardEvent, ChangeEvent } from "react";
import { createId } from "@/lib/ids";
import { nameTaken, PLACE_APPLY, placeMutation, type PlaceArgs, type PlaceMutationName } from "@/lib/places";
import type { ShellRoute } from "@/lib/routes";
import type { Mutation } from "@/lib/store";
import { projectView, workflowAccess } from "@/lib/selectors/tasks";
import { statusPlaces } from "@/lib/taskMutations";
import { projectStatuses } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { isActiveRun } from "@/ui/runs/runValues";
import type { ViewId } from "@/ui/tasks/ViewSwitch";
import type { UiState } from "@/ui/shell/viewModel";
import { loadWorkflow, openStatusEditor, statusEditorValues } from "./statusEditorValues";

export type SpKind = "sp" | "fd" | "pj";
/** The open ⋯ / + menu (the prototype's `menu.type === "spmenu"`). `pn`: the folder's or project's id. */
export type SpMenu = { type: "spmenu"; k: SpKind; sid: string; pn: string | null; add?: boolean; move?: boolean; confirm?: boolean; copied?: boolean };
export type SpRen = { k: SpKind; sid: string; pn: string | null; val: string };
export type Spx = { mode: "space" | "folder" | "project"; sid?: string | null; fid?: string | null; name: string; spOpen?: boolean; tried?: boolean };
export type ProjectShare = { kind: SpKind; id: string; selected: string[]; initial: string[] };

export type PlaceActs = {
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  mutate: (m: Mutation<Snapshot>) => void;
  /**
   * Opens a page through the unsaved-changes check; `now` skips it (a page
   * the app opens itself, right after a change of its own).
   */
  open: (route: Partial<ShellRoute>, now?: boolean) => void;
  /** The ⋯ / + button that opened the menu (the prototype's spaceProjectMenuAnchor). */
  anchor: HTMLElement | null;
  setAnchor: (el: HTMLElement) => void;
  workspaceSlug: string;
  /** Asks before `go`, a move that cancels Claude's work (ui/runs/MoveConfirm.tsx). */
  confirmMove: (go: () => void) => void;
};

type Ev = { stopPropagation?: () => void; preventDefault?: () => void } | undefined;
const stop = (e: Ev) => {
  e?.stopPropagation?.();
  e?.preventDefault?.();
};

const roleLabel = (role: string) => role.charAt(0).toUpperCase() + role.slice(1);

/** Selects the inline rename field once it renders (TMB:10590-10600). */
function focusRename() {
  setTimeout(() => {
    const el = document.querySelector<HTMLInputElement>("[data-ren]");
    el?.focus();
    el?.select();
  }, 0);
}

/** Shows a folder's or project's sidebar row: opens every section, space and folder it is in, then scrolls to it. */
export function revealPlace(act: Pick<PlaceActs, "getUi" | "setUi">, at: { spaceId: string; folderId: string | null }, rowId: string) {
  act.setUi({
    closed: { ...act.getUi().closed, [at.spaceId]: false, ...(at.folderId ? { [at.folderId]: false } : {}) },
    wsSecOpen: true,
    fdSecClosed: false,
    pjSecClosed: false,
  });
  setTimeout(() => document.getElementById(rowId)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 0);
}

export function placeValues(s: Snapshot, ui: UiState, act: PlaceActs) {
  const role = s.membership.role;
  const me = s.me.id;
  const limited = role === "member" || role === "guest"; // fe
  const manager = !limited; // de
  const run = <N extends PlaceMutationName>(name: N, args: PlaceArgs<N>, regenerate?: () => Mutation<Snapshot>) => act.mutate(placeMutation(name, args, regenerate));

  const spaces = [...s.spaces].sort((a, b) => a.position - b.position);
  const foldersOf = (sid: string) => s.folders.filter((f) => f.spaceId === sid).sort((a, b) => a.position - b.position);
  const projectsOf = (sid: string) => s.projects.filter((p) => p.spaceId === sid).sort((a, b) => a.position - b.position);
  const project = (id: string | null | undefined) => s.projects.find((p) => p.id === id);
  const space = (id: string | null | undefined) => s.spaces.find((x) => x.id === id);
  const folder = (id: string | null | undefined) => s.folders.find((x) => x.id === id);
  const menu = ui.menu && typeof ui.menu === "object" && ui.menu.type === "spmenu" ? ui.menu : null; // wt
  const ren = ui.spRen; // Fc
  const closed = ui.closed;
  const favKey = (type: "folder" | "project", id: string) => s.favorites.some((f) => f.targetType === type && f.targetId === id);

  const fits = (x: Snapshot, t: Snapshot["tasks"][string]) =>
    x.projects.some((p) => p.id === t.projectId) && projectStatuses(statusPlaces(x), t.projectId).some((o) => o.id === t.status);
  /**
   * Whether `next`, the snapshot after a move or delete, drops or resets a task
   * Claude is working on (server/places.ts). One that doesn't fit `s` either is
   * left from an earlier change, which already cancelled its run.
   */
  const cancelsWork = (next: Snapshot) => Object.values(s.tasks).some((t) => isActiveRun(t.run) && fits(s, t) && !fits(next, t));

  // ---- Inline rename (xN / iz, TMB:10749-10816) ------------------------
  const saveRename = () => {
    const r = act.getUi().spRen;
    if (!r) return;
    act.setUi({ spRen: null });
    const val = r.val.trim();
    if (!val) return;
    if (r.k === "sp") {
      // Space and folder renames have no duplicate check in the prototype;
      // here the server refuses an exact duplicate (docs/differences.md).
      if (space(r.sid)?.name !== val && !nameTaken(s.spaces, val, r.sid)) run("space.rename", { id: r.sid, name: val });
    } else if (r.k === "fd") {
      const f = folder(r.pn);
      if (f && f.name !== val && !nameTaken(foldersOf(f.spaceId), val, f.id)) run("folder.rename", { id: f.id, name: val });
    } else {
      // A project: unchanged or taken names are ignored, silently (TMB:10766).
      const p = project(r.pn);
      if (p && val !== p.name && !nameTaken(s.projects, val, p.id)) run("project.rename", { id: p.id, name: val });
    }
  };
  const renameVals = (k: SpKind, sid: string, pn: string | null) => {
    const on = !!ren && ren.k === k && ren.sid === sid && (k === "sp" || ren.pn === pn);
    return {
      renaming: on,
      notRenaming: !on,
      renVal: on ? ren!.val : "",
      renType: (e: ChangeEvent<HTMLInputElement>) => act.setUi({ spRen: { ...act.getUi().spRen!, val: e.target.value } }),
      renSave: saveRename,
      renKey: (e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          act.setUi({ spRen: null });
        }
      },
    };
  };

  // ---- Menus and dialogs openers (yN, newProjectIn, newFolderIn) --------
  const openMenu = (k: SpKind, sid: string, pn: string | null, add = false) => (e: MouseEvent<HTMLElement>) => {
    stop(e);
    const m = act.getUi().menu;
    if (m && typeof m === "object" && m.type === "spmenu" && m.k === k && m.sid === sid && m.pn === pn && !!m.add === add && !m.move) {
      act.setUi({ menu: null });
      return;
    }
    act.setAnchor(e.currentTarget);
    act.setUi({ menu: { type: "spmenu", k, sid, pn, add } });
  };
  const newProjectIn = (sid: string, fid: string | null) => (e?: Ev) => {
    e?.stopPropagation?.();
    act.setUi({ spx: { mode: "project", sid, fid, name: "" }, menu: null });
  };
  const newFolderIn = (sid: string) => (e?: Ev) => {
    e?.stopPropagation?.();
    act.setUi({ spx: { mode: "folder", sid, name: "" }, menu: null });
  };
  const goProject = (id: string) => act.open({ page: "project", projectId: id, spaceId: null, projectNotes: ui.projectTabs[id] === "notes" });

  // ---- Sidebar rows (pjRow, rz) ------------------------------------------
  const openTask = ui.detailId ? s.tasks[ui.detailId] : undefined;
  const pjRow = (sid: string, p: Snapshot["projects"][number]) => {
    // An open task marks its own project, whatever page it is open over.
    const active = p.id === (openTask ? openTask.projectId : ui.page === "project" ? ui.projectId : null);
    const open = !!menu && menu.k === "pj" && menu.pn === p.id;
    return {
      id: p.id,
      name: p.name,
      canReorder: manager,
      bg: active ? "#F1F3F5" : "transparent",
      fg: active ? "#111827" : "#374151",
      w: 400,
      menuOpen: open,
      moreOp: open ? 1 : "",
      moreBg: open ? "#E5E7EB" : "transparent",
      openMenu: openMenu("pj", sid, p.id),
      go: (e: MouseEvent) => {
        stop(e);
        goProject(p.id);
      },
      ...renameVals("pj", sid, p.id),
    };
  };
  const reorderIn = () => (from: string, to: string) => {
    if (!manager) return;
    act.setUi({ menu: null });
    run("project.reorder", { from, to });
  };
  const toggle = (id: string, open: boolean) => () => act.setUi({ closed: { ...act.getUi().closed, [id]: open } });

  const rows = spaces.map((sp) => {
    const open = !closed[sp.id];
    const m = !!menu && menu.k === "sp" && menu.sid === sp.id;
    const fds = foldersOf(sp.id);
    const all = projectsOf(sp.id);
    const inFolder = (p: Snapshot["projects"][number]) => !!p.folderId && fds.some((f) => f.id === p.folderId);
    return {
      id: sp.id,
      name: sp.name,
      open,
      expanded: open ? "true" : "false",
      chev: open ? "rotate(0deg)" : "rotate(-90deg)",
      empty: !all.length && !fds.length,
      canReorder: manager,
      reorderProjects: reorderIn(),
      menuOpen: m && !menu!.add,
      addOpen: m && !!menu!.add,
      moreBg: m && !menu!.add ? "#E5E7EB" : "transparent",
      addBg: m && menu!.add ? "#E5E7EB" : "transparent",
      toggle: toggle(sp.id, open),
      openMenu: openMenu("sp", sp.id, null),
      addProject: openMenu("sp", sp.id, null, true),
      folders: fds.map((f) => {
        const fo = !closed[f.id];
        const fm = !!menu && menu.k === "fd" && menu.pn === f.id;
        const fp = all.filter((p) => p.folderId === f.id);
        return {
          id: f.id,
          name: f.name,
          open: fo,
          expanded: fo ? "true" : "false",
          chev: fo ? "rotate(0deg)" : "rotate(-90deg)",
          empty: !fp.length,
          canReorder: manager,
          reorderProjects: reorderIn(),
          menuOpen: fm,
          moreBg: fm ? "#E5E7EB" : "transparent",
          toggle: toggle(f.id, fo),
          openMenu: openMenu("fd", sp.id, f.id),
          addProject: newProjectIn(sp.id, f.id),
          projects: fp.map((p) => pjRow(sp.id, p)),
          ...renameVals("fd", sp.id, f.id),
        };
      }),
      projects: all.filter((p) => !inFolder(p)).map((p) => pjRow(sp.id, p)),
      ...renameVals("sp", sp.id, null),
    };
  });

  // Members and guests: grouped by what was shared with them (TMB:11046-11071).
  let sideSpaces = rows;
  const sideFolders: (typeof rows)[number]["folders"] = [];
  const sideProjects: (typeof rows)[number]["projects"] = [];
  if (limited) {
    const mine = (type: "space" | "folder", id: string, kind: "grant" | "revoke") =>
      s.placeAccess.some((a) => a.userId === me && a.placeType === type && a.placeId === id && a.kind === kind);
    const placeOpen = (type: "space" | "folder", id: string) => (role === "guest" ? mine(type, id, "grant") : !mine(type, id, "revoke"));
    sideSpaces = [];
    spaces.forEach((sp, i) => {
      const row = rows[i];
      if (placeOpen("space", sp.id)) {
        sideSpaces.push(row);
        return;
      }
      foldersOf(sp.id).forEach((f, j) => {
        if (placeOpen("folder", f.id)) sideFolders.push(row.folders[j]);
        else sideProjects.push(...row.folders[j].projects);
      });
      sideProjects.push(...row.projects);
    });
  }

  // ---- Favourites (LN, TMB:11422-11497) ----------------------------------
  const unfav = (type: "folder" | "project", id: string) => (e: MouseEvent) => {
    stop(e);
    act.setUi({ menu: null });
    run("favorite.remove", { targetType: type, targetId: id });
  };
  const favList = s.favorites.flatMap((fav) => {
    const key = `${fav.targetType === "folder" ? "fd" : "pj"}:${fav.targetId}`;
    if (fav.targetType === "folder") {
      const f = folder(fav.targetId);
      if (!f) return [];
      return [
        {
          id: key,
          name: f.name,
          folder: true,
          unfav: unfav("folder", f.id),
          open: (e: MouseEvent) => {
            stop(e);
            act.setUi({ menu: null });
            revealPlace(act, { spaceId: f.spaceId, folderId: f.id }, "zt-folder-" + f.id);
          },
        },
      ];
    }
    const p = project(fav.targetId);
    if (!p) return [];
    return [
      {
        id: key,
        name: p.name,
        folder: false,
        unfav: unfav("project", p.id),
        open: (e: MouseEvent) => {
          stop(e);
          goProject(p.id);
        },
      },
    ];
  });

  // ---- SpaceMenu (bN, TMB:11152-11420; TM:1905-1941) ----------------------
  const spm = spaceMenuValues();
  function spaceMenuValues() {
    const base = { open: !!menu, canFav: !!menu && (menu.k === "pj" || menu.k === "fd") };
    if (!menu) return base;
    const wt = menu;
    const isSp = wt.k === "sp";
    const isFd = wt.k === "fd";
    const sp = space(wt.sid);
    const fd = isFd ? folder(wt.pn) : undefined;
    const pj = !isSp && !isFd ? project(wt.pn) : undefined;
    const name = isSp ? (sp?.name ?? "") : isFd ? (fd?.name ?? "") : (pj?.name ?? "");
    const inPlace = isSp ? projectsOf(wt.sid) : isFd ? s.projects.filter((p) => p.folderId === wt.pn) : pj ? [pj] : [];
    const tasks = inPlace.reduce((n, p) => n + (s.projectStats[p.id]?.tasks ?? 0), 0);
    const notes = inPlace.reduce((n, p) => n + (s.projectStats[p.id]?.notes ?? 0), 0);
    const isFav = isFd ? favKey("folder", wt.pn!) : !isSp && favKey("project", wt.pn!);
    const pjFolder = pj?.folderId ? folder(pj.folderId) : undefined;
    const close = () => act.setUi({ menu: null });
    const moveRow = (rowName: string, on: boolean, sid: string, fid: string | null, isFolder = false) => ({
      id: fid || sid,
      name: rowName,
      isFolder,
      checked: on,
      checkedStr: on ? "true" : "false",
      rowBg: on ? "#F0F7FF" : "transparent",
      pick: (e?: Ev) => {
        e?.stopPropagation?.();
        close();
        if (on || limited) return;
        const move = () => {
          if (isFd) {
            run("folder.move", { id: wt.pn!, spaceId: sid });
            act.setUi({ closed: { ...act.getUi().closed, [sid]: false } });
          } else if (pj) {
            run("project.move", { id: pj.id, spaceId: sid, folderId: fid });
            act.setUi({ closed: { ...act.getUi().closed, [sid]: false, ...(fid ? { [fid]: false } : {}) } });
          }
        };
        const next = isFd ? PLACE_APPLY["folder.move"](s, { id: wt.pn!, spaceId: sid }) : PLACE_APPLY["project.move"](s, { id: pj?.id ?? "", spaceId: sid, folderId: fid });
        if (cancelsWork(next)) act.confirmMove(move);
        else move();
      },
    });
    let delNote = isFd
      ? inPlace.length
        ? "Its " + (inPlace.length === 1 ? "project" : inPlace.length + " projects") + " will move to " + (sp ? sp.name : "the space") + ". No projects or tasks are deleted."
        : "This folder has no projects."
      : isSp
        ? inPlace.length
          ? inPlace.length + (inPlace.length === 1 ? " project" : " projects") + " and " + tasks + (tasks === 1 ? " task" : " tasks") + " will be deleted too."
          : "This space has no projects."
        : tasks
          ? tasks + (tasks === 1 ? " task" : " tasks") + " in this project will be deleted too."
          : "This project has no tasks.";
    // Project notes go to the Trash too: say so (TM:1923-1941).
    if (!wt.add && !isFd && notes) {
      const count = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
      const parts = [...(isSp ? [count(inPlace.length, "project")] : []), ...(tasks ? [count(tasks, "task")] : []), count(notes, "note")];
      delNote = `${parts.slice(0, -1).join(", ")}${parts.length > 1 ? " and " : ""}${parts.at(-1)}${isSp ? "" : " in this project"} will be deleted too.`;
    }
    if (wt.confirm) {
      const id = wt.pn ?? "";
      const next = isSp ? PLACE_APPLY["space.delete"](s, { id: wt.sid }) : isFd ? PLACE_APPLY["folder.delete"](s, { id }) : PLACE_APPLY["project.delete"](s, { id });
      if (cancelsWork(next)) delNote += " Claude is working on tasks here. That work will be cancelled.";
    }
    return {
      ...base,
      anchor: act.anchor,
      main: !wt.confirm && !wt.add && !wt.move,
      addMenu: !!wt.add,
      moveOpen: !!wt.move,
      isFolder: isFd,
      canShare: !limited && !wt.add,
      canEdit: !limited,
      canDel: !limited,
      // Folders have no page, so no link to copy.
      canCopy: !isFd,
      canMove: manager && !isSp,
      canNewProject: !limited && (isSp || isFd),
      canNewFolder: !limited && isSp,
      newProject: newProjectIn(wt.sid, isFd ? wt.pn : null),
      newFolder: newFolderIn(wt.sid),
      move: (e?: Ev) => {
        e?.stopPropagation?.();
        act.setUi({ menu: { ...wt, move: true } });
      },
      moveTitle: isFd ? "Move folder to" : "Move project to",
      moveSearch: isFd ? "Search spaces" : "Search spaces and folders",
      moveGroups: isFd
        ? [{ id: "spaces", name: "", projects: spaces.map((x) => moveRow(x.name, x.id === wt.sid, x.id, null)) }]
        : spaces.map((x) => {
            const here = !!pj && pj.spaceId === x.id;
            return {
              id: x.id,
              name: x.name,
              projects: [moveRow("No folder", here && !pjFolder, x.id, null), ...foldersOf(x.id).map((f) => moveRow(f.name, here && !!pjFolder && pjFolder.id === f.id, x.id, f.id, true))],
            };
          }),
      confirm: !!wt.confirm,
      name,
      delLabel: isSp ? "Delete space" : isFd ? "Delete folder" : "Delete project",
      delNote,
      copyLabel: wt.copied ? "Link copied" : "Copy link",
      copyFg: wt.copied ? "#067647" : "#374151",
      favLabel: isFav ? "Remove from favorites" : "Add to favorites",
      share: () => {
        const id = isSp ? wt.sid : wt.pn!;
        if (!limited) act.setUi({ menu: null, projectShare: openShare(wt.k, id) });
      },
      rename: () => {
        act.setUi({ menu: null, spRen: { k: wt.k, sid: wt.sid, pn: wt.pn, val: name } });
        focusRename();
      },
      copy: () => {
        const url = new URL(`/${act.workspaceSlug}/${isSp ? "spaces" : "projects"}/${encodeURIComponent(isSp ? wt.sid : wt.pn!)}`, window.location.href).href;
        try {
          void navigator.clipboard?.writeText(url).catch(() => undefined);
        } catch {
          // Clipboard refused: the label still confirms, as in the prototype.
        }
        act.setUi({ menu: { ...wt, copied: true } });
        setTimeout(() => {
          const m = act.getUi().menu;
          if (m && typeof m === "object" && m.type === "spmenu" && m.copied) act.setUi({ menu: null });
        }, 900);
      },
      fav: () => {
        const type = isFd ? "folder" : "project";
        act.setUi({ menu: null, favSecOpen: true });
        run(isFav ? "favorite.remove" : "favorite.add", { targetType: type, targetId: wt.pn! });
      },
      // Its own list, else what it inherits: folder → space → workspace (TMB:11299-11318).
      statuses: () => {
        if (limited) return close();
        const place = isSp ? { type: "space" as const, id: wt.sid } : isFd ? { type: "folder" as const, id: wt.pn! } : { type: "project" as const, id: wt.pn! };
        act.setUi({ menu: null, sed: openStatusEditor(s, place) });
        if (place.type === "project") void loadWorkflow(act, place.id);
      },
      askDel: () => act.setUi({ menu: { ...wt, confirm: true } }),
      cancel: close,
      del: () => {
        close();
        if (isFd) run("folder.delete", { id: wt.pn! });
        else if (isSp) run("space.delete", { id: wt.sid });
        else if (pj) run("project.delete", { id: pj.id });
        // On the page of something just deleted: the dashboard instead.
        const now = act.getUi();
        const gone = isSp ? inPlace.some((p) => p.id === now.projectId) || now.spaceId === wt.sid : !isFd && now.projectId === pj?.id;
        if ((now.page === "project" || now.page === "space") && gone) act.setUi({ page: "dashboard", projectId: null, spaceId: null });
      },
    };
  }

  // ---- SpaceDialog (jN / vN, TMB:11499-11730) -----------------------------
  const spx = spaceDialogValues();
  function spaceDialogValues() {
    const ki = ui.spx;
    if (!ki) return { open: false as const };
    const isProject = ki.mode === "project";
    const isFolder = ki.mode === "folder";
    const Fl = space(ki.sid) ?? spaces[0];
    const Ff = isProject && Fl && ki.fid ? foldersOf(Fl.id).find((f) => f.id === ki.fid) : undefined;
    const val = (ki.name || "").trim();
    const taken = isProject ? nameTaken(s.projects, val) : isFolder ? nameTaken(Fl ? foldersOf(Fl.id) : [], val) : nameTaken(s.spaces, val);
    const create = () => {
      const cur = act.getUi().spx;
      if (!cur) return;
      const v = (cur.name || "").trim();
      if (!v || taken) {
        act.setUi({ spx: { ...cur, tried: true } });
        return;
      }
      if (cur.mode === "space") {
        const make = (id: string): Mutation<Snapshot> => placeMutation("space.create", { id, name: v }, () => make(createId()));
        act.mutate(make(createId()));
        act.setUi({ spx: null, wsSecOpen: true });
        return;
      }
      const sid = cur.sid || spaces[0]?.id;
      if (!sid) return;
      if (cur.mode === "folder") {
        const make = (id: string): Mutation<Snapshot> => placeMutation("folder.create", { id, spaceId: sid, name: v }, () => make(createId()));
        act.mutate(make(createId()));
        act.setUi({ spx: null, closed: { ...act.getUi().closed, [sid]: false }, wsSecOpen: true, menu: null });
        return;
      }
      const fid = cur.fid && foldersOf(sid).some((f) => f.id === cur.fid) ? cur.fid : null;
      const id = createId();
      const make = (pid: string): Mutation<Snapshot> => placeMutation("project.create", { id: pid, spaceId: sid, folderId: fid, name: v }, () => make(createId()));
      act.mutate(make(id));
      act.setUi({ spx: null, closed: { ...act.getUi().closed, [sid]: false, ...(fid ? { [fid]: false } : {}) }, menu: null });
      // The new project's page opens (TMB:11605-11613).
      act.open({ page: "project", projectId: id, spaceId: null, projectNotes: false }, true);
    };
    const errOn = (!!ki.tried && !val) || (!!val && taken);
    return {
      open: true as const,
      isProject: isProject || isFolder,
      title: isProject ? "Create project" : isFolder ? "Create folder" : "Create space",
      okLabel: isProject ? "Create project" : isFolder ? "Create folder" : "Create space",
      nameLabel: isProject ? "Project name" : isFolder ? "Folder name" : "Space name",
      namePh: isProject ? "e.g. Brightline Store" : isFolder ? "e.g. Client sites" : "e.g. Client Work",
      name: ki.name || "",
      setName: (e: ChangeEvent<HTMLInputElement>) => act.setUi({ spx: { ...act.getUi().spx!, name: e.target.value, tried: false } }),
      key: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
          e.preventDefault();
          create();
        } else if (e.key === "Escape") {
          e.preventDefault();
          act.setUi({ spx: null });
        }
      },
      err: errOn,
      errText: val
        ? isProject
          ? "A project with this name already exists."
          : isFolder
            ? "A folder with this name already exists in this space."
            : "A space with this name already exists."
        : isProject
          ? "Add a project name"
          : isFolder
            ? "Add a folder name"
            : "Add a space name",
      nameBorder: errOn ? "#DC2626" : "#E5E7EB",
      spName: Fl ? Fl.name + (Ff ? " / " + Ff.name : "") : "",
      spIni: Fl ? Fl.name.charAt(0).toUpperCase() : "",
      spOpen: !!ki.spOpen,
      spBorder: ki.spOpen ? "#0091FF" : "#E5E7EB",
      openSpace: () => act.setUi({ spx: { ...act.getUi().spx!, spOpen: !act.getUi().spx!.spOpen } }),
      spOpts: spaces.flatMap((o) => {
        const row = (f: Snapshot["folders"][number] | null) => {
          const on = !!Fl && o.id === Fl.id && (f ? !!Ff && Ff.id === f.id : !Ff);
          return {
            id: f ? f.id : o.id,
            name: f ? f.name : o.name,
            indent: !!f,
            on,
            selStr: on ? "true" : "false",
            bg: on ? "#F0F7FF" : "transparent",
            weight: on ? 600 : 400,
            pick: () => act.setUi({ spx: { ...act.getUi().spx!, sid: o.id, fid: f ? f.id : null, spOpen: false } }),
          };
        };
        return [row(null), ...(isProject ? foldersOf(o.id).map(row) : [])];
      }),
      off: !val || taken,
      offStr: !val || taken ? "true" : "false",
      okBg: val && !taken ? "#0070C9" : "#99C9F0",
      okCur: val && !taken ? "pointer" : "default",
      create,
      close: (e?: Ev) => {
        e?.stopPropagation?.();
        act.setUi({ spx: null });
      },
      bg: (e: MouseEvent) => {
        e.stopPropagation();
        const cur = act.getUi().spx;
        if (cur?.spOpen) act.setUi({ spx: { ...cur, spOpen: false } });
      },
    };
  }

  // ---- ProjectShareDialog (TM:1823-2028) ----------------------------------
  type Target = { name: string; what: "space" | "folder" | "project"; type: "space" | "folder" | "project"; id: string; parents: { type: "space" | "folder"; id: string; name: string }[] };
  function shareTarget(kind: SpKind, id: string): Target | null {
    if (kind === "sp") {
      const x = space(id);
      return x ? { name: x.name, what: "space", type: "space", id, parents: [] } : null;
    }
    if (kind === "fd") {
      const f = folder(id);
      const x = f && space(f.spaceId);
      return f && x ? { name: f.name, what: "folder", type: "folder", id, parents: [{ type: "space", id: x.id, name: x.name }] } : null;
    }
    const p = project(id);
    if (!p) return null;
    const f = p.folderId ? folder(p.folderId) : undefined;
    const x = space(p.spaceId);
    return {
      name: p.name,
      what: "project",
      type: "project",
      id,
      parents: [...(f ? [{ type: "folder" as const, id: f.id, name: f.name }] : []), ...(x ? [{ type: "space" as const, id: x.id, name: x.name }] : [])],
    };
  }
  const on = (type: string, id: string, userId: string, kind: "grant" | "revoke") =>
    s.placeAccess.some((a) => a.placeType === type && a.placeId === id && a.userId === userId && a.kind === kind);
  const inheritedFrom = (tg: Target, person: { id: string; role: string }) =>
    person.role === "guest"
      ? tg.parents.find((x) => on(x.type, x.id, person.id, "grant"))
      : person.role === "member" || person.role === "manager"
        ? tg.parents.find((x) => on(x.type, x.id, person.id, "revoke"))
        : undefined;
  function openShare(kind: SpKind, id: string): ProjectShare | null {
    const tg = shareTarget(kind, id);
    if (!tg) return null;
    // Ticked: guests it's shared with, and members and managers not taken off it.
    const ticked = s.people
      .filter((p) => (p.role === "guest" ? on(tg.type, id, p.id, "grant") : (p.role === "member" || p.role === "manager") && !on(tg.type, id, p.id, "revoke")))
      .map((p) => p.id);
    return { kind, id, selected: ticked, initial: ticked };
  }
  const projectShare = shareDialogValues();
  function shareDialogValues() {
    const l = ui.projectShare;
    const c = l ? shareTarget(l.kind, l.id) : null;
    if (!l || !c || limited) return { open: false as const, people: [] };
    const shareable = s.people.filter((p) => p.id !== me);
    const byOwner = role === "owner";
    const changeable = (p: { role: string }) => p.role === "member" || p.role === "guest" || (p.role === "manager" && byOwner);
    const editable = (p: { id: string; role: string }) => changeable(p) && !inheritedFrom(c, p);
    const ordered = [...shareable.filter((p) => p.role === "guest"), ...shareable.filter((p) => p.role === "member"), ...shareable.filter((p) => p.role === "manager" || p.role === "owner")];
    return {
      open: true as const,
      name: c.name,
      what: c.what,
      people: ordered.map((p) => {
        const from = p.role !== "owner" ? inheritedFrom(c, p) : undefined;
        return {
          uid: p.id,
          name: p.name,
          photo: p.image ?? "",
          role: p.role,
          email: p.email ?? "",
          checked: from ? p.role === "guest" : p.role === "owner" || l.selected.includes(p.id),
          disabled: !editable(p),
          always: p.role === "owner",
          tip: !from && !changeable(p) && p.role === "manager" ? "Only the owner can change this" : "",
          note: from ? (p.role === "guest" ? `Has access through ${from.name}` : `Taken off in ${from.name}`) : "",
          roleLabel: roleLabel(p.role),
          toggle: () => {
            const cur = act.getUi().projectShare;
            if (!cur || !editable(p)) return;
            act.setUi({ projectShare: { ...cur, selected: cur.selected.includes(p.id) ? cur.selected.filter((x) => x !== p.id) : [...cur.selected, p.id] } });
          },
        };
      }),
      close: () => act.setUi({ projectShare: null }),
      save: () => {
        const cur = act.getUi().projectShare;
        if (!cur) return;
        const picked = new Set(cur.selected);
        // People whose access comes from above keep what was set here (and
        // managers too, unless the owner saves).
        const guests = s.people
          .filter((p) => p.role === "guest" && (inheritedFrom(c, p) || p.id === me ? on(c.type, c.id, p.id, "grant") : picked.has(p.id)))
          .map((p) => p.id);
        const removed = s.people
          .filter(
            (p) =>
              (p.role === "member" || p.role === "manager") &&
              (inheritedFrom(c, p) || (p.role === "manager" && !byOwner) || p.id === me ? on(c.type, c.id, p.id, "revoke") : !picked.has(p.id)),
          )
          .map((p) => p.id);
        act.setUi({ projectShare: null });
        run("access.set", { placeType: c.type, placeId: c.id, guests, removed });
      },
    };
  }

  // ---- SpaceView (TM:2196-2212) and the project page's view switch --------
  const spaceOpen = ui.page === "space" ? space(ui.spaceId) : undefined;
  const spacePage = {
    show: !!spaceOpen,
    name: spaceOpen?.name ?? "",
    projects: (spaceOpen ? projectsOf(spaceOpen.id) : []).map((p) => ({
      id: p.id,
      name: p.name,
      folder: (p.folderId && folder(p.folderId)?.name) || "",
      open: () => goProject(p.id),
    })),
  };
  const openProject = ui.page === "project" ? project(ui.projectId) : undefined;
  const access = workflowAccess(s, openProject?.id ?? "");
  const pjv = {
    show: !!openProject,
    notesOn: !!openProject && ui.projectNotes,
    name: openProject?.name ?? "",
    workflow: access.offered,
    view: projectView(ui.mtView.project, access),
    setView: (view: ViewId) => act.setUi({ mtView: { ...act.getUi().mtView, project: view }, menu: null }),
    pickNotes: () => openProject && setProjectTab(openProject.id, "notes"),
    pickView: (view: ViewId) => {
      if (!openProject) return;
      act.setUi({ mtView: { ...act.getUi().mtView, project: view } });
      setProjectTab(openProject.id, "tasks");
    },
  };
  function setProjectTab(id: string, tab: "tasks" | "notes") {
    act.setUi({ projectTabs: { ...act.getUi().projectTabs, [id]: tab } });
    act.open({ page: "project", projectId: id, spaceId: null, projectNotes: tab === "notes" });
  }

  const showWsSec = !limited || sideSpaces.length > 0 || (!sideFolders.length && !sideProjects.length);
  return {
    sideSpaces,
    sideFolders,
    sideProjects,
    favList,
    favEmpty: !favList.length,
    showWsSec,
    canNewProject: !limited,
    newSpace: (e?: Ev) => {
      e?.stopPropagation?.();
      if (!limited) act.setUi({ spx: { mode: "space", name: "" }, menu: null });
    },
    fdSecOpen: !ui.fdSecClosed,
    fdOpenStr: ui.fdSecClosed ? "false" : "true",
    fdChev: ui.fdSecClosed ? "rotate(-90deg)" : "rotate(0deg)",
    toggleFdSec: () => act.setUi({ fdSecClosed: !act.getUi().fdSecClosed }),
    pjSecOpen: !ui.pjSecClosed,
    pjOpenStr: ui.pjSecClosed ? "false" : "true",
    pjChev: ui.pjSecClosed ? "rotate(-90deg)" : "rotate(0deg)",
    togglePjSec: () => act.setUi({ pjSecClosed: !act.getUi().pjSecClosed }),
    stop: (e: MouseEvent) => e.stopPropagation(),
    spm,
    spx,
    sed: statusEditorValues(s, ui, act),
    projectShare,
    space: spacePage,
    pjv,
    /** The open project's or space's name, for the tab title. */
    placeTitle: openProject?.name ?? spaceOpen?.name ?? null,
  };
}

export type PlaceValues = ReturnType<typeof placeValues>;
