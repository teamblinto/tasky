// Live updates on the client (architecture.md §3.4, §6): events from
// /api/events are coalesced over 100 ms, our own tab's are skipped, and each
// burst becomes as few refetches as it needs: the places part for hierarchy
// events, the changed tasks by id for task events, and the full snapshot
// for anything else (access, a reconnect), which then covers the rest.
// While a drag or a focused field is active the refetch waits, then runs
// when it ends. No DOM here: WorkspaceApp passes `busy` and `refetch`.

export type LiveEvent = { type: string; id: string; op: string; tab: string | null };
export type Refetch = "places" | "snapshot" | { tasks: string[] };

/** Event types whose data is in the places part of the snapshot. */
const PLACE_TYPES = new Set(["space", "folder", "project", "favorite"]);

export function liveQueue(opts: { tab: string; busy: () => boolean; refetch: (what: Refetch) => Promise<void>; delay?: number }) {
  const delay = opts.delay ?? 100;
  let snapshot = false;
  let places = false;
  let tasks = new Set<string>();
  const wanted = () => snapshot || places || tasks.size > 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // One refetch at a time, so an older answer never lands after a newer one.
  let running: Promise<void> = Promise.resolve();

  const flush = () => {
    timer = null;
    if (!wanted()) return;
    if (opts.busy()) {
      timer = setTimeout(flush, delay);
      return;
    }
    const runs: Refetch[] = snapshot ? ["snapshot"] : [...(places ? ["places" as const] : []), ...(tasks.size ? [{ tasks: [...tasks] }] : [])];
    snapshot = false;
    places = false;
    tasks = new Set();
    for (const what of runs) running = running.then(() => opts.refetch(what)).catch(() => undefined);
  };
  const add = (what: "places" | "snapshot" | "task", id?: string) => {
    if (what === "snapshot") snapshot = true;
    else if (what === "places") places = true;
    else if (id) tasks.add(id);
    timer ??= setTimeout(flush, delay);
  };

  return {
    push(event: LiveEvent) {
      if (event.tab === opts.tab) return;
      add(event.type === "task" ? "task" : PLACE_TYPES.has(event.type) ? "places" : "snapshot", event.id);
    },
    /** (Re)connected: re-read everything; there is no replay log. */
    resync: () => add("snapshot"),
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      snapshot = places = false;
      tasks = new Set();
    },
  };
}
