import { describe, expect, it } from "vitest";
import * as routes from "@/lib/routes";

describe("lib/routes", () => {
  it("RESERVED_SLUGS reserves api", () => {
    expect(routes.RESERVED_SLUGS.has("api")).toBe(true);
  });

  it("URL segment tables: settings tabs map back, assigned and managed are managing", () => {
    for (const [tab, segment] of Object.entries(routes.SETTINGS_TAB_PATHS)) {
      expect(routes.PATH_SETTINGS_TABS[segment]).toBe(tab);
    }
    expect(routes.PATH_PAGES.assigned).toBe("managing");
    expect(routes.PATH_PAGES.managed).toBe("managing");
  });
});
