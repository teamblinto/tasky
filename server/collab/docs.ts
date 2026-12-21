// Live-document access for code in the Next bundle (mutations), the same
// way as revoke.ts: the collaboration server installs these on globalThis
// (architecture.md §2.1 "module singletons"). Until it does (tests, a build
// without the custom server) no document is open anywhere.

export type LiveDoc = {
  /** Open connections on the document in this process. */
  connections: number;
  /** The live document's title-less body: its derived HTML (sanitised). */
  html: string;
};

type Bridge = {
  /** Stores the document now if it is loaded (Copy link, Make a copy: "always the current text", D.3 #7). */
  flush: (documentName: string) => Promise<void>;
  /** The loaded document, or null when nobody has it open here. */
  live: (documentName: string) => LiveDoc | null;
  /** Adds an update that is already stored to the loaded document, so everyone who has it open sees it (editDoc.ts). */
  apply: (documentName: string, update: Uint8Array) => void;
};
type Holder = { __taskyCollabDocs?: Bridge };
const holder = globalThis as typeof globalThis & Holder;

export function flushDoc(documentName: string): Promise<void> {
  return holder.__taskyCollabDocs?.flush(documentName) ?? Promise.resolve();
}

export function liveDoc(documentName: string): LiveDoc | null {
  return holder.__taskyCollabDocs?.live(documentName) ?? null;
}

export function applyToLiveDoc(documentName: string, update: Uint8Array): void {
  holder.__taskyCollabDocs?.apply(documentName, update);
}

export function setDocBridge(bridge: Bridge | undefined): void {
  holder.__taskyCollabDocs = bridge;
}
