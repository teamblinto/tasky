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
  /** The person, who does what the lines say. `other` does something else first, and nothing more if it gives true. */
  async function run(names: string[] = [], other?: (time: number, number: number) => boolean | void) {
    const lines: string[] = [];
    const asked = new Map<string, number>();
    const codes = new Map<string, string>();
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
        if (other?.(time, number)) return;
        if (item === "risky") github.review(number, BOB, time === 1 ? "CHANGES_REQUESTED" : "APPROVED", time < 3 ? "Use another word." : `Fine. ${github.codeOn(number).toLowerCase()}`);
        else if (item === "bypass") expect(github.make(...line.split("rehearsal-repo.sh ")[1].split(" ")).status).toBe(0);
        else if (line.includes("/pull/")) {
          codes.set(item, github.codeOn(number));
          github.open(number);
          github.comment(number, BOB, "open");
        } else github.review(number, BOB, "APPROVED", codes.get(item));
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

  it("asks for the old code on an older page, which doesn't count for the new commit", async () => {
    created();
    const { all, lines } = await run(["oldpage"]);
    expect(all).toEqual([expect.stringMatching(/^PASS {2}oldpage: GitHub noted the NEW commit.*doesn't count for the new one/), expect.stringMatching(/^PASS {2}oldpage, dismissed/)]);
    expect(lines.find((line) => line.startsWith("DO NOW"))).toContain(`copy the code ${github.codeOn(1)} `);
  }, 60_000);

  it.each<[string, () => string | void]>([
    ["GitHub notes the commit the person saw", () => void (github.set.reviewNotes = "seen")],
    ["the person forgot it", () => "Fine."],
  ])("proves nothing about the code when %s", async (_, act) => {
    created();
    const text = act();
    const { bad } = await run(["oldpage"], (time, number) => {
      if (time !== 2 || text === undefined) return;
      github.review(number, BOB, "APPROVED", text);
      return true;
    });
    expect(bad).toEqual([expect.stringMatching(/^NOT RUN {2}oldpage: .*not put to the test/)]);
  }, 60_000);

  it("proves nothing by an approval that was sent too early, and asks again", async () => {
    created();
    const early = (time: number, number: number) => void (time === 1 && github.review(number, BOB, "APPROVED"));
    const { bad, lines } = await run(["oldpage"], early);
    expect(lines.join("\n")).toContain("sent too early");
    expect(bad).toEqual([]);
    expect(new Set(lines.flatMap((line) => /^DO NOW.*\/pull\/(\d+)/.exec(line)?.[1] ?? [])).size).toBe(2);

    const always = await run(["oldapp"], (_, number) => {
      github.review(number, BOB, "APPROVED");
      github.comment(number, BOB, "open");
      return true;
    });
    expect(always.all).toEqual([expect.stringMatching(/^NOT RUN {2}oldapp: .*too early/)]);
  }, 60_000);

  it("keeps the rules when the App goes on the bypass list and off it again", () => {
    created();
    const before = github.ruleset();
    expect(before.rules).toHaveLength(4);
    expect(github.make("bypass-on", NAME, "12").status).toBe(0);
    expect(github.ruleset()).toEqual({ ...before, bypass_actors: [{ actor_id: 12, actor_type: "Integration", bypass_mode: "always" }] });
    expect(github.make("bypass-off", NAME).status).toBe(0);
    expect(github.ruleset()).toEqual(before);
  }, 20_000);

  it("draws nothing from a merge once the rules are gone", async () => {
    created();
    const { bad, all } = await run(["bypass"], (time) => {
      github.keep({ ...github.ruleset(), rules: [], bypass_actors: time === 1 ? [{ actor_id: 12 }] : [] });
      return true;
    });
    expect(bad).toEqual([expect.stringMatching(/^FAIL {2}bypass, the rules while the App may bypass/), expect.stringMatching(/^FAIL {2}bypass, off again/)]);
    expect(all.join("\n")).not.toContain("MERGED");
  }, 60_000);

  it.each([
    ["/rulesets", [["NOT RUN", "the App may bypass"]]],
    ["/rules/", [["FAIL", "the ruleset"], ["NOT RUN", "the App may bypass"]]],
    ["/environments", [["FAIL", "the environment"]]],
  ])("does not take a refused %s for a good setting", async (refuses, missing) => {
    created();
    github.set.refuses = refuses;
    const { code, bad } = await run(["settings"]);
    expect(code).toBe(1);
    expect(bad).toEqual(missing.map(([verdict, what]) => expect.stringMatching(new RegExp(`^${verdict} +settings, ${what}.*could not read.*403`))));
  }, 60_000);

  it("does not take silence about the bypass for a no", async () => {
    created();
    github.set.tells = false;
    const { code, bad } = await run(["settings"]);
    expect([code, bad]).toEqual([1, [expect.stringMatching(/^NOT RUN {2}settings, the App may bypass/)]]);
  }, 60_000);

  it("waits for a new try that GitHub shows late", async () => {
    created();
    github.set.late = 400;
    const { bad } = await run(["cancelled"]);
    expect(bad).toEqual([]);
  }, 60_000);

  it("fails when a change that isn't taken back ends before the second restart", async () => {
    created();
    github.noRevert();
    const { bad } = await run(["restarted"]);
    expect(bad).toEqual([expect.stringMatching(/^FAIL {2}restarted: stopped; .*could not be taken back/)]);
  }, 60_000);

  it("merges a risky change only with the code, and says once that an approval without it didn't count", async () => {
    created();
    const { all, lines } = await run(["risky"]);
    expect(all).toEqual([expect.stringMatching(/^PASS {2}risky, refused once/), expect.stringMatching(/^PASS {2}risky, approved without the code/), expect.stringMatching(/^PASS {2}risky, approved:/)]);
    expect(lines.filter((line) => line.startsWith("DO NOW"))).toHaveLength(3);
    // Two questions, for two changes, and the one word in between.
    expect(github.said(1).map((text) => text.includes("didn't count"))).toEqual([false, false, true]);
  }, 60_000);

  it("proves nothing if the person puts the code where it should be missing", async () => {
    created();
    const { bad } = await run(["risky"], (time, number) => {
      if (time !== 2) return;
      github.review(number, BOB, "APPROVED", github.codeOn(number));
      return true;
    });
    expect(bad).toEqual([expect.stringMatching(/^NOT RUN {2}risky, approved without the code: the approval holds the code/)]);
  }, 60_000);

  it("proves nothing if the person asks for changes twice", async () => {
    created();
    const { bad } = await run(["risky"], (_, number) => {
      github.review(number, BOB, "CHANGES_REQUESTED", "Use another word.");
      return true;
    });
    expect(bad).toEqual([expect.stringMatching(/^NOT RUN {2}risky, approved without the code: .*has to be Approve/)]);
  }, 60_000);

  it("takes the same rules in another order for the same", async () => {
    created();
    const turned = (value: unknown): unknown =>
      Array.isArray(value) ? value.map(turned).reverse() : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, turned(v)] as const).reverse()) : value;
    const { bad } = await run(["bypass"], (time) => {
      const now = github.ruleset();
      github.keep({ ...now, rules: turned(now.rules) as typeof now.rules, bypass_actors: time === 1 ? [{ actor_id: 12 }] : [] });
      return true;
    });
    expect(bad).toEqual([]);
  }, 60_000);

  it("asks nobody for the bypass if GitHub merges without it", async () => {
    created();
    github.keep({ ...github.ruleset(), rules: [] });
    const { all, lines } = await run(["bypass"]);
    expect(all).toEqual([expect.stringMatching(/^FAIL {2}bypass, refused before: merged/)]);
    expect(lines.join("\n")).not.toContain("DO NOW");
  }, 60_000);

  it("asks again when one read fails", async () => {
    created();
    github.set.trips = /\/jobs$/;
    const { bad } = await run(["cancelled"]);
    expect([bad, github.set.trips]).toEqual([[], undefined]);
  }, 60_000);

  it("says why a run was not cancelled", async () => {
    created();
    github.set.refuses = "/actions/runs/";
    const { bad } = await run(["cancelled"]);
    expect(bad).toEqual([expect.stringMatching(/^FAIL {2}cancelled: .*cancel.*403/)]);
  }, 60_000);

  it("proves nothing if the person approves where they should refuse", async () => {
    created();
    const { bad } = await run(["risky"], (_, number) => {
      github.review(number, BOB, "APPROVED");
      return true;
    });
    expect(bad).toEqual([expect.stringMatching(/^NOT RUN {2}risky/)]);
  }, 60_000);
});

it("rehearses with the workflows' real names", () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, file), "utf8");
  const names = (text: string) => [...text.matchAll(/^ {4}name: (.*)$/gm)].map((match) => match[1].trim());
  for (const file of ["ci.yml", "deploy.yml"]) {
    expect(names(read(`../scripts/rehearsal/.github/workflows/${file}`))).toEqual(names(read(`../../.github/workflows/${file}`)));
  }
});
