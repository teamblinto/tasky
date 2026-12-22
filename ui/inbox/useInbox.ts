// The Inbox's data on the client (Phase 10): read once the workspace opens
// and again on every `inbox` event or full resync (lib/live.ts), kept in the
// store's client-only `inbox` slice. The open conversation reads its task's
// detail; one that is gone (deleted, cleared away, task no longer visible)
// closes back to the list.
import { useCallback, useEffect } from "react";
import { shownNotes, type InboxNote } from "@/lib/inbox";
import type { Store } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";

export function useInbox(store: Store<Snapshot, UiState>, slug: string, server: Snapshot, ui: UiState, loadDetail: (taskId: string) => Promise<unknown>) {
  const loadInbox = useCallback(async () => {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/inbox`, { cache: "no-store" });
    // Signed out or removed: the snapshot refetch handles it; anything else is tried again (lib/live.ts).
    if (!res.ok) return false;
    const { inbox } = (await res.json()) as { inbox: InboxNote[] };
    store.hydrate((s) => ({ ...s, inbox }));
    return true;
  }, [slug, store]);
  useEffect(() => void loadInbox().catch(() => undefined), [loadInbox]);

  const openId = ui.page === "inbox" ? ui.inboxId : null;
  const open = openId ? shownNotes(server).find((n) => n.id === openId) : undefined;
  const taskId = open?.taskId ?? null;
  useEffect(() => {
    if (taskId && !store.getView().server.details?.[taskId]) void loadDetail(taskId);
  }, [taskId, loadDetail, store]);
  const gone = !!openId && !!server.inbox && !open;
  useEffect(() => {
    if (gone) store.setUi({ inboxId: null });
  }, [gone, store]);

  return loadInbox;
}
