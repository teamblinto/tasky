// What the task screens do: every task write goes through the store's
// optimistic mutation queue (lib/taskMutations.ts), so the change shows at
// once and rolls back with the SyncNotice if the server refuses it.
// The prototype did these in TM.setState from the views' handlers
// (TMB:4079-4090 field popover, 4514-4700 SubtaskMenu, 5262-5400 board
// drops, 12870-12918 Priority List).
import { createId } from "@/lib/ids";
import { normalizeRepeat } from "@/lib/repeat";
import { moveItem } from "@/lib/sortable";
import { applyTaskPatch, taskMutation, TASK_APPLY, type TaskArgs, type TaskPatch } from "@/lib/taskMutations";
import type { Mutation } from "@/lib/store";
import { subtreeIds, type Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { isActiveRun } from "@/ui/runs/runValues";

export type TaskActs = ReturnType<typeof taskActs>;

/**
 * `mutate` resolves to whether the write committed, where the caller tracks it.
 * A change that would cancel Claude's work on a task is handed to `ask`, which
 * runs it only if the person agrees; `then` runs after it, never without it.
 */
export function taskActs(getServer: () => Snapshot, mutate: (m: Mutation<Snapshot>) => void | Promise<boolean>, ask: (go: () => void) => void) {
  const guard = (changes: boolean, ids: string[], go: () => void) => {
    if (changes && ids.some((id) => isActiveRun(getServer().tasks[id]?.run))) ask(go);
    else go();
  };
  const changedIn = (id: string, patch: TaskPatch) =>
    Object.fromEntries(Object.entries(patch).filter(([k, v]) => JSON.stringify(getServer().tasks[id][k as keyof Task]) !== JSON.stringify(v))) as TaskPatch;
  /** `from`: the status the task had when the person made the change. */
  const send = (id: string, patch: TaskPatch, from: string) => {
    const t = getServer().tasks[id];
    if (!t) return;
    const changed = changedIn(id, patch);
    if (!Object.keys(changed).length) return;
    const completing = changed.status === "done" && t.status !== "done";
    const rule = completing ? normalizeRepeat(t.repeat) : null;
    const args: TaskArgs<"task.update"> = { id, patch: changed, ...(rule && rule.mode !== "reopen" ? { copyId: createId() } : {}), ...(changed.status !== undefined ? { from } : {}) };
    mutate(taskMutation("task.update", args));
  };
  /** A field edit; completing a repeating copy-mode task brings a client id for its next copy (R3). */
  const update = (id: string, patch: TaskPatch, then?: () => void) => {
    const t = getServer().tasks[id];
    if (!t) return;
    const { status } = changedIn(id, patch);
    // Only a status its project has moves the card.
    const moves = status !== undefined && applyTaskPatch(getServer(), { id, patch: { status } }).tasks[id]?.status !== t.status;
    guard(moves, [id], () => {
      send(id, patch, t.status);
      then?.();
    });
  };
  /** A move, a new parent or a delete; `ids` are the tasks whose work it would cancel. */
  const change = <N extends "task.move" | "task.setParent" | "task.delete">(name: N, args: TaskArgs<N> & { id: string }, ids: string[]) => {
    const server = getServer();
    const apply = TASK_APPLY[name] as (s: Snapshot, a: TaskArgs<N>) => Snapshot;
    guard(apply(server, args) !== server, ids, () => void mutate(taskMutation(name, args)));
  };
  const subtree = (id: string) => [...subtreeIds(getServer().tasks, id)];
  const removed = () => (((getServer().membership.prefs as { removed?: unknown } | null)?.removed as string[] | undefined) ?? []);
  const setPriority = (order: string[], gone: string[]) => mutate(taskMutation("priority.set", { order, removed: gone }));
  return {
    update,
    setStatus: (id: string, status: string, then?: () => void) => update(id, { status }, then),
    rename: (id: string, name: string) => {
      const n = name.trim();
      if (n) update(id, { name: n });
    },
    create: (args: TaskArgs<"task.create">) => mutate(taskMutation("task.create", args)),
    /** Copies a task under a new id; `saved` says whether the server made it. */
    duplicate: (id: string) => {
      const newId = createId();
      return { id: newId, saved: Promise.resolve(mutate(taskMutation("task.duplicate", { id, newId }))) };
    },
    move: (id: string, projectId: string) => change("task.move", { id, projectId }, subtree(id)),
    setParent: (id: string, parent: string) => change("task.setParent", { id, parent }, [id]),
    remove: (id: string) => change("task.delete", { id }, subtree(id)),
    /** In the Priority List (and not removed from it). */
    inPriority: (id: string) => getServer().membership.priorityOrder.includes(id) && !removed().includes(id),
    /** Add to the end, or take off ("Remove from list" keeps its place for later, TMB:4638-4663). */
    togglePriority: (id: string) => {
      const s = getServer();
      const order = s.membership.priorityOrder;
      const gone = removed();
      if (order.includes(id) && !gone.includes(id)) setPriority(order, [...gone, id]);
      else setPriority([...order.filter((x) => x !== id), id], gone.filter((x) => x !== id));
    },
    removeFromPriority: (id: string) => {
      const gone = removed();
      if (!gone.includes(id)) setPriority(getServer().membership.priorityOrder, [...gone, id]);
    },
    /** Sortable reorder: `from` goes where `to` is (reorderPriorities, TMB:12872-12888). */
    reorderPriorities: (visible: string[], from: string, to: string) => {
      const s = getServer();
      if (!visible.includes(from) || !visible.includes(to) || from === to) return;
      const list = moveItem(visible, from, to);
      // Hidden entries (removed, or no longer mine) keep their slots after the visible ones.
      const rest = s.membership.priorityOrder.filter((x) => !list.includes(x));
      setPriority([...list, ...rest], removed());
    },
    /** A drop from the My Tasks card or a row drag: `id` before or after `target` (null: the end) (`yb`, TMB:891-930). */
    insertPriority: (visible: string[], id: string, target: string | null, after: boolean) => {
      const s = getServer();
      const list = visible.filter((x) => x !== id);
      const at = target === null ? list.length : list.indexOf(target) + (after ? 1 : 0);
      list.splice(Math.max(0, at), 0, id);
      const rest = s.membership.priorityOrder.filter((x) => !list.includes(x));
      setPriority([...list, ...rest], removed().filter((x) => x !== id));
    },
  };
}
