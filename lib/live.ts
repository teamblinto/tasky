// Live updates on the client (architecture.md §3.4, §6): events from
// /api/events are coalesced over 100 ms, our own tab's are skipped, and each
// burst becomes as few refetches as it needs: the places part for hierarchy
// events, the changed tasks by id for task events, the detail of tasks whose
// comments or fields changed (comment and file events carry the task's id; the app
// refetches only details it holds), and the full snapshot
// for anything else (access, a reconnect), which then covers the rest.
// Note events refetch the notes part, with the ids that changed (an open
// shared note reads itself again when its id is among them).
// Inbox events (the caller's own, Phase 10) re-read the Inbox, which isn't
// in the snapshot; the app re-reads it with every full snapshot too.
// `run` events (the id is the run's) refetch nothing: they go to `run` at once,
// busy or not, so an open run panel keeps updating while someone types.
// A snapshot carries no details: after a (re)connect the app reads the open one again itself.
// What `refetch` says is left (or all of it, when it throws) is tried again, so
// a failed read doesn't leave the page stale: one retry for all of it, waiting
// longer after each failed round. A read asked for meanwhile takes it along.
// While a drag or a focused field is active the refetch waits, then runs
// when it ends. No DOM here: WorkspaceApp passes `busy` and `refetch`.

export type LiveEvent = { type: string; id: string; op: string; tab: string | null };
export type Refetch = "places" | "snapshot" | "inbox" | { tasks: string[] } | { details: string[] } | { notes: string[] };

/** How long a failed refetch waits before each new try; the last one repeats. */
export const RETRY = [5_000, 10_000, 20_000, 40_000, 60_000];

/** Event types whose data is in the places part of the snapshot. */
const PLACE_TYPES = new Set(["space", "folder", "project", "favorite"]);

/**
 * Which keyed reads (task details) were asked for, and which answer is the
 * newest: a detail still being read when its event lands must be read again,
 * and the older answer must not win.
 */
export function latestReads() {
  const latest = new Map<string, number>();
  // Never reused, so a read from before `forget` can't look newest again.
  let n = 0;
  return {
    keys: () => [...latest.keys()],
    has: (key: string) => latest.has(key),
    /** Starts a read; the result says whether it is still the newest for `key`. */
    start(key: string) {
      const mine = ++n;
      latest.set(key, mine);
      return () => latest.get(key) === mine;
    },
    /** Drops a key: a read still running for it is no longer wanted. */
    forget: (key: string) => void latest.delete(key),
  };
}

/** Who wants to hear of `run` events: an open run panel. A null id: the stream (re)connected. */
export function runSignals() {
  const listeners = new Set<(runId: string | null) => void>();
  return {
    subscribe(listener: (runId: string | null) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    emit: (runId: string | null) => listeners.forEach((listener) => listener(runId)),
  };
}
export type RunSignals = ReturnType<typeof runSignals>;

export function liveQueue(opts: { tab: string; busy: () => boolean; refetch: (what: Refetch) => Promise<Refetch | void>; run?: (runId: string) => void; delay?: number }) {
  const delay = opts.delay ?? 100;
  let snapshot = false;
  let places = false;
  let tasks = new Set<string>();
  let details = new Set<string>();
  let notes = new Set<string>();
  let inbox = false;
  const wanted = () => snapshot || places || inbox || tasks.size > 0 || details.size > 0 || notes.size > 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // One refetch at a time, so an older answer never lands after a newer one.
  let running: Promise<void> = Promise.resolve();
  // One retry at most, for everything left: what failed goes back into the sets above.
  let again: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let stopped = false;

  const flush = () => {
    timer = null;
    if (!wanted()) return;
    if (opts.busy()) {
      timer = setTimeout(flush, delay);
      return;
    }
    // A read asked for meanwhile takes along what was waiting to be retried.
    if (again) clearTimeout(again);
    again = null;
    const runs: Refetch[] = [
      ...(snapshot ? ["snapshot" as const] : [...(places ? ["places" as const] : []), ...(tasks.size ? [{ tasks: [...tasks] }] : [])]),
      // The snapshot carries no details: they are refetched either way.
      ...(details.size ? [{ details: [...details] }] : []),
      // The snapshot carries the notes, but not someone else's shared note.
      ...(notes.size ? [{ notes: [...notes] }] : []),
      ...(inbox && !snapshot ? ["inbox" as const] : []),
    ];
    snapshot = false;
    inbox = false;
    places = false;
    tasks = new Set();
    details = new Set();
    notes = new Set();
    running = running.then(async () => {
      let failed = false;
      for (const what of runs) {
        const left = await opts.refetch(what).catch(() => what);
        if (!left) continue;
        failed = true;
        if (!stopped) keep(left);
      }
      if (!failed) failures = 0;
      // A flush already on its way takes what is left; else one retry, after a longer wait each time.
      else if (!stopped && !timer) {
        again ??= setTimeout(
          () => {
            again = null;
            timer ??= setTimeout(flush, delay);
          },
          RETRY[Math.min(failures++, RETRY.length - 1)],
        );
      }
    });
  };
  const keep = (left: Refetch) => {
    if (left === "snapshot") snapshot = true;
    else if (left === "places") places = true;
    else if (left === "inbox") inbox = true;
    else if ("details" in left) left.details.forEach((id) => details.add(id));
    else if ("notes" in left) left.notes.forEach((id) => notes.add(id));
    // The details went on their own: they aren't read again with the tasks.
    else left.tasks.forEach((id) => tasks.add(id));
  };
  const add = (what: "places" | "snapshot" | "inbox" | "task" | "detail" | "note", id?: string) => {
    if (what === "snapshot") snapshot = true;
    else if (what === "inbox") inbox = true;
    else if (what === "note") {
      if (id) notes.add(id);
    }
    else if (what === "places") places = true;
    else if (what === "detail") {
      if (id) details.add(id);
    } else if (id) {
      tasks.add(id);
      if (what === "task") details.add(id);
    }
    timer ??= setTimeout(flush, delay);
  };

  return {
    push(event: LiveEvent) {
      if (event.tab === opts.tab) return;
      if (event.type === "run") return opts.run?.(event.id);
      add(
        event.type === "task" ? "task" : event.type === "inbox" ? "inbox" : event.type === "note" ? "note" : event.type === "comment" || event.type === "file" ? "detail" : PLACE_TYPES.has(event.type) ? "places" : "snapshot",
        event.id,
      );
    },
    /** Reads these tasks again as their events would, in turn with the other refetches. */
    reread: (ids: string[]) => ids.forEach((id) => add("task", id)),
    /** (Re)connected: re-read everything; there is no replay log. */
    resync: () => add("snapshot"),
    stop() {
      stopped = true;
      if (again) clearTimeout(again);
      again = null;
      if (timer) clearTimeout(timer);
      timer = null;
      snapshot = places = inbox = false;
      tasks = new Set();
      details = new Set();
      notes = new Set();
    },
  };
}
