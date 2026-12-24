// The list of ordinary files in ../src/risk.ts is right only while these hold.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { imports, isOrdinary, PROTECTED_TABLE, riskyReasons } from "../src/risk.ts";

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
  const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((file) => {
    const full = path.join(root, file);
    return existsSync(full) && statSync(full).isFile();
  });
  if (!found) throw new Error(`${from} imports ${spec}, which names no file`);
  return found;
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
// Every root but app/: server code, and what builds and checks it. Test files
// ship nowhere and quote imports as text; lint/fixtures/ is wrong on purpose.
const server = () => [...["server", "db", "scripts", "runner", "lint"].flatMap(files), ...readdirSync(root).filter((file) => /\.(?:ts|mjs)$/.test(file))].filter((file) => !file.endsWith(".test.ts") && !file.startsWith("lint/fixtures/") && !file.endsWith(".d.ts"));

describe("the import tests", () => {
  it("fails on a local import that names no file", () => {
    expect(() => target("lib/store.ts", "../lib/live.js")).toThrow("lib/store.ts");
  });

  it("starts from the root's files and lint/ too", () => {
    expect(server()).toEqual(expect.arrayContaining(["server.ts", "proxy.ts", "next.config.ts", "eslint.config.mjs"]));
    expect(server().some((file) => file.startsWith("lint/"))).toBe(true);
    // Generated and not in git, such as next-env.d.ts, which names files of a build.
    expect(server().filter((file) => file.endsWith(".d.ts"))).toEqual([]);
  });

  it("a new file like any that loads sign-in, token, access or workflow code needs a person", () => {
    const core = /^server\/(?:auth|oauth|apiTokens|tokens|policy|mutation|runs|repo|runState|runnerAuth|workflow|collab\/revoke)\.ts$/;
    const loads = [...files("server"), ...files("app")].filter((file) => imports(readFileSync(path.join(root, file), "utf8")).some((found) => found.spec !== undefined && core.test(target(file, found.spec) ?? "")));
    expect(loads).toEqual(expect.arrayContaining(["server/tasks.ts", "server/trash.ts", "app/api/w/[ws]/snapshot/route.ts"]));
    const sha = "1".repeat(40);
    const unseen = loads.filter((file) => !riskyReasons(`:000000 100644 ${"0".repeat(40)} ${sha} A\0${file}\0`, () => readFileSync(path.join(root, file))).length);
    expect(unseen).toEqual([]);
  });

  it("the protected tables are named as in the schema", () => {
    const tables = [...readFileSync(path.join(root, "db/schema.ts"), "utf8").matchAll(/pgTable\(\s*"(\w+)"/g)].map((found) => found[1]!);
    expect(tables.filter((name) => PROTECTED_TABLE.test(name)).sort()).toEqual([
      "account", "ai_run_events", "ai_run_requests", "ai_runner_status", "ai_runs", "api_tokens", "audit_log", "creator_allowlist", "jwks", "memberships", "oauth_access_token", "oauth_client",
      "oauth_client_assertion", "oauth_client_resource", "oauth_consent", "oauth_refresh_token", "oauth_resource", "place_access", "project_workflows", "push_subscriptions", "session", "user", "verification", "workflow_stages", "workspaces",
    ]);
  });

  it("no ordinary ui/ file is reached from app/ by a static import, nor by the server at all", () => {
    expect(ordinaryIn("ui", reached(files("app"), false))).toEqual([]);
    expect(ordinaryIn("ui", reached(server(), true))).toEqual([]);
  });
});
