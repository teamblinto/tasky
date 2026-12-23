// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its ClaudeAdapterV2.ts and AgentScope.ts, at 2d4fe89052.
//
// Starts Claude in a process group and a systemd scope of its own, with an
// environment that holds no secret.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { checkScope, checkSlice, launched, memoryKills, requireScope, RUNS_SLICE, runtimeDir, signalProcessGroup, withoutScope } from "./scope.ts";

/** `memoryMax` as systemd writes it, such as "2G". `slice` is for tests. */
export type ScopeLimits = { memoryMax: string; slice?: string };

// A run can read its whole environment, so nothing else goes in: no name here
// may ever hold a secret.
const PASSED = ["PATH", "HOME", "LANG", "TZ", "XDG_RUNTIME_DIR", "MCP_CONNECTION_NONBLOCKING"];
const FIXED = {
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  DISABLE_AUTOUPDATER: "1",
  DISABLE_ERROR_REPORTING: "1",
  BUN_ENABLE_CRASH_REPORTING: "0",
};

/** Of a run with a repository. `gitDir`: the task's git folder, which `openRepo` makes. */
export type RepoWork = { gitDir: string; shell: boolean };

const repoEnv = (dir: string, { gitDir, shell }: RepoWork) => ({
  // On, Claude Code puts files of its own into repo/. Nothing is lost: there is no secret here.
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "0",
  // For the git that Claude Code runs itself.
  ...{ GIT_DIR: gitDir, GIT_WORK_TREE: path.join(dir, "repo"), GIT_OPTIONAL_LOCKS: "0" },
  // A copy: the guard refuses a file with a second name.
  ...{ npm_config_store_dir: path.join(dir, "tmp/store"), npm_config_package_import_method: "copy", npm_config_userconfig: "/dev/null", XDG_CACHE_HOME: path.join(dir, "tmp/cache") },
  // For what the sandbox itself needs, its sockets too: no command may write there, so it is
  // none of WRITABLE. Claude Code gives commands a folder of their own in it. Also without a shell:
  // a command of an earlier run can have left something in tmp/ that Claude Code refuses.
  TMPDIR: path.join(dir, "run"),
  ...(shell && {
    // Else a command goes on beside the next calls when its time is over.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    // Else Claude Code runs its git where the last command went, and finds a .git that was put there.
    CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
  }),
});

/** The complete environment of a run. `dir` is the task's folder. */
export function claudeEnv(from: NodeJS.ProcessEnv, dir: string, repo?: RepoWork): Record<string, string> {
  const env: Record<string, string> = { ...FIXED, TMPDIR: path.join(dir, "tmp"), ...(repo && repoEnv(dir, repo)) };
  for (const name of PASSED) if (from[name] !== undefined) env[name] = from[name];
  // A relative folder would be one in the task folder, and a run could put a program there.
  // An empty PATH means that folder too, so then there is none.
  const absolute = (from.PATH ?? "").split(":").filter((p) => path.isAbsolute(p));
  if (absolute.length) env.PATH = absolute.join(":");
  else delete env.PATH;
  return env;
}

// fd 4 gates the launch until the runner has recorded the process it is about to become.
// The shell enters the cwd itself: as a native cwd, a mount that hangs chdir freezes the runner.
// fd 3 is a pipe only the runner holds: its end stops the group, also when the runner is killed.
// First a scope of the same name that failed earlier makes way, or its memory kill would count for
// this run. One that still runs doesn't, and systemd-run refuses.
// Then: the run dies of a full memory before the runner does.
const LAUNCH_SCRIPT = [
  "read -r _ <&4 || exit 1",
  "exec 4<&-",
  "{ trap '' TERM; read -r _ <&3; kill -TERM 0; sleep 5; kill -KILL 0; } </dev/null >/dev/null 2>&1 &",
  "exec 3<&-",
  '[ -z "$2" ] || timeout --foreground 5 systemctl --user reset-failed "$2" </dev/null >/dev/null 2>&1',
  'cd -P -- "$1" || exit 125',
  'mkdir -p -m 700 -- "$TMPDIR" || exit 125',
  "{ echo 300 >/proc/self/oom_score_adj; } 2>/dev/null",
  "shift 2",
  "unset PWD OLDPWD",
  'exec "$@"',
].join("\n");

const scopeCommand = (unit: string, limits: ScopeLimits) => [
  "systemd-run",
  "--user",
  "--scope",
  "--quiet",
  // Else it is the command line, which systemd logs.
  `--description=${unit}`,
  // Else a later systemd puts variables into Claude's arguments.
  "--expand-environment=no",
  `--slice=${limits.slice ?? RUNS_SLICE}`,
  `--unit=${unit}.scope`,
  ...[`MemoryMax=${limits.memoryMax}`, "MemorySwapMax=0", "TasksMax=512", "CPUQuota=200%", "OOMPolicy=stop", "TimeoutStopSec=10s", "Delegate=yes"].map((p) => `--property=${p}`),
  "--",
  // systemd-run adds it.
  ...["env", "-u", "INVOCATION_ID", "--"],
];

/**
 * For the SDK's `spawnClaudeCodeProcess`. `scope` comes from `scopeName`. What the
 * SDK has in `o.env` beyond the list is dropped. The caller ends the run with
 * `stopScope`: a process that left the group outlives Claude's exit. Throws where
 * the run would have no scope. `work`: for a run with a repository, whose working
 * folder isn't the task's folder `dir`.
 */
export function launchClaude(o: SpawnOptions, scope: string, limits: ScopeLimits, onStderr: (text: string) => void = () => {}, work?: RepoWork & { dir: string }): SpawnedProcess {
  checkScope(scope);
  checkSlice(limits.slice ?? RUNS_SLICE);
  if (launched.has(scope)) throw new Error(`${scope} is still running`);
  requireScope();
  const systemd = !withoutScope();
  if (work?.shell && !systemd) throw new Error("A shell needs a scope: without one its commands can't be ended.");

  const dir = path.resolve(o.cwd ?? ".");
  const env = claudeEnv(o.env, work?.dir ?? dir, work);
  // systemd-run needs it to reach this user's manager.
  if (systemd) env.XDG_RUNTIME_DIR = runtimeDir();
  const child = spawn(
    "/bin/sh",
    ["-c", LAUNCH_SCRIPT, "tasky-run", dir, systemd ? `${scope}.scope` : "", ...(systemd ? scopeCommand(scope, limits) : []), o.command, ...o.args],
    { env, signal: o.signal, stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"], detached: true },
  );
  // Node reports a failed start later, and without a listener that ends the runner. The SDK adds
  // its own only after it has used stdin, which isn't there when no pipe could be made.
  child.on("error", () => {});
  if (!child.stdin) throw new Error("Claude could not be started: probably too many open files");
  // Always drained, so a chatty CLI never blocks on a full stderr pipe.
  child.stderr?.setEncoding("utf8").on("data", onStderr);
  child.once("exit", () => {
    try {
      signalProcessGroup(child.pid ?? 0, "SIGKILL");
    } catch {}
    launched.delete(scope);
  });
  child.stdio?.[3]?.on("error", () => {});
  const gate = child.stdio?.[4];
  gate?.on("error", () => child.kill("SIGKILL"));
  // Without a pid nothing was started, and "error" follows.
  if (child.pid !== undefined) {
    launched.set(scope, child);
    memoryKills.delete(scope);
    if (gate && "end" in gate) gate.end("ready\n");
  }
  // Node's typings make stdin and stdout nullable once stdio has a fourth entry; both are pipes.
  return child as unknown as SpawnedProcess;
}

/** Runs a command that may start others. After `limit` ms all of them are killed. Settles once none is left. */
function run(command: string, args: string[], limit: number): Promise<void> {
  return new Promise((resolve, reject) => {
    // stderr is held by each of them, so "close" comes after the last.
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
    child.stderr.resume();
    const timer = setTimeout(() => {
      try {
        signalProcessGroup(child.pid ?? 0, "SIGKILL");
      } catch {}
    }, limit);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${command} failed (${code ?? "killed"})`));
    });
  });
}

/** The folder of a running scope in /sys/fs/cgroup, by the process that was launched in it. Never one above: what is killed in it would be the server's. */
export function scopeFolder(scope: string): string {
  const pid = launched.get(scope)?.pid;
  const [, folder] = new RegExp(`^0::(/.*/${scope}\\.scope)(/|$)`, "m").exec(pid ? readFileSync(`/proc/${pid}/cgroup`, "utf8") : "") ?? [];
  if (!folder) throw new Error(`${scope} can't be looked at`);
  return path.join("/sys/fs/cgroup", folder);
}

/** Every process in the folder, by pid. `key` tells it from a later one with the same pid. */
export function processes(folder: string): Map<number, { key: string; sandboxed: boolean }> {
  const found = new Map<number, { key: string; sandboxed: boolean }>();
  const own = readlinkSync("/proc/self/ns/pid");
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.name !== "cgroup.procs") continue;
    for (const pid of readFileSync(path.join(entry.parentPath, entry.name), "utf8").split("\n").filter(Boolean).map(Number)) {
      try {
        // After the name, which may hold anything: the 20th value is the start.
        const key = `${pid} ${readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19]}`;
        let sandboxed = false;
        try {
          sandboxed = readlinkSync(`/proc/${pid}/ns/pid`) !== own;
        } catch {
          // A process can keep this to itself, as Claude's may. One of a command is newer anyway.
        }
        found.set(pid, { key, sandboxed });
      } catch {
        // It just ended.
      }
    }
  }
  return found;
}

/**
 * For `createGate`: call it as a command begins. What it gives ends all that the command left and
 * waits until it is gone, since a process can be deaf to signals and outlive its time or an
 * interrupt: whatever is newer than this moment, a shell that has no sandbox yet too, and
 * whatever is in a sandbox. Then `clearNestedGit`. Throws where the scope can't be seen, and
 * rejects if something still runs after `limit` ms.
 */
export function beginCommand(scope: string, repo: string, limit = 5_000): () => Promise<void> {
  checkScope(scope);
  const folder = scopeFolder(scope);
  const before = new Set([...processes(folder).values()].map((p) => p.key));
  return async () => {
    const left = () => [...processes(folder)].filter(([, p]) => p.sandboxed || !before.has(p.key)).map(([pid]) => pid);
    const until = performance.now() + limit;
    // Twice nothing: one may be on its way at the first look.
    for (let empty = 0; empty < 2; await wait(10)) {
      const pids = left();
      empty = pids.length ? 0 : empty + 1;
      if (pids.length && performance.now() > until) throw new Error("a command did not end");
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    await clearNestedGit(repo);
  };
}

/**
 * Removes each .git below the top of `repo`: git outside the sandbox could find it. Only while
 * no command runs. Rejects if one of its two steps takes longer than `limit` ms.
 */
export async function clearNestedGit(repo: string, limit = 30_000): Promise<void> {
  // Neither follows a link. A folder the command closed would hide what is in it.
  await run("find", [repo, "-type", "d", "!", "-perm", "-700", "-exec", "chmod", "u+rwx", "{}", ";"], limit);
  await run("find", [repo, "-mindepth", "2", "-name", ".git", "-prune", "-exec", "rm", "-rf", "{}", "+"], limit);
}
