// StatusEditorDialog's view values (`sed` → `TN`, TMB:11729-12175), opened
// from SpaceMenu's "Edit task statuses" (TMB:11299-11318) for a space, a
// folder or a project. The working copy lives in UI state; Save sends one
// `statuses.set` (server/tasks.ts), which also moves tasks whose status left
// the list back to To Do (TMB:~12140-12152).
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import { createId } from "@/lib/ids";
import {
  addStatus,
  applyTemplate,
  BUILTIN_TEMPLATES,
  inheritedStatuses,
  inheritsFrom,
  matchTemplate,
  moveStatus,
  newStatusColor,
  statusEditorNote,
  statusEditorStart,
  statusesToSave,
  statusListBlank,
  templateNameTaken,
  type StatusPlace,
} from "@/lib/statusEditor";
import { statusPlaces, TASK_APPLY, taskMutation } from "@/lib/taskMutations";
import { isBuiltinStatus, isLockedStatus, normalizeStatusList, STATUS_GROUPS, statusGroupOf, type Status, type StatusGroup } from "@/lib/tasks";
import type { Mutation } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import { TEAM_COLORS } from "@/ui/palette";
import type { SedState, UiState } from "@/ui/shell/viewModel";

type Ev = { stopPropagation?: () => void } | undefined;

type Acts = { getUi: () => UiState; setUi: (patch: Partial<UiState>) => void; mutate: (m: Mutation<Snapshot>) => void };

/** The editor's starting state for `place` (the SpaceMenu item). */
export function openStatusEditor(s: Snapshot, place: StatusPlace): SedState {
  const start = statusEditorStart(statusPlaces(s), place);
  return { place, ...start, kept: null, tplOpen: false, tplDel: "", tplName: null, addG: null, nn: "", nc: "", cp: null, base: baseOf(start) };
}

const baseOf = (x: { custom: boolean; list: Status[] }) => JSON.stringify([x.custom, x.list]);

/** Whether the open editor holds changes (drafts.js tracks `sed` like the Create task draft). */
export const sedDirty = (sed: SedState | null) => !!sed && (baseOf(sed) !== sed.base || !!sed.nn.trim());

/** Where the colour popover opens: under the swatch, or above it near the bottom (`hN`, TMB:10574). */
function popoverAt(e: MouseEvent, width: number, height: number) {
  const el = e.currentTarget as HTMLElement;
  const root = el.closest("[data-zt-root]") ?? document.body;
  const r = el.getBoundingClientRect();
  const o = root.getBoundingClientRect();
  let top = r.bottom - o.top + 4;
  if (top + height > (window.innerHeight || 900) - 10) top = r.top - o.top - 4 - height;
  return { left: Math.max(8, Math.min(r.left - o.left, (window.innerWidth || 1440) - width - 8)), top: Math.max(8, top) };
}

export function statusEditorValues(s: Snapshot, ui: UiState, act: Acts) {
  const at = ui.sed;
  if (!at) return { open: false as const };
  /** Changes the working copy (`Pa`). */
  const edit = (fn: (x: SedState) => void) => {
    const cur = act.getUi().sed;
    if (!cur) return;
    const next: SedState = { ...cur, list: cur.list.map((x) => ({ ...x })) };
    fn(next);
    act.setUi({ sed: next });
  };
  const places = statusPlaces(s);
  const place = at.place;
  const name =
    place.type === "workspace"
      ? ""
      : place.type === "space"
      ? (s.spaces.find((x) => x.id === place.id)?.name ?? "")
      : place.type === "folder"
        ? (s.folders.find((x) => x.id === place.id)?.name ?? "")
        : (s.projects.find((x) => x.id === place.id)?.name ?? "");
  const inherit = !at.custom;
  const parent = inheritsFrom(places, place);
  const parentName = parent?.type ?? "";
  const saved = s.wsSettings.statusTemplates;
  const templates = [...saved, ...BUILTIN_TEMPLATES];
  const template = inherit ? undefined : matchTemplate(templates, at.list);
  const tplName = at.tplName?.trim() ?? "";
  const tplTaken = !!tplName && templateNameTaken(saved, tplName);
  const setArgs = (x: SedState) => ({ placeType: place.type, placeId: place.id, statuses: statusesToSave(x.list, !x.custom) });
  // Tasks Apply would send back to To Do: their status isn't in the new list.
  const after = sedDirty(at) ? TASK_APPLY["statuses.set"](s, setArgs(at)).tasks : s.tasks;
  const moved = Object.values(s.tasks).filter((t) => after[t.id].status !== t.status).length;
  const saveTemplate = () => {
    const cur = act.getUi().sed;
    const name = cur?.tplName?.trim();
    if (!cur || !name || statusListBlank(cur.list) || templateNameTaken(saved, name)) return;
    act.mutate(taskMutation("statusTemplate.save", { id: createId(), name, statuses: statusesToSave(cur.list, false)! }));
    edit((x) => void (x.tplName = null));
  };
  const di = at.cp;
  const cpColor = di ? (di.ix === "new" ? newStatusColor(at.list, at.nc) : (at.list[di.ix]?.color ?? "")) : "";
  const setColor = (hex: string, close: boolean) =>
    edit((x) => {
      const cp = x.cp;
      if (!cp) return;
      if (cp.ix === "new") x.nc = hex;
      else if (x.list[cp.ix]) x.list[cp.ix].color = hex;
      if (close) x.cp = null;
    });
  const openColor = (ix: number | "new") => (e: MouseEvent) => {
    e.stopPropagation();
    const cur = act.getUi().sed;
    if (cur?.cp && cur.cp.ix === ix) return edit((x) => void (x.cp = null));
    const p = popoverAt(e, 232, 170);
    edit((x) => void (x.cp = { ix, left: p.left, top: p.top }));
  };
  const setAdd = (g: StatusGroup | null) =>
    edit((x) => {
      x.addG = g;
      x.nn = "";
      x.nc = "";
      if (x.cp?.ix === "new") x.cp = null;
    });
  const add = () =>
    edit((x) => {
      const nn = x.nn.trim();
      if (!nn) return;
      x.list = addStatus(x.list, { id: createId(), name: nn, color: newStatusColor(x.list, x.nc) }, x.addG);
      x.nn = "";
      x.nc = "";
      // Done: the row closes (its "Add status" button shows again).
      x.addG = null;
    });
  const reorder = (from: string, to: string) =>
    edit((x) => {
      const next = moveStatus(x.list, from, to);
      if (!next) return;
      x.list = next;
      x.cp = null;
    });
  const blank = statusListBlank(at.list);
  const nnOk = !!at.nn.trim();
  const swatches = Object.entries(TEAM_COLORS).map(([key, c]) => {
    const hex = c[2];
    const on = !!cpColor && hex.toLowerCase() === cpColor.toLowerCase();
    return {
      id: key,
      name: key.charAt(0).toUpperCase() + key.slice(1),
      hex,
      on,
      onStr: on ? ("true" as const) : ("false" as const),
      ring: on ? hex : "transparent",
      pick: (e?: Ev) => {
        e?.stopPropagation?.();
        setColor(hex, true);
      },
    };
  });
  return {
    open: true as const,
    title: `Edit ${name || "workspace"} statuses`,
    inherit,
    // The workspace list (Settings → Tasks) has nothing to inherit from.
    canInherit: !!parent,
    parentName,
    openParent: () => parent && act.setUi({ sed: openStatusEditor(s, parent) }),
    useInherited: () =>
      edit((x) => {
        if (!x.custom) return;
        Object.assign(x, { kept: x.list, list: normalizeStatusList(inheritedStatuses(places, place)), custom: false, addG: null, nn: "", nc: "", cp: null, tplName: null });
      }),
    useCustom: () =>
      edit((x) => {
        if (x.custom) return;
        x.list = x.kept ?? x.list;
        x.custom = true;
      }),
    tplOpen: at.tplOpen,
    tplLabel: inherit ? "Select a template..." : (template?.name ?? "Custom"),
    toggleTpl: () =>
      edit((x) => {
        x.tplOpen = !x.tplOpen;
        x.tplDel = "";
      }),
    tplKey: (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !act.getUi().sed?.tplOpen) return;
      e.preventDefault();
      e.stopPropagation();
      edit((x) => void (x.tplOpen = false));
    },
    templates: templates.map((t) => ({
      id: t.id,
      name: t.name,
      colors: t.statuses.map((x) => x.color),
      on: t === template,
      canDel: saved.includes(t),
      confirmDel: at.tplDel === t.id,
      pick: () =>
        edit((x) => {
          Object.assign(x, { list: applyTemplate(t.statuses, statusEditorStart(places, place).list), custom: true, tplOpen: false, tplDel: "", addG: null, nn: "", nc: "", cp: null });
        }),
      remove: () => {
        if (act.getUi().sed?.tplDel !== t.id) return edit((x) => void (x.tplDel = t.id));
        act.mutate(taskMutation("statusTemplate.delete", { id: t.id }));
        edit((x) => void (x.tplDel = ""));
      },
    })),
    movedNote: moved ? `${moved} task${moved === 1 ? " is in a status" : "s are in statuses"} this list doesn't have, and will move to ${at.list.find((x) => x.id === "todo")?.name || "To Do"}.` : "",
    naming: at.tplName !== null,
    tplName: at.tplName ?? "",
    tplError: tplTaken ? "There is already a template with this name." : "",
    tplSaveOff: !tplName || tplTaken || statusListBlank(at.list),
    openTplName: () => edit((x) => void (x.tplName = "")),
    closeTplName: () => edit((x) => void (x.tplName = null)),
    setTplName: (e: ChangeEvent<HTMLInputElement>) => {
      const v = e.target.value;
      edit((x) => void (x.tplName = v));
    },
    tplNameKey: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") saveTemplate();
      else edit((x) => void (x.tplName = null));
    },
    saveTemplate,
    note: statusEditorNote(place.type, name),
    // One section per category, in list order.
    groups: STATUS_GROUPS.map((g) => {
      const rows = at.list.flatMap((o, i) => {
        if (statusGroupOf(o) !== g.id) return [];
        const locked = isLockedStatus(o.id);
        return [
          {
            id: o.id,
            sortId: locked || inherit ? undefined : o.id,
            name: o.name,
            color: o.color,
            canMove: !locked && !inherit,
            canDel: !locked && !inherit && !isBuiltinStatus(o.id),
            locked,
            lockTitle: o.id === "todo" ? "Always first: new tasks start here" : "Always last: a task here is closed",
            cycle: openColor(i),
            colRing: di && di.ix === i ? "#0091FF" : "#E5E7EB",
            rename: (e: ChangeEvent<HTMLInputElement>) => {
              const v = e.target.value;
              edit((x) => {
                x.list[i].name = v;
              });
            },
            remove: () =>
              edit((x) => {
                x.list.splice(i, 1);
                x.cp = null;
              }),
          },
        ];
      });
      return {
        id: g.id,
        label: g.label,
        tip: g.tip,
        rows,
        canAdd: g.canAdd && !inherit,
        adding: at.addG === g.id,
        sortOff: rows.filter((r) => r.canMove).length < 2,
        reorder,
        openAdd: (e?: Ev) => {
          e?.stopPropagation?.();
          setAdd(g.id);
        },
      };
    }),
    closeAdd: () => setAdd(null),
    newColor: newStatusColor(at.list, at.nc),
    newColRing: di && di.ix === "new" ? "#0091FF" : "#E5E7EB",
    openNewColor: openColor("new"),
    cpOpen: !!di,
    cpLeft: di ? `${di.left}px` : "0px",
    cpTop: di ? `${di.top}px` : "0px",
    cpHex: /^#[0-9a-f]{6}$/i.test(cpColor) ? cpColor : "#6B7280",
    cpIsCustom: !!cpColor && !Object.values(TEAM_COLORS).some((c) => c[2].toLowerCase() === cpColor.toLowerCase()),
    cpSw: swatches,
    cpCustom: (e: ChangeEvent<HTMLInputElement>) => setColor(e.target.value, false),
    cpClose: (e?: Ev) => {
      e?.stopPropagation?.();
      edit((x) => void (x.cp = null));
    },
    newName: at.nn,
    setNew: (e: ChangeEvent<HTMLInputElement>) => {
      const v = e.target.value;
      edit((x) => void (x.nn = v));
    },
    newKey: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        add();
      } else if (e.key === "Escape" && !act.getUi().sed?.cp) {
        // Esc closes the add row first (the dialog stays open).
        e.preventDefault();
        e.stopPropagation();
        setAdd(null);
      }
    },
    add,
    addOff: !nnOk,
    addBg: nnOk ? "#0070C9" : "#99C9F0",
    addCur: nnOk ? "pointer" : "default",
    saveOff: blank,
    saveBg: blank ? "#99C9F0" : "#0070C9",
    saveCur: blank ? "default" : "pointer",
    save: () => {
      const cur = act.getUi().sed;
      if (!cur || statusListBlank(cur.list)) return;
      act.mutate(taskMutation("statuses.set", setArgs(cur)));
      act.setUi({ sed: null });
    },
    close: (e?: Ev) => {
      e?.stopPropagation?.();
      act.setUi({ sed: null });
    },
  };
}

export type SedVals = Extract<ReturnType<typeof statusEditorValues>, { open: true }>;
