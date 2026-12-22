// The invalidation bus (architecture.md §6). Mutations queue events with
// their routing; runMutation hands them over after commit, and server/sse.ts
// (installed by server.ts) fans them out. Events are ids only, never field
// data (security.md §6.5); the route stays on the server.
import type { PlaceRef } from "./policy.ts";

export type AppEvent = {
  type: "task" | "comment" | "file" | "project" | "space" | "folder" | "note" | "sprint" | "member" | "settings" | "inbox" | "trash" | "timer" | "time" | "access" | "favorite" | "run";
  id: string;
  op: "new" | "upd" | "del";
};

/**
 * Who an event is for. `places`: whoever can see one of them now or could
 * before the change (moves, unshares and deletes name the old and the new
 * place). `userId`: that person only (personal items, their access).
 * "workspace": every member (settings, members). Never written to a stream.
 */
export type Route = "workspace" | { places: PlaceRef[] } | { userId: string };
export type Routed = { event: AppEvent; to: Route };

type Publisher = (workspaceId: string, events: readonly Routed[], tab: string | null) => void;
type Holder = { __taskyPublish?: Publisher };
const holder = globalThis as typeof globalThis & Holder;

/** Hands committed events to the bus (a no-op until server.ts installs it). */
export function publish(workspaceId: string, events: readonly Routed[], tab: string | null): void {
  holder.__taskyPublish?.(workspaceId, events, tab);
}

export function setPublisher(fn: Publisher | undefined): void {
  holder.__taskyPublish = fn;
}
