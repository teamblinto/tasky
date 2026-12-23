// `start` with a change on its way. A file of its own: it replaces modules.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { start } from "../src/main.ts";
import { fakeTasky } from "./fake-tasky.ts";

const github = vi.hoisted(() => ({ asked: [] as unknown[][], answer: () => {} }));
// No systemd here, and never the real GitHub.
vi.mock("../src/scope.ts", async (actual) => ({ ...(await actual<object>()), stopLeftovers: async () => {} }));
vi.mock("../src/github.ts", async (actual) => ({
  ...(await actual<object>()),
  createGitHub: () => ({
    pull: (...args: unknown[]) => {
      github.asked.push(args);
      return new Promise((_, no) => (github.answer = () => no(new Error("late"))));
    },
  }),
}));

const windows = process.platform === "win32";
if (windows) console.log("Skipped on Windows: ship.json's lock is an abstract socket (Linux). CI runs this test.");
const home = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-main-ship-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

it.skipIf(windows)("goes on claiming while it follows a change, and keeps the folder of its task", async () => {
  const taskId = "task123456";
  const [mine, other] = [taskId, "task234567"].map((id) => path.join(home, "projects/project123/tasks", id));
  for (const folder of [mine, other, path.join(home, "runner")]) mkdirSync(folder, { recursive: true });
  const ship = { taskId, runId: "run1234567", attempt: 1, url: "https://github.com/Acme/App/pull/7", number: 7, n: 1, branch: `tasky/${taskId}-1`, commit: "a".repeat(40) };
  writeFileSync(path.join(home, "runner/ship.json"), JSON.stringify(ship));
  const tasky = await fakeTasky(() => ({ json: { run: null, pausedUntil: null, remove: [taskId, "task234567"] } }));
  const stop = new AbortController();
  const config = { url: tasky.url, token: `tskr_${"c".repeat(43)}`, maxRuns: 1, webDomains: [], runMemoryMax: "2G", github: { appId: "1", keyPem: "x".repeat(40), repos: ["acme/app"], approvers: [] } };
  const done = start(config, { stop: stop.signal, log: () => {}, home, readLogin: async () => ({ ok: true, endsAt: null }) as never });
  try {
    await vi.waitFor(() => expect(tasky.calls.length).toBeGreaterThanOrEqual(2), { timeout: 8_000 });
    await vi.waitFor(() => expect(existsSync(other)).toBe(false));
    expect(github.asked).toEqual([["acme/app", 7]]);
    expect(existsSync(mine)).toBe(true);
  } finally {
    stop.abort();
    github.answer();
    await done;
    await tasky.close();
  }
}, 15_000);
