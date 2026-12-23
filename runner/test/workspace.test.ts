import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { open } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunJob, TaskForRun } from "../../lib/runner.ts";
import { LeaseLost, TaskyError, Unreachable, type Tasky } from "../src/tasky.ts";
import { fetchInput, missingInputs, prepareFolder, readOutput, Refused, removeFolders, taskFolders, writeOutput } from "../src/workspace.ts";

const PROJECT = "proj123456";
const TASK = "task123456";
const JOB = { id: "run1234567", lease: "lease-one", projectId: PROJECT, taskId: TASK, config: {} } as RunJob;

let root: string;
let home: string;
let outside: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-workspace-")));
  home = path.join(root, "home");
  outside = path.join(root, "outside");
  mkdirSync(home);
  mkdirSync(outside);
  writeFileSync(path.join(outside, "secret.txt"), "theirs");
});
// rm: a test can leave a path too long for rmSync.
afterEach(() => (process.platform === "win32" ? rmSync(root, { recursive: true, force: true }) : void execFileSync("rm", ["-rf", root])));

const file = (id: string, name: string) => ({ id, name, size: 3, type: "text/plain" });
function fake(files: TaskForRun["files"], get: (id: string) => Uint8Array = (id) => Buffer.from(id)) {
  const getFile = vi.fn(async (_run: string, _lease: string, id: string) => get(id));
  const getTask = vi.fn(async () => ({ files }) as TaskForRun);
  return { tasky: { getFile, getTask } as unknown as Tasky, getFile, getTask };
}
const prepare = (files: TaskForRun["files"] = [], job = JOB) => prepareFolder(job, fake(files).tasky, { home });
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

describe("prepareFolder", () => {
  it("makes the task's folders for this user only", async () => {
    const dir = await prepare();
    expect(dir).toBe(path.join(home, "projects", PROJECT, "tasks", TASK));
    for (const p of [dir, path.join(dir, "inputs"), path.join(dir, "outputs"), path.dirname(dir), path.dirname(path.dirname(dir))]) expect(mode(p)).toBe("700");
  });

  it("makes tmp/ too for a run with a repository", async () => {
    expect(existsSync(path.join(await prepare(), "tmp"))).toBe(false);
    const dir = await prepare([], { ...JOB, config: { repo: { url: "https://github.com/acme/app", step: "code" } } } as RunJob);
    expect(mode(path.join(dir, "tmp"))).toBe("700");
  });

  it("gives the folder's real path when the home is a link", async () => {
    symlinkSync(home, path.join(root, "link"));
    await expect(prepareFolder(JOB, fake([]).tasky, { home: path.join(root, "link") })).resolves.toBe(path.join(home, "projects", PROJECT, "tasks", TASK));
  });

  it.each(["a/b", "..", "", "TASK123456", "task1234567", "task12345\n", "../../../ab"])("refuses the id %j", async (id) => {
    const { tasky, getTask } = fake([]);
    await expect(prepareFolder({ ...JOB, taskId: id }, tasky, { home })).rejects.toThrow("no valid id");
    await expect(prepareFolder({ ...JOB, projectId: id }, tasky, { home })).rejects.toThrow("no valid id");
    expect(getTask).not.toHaveBeenCalled();
    expect(readdirSync(home)).toEqual([]);
  });

  it("puts each file into inputs/, two of one name and one called .. too", async () => {
    const dir = await prepare([file("aaaaaaaaaa", "brief.txt"), file("bbbbbbbbbb", "brief.txt"), file("cccccccccc", ".."), file("dddddddddd", "../../x.txt")]);
    expect(readdirSync(path.join(dir, "inputs")).sort()).toEqual(["aaaaaaaaaa-brief.txt", "bbbbbbbbbb-brief.txt", "cccccccccc-file", "dddddddddd-x.txt"].map((n) => (n.startsWith("d") ? expect.stringMatching(/^dddddddddd-[^/]*x\.txt$/) : n)));
    expect(readFileSync(path.join(dir, "inputs/bbbbbbbbbb-brief.txt"), "utf8")).toBe("bbbbbbbbbb");
    expect(mode(path.join(dir, "inputs/aaaaaaaaaa-brief.txt"))).toBe("600");
  });

  it("downloads only what is missing, and keeps outputs/", async () => {
    const dir = await prepare([file("aaaaaaaaaa", "a.txt")]);
    writeFileSync(path.join(dir, "outputs/done.md"), "done");
    writeFileSync(path.join(dir, "inputs/.tasky-part-0"), "half");
    const { tasky, getFile } = fake([file("aaaaaaaaaa", "a.txt"), file("bbbbbbbbbb", "b.txt")]);
    await prepareFolder(JOB, tasky, { home });
    expect(getFile.mock.calls.map((c) => c[2])).toEqual(["bbbbbbbbbb"]);
    expect(readFileSync(path.join(dir, "outputs/done.md"), "utf8")).toBe("done");
    expect(readdirSync(path.join(dir, "inputs")).sort()).toEqual(["aaaaaaaaaa-a.txt", "bbbbbbbbbb-b.txt"]);
  });

  it("uses the task it is given", async () => {
    const { tasky, getTask, getFile } = fake([]);
    await prepareFolder(JOB, tasky, { home, task: { files: [file("aaaaaaaaaa", "a.txt")] } as TaskForRun });
    expect(getTask).not.toHaveBeenCalled();
    expect(getFile).toHaveBeenCalledTimes(1);
  });

  it("goes on without a file that was deleted meanwhile, but not without the lease", async () => {
    const files = [file("aaaaaaaaaa", "a.txt"), file("bbbbbbbbbb", "b.txt")];
    const failing = (error: Error) => fake(files, (id) => {
      if (id === "aaaaaaaaaa") throw error;
      return Buffer.from(id);
    }).tasky;
    const dir = await prepareFolder(JOB, failing(new TaskyError(404, "not_found")), { home });
    expect(readdirSync(path.join(dir, "inputs"))).toEqual(["bbbbbbbbbb-b.txt"]);
    await expect(prepareFolder(JOB, failing(new LeaseLost()), { home })).rejects.toBeInstanceOf(LeaseLost);
  });

  it("downloads at most 1 GB for a task, and tells which files are missing", async () => {
    const MiB = 1024 * 1024;
    const big = (id: string, size: number) => ({ ...file(id, "a.bin"), size: size * MiB });
    const dir = await prepare();
    writeFileSync(path.join(dir, "inputs/there"), "");
    truncateSync(path.join(dir, "inputs/there"), 1000 * MiB);
    const files = [big("aaaaaaaaaa", 20), big("bbbbbbbbbb", 25), big("cccccccccc", 4)];
    const { tasky, getFile } = fake(files);
    await prepareFolder(JOB, tasky, { home });
    expect(getFile.mock.calls.map((c) => c[2])).toEqual(["aaaaaaaaaa", "cccccccccc"]);
    expect([...missingInputs(dir, files)]).toEqual(["bbbbbbbbbb"]);
    await expect(fetchInput(dir, files[1], async () => Buffer.from("x"))).rejects.toThrow("1 GB");
  });

  it("goes on without the files when Tasky can't give one, and doesn't wait for each", async () => {
    const files = [file("aaaaaaaaaa", "a"), file("bbbbbbbbbb", "b"), file("cccccccccc", "c")];
    const { tasky, getFile } = fake(files, (id) => {
      if (id === "bbbbbbbbbb") throw new Unreachable();
      return Buffer.from(id);
    });
    const dir = await prepareFolder(JOB, tasky, { home });
    expect(getFile).toHaveBeenCalledTimes(2);
    expect([...missingInputs(dir, files)]).toEqual(["bbbbbbbbbb", "cccccccccc"]);
  });

  it("deletes attached files that are gone in Tasky, so that they don't count towards the 1 GB", async () => {
    const dir = await prepare([file("aaaaaaaaaa", "a.txt"), file("bbbbbbbbbb", "b.txt")]);
    truncateSync(path.join(dir, "inputs/aaaaaaaaaa-a.txt"), 1024 ** 3);
    writeFileSync(path.join(dir, "inputs/notes.txt"), "Claude's own");
    symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "inputs/dddddddddd-d.txt"));
    await prepare([file("bbbbbbbbbb", "b.txt"), file("cccccccccc", "c.txt")]);
    expect(readdirSync(path.join(dir, "inputs")).sort()).toEqual(["bbbbbbbbbb-b.txt", "cccccccccc-c.txt", "notes.txt"]);
    expect(readdirSync(outside)).toEqual(["secret.txt"]);
  });

  it("goes on without the files that take too long together, but not when the run is stopped", async () => {
    const files = [file("aaaaaaaaaa", "a"), file("bbbbbbbbbb", "b"), file("cccccccccc", "c")];
    const { tasky } = fake(files);
    const getFile = vi.fn(async (_run: string, _lease: string, id: string, signal?: AbortSignal) => {
      if (id === "bbbbbbbbbb") await new Promise((_, no) => signal!.addEventListener("abort", () => no(signal!.reason)));
      return new Uint8Array(1);
    });
    const slow = { ...tasky, getFile } as unknown as Tasky;
    const dir = await prepareFolder(JOB, slow, { home, fileTime: 50 });
    expect(getFile).toHaveBeenCalledTimes(2);
    expect([...missingInputs(dir, files)]).toEqual(["bbbbbbbbbb", "cccccccccc"]);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("stopped")), 50);
    await expect(prepareFolder(JOB, slow, { home, signal: stop.signal })).rejects.toThrow("stopped");
  });

  it.each(["projects", `projects/${PROJECT}`, `projects/${PROJECT}/tasks`, `projects/${PROJECT}/tasks/${TASK}`, `projects/${PROJECT}/tasks/${TASK}/inputs`, `projects/${PROJECT}/tasks/${TASK}/outputs`])(
    "does not work through a link at %s, and names no path",
    async (at) => {
      mkdirSync(path.dirname(path.join(home, at)), { recursive: true });
      symlinkSync(outside, path.join(home, at));
      const error = await prepare([file("aaaaaaaaaa", "a.txt")]).catch((e: unknown) => e);
      expect((error as Error).message).toContain("could not be prepared");
      expect(String((error as Error).message)).not.toContain(root);
      expect(readdirSync(outside)).toEqual(["secret.txt"]);
    },
  );
});

describe("fetchInput", () => {
  it("replaces a link and a second name instead of writing through them", async () => {
    const dir = await prepare();
    symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "inputs/aaaaaaaaaa-a.txt"));
    linkSync(path.join(outside, "secret.txt"), path.join(dir, "inputs/bbbbbbbbbb-b.txt"));
    for (const f of [file("aaaaaaaaaa", "a.txt"), file("bbbbbbbbbb", "b.txt")]) {
      const name = await fetchInput(dir, f, async () => Buffer.from("new"));
      expect(lstatSync(path.join(dir, "inputs", name)).isFile()).toBe(true);
      expect(readFileSync(path.join(dir, "inputs", name), "utf8")).toBe("new");
    }
    expect(readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("theirs");
  });

  it("writes where it began when inputs/ is swapped for a link meanwhile", async () => {
    const dir = await prepare();
    await fetchInput(dir, file("aaaaaaaaaa", "a.txt"), async () => {
      renameSync(path.join(dir, "inputs"), path.join(dir, "moved"));
      symlinkSync(outside, path.join(dir, "inputs"));
      return Buffer.from("new");
    });
    expect(readdirSync(path.join(dir, "moved"))).toEqual(["aaaaaaaaaa-a.txt"]);
    expect(readdirSync(outside)).toEqual(["secret.txt"]);
  });

  it("leaves nothing behind when the file can't be put in place", async () => {
    const dir = await prepare();
    mkdirSync(path.join(dir, "inputs/aaaaaaaaaa-a.txt"));
    await expect(fetchInput(dir, file("aaaaaaaaaa", "a.txt"), async () => Buffer.from("new"))).rejects.toThrow();
    expect(readdirSync(path.join(dir, "inputs"))).toEqual(["aaaaaaaaaa-a.txt"]);
  });
});

describe("writeOutput", () => {
  it("replaces a link instead of following it", async () => {
    const dir = await prepare();
    symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "outputs/change.patch"));
    await writeOutput(dir, "change.patch", Buffer.from("the patch"));
    expect(lstatSync(path.join(dir, "outputs/change.patch")).isFile()).toBe(true);
    expect(readFileSync(path.join(dir, "outputs/change.patch"), "utf8")).toBe("the patch");
    expect(readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("theirs");
    expect(readdirSync(path.join(dir, "outputs"))).toEqual(["change.patch"]);
  });
});

describe("readOutput", () => {
  let dir: string;
  beforeEach(async () => void (dir = await prepare()));
  const put = (name: string, data: string | Buffer = "text") => {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), data);
  };
  const refused = async (given: unknown) => {
    const error = await readOutput(dir, given as string).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Refused);
    expect((error as Error).message).not.toContain(root);
    return (error as Error).message;
  };

  it("reads a file by its path in the folder or the whole path", async () => {
    put("outputs/sub/-a b.md", "héllo");
    for (const given of ["outputs/sub/-a b.md", "./outputs//sub/-a b.md", path.join(dir, "outputs/sub/-a b.md")]) {
      const { path: at, data } = await readOutput(dir, given);
      expect([at, data.toString()]).toEqual(["outputs/sub/-a b.md", "héllo"]);
    }
  });

  it("refuses everything that isn't in outputs/", async () => {
    put("inputs/x.txt");
    put("outputs/x.txt");
    put("outputsx/x.txt");
    for (const given of ["inputs/x.txt", "outputs/../inputs/x.txt", "outputs/../../../x", "../x", "..", "", "/", "/etc/passwd", "outputs", "outputs/", "outputsx/x.txt", "~/x", `${dir}/../x`, "outputs/x.txt\0", "outputs/none.txt", `outputs/${"a/".repeat(200)}b`, "outputs/x.txt/y", "a".repeat(5000), 7, null]) await refused(given);
  });

  it("refuses links, also one on the way and one that stays inside", async () => {
    put("outputs/real.txt");
    symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "outputs/a"));
    symlinkSync(outside, path.join(dir, "outputs/b"));
    symlinkSync("real.txt", path.join(dir, "outputs/c"));
    linkSync(path.join(outside, "secret.txt"), path.join(dir, "outputs/d"));
    for (const given of ["outputs/a", "outputs/b/secret.txt", "outputs/c", "outputs/d"]) await refused(given);
  });

  it.each(["removed", "replaced", "moved out"])("refuses a second name of an outside file that is %s once it is open", async (how) => {
    const name = path.join(dir, "outputs/a.txt");
    linkSync(path.join(outside, "secret.txt"), name);
    const probe = await open(path.join(outside, "secret.txt"));
    const proto = Object.getPrototypeOf(probe) as { stat: (...args: unknown[]) => unknown };
    await probe.close();
    const real = proto.stat;
    const spy = vi.spyOn(proto, "stat").mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
      if (how === "moved out") {
        rmSync(path.join(outside, "secret.txt"));
        renameSync(name, path.join(outside, "secret.txt"));
      } else rmSync(name);
      if (how === "replaced") writeFileSync(name, "theirs");
      return real.apply(this, args);
    });
    await refused("outputs/a.txt");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("refuses a file that is touched between the last look at it and the one at its name", async () => {
    put("outputs/a.txt", "text");
    const probe = await open(path.join(outside, "secret.txt"));
    const proto = Object.getPrototypeOf(probe) as { stat: (...args: unknown[]) => Promise<unknown> };
    await probe.close();
    const real = proto.stat;
    let calls = 0;
    const spy = vi.spyOn(proto, "stat").mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const stat = await real.apply(this, args);
      if (++calls === 2) chmodSync(path.join(dir, "outputs/a.txt"), 0o644);
      return stat;
    });
    await refused("outputs/a.txt");
    spy.mockRestore();
    expect((await readOutput(dir, "outputs/a.txt")).data.toString()).toBe("text");
    expect(readdirSync(path.join(dir, "outputs"))).toEqual(["a.txt"]);
  });

  it("refuses when outputs/ is a link itself", async () => {
    rmSync(path.join(dir, "outputs"), { recursive: true });
    symlinkSync(outside, path.join(dir, "outputs"));
    await refused("outputs/secret.txt");
  });

  it("refuses a folder, an empty file and a pipe, without waiting for one", async () => {
    mkdirSync(path.join(dir, "outputs/folder"));
    put("outputs/empty.txt", "");
    execFileSync("mkfifo", [path.join(dir, "outputs/pipe")]);
    expect(await refused("outputs/folder")).toContain("not a file");
    expect(await refused("outputs/empty.txt")).toContain("empty");
    expect(await refused("outputs/pipe")).toContain("not a file");
  });

  it("takes 25 MiB and refuses one byte more", async () => {
    const limit = 25 * 1024 * 1024;
    put("outputs/big.bin", "x");
    truncateSync(path.join(dir, "outputs/big.bin"), limit);
    expect((await readOutput(dir, "outputs/big.bin")).data.length).toBe(limit);
    truncateSync(path.join(dir, "outputs/big.bin"), limit + 1);
    expect(await refused("outputs/big.bin")).toContain("25 MB");
    // Sparse: it takes no room on the disk, and reading it whole would take all memory.
    truncateSync(path.join(dir, "outputs/big.bin"), 2 ** 40);
    expect(await refused("outputs/big.bin")).toContain("25 MB");
  });

  it("refuses a file that changes while it is read", async () => {
    put("outputs/log.txt", Buffer.alloc(8 * 1024 * 1024, 97));
    let going = true;
    const reading = refused("outputs/log.txt").finally(() => (going = false));
    for (let n = 0; going; n++) {
      truncateSync(path.join(dir, "outputs/log.txt"), 8 * 1024 * 1024 + 1 + (n % 1000));
      await new Promise((done) => setImmediate(done));
    }
    expect(await reading).toContain("changed");
  });
});

describe("removeFolders", () => {
  const OTHER = "task999999";
  const session = (task: string, project = PROJECT) => path.join(home, ".claude/projects", path.join(home, "projects", project, "tasks", task).replace(/[^a-zA-Z0-9]/g, "-"));
  const idle = () => false;
  beforeEach(async () => {
    for (const taskId of [TASK, OTHER]) {
      const dir = await prepare([], { ...JOB, taskId });
      writeFileSync(path.join(dir, "outputs/a.txt"), "a");
      symlinkSync(outside, path.join(dir, "outputs/link"));
      mkdirSync(session(taskId), { recursive: true });
      writeFileSync(path.join(session(taskId), "s.jsonl"), "{}");
    }
    writeFileSync(path.join(home, ".claude/.credentials.json"), "stand-in");
  });
  const folder = (task: string, project = PROJECT) => path.join(home, "projects", project, "tasks", task);

  it("lists the tasks that have a folder", async () => {
    mkdirSync(path.join(home, "projects/notes/tasks", TASK), { recursive: true });
    writeFileSync(path.join(home, "projects/readme.txt"), "");
    symlinkSync(folder(TASK), folder("linked1234"));
    expect(taskFolders({ home }).sort()).toEqual([TASK, OTHER].sort());
    expect(taskFolders({ home: outside })).toEqual([]);
  });

  it("deletes the task's folder and its sessions, and follows no link", async () => {
    await expect(removeFolders([TASK], { home, isRunning: idle })).resolves.toEqual([TASK]);
    expect([existsSync(folder(TASK)), existsSync(session(TASK))]).toEqual([false, false]);
    expect([existsSync(folder(OTHER)), existsSync(session(OTHER))]).toEqual([true, true]);
    expect(readdirSync(outside)).toEqual(["secret.txt"]);
    expect(readdirSync(path.dirname(folder(TASK)))).toEqual([OTHER]);
    expect(readdirSync(path.join(home, ".claude")).sort()).toEqual([".credentials.json", "projects"]);
  });

  it("deletes the sessions of both working folders and the git folder", async () => {
    const gits = (task: string) => path.join(home, "git", `${task}.git`);
    for (const task of [TASK, OTHER]) {
      mkdirSync(`${session(task)}-repo`);
      mkdirSync(gits(task), { recursive: true });
      writeFileSync(path.join(gits(task), "HEAD"), "ref: refs/heads/main");
    }
    await removeFolders([TASK], { home, isRunning: idle });
    expect([existsSync(session(TASK)), existsSync(`${session(TASK)}-repo`), existsSync(gits(TASK))]).toEqual([false, false, false]);
    expect([existsSync(session(OTHER)), existsSync(`${session(OTHER)}-repo`), existsSync(gits(OTHER))]).toEqual([true, true, true]);
    expect(readdirSync(path.join(home, "git"))).toEqual([`${OTHER}.git`]);
  });

  it("deletes a folder that was closed, however deep", async () => {
    const closed = path.join(folder(TASK), "repo/closed/inner");
    mkdirSync(closed, { recursive: true });
    writeFileSync(path.join(closed, "f"), "f");
    chmodSync(closed, 0);
    chmodSync(path.dirname(closed), 0o500);
    execFileSync("sh", ["-c", `cd '${path.join(folder(TASK), "repo")}' && i=0 && while [ $i -lt 450 ]; do mkdir dddddddddd && cd -P dddddddddd || exit 1; i=$((i+1)); done && echo x > f && chmod 500 .`]);
    const log = vi.fn();
    await removeFolders([TASK], { home, isRunning: idle, log });
    expect(log).not.toHaveBeenCalled();
    expect(readdirSync(path.dirname(folder(TASK)))).toEqual([OTHER]);
  });

  it("counts the longer session name of repo/ in the length of the home folder", async () => {
    const dir = path.join(home, "projects", PROJECT, "tasks", TASK);
    // As long as fits without the suffix: one folder name that brings it to 143 characters.
    const long = path.join(home, "h".repeat(143 - dir.length - 1));
    mkdirSync(long);
    await expect(prepareFolder(JOB, fake([]).tasky, { home: long })).rejects.toThrow("too long");
  });

  it("deletes a task's folders in every project it was in", async () => {
    await prepare([], { ...JOB, projectId: "proj999999" });
    mkdirSync(session(TASK, "proj999999"));
    await removeFolders([TASK], { home, isRunning: idle });
    expect(taskFolders({ home })).toEqual([OTHER]);
    expect(readdirSync(path.join(home, ".claude/projects"))).toEqual([path.basename(session(OTHER))]);
  });

  it("skips a task with a run", async () => {
    await expect(removeFolders([TASK, OTHER], { home, isRunning: (id) => id === TASK })).resolves.toEqual([OTHER]);
    expect([existsSync(folder(TASK)), existsSync(session(TASK))]).toEqual([true, true]);
  });

  it.each(["", ".", "..", "../..", "*", `${TASK}/outputs`, `../tasks/${TASK}`, `${TASK} `, `${TASK}\n`])("refuses %j", async (id) => {
    await expect(removeFolders([id], { home, isRunning: idle })).resolves.toEqual([]);
    expect(existsSync(folder(TASK))).toBe(true);
    expect(existsSync(session(TASK))).toBe(true);
  });

  it("deletes nothing through a link in the place of a folder", async () => {
    const real = path.join(outside, "tasks", "linked1234");
    mkdirSync(real, { recursive: true });
    mkdirSync(path.join(home, "projects/proj999999"));
    symlinkSync(path.join(outside, "tasks"), path.join(home, "projects/proj999999/tasks"));
    symlinkSync(real, folder("linked1234"));
    await expect(removeFolders(["linked1234"], { home, isRunning: idle })).resolves.toEqual([]);
    expect(existsSync(real)).toBe(true);
  });

  it("leaves the sessions alone where ~/.claude/projects is a link", async () => {
    renameSync(path.join(home, ".claude/projects"), path.join(outside, "sessions"));
    symlinkSync(path.join(outside, "sessions"), path.join(home, ".claude/projects"));
    await removeFolders([TASK], { home, isRunning: idle });
    expect(readdirSync(path.join(outside, "sessions"))).toHaveLength(2);
  });

  it("a run that starts meanwhile gets a new folder", async () => {
    const removing = removeFolders([TASK], { home, isRunning: idle });
    const dir = await prepare();
    writeFileSync(path.join(dir, "outputs/new.txt"), "new");
    await removing;
    expect(readdirSync(path.join(dir, "outputs"))).toEqual(["new.txt"]);
  });

  it("logs a folder that can't be deleted, without its path, and deletes the others", async () => {
    // What an earlier removal left, in a folder that lets nothing go. Unlike a closed folder inside it, this stays.
    const tasks = path.join(home, "projects/aaaa000000/tasks");
    mkdirSync(path.join(tasks, ".tasky-removing-1"), { recursive: true });
    chmodSync(tasks, 0o500);
    const log: string[] = [];
    try {
      await expect(removeFolders([TASK, OTHER], { home, isRunning: idle, log: (line) => log.push(line) })).resolves.toEqual([TASK, OTHER]);
      expect([existsSync(folder(TASK)), existsSync(folder(OTHER)), existsSync(session(OTHER))]).toEqual([false, false, false]);
      expect(log).toEqual([expect.stringContaining("EACCES")]);
      expect(log[0]).not.toContain(root);
    } finally {
      chmodSync(tasks, 0o700);
    }
  });

  it("goes on past a project that can't be opened", async () => {
    const closed = path.join(home, "projects/aaaa000000/tasks");
    mkdirSync(closed, { recursive: true });
    chmodSync(closed, 0);
    const log: string[] = [];
    const o = { home, log: (line: string) => log.push(line) };
    try {
      expect(taskFolders(o).sort()).toEqual([TASK, OTHER].sort());
      await expect(removeFolders([TASK], { ...o, isRunning: idle })).resolves.toEqual([TASK]);
      expect(log.length).toBeGreaterThan(0);
      expect(log.join()).not.toContain(root);
    } finally {
      chmodSync(closed, 0o700);
    }
  });

  it("offers the tasks in another order each time, since only 1,000 fit in a claim", () => {
    for (let n = 0; n < 40; n++) mkdirSync(path.join(path.dirname(folder(TASK)), `many0000${String(n).padStart(2, "0")}`));
    expect(taskFolders({ home })).not.toEqual(taskFolders({ home }));
    expect(new Set(taskFolders({ home })).size).toBe(42);
  });

  it("finishes what an earlier removal left", async () => {
    mkdirSync(path.join(path.dirname(folder(TASK)), ".tasky-removing-1/deep"), { recursive: true });
    mkdirSync(path.join(home, ".claude/projects/.tasky-removing-2"));
    await removeFolders([], { home, isRunning: idle });
    expect(readdirSync(path.dirname(folder(TASK))).sort()).toEqual([TASK, OTHER].sort());
    expect(readdirSync(path.join(home, ".claude/projects"))).toHaveLength(2);
  });
});
