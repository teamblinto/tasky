import { afterEach, describe, expect, it, vi } from "vitest";
import * as proto from "@prototype/lib/ids.js";
import { createId, ID_PATTERN, isValidId } from "@/lib/ids";

afterEach(() => vi.restoreAllMocks());

describe("lib/ids", () => {
  it("maps the same random bytes to the same ID as the prototype", () => {
    const tables = [
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      [35, 36, 37, 71, 72, 107, 108, 215, 216, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [17, 99, 140, 201, 33, 250, 64, 128, 180, 7],
    ];
    for (const bytes of tables) {
      const fill = ((arr: Uint8Array) => {
        arr.set(bytes);
        return arr;
      }) as unknown as typeof crypto.getRandomValues;
      vi.spyOn(crypto, "getRandomValues").mockImplementation(fill);
      expect(createId()).toBe(proto.createId());
      vi.restoreAllMocks();
    }
  });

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
