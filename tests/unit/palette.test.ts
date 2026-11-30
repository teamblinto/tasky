import { describe, expect, it } from "vitest";
import { NOTE_COLORS as protoNote, TEAM_COLORS as protoTeam } from "@prototype/lib/colors.js";
import { NOTE_COLORS, PRIORITY_COLORS, TEAM_COLORS } from "@/ui/palette";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("ui/palette", () => {
  it("TEAM_COLORS and NOTE_COLORS equal the prototype's lib/colors.js", () => {
    expect(TEAM_COLORS).toEqual(protoTeam);
    expect(NOTE_COLORS).toEqual(protoNote);
  });

  it("PRIORITY_COLORS equal the literal in TaskyModelBase renderVals (TMB:169-175)", () => {
    const src = readFileSync(path.join(process.env.PROTOTYPE_DIR!, "src/model/TaskyModelBase.js"), "utf8");
    const block = /var r = \{\s*(Urgent:[\s\S]*?)\};/.exec(src)![1];
    const proto = Object.fromEntries([...block.matchAll(/(\w+): "(#[0-9A-F]{6})"/g)].map((m) => [m[1], m[2]]));
    expect(PRIORITY_COLORS).toEqual(proto);
  });
});
