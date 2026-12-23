// A task's folder: <home>/projects/<project>/tasks/<task>, with inputs/ for the
// files people attached, outputs/ for what Claude delivers and, with a
// repository, repo/ for its files (repo.ts). A run can write
// in it, so nothing here goes by a path that was checked earlier: each folder is
// opened in the one before it, no link is followed, and what was opened is used.
import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { open, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ATTACHMENT_LIMIT } from "../../lib/files.ts";
import { isValidId } from "../../lib/ids.ts";
import type { RunJob, TaskForRun } from "../../lib/runner.ts";
import { inputName } from "./prompt.ts";
import { TaskyError, Unreachable, type Tasky } from "./tasky.ts";

/** For Claude. It names no path. */
export class Refused extends Error {}

const exec = promisify(execFile);
const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = constants;
/** Of all files in inputs/ together. */
const MAX_INPUTS = 1024 ** 3;
const PART = ".tasky-part-";
const LOOK = ".tasky-look-";
const REMOVING = ".tasky-removing-";
/** How long the files of a task may take together, however slow or silent Tasky is. */
const FILE_TIME = 15 * 60_000;
/** Claude Code shortens the name of a session folder in some places above this. */
const MAX_SESSION_NAME = 143;
/** Claude's working folder in a project with a repository, so its sessions have a name of their own. */
export const REPO_FOLDER = "repo";

type Folder = { fd: number; at: (name: string) => string; close: () => void };

/**
 * The folder `steps` below `base`. What `at` gives stays in it, even if someone
 * puts a link in its place meanwhile: /proc/self/fd is the folder itself. Each
 * step is one name. Throws where one is a link.
 */
function openFolder(base: string, ...steps: string[]): Folder {
  let fd = openSync(base, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  for (const step of steps) {
    const parent = fd;
    try {
      fd = openSync(`/proc/self/fd/${parent}/${step}`, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    } finally {
      closeSync(parent);
    }
  }
  return { fd, at: (name) => `/proc/self/fd/${fd}/${name}`, close: () => closeSync(fd) };
}

/** Null where there is no such folder, or a link or a file in its place. */
function folderIfThere(base: string, ...steps: string[]): Folder | null {
  try {
    return openFolder(base, ...steps);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

function makeFolder(mode: number | null, base: string, ...steps: string[]): void {
  const parent = openFolder(base, ...steps.slice(0, -1));
  try {
    mkdirSync(parent.at(steps[steps.length - 1]), 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    parent.close();
  }
  const made = openFolder(base, ...steps);
  try {
    if (mode !== null) fchmodSync(made.fd, mode);
  } finally {
    made.close();
  }
}

/** Where Claude Code keeps the sessions of a folder, below ~/.claude/projects. */
const sessionName = (dir: string) => dir.replace(/[^a-zA-Z0-9]/g, "-");

/**
 * Makes the task's folder, or completes it, deletes attached files that are gone
 * in Tasky and downloads the ones that aren't there yet. `task` saves a call
 * when the caller has it already. The answer is the folder's real path, which is
 * Claude's working folder. A file that is too much, that Tasky can't give or
 * that `fileTime` leaves no time for is left out: see `missingInputs`.
 */
export async function prepareFolder(job: RunJob, tasky: Tasky, o: { home?: string; task?: TaskForRun; signal?: AbortSignal; fileTime?: number } = {}): Promise<string> {
  if (!isValidId(job.projectId) || !isValidId(job.taskId)) throw new Error("The task or its project has no valid id");
  try {
    const home = realpathSync(o.home ?? homedir());
    const steps = ["projects", job.projectId, "tasks", job.taskId];
    const dir = path.join(home, ...steps);
    if (sessionName(path.join(dir, REPO_FOLDER)).length > MAX_SESSION_NAME) throw new Error("The path of the home folder is too long");
    // The first may be there for something else too: its mode stays.
    steps.forEach((_, n) => makeFolder(n ? 0o700 : null, home, ...steps.slice(0, n + 1)));
    for (const name of ["inputs", "outputs", ...(job.config.repo ? ["tmp"] : [])]) makeFolder(0o700, dir, name);

    const { files } = o.task ?? (await tasky.getTask(job.id, job.lease, o.signal));
    const wanted = new Set(files.map(inputName));
    const inputs = openFolder(dir, "inputs");
    try {
      for (const name of readdirSync(inputs.at("."))) {
        // Only names that `inputName` gives: another one is Claude's own file.
        const gone = isValidId(name.slice(0, 10)) && name[10] === "-" && !wanted.has(name);
        if (gone || name.startsWith(PART)) await rm(inputs.at(name), { recursive: true, force: true });
      }
    } finally {
      inputs.close();
    }
    const time = limited(o.fileTime ?? FILE_TIME, o.signal);
    try {
      for (const file of files) {
        try {
          await fetchInput(dir, file, () => tasky.getFile(job.id, job.lease, file.id, time.signal));
        } catch (error) {
          o.signal?.throwIfAborted();
          // Then the next ones would wait as long for nothing.
          if (error instanceof Unreachable || time.signal.aborted) break;
          // Too much, or deleted since the task was read.
          if (!(error instanceof Refused) && !(error instanceof TaskyError && error.status === 404)) throw error;
        }
      }
    } finally {
      time.end();
    }
    return dir;
  } catch (error) {
    // Its message would have the path.
    if ((error as NodeJS.ErrnoException).syscall) throw new Error(`The task's folder could not be prepared (${(error as NodeJS.ErrnoException).code})`);
    throw error;
  }
}

/** A signal that aborts with `signal`, or after `ms`. Call `end` when it isn't needed any more. */
export function limited(ms: number, signal?: AbortSignal): { signal: AbortSignal; end: () => void } {
  const both = new AbortController();
  const abort = () => both.abort(signal?.reason);
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort);
  const timer = setTimeout(() => both.abort(), ms);
  return {
    signal: both.signal,
    end: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    },
  };
}

const isInput = (inputs: Folder, name: string) => {
  const there = lstatSync(inputs.at(name), { throwIfNoEntry: false });
  return there !== undefined && there.isFile() && there.nlink === 1;
};

/** The ids of the files that aren't in inputs/, to tell Claude. */
export function missingInputs(dir: string, files: { id: string; name: string }[]): Set<string> {
  const inputs = openFolder(dir, "inputs");
  try {
    return new Set(files.filter((file) => !isInput(inputs, inputName(file))).map((file) => file.id));
  } finally {
    inputs.close();
  }
}

/** Puts a file into inputs/ unless it is there, and gives its name there. */
export async function fetchInput(dir: string, file: { id: string; name: string; size: number }, get: () => Promise<Uint8Array>): Promise<string> {
  const name = inputName(file);
  const inputs = openFolder(dir, "inputs");
  try {
    if (isInput(inputs, name)) return name;
    const used = readdirSync(inputs.at(".")).reduce((sum, n) => sum + (lstatSync(inputs.at(n), { throwIfNoEntry: false })?.size ?? 0), 0);
    if (used + file.size > MAX_INPUTS) throw new Refused("This file was not downloaded: the files in inputs/ may take 1 GB together. Say in your summary that you did not see it.");
    await putFile(inputs, name, await get());
    return name;
  } finally {
    inputs.close();
  }
}

/** Puts a file of the runner's own into outputs/, whatever has its name there. */
export async function writeOutput(dir: string, name: string, data: Uint8Array): Promise<void> {
  const outputs = openFolder(dir, "outputs");
  try {
    await putFile(outputs, name, data);
  } finally {
    outputs.close();
  }
}

/** Whole or not at all. The rename replaces a link instead of following it. */
async function putFile(folder: Folder, name: string, data: Uint8Array): Promise<void> {
  const part = folder.at(PART + randomBytes(8).toString("hex"));
  try {
    await writeFile(part, data, { flag: "wx", mode: 0o600 });
    await rename(part, folder.at(name));
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}

/** The names that lead from the task's folder to a file in outputs/. */
function outputSteps(dir: string, given: unknown): string[] {
  const refused = new Refused("Only files in outputs/ can be saved. Give the path as outputs/<name>, without .. in it.");
  if (typeof given !== "string" || given.length > 4096 || /\p{Cc}/u.test(given)) throw refused;
  const relative = given.startsWith(`${dir}/`) ? given.slice(dir.length) : given.startsWith("/") ? ".." : given;
  const steps = relative.split("/").filter((step) => step && step !== ".");
  if (steps.includes("..") || steps[0] !== "outputs" || steps.length < 2 || steps.length > 64) throw refused;
  return steps;
}

/** The path of a file in outputs/ as `readOutput` gives it. Null for anything else. */
export function outputPath(dir: string, given: string): string | null {
  try {
    return outputSteps(dir, given).join("/");
  } catch {
    return null;
  }
}

/** Reads a file in outputs/ whole. Throws `Refused` for anything but an ordinary file of 1 byte to 25 MiB. */
export async function readOutput(dir: string, given: string): Promise<{ path: string; data: Buffer }> {
  const steps = outputSteps(dir, given);
  const name = steps[steps.length - 1];
  let folder: Folder | undefined;
  let file: FileHandle;
  try {
    folder = openFolder(dir, ...steps.slice(0, -1));
    // O_NONBLOCK: opening a pipe would wait for its other end.
    file = await open(folder.at(name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    folder?.close();
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Refused("There is no such file in outputs/.");
    if (code === "ELOOP" || code === "ENOTDIR") throw new Refused("This path is or goes through a link or a file. Only ordinary files can be saved.");
    throw new Refused("This file could not be opened.");
  }
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new Refused("This is not a file. Save the files in a folder one by one.");
    if (before.nlink !== 1n) throw new Refused("This is a link to another file. Only ordinary files can be saved.");
    if (before.size === 0n) throw new Refused("This file is empty.");
    if (before.size > ATTACHMENT_LIMIT) throw new Refused("This file is larger than 25 MB, the most Tasky takes. Make it smaller or split it.");
    // One byte more, to see a file that grows.
    const data = Buffer.allocUnsafe(Number(before.size) + 1);
    let size = 0;
    for (let n = 1; n > 0 && size < data.length; size += n) n = (await file.read(data, size, data.length - size, size)).bytesRead;
    const after = await file.stat({ bigint: true });
    if (BigInt(size) !== before.size || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
      throw new Refused("This file changed while it was read. Try again when it is finished.");
    }
    // Whether this is a second name of a file elsewhere: its one name must be the one in outputs/.
    // The kernel lowers the count of names a moment before a name disappears. Making and removing
    // an entry here waits for a removal under way. No proof: what makes links needs a sandbox too.
    const look = folder.at(LOOK + randomBytes(8).toString("hex"));
    closeSync(openSync(look, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW, 0o600));
    unlinkSync(look);
    const there = lstatSync(folder.at(name), { bigint: true, throwIfNoEntry: false });
    if (!there || there.dev !== after.dev || there.ino !== after.ino || there.nlink !== 1n || there.ctimeNs !== after.ctimeNs) {
      throw new Refused("This file was replaced or removed while it was read. Try again when it is finished.");
    }
    return { path: steps.join("/"), data: data.subarray(0, size) };
  } finally {
    folder.close();
    await file.close();
  }
}

/** Whether outputs/ itself has something by this name. */
export function isOutput(dir: string, name: string): boolean {
  if (!name || name.includes("/") || name.includes("\0") || Buffer.byteLength(name) > 255) return false;
  const outputs = folderIfThere(dir, "outputs");
  if (!outputs) return false;
  try {
    return lstatSync(outputs.at(name), { throwIfNoEntry: false }) !== undefined;
  } finally {
    outputs.close();
  }
}

type Log = (line: string) => void;
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "Error";

/** Every folder with tasks, as its steps below `home`. */
function taskParents(home: string): string[][] {
  const projects = folderIfThere(home, "projects");
  if (!projects) return [];
  try {
    return readdirSync(projects.at("."))
      .filter(isValidId)
      .map((id) => ["projects", id, "tasks"]);
  } finally {
    projects.close();
  }
}

/** The folder for `work`, if it is there. One that can't be opened or used is logged, and the caller goes on. */
async function within(log: Log, base: string, steps: string[], work: (folder: Folder) => void | Promise<void>): Promise<void> {
  let folder: Folder | null = null;
  try {
    folder = folderIfThere(base, ...steps);
    if (folder) await work(folder);
  } catch (error) {
    log(`a folder with tasks or sessions can't be used (${codeOf(error)})`);
  } finally {
    folder?.close();
  }
}

/**
 * The tasks that have a folder here, for the claim's `folders`. In another order
 * each time: a claim holds 1,000, and the others must get their turn.
 */
export function taskFolders({ home = homedir(), log = () => {} }: { home?: string; log?: Log } = {}): string[] {
  const found = new Set<string>();
  const real = realpathSync(home);
  for (const steps of taskParents(real)) {
    let tasks: Folder | null = null;
    try {
      tasks = folderIfThere(real, ...steps);
      if (!tasks) continue;
      for (const entry of readdirSync(tasks.at("."), { withFileTypes: true })) if (entry.isDirectory() && isValidId(entry.name)) found.add(entry.name);
    } catch (error) {
      log(`the folders of a project can't be listed (${codeOf(error)})`);
    } finally {
      tasks?.close();
    }
  }
  return [...found]
    .map((id) => ({ id, at: Math.random() }))
    .sort((a, b) => a.at - b.at)
    .map(({ id }) => id);
}

/** Deletes all of this name in the folder, also what a package closed to its owner. */
async function removeNamed(folder: Folder, name: string, ...depth: string[]): Promise<void> {
  // find follows no link, and rm deletes a link, never what it leads to.
  const each = (...then: string[]) => exec("find", [`/proc/${process.pid}/fd/${folder.fd}/`, ...depth, "-name", name, "-prune", ...then, "{}", "+"]);
  const remove = () => each("-exec", "rm", "-rf");
  await remove().catch(async () => {
    await each("-type", "d", "-exec", "chmod", "-R", "u+rwX");
    await remove();
  });
}

/**
 * Deletes the packages in a task's repo/ and the store they came from: a gigabyte
 * that the next install makes again. Only while no run of the task is at work.
 */
export async function removePackages(taskId: string, { home = homedir(), log = () => {} }: { home?: string; log?: Log } = {}): Promise<void> {
  if (!isValidId(taskId)) return;
  const real = realpathSync(home);
  for (const steps of taskParents(real)) {
    await within(log, real, [...steps, taskId, "tmp"], (tmp) => removeNamed(tmp, "store", "-maxdepth", "1"));
    await within(log, real, [...steps, taskId, REPO_FOLDER], (repo) => removeNamed(repo, "node_modules"));
  }
}

/** Moves a folder out of the way, in the one it is in. False if there is none by that name. */
function setAside(folder: Folder, name: string): boolean {
  if (!lstatSync(folder.at(name), { throwIfNoEntry: false })?.isDirectory()) return false;
  renameSync(folder.at(name), folder.at(REMOVING + randomBytes(8).toString("hex")));
  return true;
}

/**
 * Deletes the folders of these tasks, their git folders and Claude's sessions in them, and gives
 * the ids that had one. Skipped: what isn't an id, and a task whose run still
 * goes on (`isRunning`). From the question to the renaming nothing else runs
 * here, so a run that starts later gets a new folder. What can't be deleted is
 * logged and tried again the next time.
 */
export async function removeFolders(ids: string[], { home = homedir(), isRunning, log = () => {} }: { home?: string; isRunning: (taskId: string) => boolean; log?: Log }): Promise<string[]> {
  const real = realpathSync(home);
  const sessionSteps = [".claude", "projects"];
  const removed = new Set<string>();
  const parents = taskParents(real);
  for (const steps of parents) {
    await within(log, real, steps, async (tasks) => {
      for (const id of new Set(ids)) {
        if (!isValidId(id) || isRunning(id) || !lstatSync(tasks.at(id), { throwIfNoEntry: false })?.isDirectory()) continue;
        let sessions: Folder | null = null;
        let gits: Folder | null = null;
        try {
          // The task's folder last: a task that still has it is offered to Tasky again.
          sessions = folderIfThere(real, ...sessionSteps);
          if (sessions) for (const dir of [[], [REPO_FOLDER]]) setAside(sessions, sessionName(path.join(real, ...steps, id, ...dir)));
          gits = folderIfThere(real, "git");
          if (gits) setAside(gits, `${id}.git`);
          if (setAside(tasks, id)) removed.add(id);
        } catch (error) {
          log(`the folder of task ${id} can't be removed (${codeOf(error)})`);
        } finally {
          sessions?.close();
          gits?.close();
        }
      }
    });
  }
  // Also what an earlier removal didn't finish.
  for (const steps of [...parents, sessionSteps, ["git"]]) {
    await within(log, real, steps, async (folder) => {
      for (const name of readdirSync(folder.at("."))) {
        if (!name.startsWith(REMOVING)) continue;
        // rm deletes a link, never what it leads to.
        await rm(folder.at(name), { recursive: true, force: true }).catch(async (error: unknown) => {
          // A folder a run closed, or a path too long for one call: these tools go folder by folder.
          const there = `/proc/${process.pid}/fd/${folder.fd}/${name}`;
          await exec("chmod", ["-R", "u+rwX", there]).catch(() => {});
          await exec("rm", ["-rf", there]).catch(() => log(`a removed folder can't be deleted (${codeOf(error)})`));
        });
      }
    });
  }
  return [...removed];
}
