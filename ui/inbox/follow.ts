// Follow / unfollow a task from the task detail's ⋯ menu (Phase 10;
// feature-inventory §3.13, security.md §5 Followers rows). The prototype
// kept the data but rendered no control; this item is new UI
// (parity/differences.md #52). Only on the detail's menu, where the
// detail (with its followers) is loaded.
import type { MouseEvent } from "react";
import { inboxMutation } from "@/lib/inbox";
import type { Mutation } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";

export function followItem(server: Snapshot, taskId: string, fromDetail: boolean, d: { mutate: (m: Mutation<Snapshot>) => void; closeMenu: () => void }) {
  const me = server.me.id;
  const detail = server.details?.[taskId];
  const following = !!detail?.followers.includes(me);
  return {
    canFollow: fromDetail && !!detail,
    followLabel: following ? "Unfollow task" : "Follow task",
    toggleFollow: (e?: MouseEvent) => {
      e?.stopPropagation();
      d.mutate(inboxMutation(me, "task.follow", { taskId, userId: me, on: !following }));
      d.closeMenu();
    },
  };
}
