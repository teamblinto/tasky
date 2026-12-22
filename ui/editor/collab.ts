// The collaborative document behind a collab-mode <Editor> (architecture.md
// §7): one Y.Doc and one HocuspocusProvider on /api/collab per open
// document. Owns:
// - the connection state and its one message, shown in the view's
//   `textError` slot (§7.9): "Reconnecting… your changes will be saved"
//   after 3 s disconnected with unsynced changes; "This … is too large"
//   on 4413 (§7.8);
// - what happens on 4403 or a refused authentication (§7.4): the provider
//   is destroyed and the editor goes read-only; the live event that caused
//   it refreshes the view;
// - the registry the unsaved-changes guard and `beforeunload` read (§7.7b):
//   whether any open document has changes the server hasn't acknowledged,
//   and a wait for them.
import { HocuspocusProvider } from "@hocuspocus/provider";
import { useSyncExternalStore } from "react";
import * as Y from "yjs";

/** The Y.Doc field the editor binds; the server derives from the same one (server/collab/richdoc.ts DOC_FIELD). */
export const COLLAB_FIELD = "body";

export type CollabState = "connecting" | "synced" | "offline" | "forbidden" | "tooLarge";

/** Close codes the server uses (server/collab/server.ts CLOSE). */
const FORBIDDEN = 4403;
const TOO_LARGE = 4413;
/** How long a disconnect with unsynced changes stays silent (§7.9). */
const NOTICE_AFTER_MS = 3_000;

export type CollabBinding = {
  name: string;
  doc: Y.Doc;
  provider: HocuspocusProvider;
  state: () => CollabState;
  notice: () => string;
  unsynced: () => boolean;
  subscribe: (fn: () => void) => () => void;
  /** Takes a reference; the last release destroys the provider. */
  retain: () => () => void;
};

const open = new Map<string, CollabBinding>();
const listeners = new Set<() => void>();
const emitAll = () => listeners.forEach((fn) => fn());

function socketUrl(): string {
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/api/collab`;
}

/**
 * The binding for a document name (`ws:<workspace>:task|note:<id>`), shared
 * by every editor showing that document in this tab. `kind` words the
 * too-large message.
 */
export function collabBinding(name: string, kind: "note" | "description"): CollabBinding {
  const existing = open.get(name);
  if (existing) return existing;
  const doc = new Y.Doc();
  const subs = new Set<() => void>();
  let state: CollabState = "connecting";
  let notice = "";
  let offlineSince = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refs = 0;
  let dead = false;

  const changed = () => {
    subs.forEach((fn) => fn());
    emitAll();
  };
  const set = (s: CollabState, n = notice) => {
    if (s === state && n === notice) return;
    state = s;
    notice = n;
    changed();
  };
  // The provider calls back while it is being constructed: `provider` is set right after.
  // eslint-disable-next-line prefer-const -- assigned once, but read by callbacks defined before it
  let provider: HocuspocusProvider | undefined;
  const reconnectNotice = () => (provider?.hasUnsyncedChanges && state === "offline" && Date.now() - offlineSince >= NOTICE_AFTER_MS ? "Reconnecting… your changes will be saved" : "");
  const recheckNotice = () => {
    if (state === "offline") set(state, reconnectNotice());
  };
  const stop = (s: CollabState, n: string) => {
    if (dead) return;
    dead = true;
    clearTimeout(timer);
    set(s, n);
    // After the current event: the provider is mid-callback.
    setTimeout(() => provider?.destroy(), 0);
  };

  provider = new HocuspocusProvider({
    url: socketUrl(),
    name,
    document: doc,
    onSynced: ({ state: synced }) => {
      if (synced && !dead) set("synced", "");
    },
    onStatus: ({ status }) => {
      if (dead) return;
      if (status === "connected") {
        clearTimeout(timer);
        if (state === "offline") set(provider?.isSynced ? "synced" : "connecting", "");
      } else if (status === "disconnected" && state !== "offline") {
        offlineSince = Date.now();
        set("offline", "");
        clearTimeout(timer);
        timer = setTimeout(recheckNotice, NOTICE_AFTER_MS);
      }
    },
    onUnsyncedChanges: () => {
      recheckNotice();
      changed();
    },
    onClose: ({ event }) => {
      if (event.code === FORBIDDEN) stop("forbidden", "");
      else if (event.code === TOO_LARGE) stop("tooLarge", kind === "note" ? "This note is too large" : "This description is too large");
    },
    onAuthenticationFailed: () => stop("forbidden", ""),
  });

  const destroy = () => {
    if (open.get(name) !== binding) return;
    open.delete(name);
    dead = true;
    clearTimeout(timer);
    provider?.destroy();
    doc.destroy();
    emitAll();
  };
  const binding: CollabBinding = {
    name,
    doc,
    provider: provider,
    state: () => state,
    notice: () => notice,
    unsynced: () => !dead && !!provider?.hasUnsyncedChanges,
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    retain: () => {
      refs++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        // Unmount and remount in one commit (React strict mode, a re-key)
        // keep the same binding.
        queueMicrotask(() => {
          if (--refs > 0 || open.get(name) !== binding) return;
          // Changes the server hasn't acknowledged (offline): the document
          // stays open in the background until they arrive, so closing an
          // editor never loses them (§7.7: Close closes at once). The guard
          // and beforeunload still see it meanwhile.
          if (!dead && provider?.hasUnsyncedChanges) {
            const off = binding.subscribe(() => {
              if (refs > 0 || open.get(name) !== binding) return off();
              if (dead || !provider?.hasUnsyncedChanges) {
                off();
                destroy();
              }
            });
            return;
          }
          destroy();
        });
      };
    },
  };
  open.set(name, binding);
  return binding;
}

/** The binding's state and notice, re-rendering on change. */
export function useCollabState(binding: CollabBinding | null): { state: CollabState; notice: string } {
  const sub = (fn: () => void) => binding?.subscribe(fn) ?? (() => undefined);
  const state = useSyncExternalStore(sub, () => binding?.state() ?? "synced", () => "connecting" as CollabState);
  const notice = useSyncExternalStore(sub, () => binding?.notice() ?? "", () => "");
  return { state, notice };
}

/** The notice for a document open in this tab, by name ("" when none). */
export function useCollabNotice(name: string | undefined): string {
  const sub = (fn: () => void) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  return useSyncExternalStore(sub, () => (name ? (open.get(name)?.notice() ?? "") : ""), () => "");
}

/** Whether a document open in this tab (or `name`) has changes the server hasn't acknowledged (§7.7b). */
export function collabUnsynced(name?: string): boolean {
  if (name) return !!open.get(name)?.unsynced();
  for (const b of open.values()) if (b.unsynced()) return true;
  return false;
}

/**
 * The unsaved-changes guard's document condition (architecture.md §7.7b,
 * O7): changes the server hasn't acknowledged while the socket isn't
 * connected (offline or reconnecting). While connected, an edit is already
 * on its way (sent within ~50 ms) and leaving loses nothing, so it doesn't ask.
 */
export const docAtRisk = (b: { unsynced: boolean; state: CollabState }) => b.unsynced && b.state !== "synced";

/** Whether any document open in this tab is at risk (the guard and `beforeunload`). */
export function collabAtRisk(): boolean {
  for (const b of open.values()) if (docAtRisk({ unsynced: b.unsynced(), state: b.state() })) return true;
  return false;
}

/** Resolves true once nothing is unsynced (or `name` isn't), false after `ms`. */
export function waitCollabSynced(ms = 10_000, name?: string): Promise<boolean> {
  if (!collabUnsynced(name)) return Promise.resolve(true);
  // Someone is waiting: reconnect now rather than after the backoff (up to 30 s).
  // connect() does nothing on a connected socket; one still connecting starts over, which is harmless.
  for (const b of open.values()) if (b.unsynced()) void b.provider.connect();
  return new Promise((resolve) => {
    const end = setTimeout(() => done(false), ms);
    const check = () => {
      if (!collabUnsynced(name)) done(true);
    };
    function done(ok: boolean) {
      clearTimeout(end);
      listeners.delete(check);
      resolve(ok);
    }
    listeners.add(check);
  });
}

/** Whether a fragment holds no text and no image (an empty paragraph counts as empty). */
function fragmentEmpty(node: Y.XmlFragment | Y.XmlElement): boolean {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      if (child.toString().replace(/<[^>]*>/g, "").trim()) return false;
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName === "image" || child.nodeName === "img") return false;
      if (!fragmentEmpty(child)) return false;
    }
  }
  return true;
}

/**
 * Whether the document open in this tab holds nothing (close-empty, §7.2);
 * null when it isn't open or hasn't synced (this tab can't tell).
 */
export function collabDocEmpty(name: string): boolean | null {
  const b = open.get(name);
  if (!b || b.state() !== "synced") return null;
  return fragmentEmpty(b.doc.getXmlFragment(COLLAB_FIELD));
}

/**
 * Resolves once this tab no longer holds `name` open (its editor unmounted
 * and the provider is destroyed), or after `ms`. The server then counts the
 * connections left without this tab's.
 */
export function collabClosed(name: string, ms = 2_000): Promise<void> {
  if (!open.has(name)) return Promise.resolve();
  return new Promise((resolve) => {
    const end = setTimeout(done, ms);
    const check = () => {
      if (!open.has(name)) done();
    };
    function done() {
      clearTimeout(end);
      listeners.delete(check);
      resolve();
    }
    listeners.add(check);
  });
}
