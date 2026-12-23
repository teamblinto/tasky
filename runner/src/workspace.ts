// A task's folder: <home>/projects/<project>/tasks/<task>, with inputs/ for the
// files people attached and outputs/ for what Claude delivers. A run can write
// in it, so nothing here goes by a path that was checked earlier: each folder is
// opened in the one before it, no link is followed, and what was opened is used.
import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync } from "node:fs";
import { open, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { ATTACHMENT_LIMIT } from "../../lib/files.ts";
import { isValidId } from "../../lib/ids.ts";
import type { RunJob, TaskForRun } from "../../lib/runner.ts";
import { inputName } from "./prompt.ts";
import { TaskyError, type Tasky } from "./tasky.ts";

/** For Claude. It names no path. */
export class Refused extends Error {}

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = constants;
const PART = ".tasky-part-";
const REMOVING = ".tasky-removing-";
/** Claude Code shortens the name of a session folder in some places above this. */
const MAX_SESSION_NAME = 143;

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
 * Makes the task's folder, or completes it, and downloads the files that aren't
 * there yet. `task` saves a call when the caller has it already. The answer is
 * the folder's real path, which is Claude's working folder.
 */
export async function prepareFolder(job: RunJob, tasky: Tasky, o: { home?: string; task?: TaskForRun; signal?: AbortSignal } = {}): Promise<string> {
  if (!isValidId(job.projectId) || !isValidId(job.taskId)) throw new Error("The task or its project has no valid id");
  try {
    const home = realpathSync(o.home ?? homedir());
    const steps = ["projects", job.projectId, "tasks", job.taskId];
    const dir = path.join(home, ...steps);
    if (sessionName(dir).length > MAX_SESSION_NAME) throw new Error("The path of the home folder is too long");
    // The first may be there for something else too: its mode stays.
    steps.forEach((_, n) => makeFolder(n ? 0o700 : null, home, ...steps.slice(0, n + 1)));
    for (const name of ["inputs", "outputs"]) makeFolder(0o700, dir, name);

    const inputs = openFolder(dir, "inputs");
    try {
      for (const name of readdirSync(inputs.at("."))) if (name.startsWith(PART)) await rm(inputs.at(name), { recursive: true, force: true });
    } finally {
      inputs.close();
    }
    const { files } = o.task ?? (await tasky.getTask(job.id, job.lease, o.signal));
    for (const file of files) {
      try {
        await fetchInput(dir, file, () => tasky.getFile(job.id, job.lease, file.id, o.signal));
      } catch (error) {
        // Deleted since the task was read.
        if (!(error instanceof TaskyError && error.status === 404)) throw error;
      }
    }
    return dir;
  } catch (error) {
    // Its message would have the path.
    if ((error as NodeJS.ErrnoException).syscall) throw new Error(`The task's folder could not be prepared (${(error as NodeJS.ErrnoException).code})`);
    throw error;
  }
}

/** Puts a file into inputs/ unless it is there, and gives its name there. */
export async function fetchInput(dir: string, file: { id: string; name: string }, get: () => Promise<Uint8Array>): Promise<string> {
  const name = inputName(file);
  const inputs = openFolder(dir, "inputs");
  try {
    const there = lstatSync(inputs.at(name), { throwIfNoEntry: false });
    if (there?.isFile() && there.nlink === 1) return name;
    const data = await get();
    // Whole or not at all. The rename replaces a link instead of following it.
    const part = inputs.at(PART + randomBytes(8).toString("hex"));
    try {
      await writeFile(part, data, { flag: "wx", mode: 0o600 });
      await rename(part, inputs.at(name));
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
    return name;
  } finally {
    inputs.close();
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

/** Reads a file in outputs/ whole. Throws `Refused` for anything but an ordinary file of 1 byte to 25 MiB. */
export async function readOutput(dir: string, given: string): Promise<{ path: string; data: Buffer }> {
  const steps = outputSteps(dir, given);
  let file: FileHandle;
  try {
    const folder = openFolder(dir, ...steps.slice(0, -1));
    try {
      // O_NONBLOCK: opening a pipe would wait for its other end.
      file = await open(folder.at(steps[steps.length - 1]), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    } finally {
      folder.close();
    }
  } catch (error) {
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
    return { path: steps.join("/"), data: data.subarray(0, size) };
  } finally {
    await file.close();
  }
}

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

/** The tasks that have a folder here, for the claim's `folders`. */
export function taskFolders({ home = homedir() }: { home?: string } = {}): string[] {
  const found = new Set<string>();
  const real = realpathSync(home);
  for (const steps of taskParents(real)) {
    const tasks = folderIfThere(real, ...steps);
    if (!tasks) continue;
    try {
      for (const entry of readdirSync(tasks.at("."), { withFileTypes: true })) if (entry.isDirectory() && isValidId(entry.name)) found.add(entry.name);
    } finally {
      tasks.close();
    }
  }
  return [...found];
}

/** Moves a folder out of the way, in the one it is in. False if there is none by that name. */
function setAside(folder: Folder, name: string): boolean {
  if (!lstatSync(folder.at(name), { throwIfNoEntry: false })?.isDirectory()) return false;
  renameSync(folder.at(name), folder.at(REMOVING + randomBytes(8).toString("hex")));
  return true;
}

/**
 * Deletes the folders of these tasks and Claude's sessions in them, and gives
 * the ids that had one. Skipped: what isn't an id, and a task whose run still
 * goes on (`isRunning`). From the question to the renaming nothing else runs
 * here, so a run that starts later gets a new folder.
 */
export async function removeFolders(ids: string[], { home = homedir(), isRunning }: { home?: string; isRunning: (taskId: string) => boolean }): Promise<string[]> {
  const real = realpathSync(home);
  const sessionSteps = [".claude", "projects"];
  const removed = new Set<string>();
  const parents = taskParents(real);
  const sessions = folderIfThere(real, ...sessionSteps);
  try {
    for (const steps of parents) {
      const tasks = folderIfThere(real, ...steps);
      if (!tasks) continue;
      try {
        for (const id of new Set(ids)) {
          if (!isValidId(id) || isRunning(id) || !lstatSync(tasks.at(id), { throwIfNoEntry: false })?.isDirectory()) continue;
          // The sessions first: a task whose folder is still there is offered to Tasky again.
          if (sessions) setAside(sessions, sessionName(path.join(real, ...steps, id)));
          if (setAside(tasks, id)) removed.add(id);
        }
      } finally {
        tasks.close();
      }
    }
  } finally {
    sessions?.close();
  }
  // Also what an earlier removal didn't finish.
  for (const steps of [...parents, sessionSteps]) {
    const folder = folderIfThere(real, ...steps);
    if (!folder) continue;
    try {
      // rm deletes a link, never what it leads to.
      for (const name of readdirSync(folder.at("."))) if (name.startsWith(REMOVING)) await rm(folder.at(name), { recursive: true, force: true });
    } finally {
      folder.close();
    }
  }
  return [...removed];
}
