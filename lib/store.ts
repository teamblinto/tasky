// The client store (R1, architecture.md §3.4): one normalised `server` slice
// hydrated from the scoped snapshot, a `pending` queue of optimistic
// mutations, and local `ui` state. What views read is
// pending.reduce(apply, server) plus ui. No dependency: React reads it
// through useSyncExternalStore (lib/useStore.ts).

export type Mutation<S> = {
  /** Registered server mutation name, e.g. "workspace.visit". */
  name: string;
  args: Record<string, unknown>;
  /** Pure optimistic change, re-run on top of every new server state. */
  apply: (server: S) => S;
  /** Merges the server's result once it commits (optional). */
  commit?: (server: S, result: unknown) => S;
  /**
   * R3: for a create with a client-made id, returns the same mutation with a
   * fresh id. Used once when the server answers 409 id_conflict.
   */
  regenerate?: () => Mutation<S>;
  /**
   * A refusal rolls it back and is not kept for Retry: the caller shows its
   * own error and keeps what was typed (the note composer, Copy link).
   */
  dropOnFail?: boolean;
};

/**
 * `keys`: what it writes, so an older value is never sent over a newer one.
 * `safe`: it may be sent twice. `unsent`: the last try got no answer (network
 * or gateway). `left`: some try may have reached the server. `n`: the order
 * the changes were made in. `lost`: some try may have been saved
 * though no answer came. `moved`: refused, as the task has moved since; sent
 * again it would be refused again.
 */
type Pending<S> = Mutation<S> & { clientMutationId: string; n: number; keys: string[]; safe: boolean; unsent?: boolean; left?: boolean; lost?: boolean; moved?: boolean };

/**
 * The changes that set plain values, so sending one twice does no harm, and
 * what each writes. Anything not listed (creates above all: the server may have
 * made it though no answer came) is sent again only if it never left the
 * browser; otherwise it waits for "Retry saving".
 */
function writes(name: string, args: Record<string, unknown>): { keys: string[]; safe: boolean } {
  const id = String(args.id);
  const fields = (kind: string, value: unknown) => Object.keys((value ?? {}) as object).map((field) => `${kind}:${id}:${field}`);
  switch (name) {
    case "task.update": {
      // A status change sent again could undo a later move and start an AI run
      // again (and completing a repeating task could move its dates on again).
      const patch = args.patch as { status?: string } | undefined;
      return { keys: fields("task", patch), safe: patch?.status === undefined };
    }
    case "note.update":
      return { keys: fields("note", args.patch), safe: true };
    case "task.setText":
      return { keys: [`task:${id}:${String(args.field)}`], safe: true };
    case "task.setLinks":
      return { keys: [`task:${id}:links`], safe: true };
    case "task.duplicate":
      // The server answers a repeat with the copy it already made.
      return { keys: [], safe: true };
    case "priority.set":
      return { keys: ["priority"], safe: true };
    case "space.rename":
    case "folder.rename":
    case "project.rename":
      return { keys: [`${name}:${id}`], safe: true };
    default:
      return { keys: [], safe: false };
  }
}

/**
 * A status change that replaces unsaved ones of the same task may find the
 * task where any of them could have left it: where they started from, or where
 * they went if they may have arrived. So it takes that over, else "Retry
 * saving" could never save it. Not once the task was seen elsewhere: then the
 * older change says nothing about where it is. A failed one was rolled back,
 * so starting where it was going means the task was seen there.
 */
function takeOver<S>(mutation: Mutation<S>, failed: Pending<S>[], pending: Pending<S>[]): Mutation<S> {
  type Move = { id: string; patch?: { status?: string }; from?: string | string[] };
  const { id, patch, from } = mutation.args as Move;
  if (mutation.name !== "task.update" || patch?.status === undefined || from === undefined) return mutation;
  const starts = [from].flat();
  const all = new Set(starts);
  for (const old of [...failed, ...pending].sort((a, b) => b.n - a.n)) {
    const was = old.args as Move;
    if (old.name !== "task.update" || was.id !== id || was.patch?.status === undefined || was.from === undefined || old.moved) continue;
    const at = [was.from, ...(old.lost || pending.includes(old) ? [was.patch.status] : [])].flat();
    const linked = pending.includes(old) ? at.some((x) => all.has(x)) : [was.from].flat().some((x) => starts.includes(x));
    if (linked) for (const x of at) all.add(x);
  }
  return all.size === 1 ? mutation : { ...mutation, args: { ...mutation.args, from: [...all].slice(0, 50) } };
}

export type SendResult = { ok: true; result: unknown } | { ok: false; status: number; error: string };
export type Transport = (name: string, args: Record<string, unknown>, clientMutationId: string) => Promise<SendResult>;

export type SyncStatus = {
  /** User-facing reason shown by SyncNotice; null when all is saved. */
  error: string | null;
  errorSource?: "save" | "load";
  /** Only changes of tasks that have moved since: sending them again can't help. */
  moved?: boolean;
  /** Changes waiting or refused (SyncNotice's "Discard changes"). */
  pending: number;
};

export type View<S, U> = { server: S; ui: U; sync: SyncStatus };

const SAVE_ERROR = "Your latest change couldn’t be saved. Check your connection, then retry.";

const MOVED_ERROR = "The task has moved since you changed it. Discard your change, then try again from where the task is now.";

/** Waits between tries after coming back online. */
// shortcut: gives up after 18 s and leaves "Retry saving"; wait longer if real reconnects take more.
const RECONNECT_DELAYS = [1_000, 2_000, 5_000, 10_000];

let seq = 0;
const nextMutationId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;
/** No answer, or a proxy's answer while the server restarts. */
const UNSENT = new Set([0, 502, 503, 504]);

export class Store<S, U> {
  private server: S;
  private ui: U;
  private pending: Pending<S>[] = [];
  /** Refused mutations, kept for Retry until Discard. */
  private failed: Pending<S>[] = [];
  private loadError: string | null = null;
  private commits = 0;
  private made = 0;
  /** The newest change of each key. */
  private latest = new Map<string, number>();
  private reconnecting: Promise<void> | null = null;
  /** The change being sent again after coming back online. */
  private resending: Promise<boolean> | null = null;
  private listeners = new Set<() => void>();
  private view: View<S, U> | null = null;
  private readStale?: (taskIds: string[]) => void;
  private committed = new Set<(name: string) => void>();

  constructor(
    server: S,
    ui: U,
    private readonly send: Transport,
  ) {
    this.server = server;
    this.ui = ui;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Stable between changes, as useSyncExternalStore requires. */
  getView = (): View<S, U> => {
    if (!this.view) {
      // Refused mutations are rolled back (not applied); Retry re-queues them.
      const server = this.pending.reduce((s, m) => m.apply(s), this.server);
      const moved = !this.loadError && this.failed.length > 0 && this.failed.every((m) => m.moved);
      const error = this.loadError ?? (moved ? MOVED_ERROR : this.failed.length ? SAVE_ERROR : null);
      this.view = {
        server,
        ui: this.ui,
        sync: { error, errorSource: this.loadError ? "load" : error ? "save" : undefined, ...(moved && { moved }), pending: this.pending.length + this.failed.length },
      };
    }
    return this.view;
  };

  /** Hears the name of each change the server takes, also one sent again. */
  onCommit(listener: (name: string) => void) {
    this.committed.add(listener);
    return () => void this.committed.delete(listener);
  }

  /** The server's state, without the changes it hasn't answered yet. */
  saved = (): S => this.server;

  /**
   * Who reads tasks again that may not be as the server has them: a change was
   * refused because one has moved, or a discarded change may have arrived.
   */
  onStale(read: (taskIds: string[]) => void) {
    this.readStale = read;
  }

  private changed() {
    this.view = null;
    for (const listener of [...this.listeners]) listener();
  }

  setUi(patch: Partial<U> | ((ui: U) => Partial<U>)) {
    const next = typeof patch === "function" ? patch(this.ui) : patch;
    this.ui = { ...this.ui, ...next };
    this.changed();
  }

  /** Replaces the server slice (re-snapshot), or updates it (a refetched part); pending changes re-apply on top. */
  hydrate(server: S | ((current: S) => S)) {
    this.server = typeof server === "function" ? (server as (current: S) => S)(this.server) : server;
    this.loadError = null;
    this.changed();
  }

  /**
   * Hydrates with what `read` answers, reading again when a change of ours
   * committed meanwhile: that answer may predate it, and our own events are
   * skipped, so nothing would put it right.
   */
  async reread(read: () => Promise<((current: S) => S) | null>): Promise<void> {
    for (;;) {
      const before = this.commits;
      const next = await read();
      if (before !== this.commits) continue;
      if (next) this.hydrate(next);
      return;
    }
  }

  setLoadError(message: string | null) {
    this.loadError = message;
    this.changed();
  }

  private entry(mutation: Mutation<S>): Pending<S> {
    const n = ++this.made;
    const { keys, safe } = writes(mutation.name, mutation.args);
    for (const key of keys) this.latest.set(key, n);
    return { ...mutation, clientMutationId: nextMutationId(), n, keys, safe };
  }

  /** Every value it writes has been picked again since. */
  private superseded(m: Pending<S>): boolean {
    return m.keys.length > 0 && m.keys.every((k) => this.latest.get(k)! > m.n);
  }

  /** Applies at once, then sends. Resolves true when the server committed. */
  async mutate(mutation: Mutation<S>): Promise<boolean> {
    const entry = this.entry(takeOver(mutation, this.failed, this.pending));
    this.failed = this.failed.filter((m) => !this.superseded(m));
    this.pending.push(entry);
    this.changed();
    return this.flush(entry, true);
  }

  private async flush(entry: Pending<S>, mayRegenerate: boolean): Promise<boolean> {
    let res: SendResult;
    try {
      res = await this.send(entry.name, entry.args, entry.clientMutationId);
    } catch {
      res = { ok: false, status: 0, error: "network" };
    }
    const index = this.pending.indexOf(entry);
    if (index >= 0) this.pending.splice(index, 1);
    if (res.ok) {
      this.commits++;
      if (entry.commit) this.server = entry.commit(this.server, res.result);
      // The committed change is now part of `server` unless the server
      // returned it: keep it applied by folding it in.
      else this.server = entry.apply(this.server);
      this.changed();
      this.committed.forEach((listener) => listener(entry.name));
      return true;
    }
    if (res.status === 409 && res.error === "id_conflict" && mayRegenerate && entry.regenerate) {
      const again = this.entry(entry.regenerate());
      this.pending.splice(index >= 0 ? index : this.pending.length, 0, again);
      this.changed();
      return this.flush(again, false);
    }
    // Rolled back from the view until Retry; Discard drops it.
    entry.unsent = UNSENT.has(res.status);
    if (res.error !== "offline") entry.left = true;
    if (entry.unsent && res.error !== "offline") entry.lost = true;
    entry.moved = entry.name === "task.update" && res.status === 409 && res.error === "conflict";
    if (!entry.dropOnFail && !this.superseded(entry)) this.failed.push(entry);
    this.changed();
    if (entry.moved) this.stale([entry]);
    return false;
  }

  /** SyncNotice "Retry saving". */
  async retry(): Promise<boolean> {
    // One being sent again is back in `failed` if it doesn't get through. A
    // request that hangs therefore holds the button until the browser ends it.
    while (this.resending) await this.resending;
    // Oldest first: one that failed again went to the end of the list.
    const again = this.failed.filter((m) => !m.moved).sort((a, b) => a.n - b.n);
    this.failed = this.failed.filter((m) => m.moved);
    this.pending.push(...again);
    this.changed();
    const results = await Promise.all(again.map((m) => this.flush(m, true)));
    return results.every(Boolean) && !this.failed.some((m) => m.moved);
  }

  /**
   * Back online: sends what is safe to send again, then keeps trying. The
   * browser says "online" before requests get through, so one try isn't enough.
   */
  reconnected(delays: readonly number[] = RECONNECT_DELAYS): Promise<void> {
    this.reconnecting ??= this.resend([0, ...delays]).finally(() => (this.reconnecting = null));
    return this.reconnecting;
  }

  /** One at a time, oldest first; a round ends at the first that can't be sent. */
  private async resend(delays: readonly number[]): Promise<void> {
    const again = (m: Pending<S>) => m.unsent && (m.safe || !m.left);
    const waiting = (n: number) => this.failed.some((f) => f.n === n && again(f));
    // Not one that shares values with a newer change already sent: that would undo those.
    const due = (m: Pending<S>) => again(m) && !m.keys.some((k) => this.latest.get(k)! > m.n && !waiting(this.latest.get(k)!));
    for (const ms of delays) {
      if (!this.failed.some(due)) return;
      if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
      for (let next; (next = this.failed.filter(due).sort((a, b) => a.n - b.n)[0]); ) {
        this.failed.splice(this.failed.indexOf(next), 1);
        this.pending.push(next);
        this.changed();
        this.resending = this.flush(next, true);
        const saved = await this.resending;
        this.resending = null;
        if (!saved && next.unsent) break;
      }
    }
  }

  /** SyncNotice "Discard changes": back to what the server has. */
  discard() {
    // One being sent again must not come back, and be sent once more.
    const resending = this.pending.filter((m) => m.unsent !== undefined);
    for (const m of resending) m.dropOnFail = true;
    const gone = [...this.failed, ...resending];
    this.failed = [];
    this.changed();
    this.stale(gone);
  }

  private stale(changes: Pending<S>[]) {
    // A duplicate's copy too: the server may have made it.
    const ids = new Set(changes.filter((m) => m.name.startsWith("task.")).flatMap((m) => [String(m.args.id), ...(m.name === "task.duplicate" ? [String(m.args.newId)] : [])]));
    if (ids.size) this.readStale?.([...ids]);
  }

  /** Changes not on the server yet: in flight or refused (closing the tab loses them). */
  hasUnsaved(): boolean {
    return this.pending.length + this.failed.length > 0;
  }

  /** Changes the server refused, kept for Retry (leaving a page inside the app loses nothing else: in-flight ones still land). */
  hasFailed(): boolean {
    return this.failed.length > 0 || this.resending !== null;
  }
}

/** The production transport: POST /api/w/:ws/m/:name (server/mutation.ts). */
export function httpTransport(workspace: string, tabId: string): Transport {
  return async (name, args) => {
    // Offline the browser contacts no server (HTML standard), so such a request never left.
    const offline = (globalThis.navigator as { onLine?: boolean } | undefined)?.onLine === false;
    let res: Response;
    try {
      res = await fetch(`/api/w/${encodeURIComponent(workspace)}/m/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tab-id": tabId },
        body: JSON.stringify(args),
      });
    } catch {
      return { ok: false, status: 0, error: offline ? "offline" : "network" };
    }
    const body = (await res.json().catch(() => ({}))) as { result?: unknown; error?: string };
    return res.ok ? { ok: true, result: body.result ?? null } : { ok: false, status: res.status, error: body.error ?? "error" };
  };
}
