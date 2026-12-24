// The Undo toast's state (feature-inventory A §1.11; history.js, TM:1488-1505,
// 1613-1644): one slot per tab, never saved. A delete that commits with a
// `batch` (lib/trash.ts undoKindOf) offers "Undo", which sends `undo
// {batchId}` (server/trash.ts) and merges what came back. Deletions kept in
// the browser (a task's links, sent as the whole list) offer their own undo
// through `offerUndo`.
import { useSyncExternalStore } from "react";
import type { Mutation, Store, Transport } from "@/lib/store";
import { mergeDetail } from "@/lib/taskDetail";
import { undoCountOf, undoKindOf, undoText, type RestoreResult } from "@/lib/trash";
import type { Snapshot } from "@/server/snapshot";

/** `open` runs on a plain click; another click (a new tab) follows `href`. */
export type ToastLink = { label: string; href: string; open: () => void };
export type Toast = { id: number; text: string; canUndo: boolean; undo: () => void; link?: ToastLink; close: () => void };

let current: Toast | null = null;
let nextId = 1;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Shows the toast for a deletion, or another message (with a link), replacing any other (only the latest is undoable). */
export function offerUndo(text: string, undo?: () => void, link?: ToastLink): void {
  const id = nextId++;
  const close = () => {
    if (current?.id !== id) return;
    current = null;
    changed();
  };
  current = {
    id,
    text,
    canUndo: !!undo,
    undo: () => {
      close();
      undo?.();
    },
    link,
    close,
  };
  changed();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useUndoToast = () => useSyncExternalStore(subscribe, () => current, () => null);

/** What `undo` and `trash.restore` brought back, merged into the store. */
export function mergeRestored(s: Snapshot, r: RestoreResult | null): Snapshot {
  if (!r) return s;
  let next: Snapshot = { ...s, tasks: { ...s.tasks, ...r.tasks }, notes: { ...s.notes, ...Object.fromEntries(r.notes.map((n) => [n.id, n])) } };
  if (r.priorityOrder) next = { ...next, membership: { ...next.membership, priorityOrder: r.priorityOrder } };
  if (r.entries?.length) next = { ...next, time: { ...next.time, entries: { ...next.time.entries, ...Object.fromEntries(r.entries.map((e) => [e.id, e])) } } };
  for (const d of r.details) next = mergeDetail(next, d);
  return next;
}

/** A restore as a store mutation: nothing optimistic, then what the server put back. */
export const restoreMutation = (name: "undo" | "trash.restore", args: { batchId: string } | { id: string }): Mutation<Snapshot> => ({
  name,
  args,
  apply: (s) => s,
  commit: (s, result) => mergeRestored(s, result as RestoreResult),
});

/** Wraps the store's transport: a committed delete with a batch shows the toast. */
export function withUndo(send: Transport, store: () => Pick<Store<Snapshot, unknown>, "mutate">): Transport {
  return async (name, args, id) => {
    const res = await send(name, args, id);
    const kind = res.ok ? undoKindOf(name, res.result) : null;
    if (res.ok && kind) {
      const batchId = (res.result as { batch: string }).batch;
      offerUndo(undoText([{ kind, count: undoCountOf(name, res.result) }]), () => void store().mutate(restoreMutation("undo", { batchId })));
    }
    return res;
  };
}
