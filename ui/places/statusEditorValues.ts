// StatusEditorDialog's view values (`sed` → `TN`, TMB:11729-12175), opened
// from SpaceMenu's "Edit task statuses" (TMB:11299-11318) for a space, a
// folder or a project. The working copy lives in UI state; Save sends one
// `statuses.set` (server/tasks.ts), which also moves tasks whose status left
// the list back to To Do (TMB:~12140-12152). A project's AI workflow is edited
// here too; with it on, Save sends one `workflow.save` (server/workflow.ts).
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
import { defaultStages, REPO_URL, type StageMode, type Workflow, type WorkflowStage } from "@/lib/workflow";
import { TEAM_COLORS } from "@/ui/palette";
import { isActiveRun } from "@/ui/runs/runValues";
import { postMutation } from "@/ui/settings/SettingsDialog";
import type { SedState, SedWorkflow, UiState } from "@/ui/shell/viewModel";

type Ev = { stopPropagation?: () => void } | undefined;

type Acts = { workspaceSlug: string; getUi: () => UiState; setUi: (patch: Partial<UiState>) => void; mutate: (m: Mutation<Snapshot>) => void };

/** The editor's starting state for `place` (the SpaceMenu item). `turnOn`: with a project's workflow switched on once it loads. */
export function openStatusEditor(s: Snapshot, place: StatusPlace, { turnOn = false } = {}): SedState {
  const start = statusEditorStart(statusPlaces(s), place);
  const wf: SedWorkflow | null =
    place.type === "project"
      ? { load: "loading", behind: false, enabled: false, wasOn: false, project: { ...NEW_PROJECT }, stopped: null, guest: false, stages: {}, open: null, wasInherited: false, copyOpen: false, copying: "", gen: 0, saving: false, error: "", turnOn }
      : null;
  return { place, ...start, kept: null, tplOpen: false, tplDel: "", tplName: null, addG: null, nn: "", nc: "", cp: null, wf, base: baseOf({ ...start, wf }) };
}

const NEW_PROJECT: Workflow["project"] = { instruction: "", model: null, dailyRunLimit: 20, shell: false, network: "open", repoUrl: null };

/** A status's stage as it is shown and saved: manual when it has none, and always for To Do and Complete. */
function stageOf(stages: Record<string, WorkflowStage>, statusId: string): WorkflowStage {
  const x = stages[statusId];
  const { turns, minutes, usd } = x?.limits ?? {};
  const mode = isLockedStatus(statusId) ? "manual" : (x?.mode ?? "manual");
  return {
    statusId,
    mode,
    instruction: x?.instruction ?? "",
    approveBefore: x?.approveBefore ?? false,
    approveAfter: x?.approveAfter ?? false,
    model: x?.model ?? null,
    limits: { turns, minutes, usd },
    // Only Claude's stages have the field: a hidden step would refuse the save without showing why.
    repoStep: mode === "ai" ? (x?.repoStep ?? null) : null,
  };
}

/** Whether Apply saves the workflow too, not only the list. */
const savesWorkflow = (wf: SedWorkflow | null): wf is SedWorkflow => !!wf && (wf.enabled || wf.wasOn);

/** Apply waits: the workflow isn't known yet, a copy or a save is under way, or it is on beside "Inherit". */
const applyWaits = ({ custom, wf }: SedState) => !!wf && (wf.load !== "ready" || wf.saving || !!wf.copying || (wf.enabled && !custom));

const baseOf = ({ custom, list, wf }: { custom: boolean; list: Status[]; wf: SedWorkflow | null }) =>
  JSON.stringify([custom, list, savesWorkflow(wf) ? [wf.enabled, wf.project, list.map((s) => stageOf(wf.stages, s.id))] : null]);

/** So a request that hangs can't hold the editor. */
const TIMEOUT_MS = 30_000;

async function fetchWorkflow(slug: string, projectId: string): Promise<{ workflow: Workflow | null; guest?: boolean } | null> {
  try {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/workflow`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? ((await res.json()) as { workflow: Workflow | null; guest?: boolean }) : null;
  } catch {
    return null;
  }
}

/** The editor still open on `projectId`, changed by `fn`; nothing when it has closed meanwhile. */
function patchOpen(act: Pick<Acts, "getUi" | "setUi">, projectId: string, fn: (cur: SedState, wf: SedWorkflow) => Partial<SedState>) {
  const cur = act.getUi().sed;
  if (cur?.wf && cur.place.id === projectId) act.setUi({ sed: { ...cur, ...fn(cur, cur.wf) } });
}

/** The switch turned on: a workflow keeps its own list, so an inherited one is taken. */
function switchOn(x: SedState, w: SedWorkflow) {
  w.enabled = true;
  if (x.custom) return;
  Object.assign(x, { list: x.kept ?? x.list, custom: true });
  w.wasInherited = true;
}

/** Reads the open project's workflow into the editor. */
export async function loadWorkflow(act: Pick<Acts, "workspaceSlug" | "getUi" | "setUi">, projectId: string): Promise<void> {
  patchOpen(act, projectId, (_, wf) => ({ wf: { ...wf, load: "loading", behind: false } }));
  const res = await fetchWorkflow(act.workspaceSlug, projectId);
  patchOpen(act, projectId, (cur, wf) => {
    if (wf.load !== "loading") return {};
    if (!res) return { wf: { ...wf, load: "error" } };
    const w = res.workflow;
    const loaded: SedWorkflow = {
      ...wf,
      load: "ready",
      enabled: !!w?.enabled,
      wasOn: !!w?.enabled,
      project: w?.project ?? wf.project,
      stopped: w?.repoStopped ?? null,
      guest: !!res.guest,
      stages: Object.fromEntries((w?.stages ?? []).map((x) => [x.statusId, x])),
    };
    // The list may have been edited while this loaded: the base keeps the list as it opened.
    const [custom, list] = JSON.parse(cur.base) as [boolean, Status[]];
    if (!loaded.enabled) {
      const base = baseOf({ custom, list, wf: loaded });
      if (!wf.turnOn) return { wf: loaded, base };
      const next = { ...cur };
      const on = { ...loaded, turnOn: false };
      switchOn(next, on);
      return { ...next, wf: on, base };
    }
    // On means the project has its own list. Opened as inheriting, the list here is behind: read it again first.
    if (!custom) return { wf: { ...wf, load: "error", behind: true } };
    // "Inherit" clicked while this loaded is taken back.
    return { wf: loaded, base: baseOf({ custom, list, wf: loaded }), ...(cur.custom ? {} : { custom: true, list: cur.kept ?? list }) };
  });
}

const SAVE_ERRORS: Record<string, string> = {
  runner_off: "The AI runner isn't connected, so a stage can't be changed to AI.",
  workflow_on: "Turn the workflow off before inheriting statuses.",
  invalid: "Couldn't save: check that the limits and runs per day are within range.",
  too_large: "Couldn't save: the instructions are too long together. Shorten some of them.",
  guest_access: "A guest can open this project. Remove their access before using a repository.",
  repo_in_use: "Another project already uses this repository. It may be in the trash or in another workspace.",
  repo_merging: "A change is being merged. Wait until it is live before changing the repository.",
  repo_stages: "A repository needs one stage that changes code, a review stage after it, Complete right after that, and Blocked off the path.",
  network: "Couldn't reach the server. Press Apply changes again: that is safe even if the first try got through.",
};

/** Apply with a workflow: waits for the server, and keeps the dialog open with its error. */
async function saveWorkflow(act: Acts, cur: SedState, wf: SedWorkflow): Promise<boolean> {
  const projectId = cur.place.id;
  const repoUrl = wf.project.repoUrl?.trim() || null;
  if (repoUrl && !REPO_URL.test(repoUrl)) {
    patchOpen(act, projectId, (_, w) => ({ wf: { ...w, error: "The repository must be written as https://github.com/owner/name." } }));
    return false;
  }
  patchOpen(act, projectId, (_, w) => ({ wf: { ...w, saving: true, error: "" } }));
  const send = (name: string, args: unknown) => postMutation(act.workspaceSlug, name, args, AbortSignal.timeout(TIMEOUT_MS));
  let res = await send("workflow.save", {
    projectId,
    enabled: wf.enabled,
    statuses: statusesToSave(cur.list, false)!,
    project: { ...wf.project, repoUrl, shell: !!repoUrl && wf.project.shell },
    stages: cur.list.map((x) => ({ ...stageOf(wf.stages, x.id), ...(!repoUrl && { repoStep: null }) })),
  });
  // Turned off and back to inheriting: the server only takes that once it is off.
  const inheriting = res.ok && !wf.enabled && !cur.custom;
  if (inheriting) res = await send("statuses.set", { placeType: "project", placeId: projectId, statuses: null });
  if (!res.ok) {
    const error = inheriting
      ? "The workflow was turned off and saved, but setting the project back to inheriting wasn't confirmed. Press Apply changes to try again."
      : (SAVE_ERRORS[res.error] ?? "Couldn't save the workflow. Try again.");
    patchOpen(act, projectId, (_, w) => ({ wf: { ...w, saving: false, error } }));
    return false;
  }
  if (act.getUi().sed?.place.id === projectId) act.setUi({ sed: null });
  return true;
}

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
    const next: SedState = { ...cur, list: cur.list.map((x) => ({ ...x })), wf: cur.wf && { ...cur.wf } };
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
  // workflow.save cancels the project's runs in every status that isn't an AI stage, all of them
  // when the repository changes, and a status's runs when its repository step does.
  const before = (JSON.parse(at.base) as [boolean, Status[], null | [boolean, Workflow["project"], WorkflowStage[]]])[2];
  const address = (url: string | null) => url?.trim().toLowerCase() || null;
  const changed = (wf: SedWorkflow, statusId: string) =>
    !!before &&
    (address(before[1].repoUrl) !== address(wf.project.repoUrl) ||
      (before[2].find((x) => x.statusId === statusId)?.repoStep ?? null) !== (address(wf.project.repoUrl) ? stageOf(wf.stages, statusId).repoStep : null));
  const closes = !!before && savesWorkflow(at.wf) && !!address(before[1].repoUrl) && address(before[1].repoUrl) !== address(at.wf.project.repoUrl);
  const stops = (t: Snapshot["tasks"][string]) =>
    savesWorkflow(at.wf) && t.projectId === place.id && (!(at.wf.enabled && stageOf(at.wf.stages, t.status).mode === "ai") || changed(at.wf, t.status));
  const cancels = Object.values(s.tasks).some((t) => isActiveRun(t.run) && (after[t.id].status !== t.status || stops(t)));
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
  const inheritList = (x: SedState) =>
    Object.assign(x, { kept: x.list, list: normalizeStatusList(inheritedStatuses(places, place)), custom: false, addG: null, nn: "", nc: "", cp: null, tplName: null });
  const blank = statusListBlank(at.list);
  const saveOff = blank || applyWaits(at);
  const aiReady = s.aiRunner !== null;
  const wfOn = at.wf?.load === "ready" && at.wf.enabled;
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
  /** Changes the workflow part. */
  const editWf = (fn: (wf: SedWorkflow, x: SedState) => void) => edit((x) => void (x.wf && fn(x.wf, x)));
  const stageValues = (statusId: string) => {
    const value = stageOf(at.wf!.stages, statusId);
    const locked = isLockedStatus(statusId);
    return {
      value,
      repo: !!at.wf!.project.repoUrl,
      canOpen: !locked,
      open: !locked && at.wf!.open === statusId,
      toggle: () => editWf((wf) => void (wf.open = wf.open === statusId ? null : statusId)),
      set: (patch: Partial<WorkflowStage>) => editWf((wf) => void (wf.stages = { ...wf.stages, [statusId]: { ...stageOf(wf.stages, statusId), ...patch } })),
    };
  };
  /** Turns it on with these stages: a template's, or another project's. */
  const fill = (wf: SedWorkflow, x: SedState, list: Status[], stages: WorkflowStage[]) => {
    Object.assign(x, { list, custom: true, addG: null, nn: "", nc: "", cp: null });
    Object.assign(wf, { stages: Object.fromEntries(stages.map((y) => [y.statusId, y])), open: null, gen: wf.gen + 1, copyOpen: false, copying: "", error: "" });
  };
  const applyToPlace = (list: readonly Status[]) => applyTemplate(list, statusEditorStart(places, place).list);
  /** What a copy replaces: when it changes while the copy loads, the copy is dropped. */
  const replaced = (x: SedState) => JSON.stringify([x.custom, x.list, x.nn, x.wf?.project, x.wf?.stages]);
  const copyFrom = async (sourceId: string) => {
    const before = replaced(act.getUi().sed!);
    editWf((wf) => void Object.assign(wf, { copyOpen: false, copying: sourceId, error: "" }));
    const res = await fetchWorkflow(act.workspaceSlug, sourceId);
    patchOpen(act, place.id, (cur, was) => {
      // Turned off, reopened or another project picked meanwhile.
      if (was.copying !== sourceId) return {};
      if (replaced(cur) !== before) return { wf: { ...was, copying: "", error: "Not copied: the editor changed while it loaded. Pick the project again." } };
      const from = res?.workflow;
      if (!from) return { wf: { ...was, copying: "", error: "Couldn't copy that workflow. Try again." } };
      const x = { ...cur };
      // The repository is this project's: no other may have it.
      const wf = { ...was, copying: "", project: { ...from.project, shell: was.project.shell, repoUrl: was.project.repoUrl } };
      // By position, as the template's stages: applyTemplate keeps the order but not always the ids.
      const source = statusEditorStart(places, { type: "project", id: sourceId }).list;
      const list = applyToPlace(source);
      const byId = Object.fromEntries(from.stages.map((y) => [y.statusId, y]));
      const stages = list.map((y, i) => {
        const stage = stageOf(byId, source[i].id);
        return { ...stage, statusId: y.id, mode: stage.mode === "ai" && !aiReady ? ("manual" as StageMode) : stage.mode };
      });
      fill(wf, x, list, stages);
      return { ...x, wf };
    });
  };
  // The list has caught up since the editor opened as inheriting: Try again starts over on the new one.
  const caughtUp = () => !(JSON.parse(at.base) as [boolean])[0] && statusEditorStart(places, place).custom;
  const wf = at.wf && {
    load: at.wf.load,
    reloads: at.wf.load === "error" && (at.wf.behind || caughtUp()),
    retry: () => {
      if (caughtUp()) act.setUi({ sed: openStatusEditor(s, place, { turnOn: at.wf!.turnOn }) });
      void loadWorkflow(act, place.id);
    },
    on: at.wf.enabled,
    toggle: () =>
      editWf((w, x) => {
        w.error = "";
        w.copying = "";
        if (!w.enabled) return switchOn(x, w);
        w.enabled = false;
        // Turning it off before saving undoes taking its own list.
        if (w.wasInherited && !w.wasOn) {
          inheritList(x);
          w.wasInherited = false;
        }
      }),
    aiOff: !aiReady,
    useTemplate: Object.keys(at.wf.stages).length
      ? null
      : () =>
          editWf((w, x) => {
            const list = applyToPlace(BUILTIN_TEMPLATES.find((t) => t.id === "tpl-workflow")!.statuses);
            fill(w, x, list, defaultStages(list, aiReady));
          }),
    copyOpen: at.wf.copyOpen,
    copying: !!at.wf.copying,
    toggleCopy: () => editWf((w) => void (w.copyOpen = !w.copyOpen)),
    // The snapshot lists only projects this person sees; owners and managers manage those.
    sources: s.projects.filter((p) => p.id !== place.id && p.workflow?.enabled).map((p) => ({ id: p.id, name: p.name, pick: () => copyFrom(p.id) })),
    open: at.wf.open,
    gen: at.wf.gen,
    project: at.wf.project,
    stopped: at.wf.stopped,
    guest: at.wf.guest,
    /** At once, not with Apply. */
    resume: async () => {
      const res = await postMutation(act.workspaceSlug, "workflow.resume", { projectId: place.id }, AbortSignal.timeout(TIMEOUT_MS));
      patchOpen(act, place.id, (_, w) => ({ wf: res.ok ? { ...w, stopped: null, error: "" } : { ...w, error: "Couldn't resume. Try again." } }));
    },
    setProject: (patch: Partial<Workflow["project"]>) => editWf((w) => void (w.project = { ...w.project, ...patch })),
    saving: at.wf.saving,
    error: at.wf.error,
  };
  return {
    wf,
    open: true as const,
    title: `Edit ${name || "workspace"} statuses`,
    inherit,
    // The workspace list (Settings → Tasks) has nothing to inherit from.
    canInherit: !!parent,
    parentName,
    openParent: () => parent && act.setUi({ sed: openStatusEditor(s, parent) }),
    useInherited: () =>
      edit((x) => {
        if (x.custom && !x.wf?.enabled) inheritList(x);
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
    movedNote: [
      moved ? `${moved} task${moved === 1 ? " is in a status" : "s are in statuses"} this list doesn't have, and will move to ${at.list.find((x) => x.id === "todo")?.name || "To Do"}.` : "",
      cancels ? "Claude's unfinished work in the changed stages will be cancelled." : "",
      closes ? "The pull requests Claude opened for this project's tasks will be closed." : "",
    ]
      .filter(Boolean)
      .join(" "),
    naming: at.tplName !== null,
    tplName: at.tplName ?? "",
    tplError: tplTaken ? "There is already a template with this name." : "",
    tplSaveOff: !tplName || tplTaken || statusListBlank(at.list),
    openTplOff: inherit || blank,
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
            stage: wfOn ? stageValues(o.id) : null,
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
    saveOff,
    saveBg: saveOff ? "#99C9F0" : "#0070C9",
    saveCur: saveOff ? "default" : "pointer",
    /** Whether it saved; a workflow's save is waited for. */
    save: (): boolean | Promise<boolean> => {
      const cur = act.getUi().sed;
      if (!cur || statusListBlank(cur.list) || applyWaits(cur)) return false;
      if (savesWorkflow(cur.wf)) return saveWorkflow(act, cur, cur.wf);
      act.mutate(taskMutation("statuses.set", setArgs(cur)));
      act.setUi({ sed: null });
      return true;
    },
    close: (e?: Ev) => {
      e?.stopPropagation?.();
      // Closing now would lose the server's answer.
      if (!act.getUi().sed?.wf?.saving) act.setUi({ sed: null });
    },
  };
}

export type SedVals = Extract<ReturnType<typeof statusEditorValues>, { open: true }>;
