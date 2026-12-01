// The invalidation bus (architecture.md §6). Phase 2 only queues events and
// hands them over after commit; Phase 4 replaces `publish` with the SSE
// fan-out. Events are ids only, never field data (security.md §6.5).
export type AppEvent = {
  type: "task" | "comment" | "project" | "space" | "folder" | "note" | "sprint" | "member" | "settings" | "inbox" | "trash" | "timer" | "access" | "favorite";
  id: string;
  op: "new" | "upd" | "del";
};

type Publisher = (workspaceId: string, events: readonly AppEvent[], tab: string | null) => void;
type Holder = { __taskyPublish?: Publisher };
const holder = globalThis as typeof globalThis & Holder;

/** No-op until Phase 4. Tests may swap it with setPublisher. */
export function publish(workspaceId: string, events: readonly AppEvent[], tab: string | null): void {
  holder.__taskyPublish?.(workspaceId, events, tab);
}

export function setPublisher(fn: Publisher | undefined): void {
  holder.__taskyPublish = fn;
}
