// The list of ordinary files in ../src/risk.ts is right only while these hold.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { imports, isOrdinary } from "../src/risk.ts";

const root = path.join(import.meta.dirname, "../..");
const CODE = /\.[cm]?[jt]sx?$/;

function files(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const file = `${dir}/${entry.name}`;
    return entry.isDirectory() ? files(file) : CODE.test(file) && !file.includes(".testonly.") ? [file] : [];
  });
}

/** The file an import names, or nothing for a package. */
function target(from: string, spec: string): string | undefined {
  const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(from), spec) : undefined;
  if (base === undefined) return undefined;
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((file) => {
    const full = path.join(root, file);
    return existsSync(full) && statSync(full).isFile();
  });
}

/** Every file the roots load, with the way there. `import type` loads nothing. */
function reached(roots: string[], dynamic: boolean): Map<string, string> {
  const seen = new Map(roots.map((file) => [file, file]));
  for (const [file, way] of seen) {
    if (!CODE.test(file)) continue;
    for (const found of imports(readFileSync(path.join(root, file), "utf8"))) {
      const next = found.spec === undefined || (found.dynamic && !dynamic) ? undefined : target(file, found.spec);
      if (next && !next.includes(".testonly.") && !seen.has(next)) seen.set(next, `${way} > ${next}`);
    }
  }
  return seen;
}

const ordinaryIn = (dir: string, seen: Map<string, string>) => [...seen].filter(([file]) => file.startsWith(`${dir}/`) && isOrdinary(file)).map(([, way]) => way);
const server = () => [...["server", "db", "scripts", "runner"].flatMap(files), "server.ts", "proxy.ts"];

describe("the import tests", () => {
  it("no ordinary lib/ file is reached from server/, db/, scripts/, runner/ or app/", () => {
    expect(ordinaryIn("lib", reached(server(), true))).toEqual([]);
    expect(ordinaryIn("lib", reached(files("app"), false))).toEqual([]);
  });

  it("no ordinary ui/ file is reached from app/ by a static import, nor by the server at all", () => {
    expect(ordinaryIn("ui", reached(files("app"), false))).toEqual([]);
    expect(ordinaryIn("ui", reached(server(), true))).toEqual([]);
  });
});
