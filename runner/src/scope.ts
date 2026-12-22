// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its agentScope.ts and processGroup.ts, at 2d4fe89052.
//
// Each run has a systemd scope of its own, in one slice. The scope holds every
// process of the run, also one that left its process group. Without a systemd
// user manager nothing runs, unless RUNNER_ALLOW_NO_SCOPE=1 (tests, development)
// asks for the process group only.
import { execFile, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isValidId } from "../../lib/ids.ts";

export const RUNS_SLICE = "tasky-runs.slice";

/** The name of a run's scope, without ".scope". */
export function scopeName(runId: string, attempt: number): string {
  if (!isValidId(runId) || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error("not a run id and an attempt");
  return `tasky-run-${runId}-${attempt}`;
}

// Nothing here can name a unit that isn't the runner's, or its tests'.
export function checkScope(name: string): void {
  if (!/^tasky-(run|test)-[a-z0-9]{10}-[1-9]\d*$/.test(name)) throw new Error("not a scope name of the runner");
}
export function checkSlice(slice: string): void {
  if (!/^tasky-(runs|test-[a-z0-9]{10})\.slice$/.test(slice)) throw new Error("not a slice name of the runner");
}

export const runtimeDir = () => process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
const hasSystemd = () => process.platform === "linux" && existsSync(path.join(runtimeDir(), "systemd/private"));

/** Whether to do without scopes. Asked each time, since the manager can go away. One that is there but fails is no reason. */
export const withoutScope = () => process.env.RUNNER_ALLOW_NO_SCOPE === "1" && !hasSystemd();

const NO_SYSTEMD =
  "No working systemd user manager, so a run would have no limits. Turn on lingering for this user (loginctl enable-linger) and check XDG_RUNTIME_DIR. For development only: RUNNER_ALLOW_NO_SCOPE=1.";

/** Throws where a run could not get a scope. systemd-run finds out the rest: it starts nothing if it fails. */
export function requireScope(): void {
  if (!withoutScope() && !hasSystemd()) throw new Error(NO_SYSTEMD);
}

/** For the start of the runner: also asks whether the manager answers. */
export async function checkSystemd(): Promise<void> {
  requireScope();
  if (!withoutScope() && (await systemctl("show", "--property=Version")) === null) throw new Error(NO_SYSTEMD);
}

/** The launched processes that have not exited, by scope name. Each leads a process group. */
export const launched = new Map<string, ChildProcess>();

/** Scopes that stopScope ended after the kernel counted a memory kill there and before systemd noted it. The count goes with the scope. */
export const memoryKills = new Set<string>();

/** `kill(0)` signals this process's group; `kill(-1)` signals every process the user owns. */
export function signalProcessGroup(pid: number, signal: NodeJS.Signals | 0): void {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    throw Object.assign(new Error(`kill ESRCH: not a spawned process group (${pid})`), {
      code: "ESRCH",
    });
  }
  process.kill(-pid, signal);
}

/** Its output, or null if it failed or took 5 s. */
const systemctl = (...args: string[]) =>
  new Promise<string | null>((done) => {
    const env = { PATH: process.env.PATH, XDG_RUNTIME_DIR: runtimeDir() };
    execFile("systemctl", ["--user", ...args], { env, timeout: 5_000, killSignal: "SIGKILL" }, (error, stdout) => done(error ? null : stdout));
  });

type State = { active: string; result: string; cgroup: string; populated: boolean; oomKills: number };

/** Null if systemd doesn't say. A unit that isn't there is "inactive". */
async function read(unit: string): Promise<State | null> {
  const shown = await systemctl("show", unit, "--property=ActiveState,Result,ControlGroup");
  if (shown === null) return null;
  const value = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(shown)?.[1] ?? "";
  const group = value("ControlGroup");
  // Only ever a folder of this unit itself.
  const cgroup = group.endsWith(`/${unit}`) ? path.join("/sys/fs/cgroup", group) : "";
  const count = async (file: string, key: string) => {
    const text = cgroup ? await readFile(path.join(cgroup, file), "utf8").catch(() => "") : "";
    const found = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
    return found && Number(found[1]);
  };
  return {
    active: value("ActiveState"),
    result: value("Result"),
    cgroup,
    populated: (await count("cgroup.events", "populated")) !== 0,
    oomKills: (await count("memory.events", "oom_kill")) ?? 0,
  };
}

const ended = (state: State | null) => state?.active === "inactive" || state?.active === "failed";

/** The kernel counts a memory kill before systemd notes it as the result. Waits up to 2 s for that. */
async function settled(unit: string): Promise<State | null> {
  const until = Date.now() + 2_000;
  let state = await read(unit);
  while (Date.now() < until && state && !ended(state) && state.result !== "oom-kill" && (state.oomKills > 0 || !state.populated)) {
    await wait(100);
    state = await read(unit);
  }
  return state;
}

/** SIGKILL to everything in the unit, and waits until systemd says that it ended. Throws if it doesn't. */
async function end(unit: string, state: State | null): Promise<State> {
  let now = state;
  if (!ended(now)) {
    // cgroup.kill (Linux 5.14+) kills the whole tree at once; systemd's kill is the fallback.
    const killed = !!now?.cgroup && (await writeFile(path.join(now.cgroup, "cgroup.kill"), "1").then(() => true, () => false));
    if (!killed) await systemctl("kill", "--signal=SIGKILL", unit);
    await systemctl("stop", "--no-block", unit);
    const until = Date.now() + 5_000;
    while (!ended((now = await read(unit)))) {
      if (now === null || Date.now() > until) throw new Error(`${unit} did not stop`);
      await wait(50);
    }
  }
  return now!;
}

/**
 * Ends everything in a run's scope, now. Fine to call twice, or for a scope that
 * never was. Rejects, after half a minute at most, if something may still run.
 */
export async function stopScope(name: string): Promise<void> {
  checkScope(name);
  const unit = `${name}.scope`;
  const systemd = !withoutScope();
  // Before the kill, which would hide that memory was the reason.
  if (systemd) {
    const before = await settled(unit);
    if (before && !ended(before) && before.oomKills > 0) memoryKills.add(name);
  }

  // The group too: it may not have reached the scope yet.
  const child = launched.get(name);
  if (child) {
    const exit = new Promise<void>((done) => child.once("exit", () => done()));
    try {
      signalProcessGroup(child.pid ?? 0, "SIGKILL");
    } catch {}
    await Promise.race([exit, wait(5_000, undefined, { ref: false })]);
    if (launched.get(name) === child) throw new Error(`${name} did not stop`);
  }
  if (!systemd) return;

  // A memory kill stays on record for wasKilledForMemory.
  const state = await end(unit, await read(unit));
  if (state.active === "failed" && state.result !== "oom-kill") await systemctl("reset-failed", unit);
}

/**
 * Ends every run a killed runner left behind. For the start of the runner, before
 * it claims: a process outside the run's process group survives the runner.
 * Only one runner per user, since this ends the runs of any other.
 */
export async function stopLeftovers(slice: string = RUNS_SLICE): Promise<void> {
  checkSlice(slice);
  if (withoutScope()) return;
  const state = await read(slice);
  if (state?.active === "active" && !state.populated) return;
  await end(slice, state);
}

/**
 * Whether a run ended because it used too much memory. Ask after every exit, also
 * one with code 0: the kernel ends one process, and Claude itself may still finish
 * normally before systemd ends the rest. Before or after stopScope. A yes is given
 * once, since it removes the failed scope. Rejects if it can't be told, and as
 * stopScope does.
 */
export async function wasKilledForMemory(name: string): Promise<boolean> {
  checkScope(name);
  if (withoutScope()) return false;
  const unit = `${name}.scope`;
  const state = await settled(unit);
  if (!state) throw new Error(`can't tell whether ${unit} ran out of memory`);
  if (state.result !== "oom-kill" && !memoryKills.has(name)) {
    if (ended(state)) return false;
    // The kernel's count is enough. An empty scope that hasn't ended may still get its result.
    if (!state.oomKills) {
      if (state.populated) return false;
      throw new Error(`can't tell whether ${unit} ran out of memory`);
    }
  }
  // systemd may still be ending the rest of the scope.
  await end(unit, state);
  memoryKills.delete(name);
  await systemctl("reset-failed", unit);
  return true;
}
