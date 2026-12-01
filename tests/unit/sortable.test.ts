import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/sortable.js";
import { autoScrollSpeed, computeSortOffsets, moveItem } from "@/lib/sortable";

describe("lib/sortable", () => {
  it("moveItem matches the prototype", () => {
    const list = ["a", "b", "c", "d"];
    for (const from of ["a", "b", "c", "d", "x"]) {
      for (const to of ["a", "b", "c", "d", "x"]) {
        expect(moveItem(list, from, to), `${from}→${to}`).toEqual(proto.moveItem(list, from, to));
      }
    }
    expect(moveItem(list, "a", "a")).toBe(list);
    expect(moveItem(list, "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(list).toEqual(["a", "b", "c", "d"]);
  });

  it("computeSortOffsets: nearest slot and room for the dragged item", () => {
    // Three 20px rows with 4px gaps: tops 0, 24, 48.
    const rects = [0, 24, 48].map((top) => ({ top, bottom: top + 20 }));
    expect(computeSortOffsets([], 0, 0)).toBeNull();
    expect(computeSortOffsets(rects, 3, 0)).toBeNull();
    expect(computeSortOffsets(rects, 0, 10)).toEqual({ to: 0, offsets: [0, 0, 0] });
    // Row 0 dragged down to row 2's centre: the others move up one slot.
    expect(computeSortOffsets(rects, 0, 58)).toEqual({ to: 2, offsets: [48, -24, -24] });
    // Row 2 dragged to the top.
    expect(computeSortOffsets(rects, 2, 0)).toEqual({ to: 0, offsets: [24, 24, -48] });
  });

  it("autoScrollSpeed: near the edges only, capped at 14", () => {
    const box = { left: 0, right: 100, top: 100, bottom: 300 };
    expect(autoScrollSpeed(box, 50, 200)).toBe(0);
    expect(autoScrollSpeed(box, 150, 110)).toBe(0);
    expect(autoScrollSpeed(box, 50, 50)).toBe(0);
    expect(autoScrollSpeed(box, 50, 130)).toBe(-2);
    expect(autoScrollSpeed(box, 50, 70)).toBe(-14);
    expect(autoScrollSpeed(box, 50, 285)).toBe(7);
    expect(autoScrollSpeed(box, 50, 336)).toBe(14);
  });
});
