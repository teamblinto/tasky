// The shell of a run, for check-sandbox.ts until src/ has it. P3-8 deletes this file,
// and the script takes the same from src/: the guard's lock, the ending of a command,
// the environment and the options. Where they differ from today's runs, a comment says why.
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { HookInput, HookJSONOutput, Options, PreToolUseHookInput, Settings } from "@anthropic-ai/claude-agent-sdk";
import { guard, type GuardContext } from "../src/guard.ts";

export const FILE_TOOLS = new Set(["Read", "Write", "Edit", "Glob", "Grep"]);
const denied = (why: string): HookJSONOutput => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Refused: ${why}` } });
/** Why a call was refused, or undefined. */
export const refusal = (out: HookJSONOutput): string | undefined =>
  "hookSpecificOutput" in out && out.hookSpecificOutput?.hookEventName === "PreToolUse" && out.hookSpecificOutput.permissionDecision === "deny" ? (out.hookSpecificOutput.permissionDecisionReason ?? "Refused") : undefined;
/** In the refusal of a call that came beside another one. */
export const BUSY = "is still running";

/** Now, in the unit of a process's start time: hundredths of a second since the server's start. */
const ticks = () => Math.floor(Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 100);

/** `guard`, with a shell that never runs beside a file tool: a command could swap in a link after the guard has looked. */
export function shellGuard(ctx: GuardContext, now: () => number = ticks) {
  let command: { id: string; since: number } | undefined;
  const files = new Set<string>();
  const counts = { overlaps: 0, byHook: 0, byResult: 0 };
  return {
    counts,
    busy: () => command !== undefined || files.size > 0,
    before(input: PreToolUseHookInput): HookJSONOutput {
      const id = input.tool_use_id;
      const args = (input.tool_input ?? {}) as Record<string, unknown>;
      if (input.tool_name === "Bash") {
        const known = Object.entries(args).every(([name, value]) => (name === "timeout" ? typeof value === "number" : ["command", "description"].includes(name) && typeof value === "string"));
        if (!known) return denied("Only command, description and timeout can be given.");
        if (command || files.size) {
          counts.overlaps++;
          return denied(`Another call ${BUSY}. Make this one again after it.`);
        }
        command = { id, since: now() };
        return {};
      }
      const paths = ["file_path", "path", "pattern", "glob"].map((name) => args[name]);
      if (FILE_TOOLS.has(input.tool_name) && paths.some((p) => typeof p === "string" && /(^|[/{,\s])\.git($|[/},\s])/i.test(p))) return denied("Git's own files can't be used.");
      const out = guard(input, ctx);
      if (refusal(out) !== undefined || !FILE_TOOLS.has(input.tool_name)) return out;
      if (command) {
        counts.overlaps++;
        return denied(`A command ${BUSY}. Make this call again after it.`);
      }
      files.add(id);
      return out;
    },
    command: () => command,
    holds: (id: string) => command?.id === id || files.has(id),
    after(id: string, from: "byHook" | "byResult"): void {
      counts[from]++;
      if (command?.id === id) command = undefined;
      files.delete(id);
    },
  };
}
export type Lock = ReturnType<typeof shellGuard>;

/** Every process of a cgroup and those below it. */
export const procs = (folder: string): number[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.name === "cgroup.procs")
    .flatMap((e) => readFileSync(path.join(e.parentPath, e.name), "utf8").split("\n").filter(Boolean).map(Number));

/** The start time in /proc/<pid>/stat. The program's name, in brackets before it, can hold anything. */
export const startOf = (stat: string) => Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);

/**
 * Ends what is left of a command: every process of the scope that is newer than the
 * call or in another PID namespace. Throws if something stays, or if the folder isn't a scope's.
 */
export async function endCommand(folder: string, since: number): Promise<void> {
  if (!folder.endsWith(".scope")) throw new Error("not a scope's folder");
  const own = readlinkSync("/proc/self/ns/pid");
  const left = () =>
    procs(folder).filter((pid) => {
      try {
        return startOf(readFileSync(`/proc/${pid}/stat`, "utf8")) >= since || readlinkSync(`/proc/${pid}/ns/pid`) !== own;
      } catch (error) {
        // Gone. One that is there and can't be looked at is the sandbox's.
        return !["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "");
      }
    });
  const until = performance.now() + 5_000;
  // Twice nothing: a process may be on its way when the first look finds none.
  for (let empty = 0; empty < 2; await sleep(20)) {
    const pids = left();
    empty = pids.length ? 0 : empty + 1;
    if (pids.length && performance.now() > until) throw new Error("a command did not end");
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  }
}

export type Folders = { dir: string; repo: string; inputs: string; outputs: string; tmp: string; gitDir: string };
export type Layout = { inRepo: boolean; scrub: boolean };

/** What comes on top of `claudeEnv`. */
export const shellEnv = ({ repo, tmp, gitDir }: Folders, { scrub }: Layout): Record<string, string> => ({
  // launchClaude takes it from the working folder.
  TMPDIR: tmp,
  ...{ GIT_DIR: gitDir, GIT_WORK_TREE: repo, GIT_OPTIONAL_LOCKS: "0" },
  ...{ npm_config_store_dir: path.join(tmp, "store"), npm_config_package_import_method: "copy", npm_config_userconfig: "/dev/null", XDG_CACHE_HOME: path.join(tmp, "cache") },
  // On, Claude Code puts read-only stand-ins for package.json, node_modules, .env and others into its working folder.
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: scrub ? "1" : "0",
  // Else a command that runs out of its time isn't ended: it goes on in the background, beside the file tools.
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
});

/**
 * The options of a run with a shell, from those of `queryOptions`. `end` ends what is
 * left of a command, `stop` the whole run: for a command that can't be ended.
 */
export function shellOptions(base: Options, folders: Folders, home: string, { inRepo, scrub }: Layout, run: { end: (since: number) => Promise<void>; stop: () => Promise<void>; freed: () => void }) {
  const { dir, repo, inputs, outputs, tmp, gitDir } = folders;
  const lock = shellGuard({ dir, tools: new Set(base.allowedTools), domains: "any" });
  // One after another. A command that is deaf to signals outlives its call: only when nothing of it is left is the lock given back.
  let releasing = Promise.resolve();
  const release = (id: string, from: "byHook" | "byResult") =>
    (releasing = releasing.then(async () => {
      if (!lock.holds(id)) return;
      const command = lock.command();
      try {
        if (command?.id === id) await run.end(command.since);
      } catch {
        // The lock stays: no call gets through until the run is gone.
        return run.stop().catch(() => {});
      }
      lock.after(id, from);
      run.freed();
    }));
  const released = async (input: HookInput) => {
    if ("tool_use_id" in input && input.tool_use_id) await release(input.tool_use_id, "byHook");
    return {};
  };
  const settings = base.settings as Settings;
  const options: Options = {
    ...base,
    tools: [...(base.tools as string[]), "Bash"],
    // `autoAllowBashIfSandboxed` approves nothing while CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is on.
    ...(scrub ? { allowedTools: [...base.allowedTools!, "Bash"] } : {}),
    ...(inRepo ? { cwd: repo, additionalDirectories: [outputs, tmp] } : {}),
    // The attached files: outside the working folders, so the settings would refuse them. Reading only.
    settings: { ...settings, permissions: { ...settings.permissions, ...(inRepo ? { blockReadsExemptPaths: [inputs] } : {}) } },
    hooks: {
      PreToolUse: [{ onFailure: "block", hooks: [async (input: HookInput) => (await releasing, lock.before(input as PreToolUseHookInput))] }],
      PostToolUse: [{ hooks: [released] }],
      PostToolUseFailure: [{ hooks: [released] }],
      PermissionDenied: [{ hooks: [released] }],
    },
    sandbox: {
      ...{ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true },
      filesystem: { allowWrite: [repo, outputs, tmp], denyRead: [home, "/run/user"], allowRead: [dir, gitDir] },
      network: { allowedDomains: ["registry.npmjs.org"], strictAllowlist: true, allowAllUnixSockets: false },
    },
  };
  // An interrupted call gets no hook, only its result: the caller gives that to `release`.
  return { options, lock, release: (id: string) => release(id, "byResult") };
}
