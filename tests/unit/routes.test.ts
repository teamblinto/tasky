import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/routes.js";
import * as routes from "@/lib/routes";

describe("lib/routes", () => {
  it("RESERVED_SLUGS is the prototype's list, unchanged and in order", () => {
    expect([...routes.RESERVED_SLUGS]).toEqual([...proto.RESERVED_SLUGS]);
    expect(routes.RESERVED_SLUGS.has("api")).toBe(true);
  });

  it("slug rules match the prototype", () => {
    const inputs = [
      "noor-studio", "abc", "ab", "a".repeat(24), "a".repeat(25), "-abc", "abc-", "a--b", "ABC", "Noor-Studio",
      "api", "login", "tasky", "taskyapp", "tasky-support", "blinto", "favicon.ico", "_next", "404", "my_ws",
      "constructor", "__proto__", "toString", "ws1", "1ws", "café", "", " noor", "noor ", "x-y", "demo", "new",
    ];
    for (const slug of inputs) {
      expect(routes.isReservedSlug(slug), slug).toBe(proto.isReservedSlug(slug));
      expect(routes.isValidWorkspaceSlug(slug), slug).toBe(proto.isValidWorkspaceSlug(slug));
    }
    for (const notString of [null, undefined, 42, {}, ["noor"]]) {
      expect(routes.isValidWorkspaceSlug(notString)).toBe(proto.isValidWorkspaceSlug(notString));
    }
  });

  it("splitWorkspacePath and workspaceUrl match the prototype", () => {
    for (const p of ["/noor-studio/projects/r4x8b3nf6a", "/", "", "/noor-studio", "//a//b/", "/ws/settings/team/"]) {
      expect(routes.splitWorkspacePath(p)).toEqual(proto.splitWorkspacePath(p));
    }
    expect(routes.workspaceUrl("noor-studio")).toBe(proto.workspaceUrl("noor-studio"));
    expect(routes.workspaceUrl("noor-studio", "/inbox")).toBe(proto.workspaceUrl("noor-studio", "/inbox"));
  });

  it("URL segment tables give the same paths as the prototype's pathFromState", () => {
    // pathFromState isn't ported yet (Phase 2); its simple pages use PAGE_PATHS.
    for (const [page, segment] of Object.entries(routes.PAGE_PATHS)) {
      if (["inbox", "notes", "team", "settings", "project", "space"].includes(page)) continue;
      expect(proto.pathFromState({ page })).toBe(`/${segment}`);
    }
    for (const [tab, segment] of Object.entries(routes.SETTINGS_TAB_PATHS)) {
      expect(proto.pathFromState({ page: "settings", setTab: tab })).toBe(`/settings/${segment}`);
      expect(routes.PATH_SETTINGS_TABS[segment]).toBe(tab);
    }
    expect(routes.PATH_PAGES.assigned).toBe("managing");
    expect(routes.PATH_PAGES.managed).toBe("managing");
  });
});
