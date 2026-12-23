// Whether `start` reviews changes and looks at the waiting ones. A file of its own: it replaces modules.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import type { Config } from "../src/config.ts";
import { start } from "../src/main.ts";
import type { RunDeps } from "../src/run.ts";
import { fakeTasky } from "./fake-tasky.ts";

const made = vi.hoisted(() => ({ deps: [] as RunDeps[], home: "" }));
// No systemd here.
vi.mock("../src/scope.ts", async (actual) => ({ ...(await actual<object>()), stopLeftovers: async () => {} }));
vi.mock("../src/redact.ts", async (actual) => {
  const real = await actual<typeof import("../src/redact.ts")>();
  // Never the login file of whoever runs the tests.
  return { ...real, createRedactor: (o: Parameters<typeof real.createRedactor>[0]) => real.createRedactor({ ...o, home: made.home }) };
});
vi.mock("../src/run.ts", async (actual) => {
  const real = await actual<typeof import("../src/run.ts")>();
  return { ...real, createRuns: (deps: RunDeps) => (made.deps.push(deps), real.createRuns(deps)) };
});

const home = (made.home = mkdtempSync(path.join(tmpdir(), "tasky-main-watch-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const keyPem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const approvers = [{ login: "bob", id: 7 }];
const github: Config["github"] = { appId: "1", keyPem, repos: ["acme/app"], approvers };

/** Until Tasky was asked `want`, then stops. What it was asked, and what the runs got. */
async function started(github: Config["github"], want: string) {
  const stop = new AbortController();
  const tasky = await fakeTasky((call) => (call.url.endsWith("/repo") ? { json: { watch: [], close: [] } } : { json: { run: null, pausedUntil: null, remove: [] } }));
  try {
    const config: Config = { url: tasky.url, token: `tskr_${"c".repeat(43)}`, maxRuns: 1, webDomains: [], runMemoryMax: "2G", github };
    const done = start(config, { stop: stop.signal, log: () => {}, home, readLogin: async () => ({ ok: true, endsAt: null }) });
    await vi.waitFor(() => expect(tasky.calls.some((c) => c.url === want)).toBe(true), 5_000);
    stop.abort();
    await done;
    return { asked: tasky.calls.map((c) => c.url), repository: made.deps.at(-1)!.repository };
  } finally {
    stop.abort();
    await tasky.close();
  }
}

it("reviews and watches with the App's settings", async () => {
  const { repository } = await started(github, "/api/runner/repo");
  expect(repository).toMatchObject({ repos: ["acme/app"], review: { approvers, ships: { any: expect.any(Function) } } });
});

it("does neither without them", async () => {
  const { asked, repository } = await started(undefined, "/api/runner/claim");
  expect(asked).not.toContain("/api/runner/repo");
  expect(repository).toBeUndefined();
});
