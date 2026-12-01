// The create form's link rules match the prototype (demo/workspaces.js).
import { describe, expect, it } from "vitest";
import * as proto from "@prototype/demo/workspaces.js";
import { checkSlug, cleanSlugInput, slugFromName } from "@/lib/workspaceSlug";

const INPUTS = ["Noor Studio & Co.", "Café Olé", "  ", "tasky labs", "API", "a", "x".repeat(40), "Ünïcödé--Name--", "login", "my agency"];

describe("lib/workspaceSlug", () => {
  it("slugFromName and cleanSlugInput match the prototype", () => {
    for (const s of INPUTS) {
      expect(slugFromName(s), s).toBe(proto.slugFromName(s));
      expect(cleanSlugInput(s), s).toBe(proto.cleanSlugInput(s));
    }
  });
  it("checkSlug matches the prototype (only noor-studio taken)", () => {
    const taken = (s: string) => s === "noor-studio";
    for (const s of ["", "ab", "tasky-x", "login", "-ab", "noor-studio", "fresh-one", "a".repeat(25)]) {
      expect(checkSlug(s, taken), s).toEqual(proto.checkSlug(s));
    }
  });
});
