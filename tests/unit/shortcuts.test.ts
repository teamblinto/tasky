import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/shortcuts.js";
import * as shortcuts from "@/lib/shortcuts";

describe("lib/shortcuts", () => {
  it("shortcutGroups is the prototype's list, with and without Create task", () => {
    expect(shortcuts.shortcutGroups()).toEqual(proto.shortcutGroups());
    for (const canCreate of [true, false]) {
      expect(shortcuts.shortcutGroups({ canCreate })).toEqual(proto.shortcutGroups({ canCreate }));
    }
    expect(shortcuts.shortcutGroups({ canCreate: false })[0].items.map((s) => s.label)).not.toContain("Create task");
  });

  it("target checks are false without an element", () => {
    for (const target of [null, { nodeType: 3 }] as unknown as EventTarget[]) {
      expect(shortcuts.isTypingTarget(target)).toBe(proto.isTypingTarget(target));
      expect(shortcuts.isWidgetTarget(target)).toBe(proto.isWidgetTarget(target));
    }
  });
});
