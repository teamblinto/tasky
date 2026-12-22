// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its ClaudeAdapterV2.ts and AgentScope.ts, at 2d4fe89052.
//
// Starts Claude in a process group and a systemd scope of its own, with an
// environment that holds no secret.
import { spawn } from "node:child_process";
import path from "node:path";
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

/** The complete environment of a run in the folder `dir`. */
export function claudeEnv(from: NodeJS.ProcessEnv, dir: string): Record<string, string> {
  const env: Record<string, string> = { ...FIXED, TMPDIR: path.join(dir, "tmp") };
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
  ...[`MemoryMax=${limits.memoryMax}`, "MemorySwapMax=0", "TasksMax=256", "CPUQuota=200%", "OOMPolicy=stop", "TimeoutStopSec=10s", "Delegate=yes"].map((p) => `--property=${p}`),
  "--",
  // systemd-run adds it.
  ...["env", "-u", "INVOCATION_ID", "--"],
];

/**
 * For the SDK's `spawnClaudeCodeProcess`. `scope` comes from `scopeName`. What the
 * SDK has in `o.env` beyond the list is dropped. The caller ends the run with
 * `stopScope`: a process that left the group outlives Claude's exit. Throws where
 * the run would have no scope.
 */
export function launchClaude(o: SpawnOptions, scope: string, limits: ScopeLimits, onStderr: (text: string) => void = () => {}): SpawnedProcess {
  checkScope(scope);
  checkSlice(limits.slice ?? RUNS_SLICE);
  if (launched.has(scope)) throw new Error(`${scope} is still running`);
  requireScope();
  const systemd = !withoutScope();

  const dir = path.resolve(o.cwd ?? ".");
  const env = claudeEnv(o.env, dir);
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
