import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { differences } from "../../db/seed/transforms";

const run = () =>
  execFileSync(process.execPath, ["--no-warnings", "scripts/export-seed.ts", "--stdout"], {
    env: { ...process.env, TZ: "UTC" },
    maxBuffer: 16 * 1024 * 1024,
    encoding: "utf8",
  });

/** The first differing JSON paths, so a failure says what changed. */
const diff = (a: string, b: string) =>
  differences(JSON.parse(a), JSON.parse(b))
    .slice(0, 10)
    .map((d) => `${d.path}: ${JSON.stringify(d.seed)} → ${JSON.stringify(d.exported)}`);

describe("fixtures/seed.json (S5)", () => {
  it("two exports are byte-identical, and equal the committed file", () => {
    const a = run();
    const b = run();
    expect(diff(a, b), "export 1 vs export 2").toEqual([]);
    expect(a === b, "byte-identical").toBe(true);
    const committed = readFileSync("fixtures/seed.json", "utf8");
    expect(diff(committed, a), "committed vs export").toEqual([]);
    expect(a === committed, "byte-identical to the committed file").toBe(true);
  }, 60_000);
});
