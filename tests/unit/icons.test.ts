import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildIcons } from "../../scripts/extract-icons";

describe("ui/icons.tsx", () => {
  it("is exactly what scripts/extract-icons.ts generates from the prototype", () => {
    expect(readFileSync("ui/icons.tsx", "utf8")).toBe(buildIcons());
  });

  it("covers every inline <svg> in the prototype's components", () => {
    const header = /\/\/ (\d+) inline <svg> elements, (\d+) distinct icons\./.exec(buildIcons())!;
    expect(Number(header[1])).toBe(372);
    const uses = [...buildIcons().matchAll(/· (\d+) uses?:/g)].reduce((n, m) => n + Number(m[1]), 0);
    expect(uses).toBe(372);
  });
});
