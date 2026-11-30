import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const run = () =>
  execFileSync(process.execPath, ["--no-warnings", "scripts/export-seed.ts", "--stdout"], {
    env: { ...process.env, TZ: "UTC" },
    maxBuffer: 16 * 1024 * 1024,
  });
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

describe("fixtures/seed.json (S5)", () => {
  it("two exports are byte-identical, and equal the committed file", () => {
    const a = run();
    const b = run();
    expect(sha(a)).toBe(sha(b));
    expect(sha(a)).toBe(sha(readFileSync("fixtures/seed.json")));
  }, 60_000);
});
