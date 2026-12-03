import { afterEach, describe, expect, it, vi } from "vitest";
import { createId, ID_PATTERN, isValidId } from "@/lib/ids";

afterEach(() => vi.restoreAllMocks());

describe("lib/ids", () => {
  it("makes 10-char base36 IDs that pass the validator", () => {
    for (let i = 0; i < 200; i++) expect(createId()).toMatch(ID_PATTERN);
  });

  it("validates the R3 format exactly", () => {
    expect(ID_PATTERN.source).toBe("^[a-z0-9]{10}$");
    for (const ok of ["p8w4n1zr6t", "0000000000", "zzzzzzzzzz"]) expect(isValidId(ok)).toBe(true);
    for (const bad of ["P8W4N1ZR6T", "p8w4n1zr6", "p8w4n1zr6tt", "p8w4n1zr6-", "demo-omar1", "", " p8w4n1zr6", null, 1234567890]) {
      expect(isValidId(bad)).toBe(false);
    }
  });
});
