// The rehearsal against a stand-in for GitHub: what it refuses, and that each
// case can end well, so that on the real one only GitHub's answers are open.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ITEMS, readSettings, rehearse } from "../scripts/check-ship.ts";
import { REQUIRED_CHECKS } from "../src/ship.ts";
import { fakeRehearsal } from "./fake-rehearsal.ts";

const remote = vi.hoisted(() => ({ url: "" }));
vi.mock("../src/repo.ts", async (actual) => {
  const all = await actual<typeof import("../src/repo.ts")>();
  return { ...all, openRepo: (task: Parameters<typeof all.openRepo>[0]) => all.openRepoAt(remote.url, task) };
});
// Every wait of the runner and of the rehearsal goes 100 times as fast.
vi.mock("../src/tasky.ts", async (actual) => {
  const all = await actual<typeof import("../src/tasky.ts")>();
  return { ...all, sleep: (ms: number, signal: AbortSignal) => all.sleep(ms / 100, signal) };
});

const home = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-check-ship-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const key = (folder: string) => {
  mkdirSync(path.join(home, folder), { recursive: true });
  const file = path.join(home, folder, "app.key");
  writeFileSync(file, pem, { mode: 0o600 });
  return file;
};
const system = { uid: 1000, node: "22.18.0", home };
const good = { REHEARSAL_REPO: "Acme/tasky-rehearsal", REHEARSAL_APP_ID: "12", REHEARSAL_KEY_FILE: key("keys"), REHEARSAL_APPROVER: "bob:7" };

describe("the settings of the rehearsal", () => {
  it("name the one repository, and take nothing from the live runner's", () => {
    const live = { REPO_ALLOWLIST: "teamblinto/tasky", GITHUB_APP_ID: "99", GITHUB_APP_KEY_FILE: "/live", REPO_APPROVERS: "eve:8", TASKY_URL: "https://tasky.example.com", RUNNER_TOKEN: `tskr_${"l".repeat(43)}`, ANTHROPIC_API_KEY: "x" };
    const config = readSettings({ ...live, ...good }, system);
    expect(config.github).toMatchObject({ appId: "12", repos: ["acme/tasky-rehearsal"], approvers: [{ login: "bob", id: 7 }] });
    expect(config.url).not.toContain("example.com");
    expect(config.token).not.toBe(live.RUNNER_TOKEN);
  });

  it.each(["teamblinto/tasky", "TeamBlinto/Tasky", "acme/other", "acme/tasky-rehearsal-2", "acme/my-tasky-rehearsal", "acme/tasky-rehearsal,teamblinto/tasky", "teamblinto/tasky,acme/tasky-rehearsal", "acme/tasky-rehearsal/../tasky", "tasky-rehearsal", "acme/tasky-rehearsal\n", " acme/tasky-rehearsal"])("refuse %j", (repo) => {
    expect(() => readSettings({ ...good, REHEARSAL_REPO: repo }, system)).toThrow("REHEARSAL_REPO must be <owner>/tasky-rehearsal");
  });

  it.each(Object.keys(good))("need %s, also with the live runner's settings there", (name) => {
    expect(() => readSettings({ REPO_ALLOWLIST: "acme/tasky-rehearsal", GITHUB_APP_ID: "99", GITHUB_APP_KEY_FILE: good.REHEARSAL_KEY_FILE, REPO_APPROVERS: "eve:8", ...good, [name]: undefined }, system)).toThrow(name);
  });

  it("take one approver", () => {
    expect(() => readSettings({ ...good, REHEARSAL_APPROVER: "bob:7,eve:8" }, system)).toThrow("REHEARSAL_APPROVER");
  });

  it("name the variable that is wrong", () => {
    for (const [name, value] of [["REHEARSAL_APP_ID", "x"], ["REHEARSAL_KEY_FILE", path.join(home, "none.pem")], ["REHEARSAL_APPROVER", "bob"]]) expect(() => readSettings({ ...good, [name]: value }, system)).toThrow(new RegExp(`^${name} `));
  });

  it("leave a key in the live runner's folder alone, and never name it", () => {
    const file = key("runner");
    let said = "";
    try {
      readSettings({ ...good, REHEARSAL_KEY_FILE: file }, system);
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain("REHEARSAL_KEY_FILE");
    expect(said).not.toContain(file);
  });
});

const windows = process.platform === "win32";
const systemd = !windows && spawnSync("systemd-run", ["--user", "--scope", "--quiet", "true"], { env: { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}` }, timeout: 10_000 }).status === 0;
if (process.env.REQUIRE_SYSTEMD && !systemd) throw new Error("systemd-run --user does not work here");
if (!systemd) console.log("Skipped: systemd-run --user does not work here. CI runs these tests.");
const NAME = "acme/tasky-rehearsal";
const BOB = { id: 7, login: "bob" };

describe.runIf(systemd)("the rehearsal", () => {
  let github: ReturnType<typeof fakeRehearsal>;
  const real = globalThis.fetch;
  beforeEach(() => {
    const root = realpathSync(mkdtempSync(path.join(home, "github-")));
    github = fakeRehearsal(root, NAME);
    remote.url = github.bare;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === "127.0.0.1") return real(input, init);
      if (url.hostname !== "api.github.com") throw new Error(`a call to ${url.hostname}`);
      return github.fetch(url, init);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  function created() {
    const { status, stderr } = github.make("create", NAME);
    expect([status, stderr]).toEqual([0, ""]);
    github.ready();
  }
  /** The person, who does what the lines say. */
  async function run(...names: string[]) {
    const lines: string[] = [];
    const asked = new Map<string, number>();
    const code = await rehearse({
      config: readSettings(good, system),
      names,
      stop: new AbortController().signal,
      print(line) {
        lines.push(line);
        const [, item] = /^DO NOW {2}(\w+)/.exec(line) ?? [];
        if (!item) return;
        const time = (asked.get(item) ?? 0) + 1;
        asked.set(item, time);
        const number = Number(/\/pull\/(\d+)/.exec(line)?.[1] ?? asked.get(`${item} pull`));
        asked.set(`${item} pull`, number);
        if (item === "risky") github.review(number, BOB, time === 1 ? "CHANGES_REQUESTED" : "APPROVED", "Use another word.");
        else if (item === "bypass") github.set.bypass = line.includes("bypass-on");
        else if (time === 1) {
          github.open(number);
          github.comment(number, BOB, "open");
        } else github.review(number, BOB, "APPROVED");
      },
    });
    const all = lines.filter((line) => /^(PASS|FAIL|NOT RUN) /.test(line));
    return { code, lines, all, bad: all.filter((line) => !line.startsWith("PASS")) };
  }

  it("makes its repository only when told to, and only one of that name", () => {
    for (const args of [[], ["create"], ["create", "teamblinto/tasky"], ["bypass-on", "teamblinto/tasky", "1"], ["create", `${NAME}x`], ["bypass-on", NAME], ["other", NAME]]) expect(github.make(...args).status).toBe(2);
    expect(existsSync(github.told)).toBe(false);
    created();
    const told = readFileSync(github.told, "utf8");
    for (const context of REQUIRED_CHECKS) expect(told).toContain(`{"context": "${context}", "integration_id": 15368}`);
    expect(github.git(github.bare, "show", "main:REHEARSAL")).toBe(NAME);
    expect(github.git(github.bare, "ls-tree", "main", "rehearse.sh")).toContain("100755");
    expect(github.git(github.bare, "diff", "--name-only", "before", "main")).toBe(".github/workflows/ci.yml");
  }, 20_000);

  it("writes nothing to a repository without its mark", async () => {
    created();
    github.git(path.join(github.bare, "../work"), "rm", "--quiet", "REHEARSAL");
    github.git(path.join(github.bare, "../work"), "commit", "--quiet", "-m", "no mark");
    github.git(path.join(github.bare, "../work"), "push", "--quiet", "origin", "HEAD:main");
    await expect(run()).rejects.toThrow("has no file REHEARSAL");
    expect([github.writes, github.pulls]).toEqual([[], []]);
  }, 20_000);

  it("tries every item, and leaves only what was merged", async () => {
    created();
    const { code, bad, all, lines } = await run();
    expect(bad, lines.join("\n")).toEqual([]);
    expect(code).toBe(0);
    expect(new Set(all.map((line) => /^PASS {2}(\w+)/.exec(line)![1]))).toEqual(new Set(ITEMS));
    expect(github.pulls.filter((pull) => pull.state === "open")).toEqual([]);
    expect(github.git(github.bare, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/before\nrefs/heads/main");
    expect(lines.join("\n")).not.toContain("ghs_fake");
  }, 180_000);

  it("fails when GitHub notes the newest commit in an approval of an older page", async () => {
    created();
    github.set.reviewNotes = "newest";
    const { code, bad } = await run("oldpage");
    expect(code).toBe(1);
    expect(bad).toEqual([expect.stringContaining("COUNTS for the new one")]);
  }, 60_000);
});

it("rehearses with the workflows' real names", () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, file), "utf8");
  const names = (text: string) => [...text.matchAll(/^ {4}name: (.*)$/gm)].map((match) => match[1].trim());
  for (const file of ["ci.yml", "deploy.yml"]) {
    expect(names(read(`../scripts/rehearsal/.github/workflows/${file}`))).toEqual(names(read(`../../.github/workflows/${file}`)));
  }
});
