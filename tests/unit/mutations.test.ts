// SEC-4: every mutation has a zod .strict() schema, and every state-changing
// route handler goes through the one wrapper. Adding a POST/PUT/PATCH/DELETE
// route that bypasses runMutation, or a mutation without a strict schema,
// fails here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineMutation, isStrict } from "@/server/mutation";
import { MUTATIONS } from "@/server/mutations";

/** Route files allowed to export write methods without runMutation, and why. */
const EXEMPT: Record<string, string> = {
  "app/api/auth/[...all]/route.ts": "Better Auth's own endpoints: its Origin/CSRF checks (security.md §4.5)",
  "app/api/test-auth/sign-in/route.testonly.ts": "test builds only; 404 in production (guards/test-auth.spec.ts)",
  "app/api/w/[ws]/files/route.ts": "a raw streamed body, not JSON: server/files.ts handleUpload does the same Origin, membership and policy checks (architecture.md §9, SEC-19)",
  "app/api/csp-report/route.ts": "browsers' CSP violation reports (security.md §8.8): writes one log line and no data, so no session or Origin (browsers send neither)",
  "app/api/mcp/route.ts": "AI apps, with an OAuth access token instead of a session: every change goes through executeMutation and the registry (server/mcp/tool.ts; tests/db/mcp.test.ts)",
  "app/api/runner/claim/route.ts": "the AI runner, with its own token instead of a session (server/runnerAuth.ts): the body is checked by a strict schema, and only runs and the runner's status change (server/runs.ts; tests/db/runner.test.ts)",
  "app/api/runner/runs/[id]/events/route.ts": "the AI runner, with its own token and the run's lease token instead of a session (server/runnerAuth.ts): the body is checked by a strict schema, and only that run and its events change (server/runs.ts; tests/db/runner.test.ts)",
  "app/api/runner/runs/[id]/finish/route.ts": "the AI runner, with its own token and the run's lease token instead of a session (server/runnerAuth.ts): the body is checked by a strict schema, and only that run and what follows from it on its task change (server/runs.ts; tests/db/runs.test.ts)",
  "app/api/runner/repo/route.ts": "the AI runner, with its own token instead of a session (server/runnerAuth.ts): the body is checked by a strict schema, and only the change of that run's task and what follows from it change (server/repo.ts; tests/db/repo.test.ts)",
  "app/api/runner/runs/[id]/files/route.ts": "a raw streamed body from the AI runner, with its own token and the run's lease token instead of a session: server/files.ts handleRunUpload saves it on that run's task only, checked again as it is saved (server/runs.ts holdRun; tests/db/runner.test.ts)",
};

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return /^route(\.testonly)?\.tsx?$/.test(name) ? [full.split(path.sep).join("/")] : [];
  });
}

describe("mutation schemas (SEC-4)", () => {
  it("has at least one mutation, each with a strict schema", () => {
    expect(Object.keys(MUTATIONS).length).toBeGreaterThan(0);
    for (const [name, def] of Object.entries(MUTATIONS)) {
      expect(def.name, name).toBe(name);
      expect(isStrict(def.schema), name).toBe(true);
      // An unknown key is rejected even when the rest is valid-shaped.
      expect(def.schema.safeParse({ __proto_probe: 1 }).success, name).toBe(false);
    }
  });

  it("refuses to define a mutation without .strict()", () => {
    expect(() => defineMutation({ name: "x", scope: "workspace", schema: z.object({}), run: async () => undefined })).toThrow(/strict/);
    expect(() => defineMutation({ name: "x", scope: "workspace", schema: z.object({}).passthrough(), run: async () => undefined })).toThrow(/strict/);
  });

  it("every write route handler dispatches through runMutation and the registry", () => {
    const files = routeFiles("app");
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      if (!/export\s+(async\s+)?(function|const)\s+(POST|PUT|PATCH|DELETE)\b/.test(src)) continue;
      if (EXEMPT[file]) continue;
      expect(src, `${file} writes without runMutation`).toMatch(/runMutation\(/);
      expect(src, `${file} must look mutations up in MUTATIONS`).toMatch(/MUTATIONS\[/);
    }
  });

  it("GET handlers never call runMutation (no side effects on GET, SEC-9)", () => {
    for (const file of routeFiles("app")) {
      const src = readFileSync(file, "utf8");
      if (/export\s+(async\s+)?(function|const)\s+GET\b/.test(src) && !EXEMPT[file]) expect(src, file).not.toMatch(/runMutation|\.insert\(|\.update\(|\.delete\(/);
    }
  });
});
