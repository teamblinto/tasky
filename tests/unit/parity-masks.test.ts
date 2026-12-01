// Every screenshot mask has an allowed reason, a note, a capture that
// exists, and a numbered entry in parity/differences.md (implementation-plan
// §5.2, §5.6).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CAPTURES } from "@/parity/captures";
import { MASKS } from "@/parity/masks";

const differences = readFileSync("parity/differences.md", "utf8");
const entries = new Set([...differences.matchAll(/^\| (\d+) \|/gm)].map((m) => m[1]));

describe("parity masks", () => {
  it.each(MASKS.map((m) => [m.capture, m.selector, m] as const))("%s %s", (_capture, _selector, mask) => {
    expect(["new-ui", "profile-control", "avatar-url"]).toContain(mask.reason);
    expect(mask.capture === "*" || CAPTURES.some((c) => c.id === mask.capture)).toBe(true);
    const ref = mask.note.match(/differences\.md #(\d+)/);
    expect(ref, "note points at a differences.md entry").not.toBeNull();
    expect(entries.has(ref![1]), `differences.md #${ref![1]} exists`).toBe(true);
  });
});
