// Spaces, folders, projects, share lists and favourites: each mutation's
// input schema (checked again on the server, server/mutations.ts) and its
// optimistic `apply` on the client's snapshot (R1). Server-owned fields
// (workspace, positions, deleted_*, added_by, grant vs revoke) are not in
// any schema (security.md §8.3); the client mirrors them only to draw the
// optimistic state, and the server's answer wins on the next snapshot.
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import { ID_PATTERN } from "./ids.ts";
import type { Mutation } from "./store.ts";

/** A client-made id for a new row (R3). */
const newId = z.string().regex(ID_PATTERN);
/** A reference to an existing row; the server looks it up (seed ids predate R3). */
const ref = z.string().min(1).max(64);
const name = z.string().trim().min(1).max(200);
const placeType = z.enum(["space", "folder", "project"]);

export const PLACE_SCHEMAS = {
  "space.create": z.object({ id: newId, name }).strict(),
  "space.rename": z.object({ id: ref, name }).strict(),
  "space.delete": z.object({ id: ref }).strict(),
  "folder.create": z.object({ id: newId, spaceId: ref, name }).strict(),
  "folder.rename": z.object({ id: ref, name }).strict(),
  "folder.move": z.object({ id: ref, spaceId: ref }).strict(),
  "folder.delete": z.object({ id: ref }).strict(),
  "project.create": z.object({ id: newId, spaceId: ref, folderId: ref.nullable(), name }).strict(),
  "project.rename": z.object({ id: ref, name }).strict(),
  "project.move": z.object({ id: ref, spaceId: ref, folderId: ref.nullable() }).strict(),
  /** Moves project `from` to where `to` is, in their space (links.js:65-83). */
  "project.reorder": z.object({ from: ref, to: ref }).strict(),
  "project.delete": z.object({ id: ref }).strict(),
  /** A place's whole share lists: guests given it, members and managers taken off it (P:301-319). */
  "access.set": z.object({ placeType, placeId: ref, guests: z.array(ref).max(1000), removed: z.array(ref).max(1000) }).strict(),
  "favorite.add": z.object({ targetType: z.enum(["folder", "project"]), targetId: ref }).strict(),
  "favorite.remove": z.object({ targetType: z.enum(["folder", "project"]), targetId: ref }).strict(),
  /** The caller's place favourites in this order (others keep theirs). */
  "favorite.reorder": z.object({ keys: z.array(z.object({ targetType: z.enum(["folder", "project"]), targetId: ref }).strict()).max(1000) }).strict(),
} as const;

export type PlaceMutationName = keyof typeof PLACE_SCHEMAS;
export type PlaceArgs<N extends PlaceMutationName> = z.infer<(typeof PLACE_SCHEMAS)[N]>;

type S = Snapshot;
const nextPos = (rows: { position: number }[]) => rows.reduce((max, r) => Math.max(max, r.position + 1), 0);
const byPos = <T extends { position: number }>(rows: T[]) => [...rows].sort((a, b) => a.position - b.position);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Copies the share lists of the places `left` onto `onto` (keepInheritedAccess, folders.js:48-60). */
function keepInherited(access: S["placeAccess"], left: { type: "space" | "folder"; id: string }[], onto: { type: "folder" | "project"; id: string }) {
  const add = access
    .filter((a) => left.some((l) => l.type === a.placeType && l.id === a.placeId))
    .filter((a) => !access.some((b) => b.placeType === onto.type && b.placeId === onto.id && b.userId === a.userId))
    .map((a) => ({ ...a, placeType: onto.type, placeId: onto.id }));
  return add.length ? [...access, ...add] : access;
}

/** The project's tasks and notes leave the snapshot's counts with it. */
const dropProjects = (s: S, ids: Set<string>): Partial<S> => ({
  projects: s.projects.filter((p) => !ids.has(p.id)),
  favorites: s.favorites.filter((f) => !(f.targetType === "project" && ids.has(f.targetId))),
  projectStats: Object.fromEntries(Object.entries(s.projectStats).filter(([id]) => !ids.has(id))),
});

/**
 * Optimistic `apply` per mutation. Each returns the snapshot as the server will have it.
 * A create is a no-op when the id is already there: a live refetch can bring it in before our own commit returns.
 */
export const PLACE_APPLY: { [N in PlaceMutationName]: (s: S, a: PlaceArgs<N>) => S } = {
  "space.create": (s, a) => (s.spaces.some((x) => x.id === a.id) ? s : { ...s, spaces: [...s.spaces, { id: a.id, name: a.name, position: nextPos(s.spaces), statuses: null }] }),
  "space.rename": (s, a) => ({ ...s, spaces: s.spaces.map((x) => (x.id === a.id ? { ...x, name: a.name } : x)) }),
  "space.delete": (s, a) => {
    const folders = new Set(s.folders.filter((f) => f.spaceId === a.id).map((f) => f.id));
    const projects = new Set(s.projects.filter((p) => p.spaceId === a.id).map((p) => p.id));
    const next = { ...s, ...dropProjects(s, projects) };
    return {
      ...next,
      spaces: s.spaces.filter((x) => x.id !== a.id),
      folders: s.folders.filter((f) => !folders.has(f.id)),
      favorites: next.favorites.filter((f) => !(f.targetType === "folder" && folders.has(f.targetId))),
    };
  },
  "folder.create": (s, a) =>
    s.folders.some((f) => f.id === a.id)
      ? s
      : { ...s, folders: [...s.folders, { id: a.id, spaceId: a.spaceId, name: a.name, position: nextPos(s.folders.filter((f) => f.spaceId === a.spaceId)), statuses: null }] },
  "folder.rename": (s, a) => ({ ...s, folders: s.folders.map((f) => (f.id === a.id ? { ...f, name: a.name } : f)) }),
  "folder.move": (s, a) => {
    const folder = s.folders.find((f) => f.id === a.id);
    if (!folder || folder.spaceId === a.spaceId) return s;
    let pos = nextPos(s.projects.filter((p) => p.spaceId === a.spaceId));
    return {
      ...s,
      folders: s.folders.map((f) => (f.id === a.id ? { ...f, spaceId: a.spaceId, position: nextPos(s.folders.filter((x) => x.spaceId === a.spaceId)) } : f)),
      projects: s.projects.map((p) => (p.folderId === a.id ? { ...p, spaceId: a.spaceId, position: pos++ } : p)),
      placeAccess: keepInherited(s.placeAccess, [{ type: "space", id: folder.spaceId }], { type: "folder", id: a.id }),
    };
  },
  "folder.delete": (s, a) => {
    let access = s.placeAccess;
    for (const p of s.projects.filter((p) => p.folderId === a.id)) access = keepInherited(access, [{ type: "folder", id: a.id }], { type: "project", id: p.id });
    return {
      ...s,
      folders: s.folders.filter((f) => f.id !== a.id),
      projects: s.projects.map((p) => (p.folderId === a.id ? { ...p, folderId: null } : p)),
      placeAccess: access,
      favorites: s.favorites.filter((f) => !(f.targetType === "folder" && f.targetId === a.id)),
    };
  },
  "project.create": (s, a) =>
    s.projects.some((p) => p.id === a.id)
      ? s
      : {
          ...s,
          projects: [...s.projects, { id: a.id, spaceId: a.spaceId, folderId: a.folderId, name: a.name, position: nextPos(s.projects.filter((p) => p.spaceId === a.spaceId)), statuses: null, workflow: null }],
          projectStats: { ...s.projectStats, [a.id]: { tasks: 0, notes: 0 } },
        },
  "project.rename": (s, a) => ({ ...s, projects: s.projects.map((p) => (p.id === a.id ? { ...p, name: a.name } : p)) }),
  "project.move": (s, a) => {
    const p = s.projects.find((x) => x.id === a.id);
    if (!p) return s;
    const left = [
      ...(p.folderId && p.folderId !== a.folderId ? [{ type: "folder" as const, id: p.folderId }] : []),
      ...(p.spaceId !== a.spaceId ? [{ type: "space" as const, id: p.spaceId }] : []),
    ];
    const pos = nextPos(s.projects.filter((x) => x.spaceId === a.spaceId && x.id !== a.id));
    return {
      ...s,
      projects: s.projects.map((x) => (x.id === a.id ? { ...x, spaceId: a.spaceId, folderId: a.folderId, position: pos } : x)),
      placeAccess: keepInherited(s.placeAccess, left, { type: "project", id: a.id }),
    };
  },
  "project.reorder": (s, a) => {
    const from = s.projects.find((p) => p.id === a.from);
    const to = s.projects.find((p) => p.id === a.to);
    if (!from || !to || from.spaceId !== to.spaceId || from === to) return s;
    const position = new Map(reorderIds(byPos(s.projects.filter((p) => p.spaceId === from.spaceId)).map((p) => p.id), a.from, a.to).map((id, i) => [id, i]));
    return { ...s, projects: byPos(s.projects.map((p) => (position.has(p.id) ? { ...p, position: position.get(p.id)! } : p))) };
  },
  "project.delete": (s, a) => ({ ...s, ...dropProjects(s, new Set([a.id])) }),
  "access.set": (s, a) => {
    const role = new Map(s.people.map((p) => [p.id, p.role]));
    const keep = s.placeAccess.filter((x) => !(x.placeType === a.placeType && x.placeId === a.placeId && role.has(x.userId)));
    return {
      ...s,
      placeAccess: [
        ...keep,
        ...a.guests.map((userId) => ({ placeType: a.placeType, placeId: a.placeId, userId, kind: "grant" as const })),
        ...a.removed.map((userId) => ({ placeType: a.placeType, placeId: a.placeId, userId, kind: "revoke" as const })),
      ],
    };
  },
  "favorite.add": (s, a) =>
    s.favorites.some((f) => f.targetType === a.targetType && f.targetId === a.targetId) ? s : { ...s, favorites: [...s.favorites, { targetType: a.targetType, targetId: a.targetId }] },
  "favorite.remove": (s, a) => ({ ...s, favorites: s.favorites.filter((f) => !(f.targetType === a.targetType && f.targetId === a.targetId)) }),
  "favorite.reorder": (s, a) => {
    const key = (f: { targetType: string; targetId: string }) => `${f.targetType}:${f.targetId}`;
    const order = new Map(a.keys.map((k, i) => [key(k), i]));
    return { ...s, favorites: [...s.favorites].sort((x, y) => (order.get(key(x)) ?? Infinity) - (order.get(key(y)) ?? Infinity)) };
  },
};

/** A store mutation for `name` with its optimistic apply. */
export function placeMutation<N extends PlaceMutationName>(name: N, args: PlaceArgs<N>, regenerate?: () => Mutation<S>): Mutation<S> {
  return { name, args: args as Record<string, unknown>, apply: (s) => PLACE_APPLY[name](s, args), regenerate };
}

/** `ids` with `from` moved to where `to` is (reorderSpaceProjects, links.js:67-83). */
export function reorderIds(ids: string[], from: string, to: string): string[] {
  const list = [...ids];
  const l = list.indexOf(from);
  const c = list.indexOf(to);
  if (l < 0 || c < 0 || l === c) return list;
  list.splice(c, 0, list.splice(l, 1)[0]);
  return list;
}

/** Whether `candidate` names an existing place (create's duplicate rule, TMB:11525-11535). */
export function nameTaken(rows: { name: string; id?: string }[], candidate: string, except?: string): boolean {
  return rows.some((r) => r.id !== except && sameName(r.name, candidate));
}
