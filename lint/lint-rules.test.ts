// The custom lint rules fail on purpose on lint/fixtures (which `pnpm lint`
// ignores).
import { ESLint } from "eslint";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// The first test loads ESLint, which can take more than the usual 5 s.
vi.setConfig({ testTimeout: 20_000 });

const root = path.resolve(import.meta.dirname, "..");
const eslint = new ESLint({ cwd: root, ignore: false });

async function messages(fixture: string) {
  const [result] = await eslint.lintFiles([path.join(root, "lint/fixtures", fixture)]);
  return result.messages;
}
const ruleIds = async (fixture: string) => (await messages(fixture)).map((m) => m.ruleId ?? `fatal: ${m.message}`);

describe("hex allow-list", () => {
  it("fails on hexes outside the list, in className strings and Tailwind arbitrary values", async () => {
    expect(await ruleIds("hex-bad.tsx")).toEqual(["tasky/hex-allowlist", "tasky/hex-allowlist", "tasky/hex-allowlist"]);
  });

  it("fails inside template literals", async () => {
    expect(await ruleIds("template-bad.ts")).toEqual(["tasky/hex-allowlist"]);
  });

  it("passes prototype colours in any case and ignores non-colours", async () => {
    expect(await ruleIds("hex-ok.tsx")).toEqual([]);
  });
});

describe("SEC-27: no demo code", () => {
  it("bans imports of the prototype's demo layer and modules", async () => {
    const found = await messages("demo-import.ts");
    expect(found.every((m) => m.ruleId === "no-restricted-imports")).toBe(true);
    // One import per line 2-4; the vendor path matches two patterns.
    expect([...new Set(found.map((m) => m.line))]).toEqual([2, 3, 4]);
  });

  it("bans localStorage and sessionStorage outside the allowed file", async () => {
    const ids = await ruleIds("storage.ts");
    expect(ids.filter((id) => id === "no-restricted-globals" || id === "no-restricted-syntax")).toHaveLength(4);
  });
});
