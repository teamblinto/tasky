// The status editor's rules (StatusEditorDialog, TMB:11729-12175 and the
// SpaceMenu "statuses" item, TMB:11299-11318): where a place's list starts
// from, what it falls back to, adding and reordering inside a category, and
// what Save sends. Pure; the save itself is the `statuses.set` mutation.
import { createId } from "./ids.ts";
import {
  DEFAULT_STATUSES,
  isLockedStatus,
  normalizeStatusList,
  STATUS_GROUPS,
  statusGroupOf,
  type Status,
  type StatusGroup,
  type StatusPlaces,
  type StatusTemplate,
} from "./tasks.ts";

/** The place whose list is edited: the workspace (Settings → Tasks, id ""), a space, a folder or a project (the prototype's `k`: gl / sp / fd / pj). */
export type StatusPlace = { type: "workspace" | "space" | "folder" | "project"; id: string };

/** New statuses' colours, in turn (`wN`). */
export const NEW_STATUS_COLORS = ["#9CA3AF", "#0091FF", "#F59E0B", "#EF4444", "#22C55E", "#A855F7", "#EC4899", "#14B8A6"] as const;

const workspaceList = (p: StatusPlaces) => p.workspaceStatuses ?? DEFAULT_STATUSES;

function lookup(p: StatusPlaces, place: StatusPlace) {
  if (place.type === "workspace") return { own: workspaceList(p), space: undefined, folder: undefined };
  if (place.type === "space") return { own: p.spaces.find((s) => s.id === place.id)?.statuses ?? null, space: p.spaces.find((s) => s.id === place.id), folder: undefined };
  if (place.type === "folder") {
    const folder = p.folders.find((f) => f.id === place.id);
    return { own: folder?.statuses ?? null, space: p.spaces.find((s) => s.id === folder?.spaceId), folder: undefined };
  }
  const project = p.projects.find((x) => x.id === place.id);
  const folder = project?.folderId ? p.folders.find((f) => f.id === project.folderId && f.spaceId === project.spaceId) : undefined;
  return { own: project?.statuses ?? null, space: p.spaces.find((s) => s.id === project?.spaceId), folder };
}

/** What the place falls back to: the folder's list, the space's, or the workspace's (`DfParent`). */
export function inheritedStatuses(p: StatusPlaces, place: StatusPlace): Status[] {
  if (place.type === "workspace") return DEFAULT_STATUSES;
  if (place.type === "space") return workspaceList(p);
  const { space, folder } = lookup(p, place);
  return (place.type === "project" && folder?.statuses) || space?.statuses || workspaceList(p);
}

/** The list the editor opens on: the place's own, else what it inherits (`custom`: it has its own). */
export function statusEditorStart(p: StatusPlaces, place: StatusPlace): { custom: boolean; list: Status[] } {
  const own = lookup(p, place).own;
  return { custom: !!own, list: normalizeStatusList(own ?? inheritedStatuses(p, place)) };
}

/** The place `place` inherits from: a project's folder or space, a folder's space, a space's workspace; null for the workspace. */
export function inheritsFrom(p: StatusPlaces, place: StatusPlace): StatusPlace | null {
  if (place.type === "workspace") return null;
  if (place.type === "space") return { type: "workspace", id: "" };
  const { space, folder } = lookup(p, place);
  return folder ? { type: "folder", id: folder.id } : { type: "space", id: space?.id ?? "" };
}

/** The colour a new status gets: the one picked, else the next in turn (`Mh`). */
export const newStatusColor = (list: readonly Status[], picked?: string) => picked || NEW_STATUS_COLORS[(list.length + 4) % NEW_STATUS_COLORS.length];

/** Adds a status at the end of its category (never Done: Complete stays alone there) (`DN`). */
export function addStatus(list: readonly Status[], status: { id: string; name: string; color: string }, group: StatusGroup | null): Status[] {
  const name = status.name.trim();
  if (!name) return [...list];
  const g: StatusGroup = group && group !== "closed" ? group : "active";
  const rank = (x: StatusGroup) => STATUS_GROUPS.findIndex((s) => s.id === x);
  let at = -1;
  list.forEach((s, i) => {
    if (rank(statusGroupOf(s)) <= rank(g)) at = i;
  });
  const out = [...list];
  out.splice(at + 1, 0, { id: status.id, name, color: status.color, group: g });
  return out;
}

/** Moves `from` to where `to` is, within one category, never a locked status (`Rh`); null when not allowed. */
export function moveStatus(list: readonly Status[], from: string, to: string): Status[] | null {
  const a = list.findIndex((s) => s.id === from);
  const b = list.findIndex((s) => s.id === to);
  if (a < 0 || b < 0 || a === b || isLockedStatus(from) || isLockedStatus(to) || statusGroupOf(list[a]) !== statusGroupOf(list[b])) return null;
  const out = [...list];
  out.splice(b, 0, out.splice(a, 1)[0]);
  return out;
}

/** Save is off while any name is blank. */
export const statusListBlank = (list: readonly Status[]) => list.some((s) => !(s.name || "").trim());

/** What Save stores: names trimmed, categories explicit, sorted; null to inherit. */
export function statusesToSave(list: readonly Status[], inherit: boolean): Status[] | null {
  if (inherit) return null;
  return normalizeStatusList(list.map((s) => ({ id: s.id, name: s.name.trim(), color: s.color, group: statusGroupOf(s) })));
}

/** The info note (`TN.note`). `name` is the space's, folder's or project's. */
export function statusEditorNote(type: StatusPlace["type"], name: string): string {
  const first =
    type === "workspace"
      ? "Every space, folder and project uses these statuses, unless it sets its own."
      : type === "space"
        ? `Every project in ${name || "this space"} uses these statuses, unless a folder or project sets its own.`
        : type === "folder"
          ? `Every project in ${name || "this folder"} uses these statuses, unless a project sets its own.`
          : `Statuses for ${name}.`;
  return `${first} Tasks move from Not started through Active to Done: a task in Complete is done. Drag to change the order within a group.`;
}

const TODO = DEFAULT_STATUSES[0];
const DONE = DEFAULT_STATUSES[4];
const make = (id: string, name: string, color: string, group: StatusGroup = "active"): Status => ({ id, name, color, group });

/** The templates every workspace has. Saved ones are in its settings (`statusTemplates`). */
export const BUILTIN_TEMPLATES: StatusTemplate[] = [
  { id: "tpl-standard", name: "Standard", statuses: DEFAULT_STATUSES },
  { id: "tpl-simple", name: "Simple", statuses: [TODO, DEFAULT_STATUSES[1], DONE] },
  {
    id: "tpl-content",
    name: "Content",
    statuses: [TODO, make("tpl-ideas", "Ideas", "#A855F7", "notstarted"), make("tpl-writing", "Writing", "#0091FF"), make("tpl-editing", "Editing", "#F59E0B"), make("tpl-scheduled", "Scheduled", "#14B8A6"), DONE],
  },
  {
    id: "tpl-development",
    name: "Development",
    statuses: [
      TODO,
      make("tpl-backlog", "Backlog", "#6B7280", "notstarted"),
      DEFAULT_STATUSES[1],
      make("tpl-code-review", "Code Review", "#F59E0B"),
      make("tpl-testing", "Testing", "#A855F7"),
      DEFAULT_STATUSES[3],
      DONE,
    ],
  },
  {
    id: "tpl-workflow",
    name: "Workflow",
    statuses: [TODO, make("tpl-plan", "Plan", "#A855F7"), DEFAULT_STATUSES[1], DEFAULT_STATUSES[2], DEFAULT_STATUSES[3], DONE],
  },
];

const nameKey = (name: string) => name.trim().toLowerCase();

/** Whether a template's name is taken, by a built-in one too. */
export const templateNameTaken = (saved: readonly StatusTemplate[], name: string) => [...saved, ...BUILTIN_TEMPLATES].some((t) => nameKey(t.name) === nameKey(name));

/**
 * A template's list for a place whose tasks use `current`: a status the place
 * already has by name keeps its id, so its tasks stay in it.
 */
export function applyTemplate(template: readonly Status[], current: readonly Status[]): Status[] {
  const used = new Set<string>();
  const kept = template.map((t) => {
    if (isLockedStatus(t.id)) return t.id;
    // A built-in id has a fixed category, so it can only stand for a status in that one.
    const same = current.find((c) => !isLockedStatus(c.id) && !used.has(c.id) && nameKey(c.name) === nameKey(t.name) && statusGroupOf({ ...t, id: c.id }) === statusGroupOf(t));
    if (same) used.add(same.id);
    return same?.id;
  });
  return normalizeStatusList(
    template.map((t, i) => {
      let id = kept[i] ?? t.id;
      if (!kept[i]) {
        if (used.has(id)) id = createId();
        used.add(id);
      }
      return { id, name: t.name, color: t.color, group: statusGroupOf(t) };
    }),
  );
}

/** The template a list is the same as (names, colours and categories, in order), if any. */
export function matchTemplate(templates: readonly StatusTemplate[], list: readonly Status[]): StatusTemplate | undefined {
  const key = (l: readonly Status[]) => JSON.stringify(normalizeStatusList([...l]).map((s) => [nameKey(s.name), s.color.toLowerCase(), s.group]));
  const k = key(list);
  return templates.find((t) => key(t.statuses) === k);
}
