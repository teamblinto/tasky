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

type Pending<S> = Mutation<S> & { clientMutationId: string };

export type SendResult = { ok: true; result: unknown } | { ok: false; status: number; error: string };
export type Transport = (name: string, args: Record<string, unknown>, clientMutationId: string) => Promise<SendResult>;

export type SyncStatus = {
  /** User-facing reason shown by SyncNotice; null when all is saved. */
  error: string | null;
  errorSource?: "save" | "load";
  /** Changes waiting or refused (SyncNotice's "Discard changes"). */
  pending: number;
};

export type View<S, U> = { server: S; ui: U; sync: SyncStatus };

const SAVE_ERROR = "Your latest change couldn’t be saved. Check your connection, then retry.";

let seq = 0;
const nextMutationId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export class Store<S, U> {
  private server: S;
  private ui: U;
  private pending: Pending<S>[] = [];
  /** Refused mutations, kept for Retry until Discard. */
  private failed: Pending<S>[] = [];
  private loadError: string | null = null;
  private commits = 0;
  private listeners = new Set<() => void>();
  private view: View<S, U> | null = null;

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
      const error = this.loadError ?? (this.failed.length ? SAVE_ERROR : null);
      this.view = {
        server,
        ui: this.ui,
        sync: { error, errorSource: this.loadError ? "load" : error ? "save" : undefined, pending: this.pending.length + this.failed.length },
      };
    }
    return this.view;
  };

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

  /** Applies at once, then sends. Resolves true when the server committed. */
  async mutate(mutation: Mutation<S>): Promise<boolean> {
    const entry: Pending<S> = { ...mutation, clientMutationId: nextMutationId() };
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
      return true;
    }
    if (res.status === 409 && res.error === "id_conflict" && mayRegenerate && entry.regenerate) {
      const again: Pending<S> = { ...entry.regenerate(), clientMutationId: nextMutationId() };
      this.pending.splice(index >= 0 ? index : this.pending.length, 0, again);
      this.changed();
      return this.flush(again, false);
    }
    // Rolled back from the view until Retry; Discard drops it.
    if (!entry.dropOnFail) this.failed.push(entry);
    this.changed();
    return false;
  }

  /** SyncNotice "Retry saving". */
  async retry(): Promise<boolean> {
    const again = this.failed.splice(0);
    this.pending.push(...again);
    this.changed();
    const results = await Promise.all(again.map((m) => this.flush(m, true)));
    return results.every(Boolean);
  }

  /** SyncNotice "Discard changes": back to what the server has. */
  discard() {
    this.failed = [];
    this.changed();
  }

  /** Changes not on the server yet: in flight or refused (closing the tab loses them). */
  hasUnsaved(): boolean {
    return this.pending.length + this.failed.length > 0;
  }

  /** Changes the server refused, kept for Retry (leaving a page inside the app loses nothing else: in-flight ones still land). */
  hasFailed(): boolean {
    return this.failed.length > 0;
  }
}

/** The production transport: POST /api/w/:ws/m/:name (server/mutation.ts). */
export function httpTransport(workspace: string, tabId: string): Transport {
  return async (name, args) => {
    const res = await fetch(`/api/w/${encodeURIComponent(workspace)}/m/${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tab-id": tabId },
      body: JSON.stringify(args),
    });
    const body = (await res.json().catch(() => ({}))) as { result?: unknown; error?: string };
    return res.ok ? { ok: true, result: body.result ?? null } : { ok: false, status: res.status, error: body.error ?? "error" };
  };
}
