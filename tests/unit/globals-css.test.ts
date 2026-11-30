import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// app/globals.css is the prototype's src/app/globals.css, byte for byte,
// minus the demo rules (architecture.md §3.2). Each removed range is listed
// here; the test rebuilds the expected file from the prototype and compares.
const PROTOTYPE = process.env.PROTOTYPE_DIR || "vendor/tasky-app";

/** Removed line ranges in the prototype's globals.css (1-based, inclusive). */
const REMOVED_RANGES: { from: number; to: number; why: string }[] = [
  { from: 2304, to: 2304, why: "`.zt-demo-entry,` in the phone-only controls selector (the drawer's Demo entry)" },
  { from: 2347, to: 2351, why: "comment + `.demo-controls` hide rule, and `.zt-aside .zt-demo-entry,` selector" },
  { from: 2357, to: 2360, why: "`.zt-notes-entry + .zt-demo-entry` / `.zt-demo-entry + .demo-account-switcher` spacing rule" },
  { from: 3328, to: 3520, why: "`.demo-controls*` (demo controls pill) and `.demo-account-*` (account switcher) rules" },
];

describe("ported globals.css", () => {
  const original = readFileSync(path.join(PROTOTYPE, "src/app/globals.css"), "utf8");
  const port = readFileSync("app/globals.css", "utf8");

  it("is the prototype's file minus the listed ranges, byte for byte", () => {
    const lines = original.split("\n");
    const removed = new Set<number>();
    for (const r of REMOVED_RANGES) for (let n = r.from; n <= r.to; n++) removed.add(n);
    const expected = lines.filter((_, i) => !removed.has(i + 1)).join("\n");
    expect(Buffer.from(port).equals(Buffer.from(expected))).toBe(true);
  });

  it("removes exactly the 34 prototype lines that reference demo- rules", () => {
    const demoLines = original
      .split("\n")
      .flatMap((line, i) => (line.includes("demo-") ? [i + 1] : []));
    expect(demoLines).toHaveLength(34);
    for (const n of demoLines) {
      expect(REMOVED_RANGES.some((r) => n >= r.from && n <= r.to)).toBe(true);
    }
    expect(port.includes("demo-")).toBe(false);
  });

  it("keeps the prototype's header: theme + utilities layers, no preflight", () => {
    expect(port.split("\n").slice(0, 5).join("\n")).toBe(
      [
        "@layer theme, base, components, utilities;",
        '@import "tailwindcss/theme.css" layer(theme);',
        '@import "tailwindcss/utilities.css" layer(utilities);',
        "",
        "/* The design does not use Tailwind's preflight reset. */",
      ].join("\n"),
    );
    expect(port).not.toMatch(/preflight\.css/);
  });
});
