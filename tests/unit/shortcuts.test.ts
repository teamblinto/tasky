import { describe, expect, it } from "vitest";
import * as shortcuts from "@/lib/shortcuts";

describe("lib/shortcuts", () => {
  it("shortcutGroups leaves out Create task when it can't create", () => {
    expect(shortcuts.shortcutGroups({ canCreate: false })[0].items.map((s) => s.label)).not.toContain("Create task");
  });
});
