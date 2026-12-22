// Save while disconnected reconnects at once (ui/editor/collab.ts).
import { expect, it, vi } from "vitest";
import { collabBinding, waitCollabSynced } from "@/ui/editor/collab";

const connect = vi.hoisted(() => vi.fn());
vi.mock("@hocuspocus/provider", () => ({
  HocuspocusProvider: class {
    hasUnsyncedChanges = true;
    configuration = { websocketProvider: { connect } };
    destroy() {}
  },
}));

it("waiting for unsynced documents reconnects at once, not after the backoff", async () => {
  vi.stubGlobal("window", { location: { protocol: "http:", host: "x" } });
  collabBinding("ws:a:note:b", "note");
  expect(await waitCollabSynced(1)).toBe(false);
  expect(connect).toHaveBeenCalledOnce();
});
