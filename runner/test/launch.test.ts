// The real thing: real processes and, where the user has one, their real
// systemd. Units here are called tasky-test-… and live in a slice of their own,
// so a run on this machine is never touched.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "../../lib/ids.ts";
import { beginCommand, claudeEnv, clearNestedGit, launchClaude } from "../src/launch.ts";
import { checkSystemd, launched, scopeName, stopLeftovers, stopScope, wasKilledForMemory } from "../src/scope.ts";

const SLICE = `tasky-test-${createId()}.slice`;
const LIMITS = { memoryMax: "200M", slice: SLICE };
const RUNTIME = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}`;
const works = spawnSync("systemd-run", ["--user", "--scope", "--quiet", `--slice=${SLICE}`, "true"], { env: { ...process.env, XDG_RUNTIME_DIR: RUNTIME }, timeout: 10_000 }).status === 0;
if (process.env.REQUIRE_SYSTEMD && !works) throw new Error("systemd-run --user does not work here");

const newName = () => `tasky-test-${createId()}-1`;
const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { env: { ...process.env, XDG_RUNTIME_DIR: RUNTIME }, encoding: "utf8" }).stdout.trim();
const property = (unit: string, name: string) => systemctl("show", unit, `--property=${name}`, "--value");
const alive = (pid: number) => {
  try {
    // A zombie is dead: only its parent has yet to notice.
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};

let dir: string;
let started: ChildProcess[] = [];
beforeEach(() => void (dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-launch-")))));
afterEach(() => {
  vi.unstubAllEnvs();
  for (const child of started) {
    // Only groups made here: each of these children leads its own.
    if (child.pid && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL");
  }
  started = [];
  rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  if (works) systemctl("stop", SLICE);
});

/** No systemd: an empty runtime folder. */
const withoutSystemd = () => {
  vi.stubEnv("XDG_RUNTIME_DIR", dir);
  vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", undefined);
};
/** A user manager that is there, by its socket, but doesn't answer. */
const brokenSystemd = () => {
  withoutSystemd();
  mkdirSync(path.join(dir, "systemd"));
  writeFileSync(path.join(dir, "systemd/private"), "");
};

function launch(command: string, args: string[] = [], o: { name?: string; limits?: { memoryMax: string; slice?: string }; env?: SpawnOptions["env"]; cwd?: string; signal?: AbortSignal } = {}) {
  let out = "";
  let err = "";
  const child = launchClaude(
    { command, args, cwd: o.cwd ?? dir, env: o.env ?? { PATH: process.env.PATH, HOME: dir }, signal: o.signal ?? new AbortController().signal },
    o.name ?? newName(),
    o.limits ?? LIMITS,
    (text) => (err += text),
  );
  started.push(child as unknown as ChildProcess);
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdout.on("data", (d) => (out += d));
  const exit = new Promise<number | string | null>((done) => (child as unknown as ChildProcess).on("close", (code, signal) => done(code ?? signal)));
  return { child, exit, out: () => out, err: () => err };
}
const sh = (script: string, o: Parameters<typeof launch>[2] = {}) => launch("/bin/sh", ["-c", script], o);
/** The pids a script wrote, one a line, once there are `n`. */
const pids = (read: () => string, n = 1) =>
  vi.waitFor(() => {
    const found = read().split("\n").slice(0, -1).filter((l) => /^\d+$/.test(l)).map(Number);
    expect(found.length).toBeGreaterThanOrEqual(n);
    return found;
  }, 10_000);
const dead = (pid: number, within: number) => vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: within, interval: 50 });

/** A runner of its own that launches `script`, to be killed. */
function launcher(script: string, name: string) {
  const code = `
    import { launchClaude } from ${JSON.stringify(path.join(import.meta.dirname, "../src/launch.ts"))};
    const child = launchClaude({ command: "/bin/sh", args: ["-c", ${JSON.stringify(script)}], cwd: ${JSON.stringify(dir)}, env: process.env, signal: new AbortController().signal }, ${JSON.stringify(name)}, ${JSON.stringify(LIMITS)});
    child.stdout.pipe(process.stdout);
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { detached: true, stdio: ["ignore", "pipe", "inherit"] });
  started.push(child);
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  return { child, out: () => out };
}

describe("names", () => {
  it("makes a scope name from a run id and an attempt", () => {
    expect(scopeName("run1234567", 2)).toBe("tasky-run-run1234567-2");
  });

  it.each([["run123456", 1], ["run12345678", 1], ["Run1234567", 1], ["run-123456", 1], ["run123456\n", 1], ["../../abcd", 1], ["run1234567", 0], ["run1234567", 1.5], ["run1234567", NaN]])("refuses %j, attempt %s", (id, attempt) => {
    expect(() => scopeName(id, attempt)).toThrow();
  });

  it.each(["", "app", "tasky-run-*", "tasky-run-run1234567-1.scope", "--all", "tasky-run-run1234567-1\n"])("touches no unit called %j", async (name) => {
    expect(() => launch("true", [], { name })).toThrow("scope name");
    await expect(stopScope(name)).rejects.toThrow("scope name");
    await expect(wasKilledForMemory(name)).rejects.toThrow("scope name");
  });

  it.each(["app.slice", "tasky.slice", "tasky-test.slice", "-.slice", "*"])("touches no slice called %j", async (slice) => {
    expect(() => launch("true", [], { limits: { memoryMax: "200M", slice } })).toThrow("slice name");
    await expect(stopLeftovers(slice)).rejects.toThrow("slice name");
  });
});

/** Everything a run may see. */
const LISTED = {
  LANG: "C.UTF-8",
  TZ: "Europe/Berlin",
  MCP_CONNECTION_NONBLOCKING: "0",
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  DISABLE_AUTOUPDATER: "1",
  DISABLE_ERROR_REPORTING: "1",
  BUN_ENABLE_CRASH_REPORTING: "0",
};
const PLANTED = Object.fromEntries(
  [
    "RUNNER_TOKEN", "TASKY_URL", "FAKE_DATABASE_URL", "FAKE_API_TOKEN", "PLAIN", "SSH_AUTH_SOCK", "DBUS_SESSION_BUS_ADDRESS", "GIT_CONFIG_GLOBAL", "NODE_OPTIONS_X", "LD_X",
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR",
    // T3 Code's list of what a Claude Code session hands to its children (ClaudeHome.ts).
    "CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_HOST_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_DESKTOP_APP_VERSION", "CLAUDE_EFFORT", "CLAUDE_PID", "CLAUDE_AGENT_SDK_VERSION",
  ].map((name) => [name, `planted-${name}`]),
);
async function environment() {
  for (const [name, value] of Object.entries(PLANTED)) vi.stubEnv(name, value);
  const wrong = { BUN_ENABLE_CRASH_REPORTING: "1", CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "0", TMPDIR: "/tmp", LANG: LISTED.LANG, TZ: LISTED.TZ, MCP_CONNECTION_NONBLOCKING: "0", HOME: "/home/x", PATH: "./bin::/usr/bin:node_modules/.bin:/bin:" };
  const p = launch("env", ["-0"], { env: { ...process.env, ...wrong } });
  expect(await p.exit).toBe(0);
  return Object.fromEntries(p.out().split("\0").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}
const expected = (runtime: string) => ({ ...LISTED, PATH: "/usr/bin:/bin", HOME: "/home/x", TMPDIR: path.join(dir, "tmp"), XDG_RUNTIME_DIR: runtime });

describe("the environment in a repository", () => {
  const from = { ...PLANTED, PATH: "/usr/bin", HOME: "/home/x", LANG: LISTED.LANG, TZ: LISTED.TZ, MCP_CONNECTION_NONBLOCKING: "0" };
  const today = { ...LISTED, PATH: "/usr/bin", HOME: "/home/x", TMPDIR: "/t/tmp" };
  const REPO = {
    // Else Claude Code puts files of its own into repo/.
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "0",
    GIT_DIR: "/git/t.git", GIT_WORK_TREE: "/t/repo", GIT_OPTIONAL_LOCKS: "0",
    npm_config_store_dir: "/t/tmp/store", npm_config_package_import_method: "copy", npm_config_userconfig: "/dev/null", XDG_CACHE_HOME: "/t/tmp/cache", TMPDIR: "/t/run",
  };

  it("is as ever without one", () => expect(claudeEnv(from, "/t")).toEqual(today));
  it("holds only these in one, whatever the runner's own says", () => {
    const own = { ...from, GIT_DIR: "/x", GIT_WORK_TREE: "/x", npm_config_userconfig: "/x", XDG_CACHE_HOME: "/x" };
    expect(claudeEnv(own, "/t", { gitDir: "/git/t.git", shell: false })).toEqual({ ...today, ...REPO });
  });
  it("and these for a shell", () => {
    expect(claudeEnv(from, "/t", { gitDir: "/git/t.git", shell: true })).toEqual({ ...today, ...REPO, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1" });
  });
});

describe("without systemd", () => {
  beforeEach(withoutSystemd);

  it.each([undefined, "", "0", "true"])("refuses to launch, to start and to call anything stopped, with RUNNER_ALLOW_NO_SCOPE=%j", async (value) => {
    vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", value);
    const ran = path.join(dir, "ran");
    expect(() => sh(`touch ${ran}`)).toThrow("systemd user manager");
    await expect(checkSystemd()).rejects.toThrow("systemd user manager");
    await expect(stopScope(newName())).rejects.toThrow("did not stop");
    await expect(stopLeftovers(SLICE)).rejects.toThrow("did not stop");
    await expect(wasKilledForMemory(newName())).rejects.toThrow("memory");
    expect(existsSync(ran)).toBe(false);
  });

  it("ends the group of a run whose manager went away, but does not call it stopped", async () => {
    vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", "1");
    const name = newName();
    const p = sh("echo $$; exec sleep 60", { name });
    const [pid] = await pids(p.out);
    vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", undefined);
    await expect(stopScope(name)).rejects.toThrow("did not stop");
    expect(alive(pid)).toBe(false);
  });
});

describe("without systemd, when that is allowed", () => {
  beforeEach(() => {
    withoutSystemd();
    vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", "1");
  });

  it("passes the check at the start", () => checkSystemd());

  it("leaves out a PATH with only relative folders, which would mean the task folder", async () => {
    const p = launch("/usr/bin/env", [], { env: { PATH: "./bin::node_modules/.bin" } });
    expect(await p.exit).toBe(0);
    expect(p.out()).not.toMatch(/^PATH=/m);
  });

  it("throws, and does not crash the runner, when no file can be opened", () => {
    // As the SDK does: it uses stdin before it listens for "error".
    const code = `
      import { openSync } from "node:fs";
      import { launchClaude } from ${JSON.stringify(path.join(import.meta.dirname, "../src/launch.ts"))};
      process.on("uncaughtException", (e) => { console.log("UNCAUGHT", e.code); process.exit(9); });
      console.log("ready");
      try { for (;;) openSync("/dev/null"); } catch {}
      try {
        launchClaude({ command: "true", args: [], cwd: "/", env: {}, signal: new AbortController().signal }, "${newName()}", ${JSON.stringify(LIMITS)}).stdin.on("error", () => {});
      } catch (e) { console.log("THROWN", e.message); }
      setTimeout(() => console.log("goes on"), 200);`;
    const run = spawnSync("/bin/sh", ["-c", 'ulimit -n 200; exec "$@"', "sh", process.execPath, "--input-type=module", "-e", code], { encoding: "utf8", timeout: 10_000 });
    expect(run.stdout).toBe("ready\nTHROWN Claude could not be started: probably too many open files\ngoes on\n");
  });

  it("starts no shell, whose commands it could not end", () => {
    expect(() => launchClaude({ command: "true", args: [], cwd: dir, env: {}, signal: new AbortController().signal }, newName(), LIMITS, undefined, { dir, gitDir: dir, shell: true })).toThrow("scope");
  });

  it("starts in repo/ with the task's folder for its temporary files", async () => {
    mkdirSync(path.join(dir, "repo"));
    const child = launchClaude({ command: "sh", args: ["-c", "pwd; echo $TMPDIR; echo $GIT_DIR"], cwd: path.join(dir, "repo"), env: { PATH: process.env.PATH }, signal: new AbortController().signal }, newName(), LIMITS, undefined, { dir, gitDir: "/git/t.git", shell: false });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    await new Promise((done) => (child as unknown as ChildProcess).on("close", done));
    expect(out).toBe(`${dir}/repo\n${dir}/run\n/git/t.git\n`);
    expect(existsSync(path.join(dir, "repo/tmp"))).toBe(false);
  });

  it("passes the listed variables and nothing else", async () => {
    expect(await environment()).toEqual(expected(dir));
    expect(statSync(path.join(dir, "tmp")).mode & 0o777).toBe(0o700);
  });

  it("carries stdin, stdout, arguments and the exit code", async () => {
    const args = ["a b", "$HOME", "${HOME} %h `id`", "'\"", "--", ""];
    const p = launch(process.execPath, ["-e", "process.stdin.on('data', (d) => { console.log(JSON.stringify([String(d), process.cwd(), ...process.argv.slice(1)])); process.exit(7); })", "--", ...args]);
    p.child.stdin.write("hello");
    expect(await p.exit).toBe(7);
    expect(JSON.parse(p.out())).toEqual(["hello", dir, ...args]);
  });

  it("drains stderr, more than a pipe holds", async () => {
    const p = launch(process.execPath, ["-e", "require('fs').writeSync(2, 'x'.repeat(1 << 20)); console.log('done')"]);
    expect(await p.exit).toBe(0);
    expect([p.out(), p.err().length]).toEqual(["done\n", 1 << 20]);
  });

  it.each([
    ["ends at once", "true", undefined, 0],
    ["isn't there", "/no/such/claude", undefined, 127],
    ["has no folder", "true", "/no/such/folder", 125],
  ])("reports the exit of a command that %s", async (_, command, cwd, code) => {
    const p = launch(command, [], { cwd });
    expect(await p.exit).toBe(code);
  });

  it("does not start the command when it can't be spawned, and frees the name", async () => {
    const name = newName();
    const tooLong = "x".repeat(200_000);
    let failed: unknown;
    try {
      const child = launchClaude({ command: "true", args: [tooLong], cwd: dir, env: {}, signal: new AbortController().signal }, name, LIMITS);
      failed = await new Promise((done) => child.on("error", done));
    } catch (error) {
      failed = error;
    }
    expect((failed as NodeJS.ErrnoException).code).toBe("E2BIG");
    await stopScope(name);
    expect(await launch("true", [], { name }).exit).toBe(0);
  });

  it("refuses a second process under a name still in use", async () => {
    const name = newName();
    const p = sh("echo $$; exec sleep 60", { name });
    const [pid] = await pids(p.out);
    expect(() => launch("true", [], { name })).toThrow("still running");
    expect(alive(pid)).toBe(true);
    await stopScope(name);
  });

  it("ends the process when the SDK aborts", async () => {
    const stop = new AbortController();
    const p = sh("echo $$; exec sleep 60", { signal: stop.signal });
    await pids(p.out);
    stop.abort();
    expect(await p.exit).toBe("SIGTERM");
  });

  it("ends the children a command leaves behind", async () => {
    const p = sh("sleep 60 >/dev/null 2>&1 & echo $!");
    const [pid] = await pids(p.out);
    expect(await p.exit).toBe(0);
    await dead(pid, 2_000);
  });

  it("stopScope ends the group, also one that ignores SIGTERM, and can be repeated", async () => {
    const name = newName();
    const p = sh("trap '' TERM; sh -c 'echo $$; while :; do sleep 1; done' & echo $$; wait", { name });
    const found = await pids(p.out, 2);
    const at = Date.now();
    await stopScope(name);
    expect(Date.now() - at).toBeLessThan(3_000);
    expect(await p.exit).toBe("SIGKILL");
    for (const pid of found) await dead(pid, 1_000);
    await stopScope(name);
    expect(await wasKilledForMemory(name)).toBe(false);
    await stopLeftovers(SLICE);
  });

  it("killing the launcher kills a grandchild", async () => {
    const l = launcher("sh -c 'echo $$; exec sleep 60' & echo $$; wait", newName());
    const found = await pids(l.out, 2);
    process.kill(l.child.pid!, "SIGKILL");
    for (const pid of found) await dead(pid, 8_000);
  }, 20_000);
});

describe("with a systemd that fails", () => {
  beforeEach(brokenSystemd);
  const programs = (systemctlScript: string) => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\n${systemctlScript}\n`);
    chmodSync(path.join(bin, "systemctl"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  };

  it("never runs the command without its limits", async () => {
    const ran = path.join(dir, "ran");
    const refused = sh(`touch ${ran}`);
    expect(await refused.exit).not.toBe(0);
    expect(refused.err()).not.toBe("");
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    symlinkSync("/bin/mkdir", path.join(bin, "mkdir"));
    const missing = sh(`touch ${ran}`, { env: { PATH: bin } });
    expect(await missing.exit).toBe(127);
    expect(existsSync(ran)).toBe(false);
  });

  it("does not pass the check at the start", async () => {
    vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", "1");
    await expect(checkSystemd()).rejects.toThrow("systemd user manager");
  });

  it("says so when it can't tell whether a scope is gone", async () => {
    await expect(stopScope(newName())).rejects.toThrow("did not stop");
    await expect(stopLeftovers(SLICE)).rejects.toThrow("did not stop");
    // Not "no": the caller would take a killed run for a finished one.
    await expect(wasKilledForMemory(newName())).rejects.toThrow("memory");
  });

  it("gives up on a stop that hangs", async () => {
    programs('case "$2" in show) printf "LoadState=loaded\\nActiveState=active\\nResult=success\\nControlGroup=\\n";; *) exec sleep 60;; esac');
    const at = Date.now();
    await expect(stopScope(newName())).rejects.toThrow("did not stop");
    expect(Date.now() - at).toBeLessThan(20_000);
  }, 30_000);

  it("gives up when every call hangs", async () => {
    programs("exec sleep 60");
    await expect(stopScope(newName())).rejects.toThrow("did not stop");
  }, 40_000);
});

describe.runIf(works)("in a systemd scope", () => {
  beforeEach(() => vi.stubEnv("XDG_RUNTIME_DIR", RUNTIME));
  const gone = (name: string) => expect(property(`${name}.scope`, "LoadState")).toBe("not-found");
  const STUBBORN = "trap '' TERM HUP; echo $$; while :; do sleep 1; done";
  /** Out of the process group, as a daemon would be. */
  const daemon = `setsid sh -c "${STUBBORN.replaceAll("$$", "\\$\\$")}" &`;

  it("passes the check at the start", () => checkSystemd());

  it("puts the process under its limits", async () => {
    const name = newName();
    const p = sh("echo $$; exec sleep 60", { name });
    const [pid] = await pids(p.out);
    expect(readFileSync(`/proc/${pid}/cgroup`, "utf8")).toContain(`/${SLICE}/${name}.scope`);
    const shown = systemctl("show", `${name}.scope`, "--property=MemoryMax,MemorySwapMax,TasksMax,CPUQuotaPerSecUSec,OOMPolicy,TimeoutStopUSec,Delegate,Description");
    expect(Object.fromEntries(shown.split("\n").map((l) => l.split("=")))).toEqual({
      MemoryMax: String(200 << 20), MemorySwapMax: "0", TasksMax: "512", CPUQuotaPerSecUSec: "2s", OOMPolicy: "stop", TimeoutStopUSec: "10s", Delegate: "yes",
      // Not the command line, which systemd would write to its log.
      Description: name,
    });
    await stopScope(name);
    gone(name);
  });

  it("passes the listed variables and nothing else", async () => {
    expect(await environment()).toEqual(expected(RUNTIME));
  });

  it("leaves $ and % in arguments alone, and carries the exit code", async () => {
    const args = ["$HOME", "${HOME} %h", "a b", ""];
    const p = launch(process.execPath, ["-e", "console.log(JSON.stringify(process.argv.slice(1))); process.exit(7)", "--", ...args]);
    expect(await p.exit).toBe(7);
    expect(JSON.parse(p.out())).toEqual(args);
  });

  describe("a command", () => {
    const repo = () => path.join(dir, "repo");
    /** Stands for Claude: starts what is asked for on its stdin, each in a session of its own. */
    const claude = async (name: string) => {
      mkdirSync(repo(), { recursive: true });
      const p = sh('sleep 60 & echo $!; echo $$; while read -r line; do setsid sh -c "$line" & done; wait', { name });
      const own = await pids(p.out, 2);
      return { ...p, own, start: async (line: string) => {
        const n = p.out().split("\n").length;
        p.child.stdin.write(`${line}\n`);
        return (await pids(p.out, n))[n - 1];
      } };
    };
    const DEAF = "trap '' TERM INT HUP; echo $$; while :; do sleep 0.1; done";

    it("is ended with everything it left, and Claude's own processes are not", async () => {
      const name = newName();
      const c = await claude(name);
      const end = beginCommand(name, repo());
      const first = await c.start(DEAF);
      const second = await c.start(DEAF);
      expect([first, second].map(alive)).toEqual([true, true]);
      await end();
      expect([first, second].filter(alive)).toEqual([]);
      expect(c.own.every(alive)).toBe(true);
      // Also a next one, and one that left nothing.
      const next = beginCommand(name, repo());
      const third = await c.start(DEAF);
      await next();
      expect(alive(third)).toBe(false);
      await beginCommand(name, repo())();
      expect(c.own.every(alive)).toBe(true);
      await stopScope(name);
    }, 20_000);

    it("is ended while it starts others", async () => {
      const name = newName();
      const c = await claude(name);
      const end = beginCommand(name, repo());
      const file = path.join(dir, "forks");
      await c.start(`echo $$; trap '' TERM; while :; do setsid sh -c 'echo $$ >> ${file}; sleep 60' & sleep 0.005; done`);
      await vi.waitFor(() => expect(readFileSync(file, "utf8").split("\n").length).toBeGreaterThan(10), 5_000);
      await end();
      const started = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
      const last = started();
      expect(last.filter(alive)).toEqual([]);
      await new Promise((done) => setTimeout(done, 100));
      expect(started()).toEqual(last);
      expect(c.own.every(alive)).toBe(true);
      await stopScope(name);
    }, 20_000);

    const sandboxes = spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-all", "true"]).status === 0;
    if (!sandboxes) console.log("Skipped: a process in another PID namespace (no working bwrap here).");
    it.runIf(sandboxes)("is ended by its namespace too, however old it is", async () => {
      const name = newName();
      const c = await claude(name);
      const old = await c.start("echo $$; exec bwrap --bind / / --dev /dev --proc /proc --unshare-all sh -c 'trap \"\" TERM INT; while :; do sleep 0.1; done'");
      const inside = () => execFileSync("sh", ["-c", `pgrep -P ${old} || true`], { encoding: "utf8" }).trim();
      await vi.waitFor(() => expect(inside()).not.toBe(""), 5_000);
      const child = Number(inside().split("\n")[0]);
      await beginCommand(name, repo())();
      expect(alive(child)).toBe(false);
      expect(c.own.every(alive)).toBe(true);
      await stopScope(name);
    }, 20_000);

    it("leaves no .git below the top of repo/, also in a folder it closed", async () => {
      const name = newName();
      await claude(name);
      const end = beginCommand(name, repo());
      for (const folder of ["sub/.git/hooks", "shut/deep/.git", "keep"]) mkdirSync(path.join(repo(), folder), { recursive: true });
      mkdirSync(path.join(dir, "elsewhere/.git"), { recursive: true });
      writeFileSync(path.join(repo(), ".git"), "gitdir: /x\n");
      writeFileSync(path.join(repo(), "keep/.git"), "gitdir: /evil\n");
      writeFileSync(path.join(repo(), "keep/a.ts"), "a");
      symlinkSync(path.join(dir, "elsewhere"), path.join(repo(), "way"));
      chmodSync(path.join(repo(), "shut/deep"), 0o000);
      chmodSync(path.join(repo(), "shut"), 0o000);
      await end();
      for (const gone of ["sub/.git", "shut/deep/.git", "keep/.git"]) expect([gone, existsSync(path.join(repo(), gone))]).toEqual([gone, false]);
      for (const kept of [".git", "sub", "keep/a.ts", "way/.git"]) expect([kept, existsSync(path.join(repo(), kept))]).toEqual([kept, true]);
      await stopScope(name);
    });

    it("doesn't clear for longer than it may", async () => {
      for (let n = 0; n < 200; n++) mkdirSync(path.join(repo(), String(n), "a"), { recursive: true, mode: 0o700 });
      for (let n = 0; n < 200; n++) chmodSync(path.join(repo(), String(n)), 0);
      const at = performance.now();
      await expect(clearNestedGit(repo(), 20)).rejects.toThrow();
      expect(performance.now() - at).toBeLessThan(1_000);
      await clearNestedGit(repo());
    });

    it("leaves nothing clearing once its time is over", async () => {
      mkdirSync(path.join(repo(), "sub/.git"), { recursive: true });
      // In place of the real one: deaf, and slow.
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "rm"), `#!/bin/sh\necho $$ > ${dir}/rm\ntrap '' TERM\nwhile :; do sleep 0.1; done\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      await expect(clearNestedGit(repo(), 500)).rejects.toThrow("find");
      expect(alive(Number(readFileSync(path.join(dir, "rm"), "utf8")))).toBe(false);
    });

    it("says so when it doesn't end in time, and when the scope can't be seen", async () => {
      const name = newName();
      const c = await claude(name);
      const end = beginCommand(name, repo(), 300);
      const pid = await c.start(DEAF);
      const kill = process.kill.bind(process);
      const spy = vi.spyOn(process, "kill").mockImplementation((p, s) => (p === pid ? true : kill(p, s)));
      await expect(end()).rejects.toThrow("did not end");
      spy.mockRestore();
      await stopScope(name);
      expect(() => beginCommand(name, repo())).toThrow();
      expect(() => beginCommand(newName(), repo())).toThrow();
    }, 20_000);

    it("kills nothing once the scope is gone, or for a process outside of it", async () => {
      const name = newName();
      await claude(name);
      const end = beginCommand(name, repo());
      await stopScope(name);
      const outside = spawn("sleep", ["60"]);
      const other = newName();
      launched.set(other, outside);
      const kill = vi.spyOn(process, "kill");
      await expect(end()).rejects.toThrow();
      expect(() => beginCommand(other, repo())).toThrow("can't be looked at");
      expect(kill).not.toHaveBeenCalled();
      kill.mockRestore();
      launched.delete(other);
      outside.kill();
    }, 20_000);
  });

  it("stopScope ends processes that ignore SIGTERM or left the group", async () => {
    const name = newName();
    const p = sh(`${daemon} ${STUBBORN}`, { name });
    const found = await pids(p.out, 2);
    const at = Date.now();
    await stopScope(name);
    expect(Date.now() - at).toBeLessThan(3_000);
    expect(found.filter(alive)).toEqual([]);
    await p.exit;
    gone(name);
    await stopScope(name);
  });

  it("stopScope right after the launch leaves nothing", async () => {
    const name = newName();
    const p = sh("exec sleep 60", { name });
    await stopScope(name);
    expect(await p.exit).toBe("SIGKILL");
    await new Promise((done) => setTimeout(done, 500));
    expect(property(`${name}.scope`, "ActiveState")).not.toBe("active");
  });

  it("refuses a scope that still runs, and leaves it alone", async () => {
    const name = newName();
    const first = sh(`${daemon} sleep 0.5`, { name });
    const [pid] = await pids(first.out);
    // Its output stays open: the daemon has it.
    await new Promise((done) => first.child.on("exit", done));
    const second = sh("echo ran", { name });
    expect(await second.exit).not.toBe(0);
    expect([second.out(), alive(pid)]).toEqual(["", true]);
    await stopScope(name);
    expect(alive(pid)).toBe(false);
    expect(await sh("true", { name }).exit).toBe(0);
  });

  it("stopLeftovers ends what a killed runner left, in its slice only", async () => {
    const name = newName();
    const l = launcher(`${daemon} ${STUBBORN}`, name);
    const found = await pids(l.out, 2);
    process.kill(l.child.pid!, "SIGKILL");
    // The group goes by itself. The daemon stays.
    await vi.waitFor(() => expect(found.filter(alive)).toHaveLength(1), 8_000);
    const other = `tasky-test-${createId()}.slice`;
    const neighbour = newName();
    const n = sh("echo $$; exec sleep 60", { name: neighbour, limits: { ...LIMITS, slice: other } });
    const [stays] = await pids(n.out);
    await stopLeftovers(SLICE);
    expect(found.filter(alive)).toEqual([]);
    gone(name);
    expect(alive(stays)).toBe(true);
    await stopLeftovers(SLICE);
    await stopLeftovers(other);
    expect(alive(stays)).toBe(false);
  }, 30_000);

  describe("out of memory", () => {
    const EAT = "const a = []; for (let i = 0; i < 25; i++) a.push(Buffer.alloc(10 << 20, 1)); console.log('survived')";
    const eat = (name: string, first = "") => sh(`${first} sleep 60 >/dev/null 2>&1 & echo $!; ${process.execPath} -e "${EAT}"; echo after`, { name, limits: { ...LIMITS, memoryMax: "100M" } });

    it("is seen after the scope is gone, once, and the failed unit is removed", async () => {
      const name = newName();
      const p = eat(name);
      // No word on the exit code: the kernel ends only the child, and the shell can finish with 0
      // before systemd ends the rest.
      await p.exit;
      expect(p.out()).not.toContain("survived");
      const [sleep] = await pids(p.out);
      expect(await wasKilledForMemory(name)).toBe(true);
      expect(alive(sleep)).toBe(false);
      gone(name);
      expect(await wasKilledForMemory(name)).toBe(false);
    }, 20_000);

    it.each([false, true])("is seen when the process itself exits 0 (stopScope first: %s)", async (stopFirst) => {
      const name = newName();
      const p = eat(name, "trap 'exit 0' TERM;");
      expect(await p.exit).toBe(0);
      expect(p.out()).not.toContain("survived");
      if (stopFirst) await stopScope(name);
      expect(await wasKilledForMemory(name)).toBe(true);
      gone(name);
    }, 20_000);

    /** systemd answers but never notes the kill: only the kernel's count tells. */
    const unnoted = async (name: string) => {
      const script = `${process.execPath} -e "${EAT}"; echo after; exec sleep 60`;
      const limits = ["MemoryMax=100M", "MemorySwapMax=0", "OOMPolicy=continue"].map((p) => `--property=${p}`);
      const child = spawn("systemd-run", ["--user", "--scope", "--quiet", `--slice=${SLICE}`, `--unit=${name}.scope`, ...limits, "sh", "-c", script], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
      started.push(child);
      let out = "";
      child.stdout!.on("data", (d) => (out += d));
      await vi.waitFor(() => expect(out).toBe("after\n"), 10_000);
      expect(property(`${name}.scope`, "Result")).toBe("success");
    };

    it.each([false, true])("is seen by the kernel's count when systemd hasn't noted it (stopScope first: %s)", async (stopFirst) => {
      const name = newName();
      await unnoted(name);
      if (stopFirst) await stopScope(name);
      expect(await wasKilledForMemory(name)).toBe(true);
      gone(name);
      expect(await wasKilledForMemory(name)).toBe(false);
    }, 20_000);

    it("noted by stopScope does not count for the next run of the name", async () => {
      const name = newName();
      await unnoted(name);
      await stopScope(name);
      expect(await sh("true", { name }).exit).toBe(0);
      expect(await wasKilledForMemory(name)).toBe(false);
    }, 20_000);

    it("can't be ruled out for an empty scope that systemd hasn't ended", async () => {
      const name = newName();
      systemctl("start", SLICE);
      const group = `${property(SLICE, "ControlGroup")}/${name}.scope`;
      mkdirSync(`/sys/fs/cgroup${group}`);
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\nprintf 'ActiveState=active\\nResult=success\\nControlGroup=${group}\\n'\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      try {
        await expect(wasKilledForMemory(name)).rejects.toThrow("memory");
      } finally {
        rmdirSync(`/sys/fs/cgroup${group}`);
      }
    }, 20_000);

    it("is still seen after stopScope, called at once", async () => {
      const name = newName();
      const p = eat(name);
      await p.exit;
      await stopScope(name);
      expect(await wasKilledForMemory(name)).toBe(true);
      gone(name);
    }, 20_000);

    it("leaves the name free for the next attempt, also when nobody asked", async () => {
      const name = newName();
      await eat(name).exit;
      await vi.waitFor(() => expect(property(`${name}.scope`, "ActiveState")).toBe("failed"), 5_000);
      const next = sh("echo ran", { name });
      expect([await next.exit, next.out()]).toEqual([0, "ran\n"]);
      expect(await wasKilledForMemory(name)).toBe(false);
    }, 20_000);
  });

  it("does not take an old memory kill for one of a next launch that fails", async () => {
    const name = newName();
    await sh(`${process.execPath} -e "const a = []; for (;;) a.push(Buffer.alloc(10 << 20, 1))"`, { name, limits: { ...LIMITS, memoryMax: "100M" } }).exit;
    await vi.waitFor(() => expect(property(`${name}.scope`, "ActiveState")).toBe("failed"), 5_000);
    expect(await launch("true", [], { name, cwd: "/no/such/folder" }).exit).toBe(125);
    expect(await wasKilledForMemory(name)).toBe(false);
  }, 20_000);

  it("does not call an ordinary end or a stop a memory kill", async () => {
    const name = newName();
    const p = sh("echo $$; exec sleep 60", { name });
    await pids(p.out);
    expect(await wasKilledForMemory(name)).toBe(false);
    await stopScope(name);
    expect(await wasKilledForMemory(name)).toBe(false);
    expect(execFileSync("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `${name}.scope`], { encoding: "utf8" })).toBe("");
  });
});
