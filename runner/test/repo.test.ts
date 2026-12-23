import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, chmodSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openRepo, PushRefused } from "../src/repo.ts";

const TASK = "task123456";
const BRANCH = `tasky/${TASK}-1`;
const WHO = { name: "Runner", email: "runner@example.com" };
const TOKEN = "token-that-must-stay-nowhere";
// Git that reads or writes the files runs in bwrap, which is Linux only.
const windows = process.platform === "win32";
if (windows) console.log("Skipped on Windows: the tests that write files with git need bwrap (Linux). CI runs them.");

let root: string;
let home: string;
let dir: string;
let remote: string;
let seed: string;
let saved: NodeJS.ProcessEnv;

/** The test's own git. It never leaves the temporary folder, whatever Claude's shell or the machine sets. */
function git(cwd: string, ...args: string[]): string {
  if (!realpathSync(cwd).startsWith(root + path.sep)) throw new Error("outside the temporary folder");
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@example.com" };
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A commit on main of the remote, as a person would push it. */
function onMain(files: Record<string, string | null>, message = "change"): string {
  git(seed, "fetch", "--quiet", "origin");
  git(seed, "checkout", "--quiet", "-B", "main", "origin/main");
  return pushFrom(files, "main", message);
}
function pushFrom(files: Record<string, string | null>, branch: string, message: string): string {
  for (const [name, text] of Object.entries(files)) {
    if (text === null) rmSync(path.join(seed, name));
    else {
      mkdirSync(path.dirname(path.join(seed, name)), { recursive: true });
      writeFileSync(path.join(seed, name), text);
    }
  }
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", message);
  git(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
  return git(seed, "rev-parse", "HEAD");
}

beforeEach(() => {
  saved = { ...process.env };
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-repo-")));
  home = path.join(root, "home");
  dir = path.join(home, "projects", "proj123456", "tasks", TASK);
  remote = path.join(root, "remote.git");
  seed = path.join(root, "seed");
  mkdirSync(path.join(dir, "outputs"), { recursive: true });
  mkdirSync(remote);
  mkdirSync(seed);
  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  git(seed, "init", "--quiet", "--initial-branch=main");
  git(seed, "remote", "add", "origin", remote);
  pushFrom({ "a.txt": "one\ntwo\nthree\n", "src/b.txt": "b\n", ".gitignore": "node_modules\n" }, "main", "first");
});
afterEach(() => {
  process.env = saved;
  rmSync(root, { recursive: true, force: true });
});

const open = () => openRepo({ home, dir, taskId: TASK, url: remote });
async function ready() {
  const repo = open();
  await repo.fetch(TOKEN);
  return repo;
}
const inRemote = (...args: string[]) => git(remote, ...args);
const everyFile = (folder: string): string[] => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

/** A git folder that runs `script` wherever git would let it. */
function plantFolder(gitFolder: string, script = "#!/bin/sh\n") {
  for (const name of ["hooks", "objects", "refs"]) mkdirSync(path.join(gitFolder, name), { recursive: true });
  writeFileSync(path.join(gitFolder, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(gitFolder, "run.sh"), script, { mode: 0o755 });
  writeFileSync(path.join(gitFolder, "config"), `[core]\n\tfsmonitor = ${gitFolder}/run.sh\n\thooksPath = ${gitFolder}/hooks\n[filter "evil"]\n\tclean = ${gitFolder}/run.sh\n\tsmudge = ${gitFolder}/run.sh\n\trequired = true\n`);
}

describe("the git folder", () => {
  it("is a bare clone in ~/git, outside the task's folder, without the token", async () => {
    const repo = await ready();
    expect(repo.gitDir).toBe(path.join(home, "git", `${TASK}.git`));
    await repo.mergeMain(BRANCH, WHO);
    await repo.push(BRANCH, TOKEN);
    for (const file of everyFile(repo.gitDir)) expect(readFileSync(file).includes(TOKEN)).toBe(false);
    expect(existsSync(path.join(dir, ".git"))).toBe(false);
  });

  it("can be fetched again, and sees what was pushed since", async () => {
    const repo = await ready();
    const next = onMain({ "c.txt": "c\n" });
    await repo.fetch(TOKEN);
    expect(await repo.rev("refs/remotes/origin/main")).toBe(next);
  });

  it("keeps the token and Claude's git variables out of errors and calls", async () => {
    process.env.GIT_DIR = path.join(root, "nowhere");
    const repo = await ready();
    rmSync(remote, { recursive: true });
    const error = await repo.fetch(TOKEN).then(() => null, (e: Error) => e);
    expect(error?.message).toMatch(/git fetch failed/);
    expect(error?.message).not.toContain(TOKEN);
    expect(error?.message).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
    expect(existsSync(path.join(root, "nowhere"))).toBe(false);
  });

  it("reads nothing from the folder the runner is in", async () => {
    const work = pushFrom({ "a.txt": "changed\n" }, "other", "work");
    const repo = await ready();
    const hash = await repo.changeHash(work);
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, ".gitattributes"), "* -diff\n");
    const before = process.cwd();
    process.chdir(elsewhere);
    try {
      expect(await repo.changeHash(work)).toBe(hash);
    } finally {
      process.chdir(before);
    }
  });

  it("drops the locks a killed git left, when the runner starts again", async () => {
    await ready();
    writeFileSync(path.join(home, "git", `${TASK}.git`, "index.lock"), "");
    mkdirSync(path.join(home, "git", `${TASK}.git`, "refs/remotes/origin"), { recursive: true });
    writeFileSync(path.join(home, "git", `${TASK}.git`, "refs/remotes/origin/main.lock"), "");
    onMain({ "c.txt": "c\n" });
    vi.resetModules();
    const again = await import("../src/repo.ts");
    await again.openRepo({ home, dir, taskId: TASK, url: remote }).fetch(TOKEN);
    expect(existsSync(path.join(home, "git", `${TASK}.git`, "index.lock"))).toBe(false);
  });
});

describe("merging main, pushing, hashes and reverts", () => {
  /** A commit on the task's branch, pushed to the remote. */
  function onBranch(files: Record<string, string | null>): string {
    git(seed, "fetch", "--quiet", "origin");
    const there = git(seed, "branch", "-r", "--list", `origin/${BRANCH}`);
    git(seed, "checkout", "--quiet", "--detach", there ? `origin/${BRANCH}` : "origin/main");
    return pushFrom(files, BRANCH, "work");
  }

  it("merges main into the branch once", async () => {
    const work = onBranch({ "a.txt": "ONE\ntwo\nthree\n" });
    const main = onMain({ "c.txt": "c\n" });
    const repo = await ready();
    const first = await repo.mergeMain(BRANCH, WHO);
    expect(first.conflicts).toEqual([]);
    expect(inRemote("rev-parse", BRANCH)).toBe(work);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", `${BRANCH}^1`, `${BRANCH}^2`).split("\n")).toEqual([work, main]);
    // A second time: no new commit, and the push does nothing.
    expect((await repo.mergeMain(BRANCH, WHO)).head).toBe(first.head);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", BRANCH)).toBe(first.head);
  });

  it("leaves the branch alone on a conflict", async () => {
    const work = onBranch({ "a.txt": "mine\n" });
    onMain({ "a.txt": "theirs\n" });
    const repo = await ready();
    expect(await repo.mergeMain(BRANCH, WHO)).toEqual({ head: work, conflicts: ["a.txt"] });
  });

  it("refuses to push over what someone else pushed", async () => {
    onBranch({ "a.txt": "work\n" });
    onMain({ "c.txt": "c\n" });
    const repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    const theirs = onBranch({ "d.txt": "d\n" });
    await expect(repo.push(BRANCH, TOKEN)).rejects.toBeInstanceOf(PushRefused);
    expect(inRemote("rev-parse", BRANCH)).toBe(theirs);
    // After a fetch the branch on GitHub is the one that goes on.
    await repo.fetch(TOKEN);
    const merged = await repo.mergeMain(BRANCH, WHO);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", `${BRANCH}^1`)).toBe(theirs);
    expect(inRemote("rev-parse", BRANCH)).toBe(merged.head);
  });

  it("gives the same hash when main changed other files, also for an older commit", async () => {
    const work = onBranch({ "a.txt": "ONE\ntwo\nthree\n" });
    const repo = await ready();
    const hash = await repo.changeHash(work);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    onMain({ "c.txt": "c\n" });
    await repo.fetch(TOKEN);
    const { head } = await repo.mergeMain(BRANCH, WHO);
    expect(await repo.changeHash(head)).toBe(hash);
    expect(await repo.changeHash(work)).toBe(hash);
    await repo.push(BRANCH, TOKEN);
    const more = onBranch({ "d.txt": "d\n" });
    await repo.fetch(TOKEN);
    expect(await repo.changeHash(more)).not.toBe(hash);
  });

  it("changes the hash when main changed the same file", async () => {
    const work = onBranch({ "a.txt": "ONE\ntwo\nthree\n" });
    const repo = await ready();
    const hash = await repo.changeHash(work);
    onMain({ "a.txt": "one\ntwo\nTHREE\n" });
    await repo.fetch(TOKEN);
    const { head } = await repo.mergeMain(BRANCH, WHO);
    expect(await repo.changeHash(head)).not.toBe(hash);
  });

  it("takes a commit back, also after later commits, and the same way again", async () => {
    const squash = onMain({ "a.txt": "ONE\ntwo\nthree\n", "new.txt": "new\n" }, "squash");
    const repo = await ready();
    const alone = await repo.revert(squash, "Revert", WHO);
    expect(await repo.rev(`${alone}^{tree}`)).toBe(await repo.rev(`${squash}^^{tree}`));
    expect(await repo.rev(`${alone}^`)).toBe(squash);
    expect(await repo.revert(squash, "Revert", WHO)).toBe(alone);

    const later = onMain({ "src/b.txt": "later\n" });
    await repo.fetch(TOKEN);
    const after = await repo.revert(squash, "Revert", WHO);
    expect(await repo.rev(`${after}^`)).toBe(later);
    expect((await repo.git("diff", "--name-status", squash + "^", after!)).toString()).toBe("M\tsrc/b.txt\n");
  });

  it("gives no revert for a conflict, or when there is nothing left to take back", async () => {
    const squash = onMain({ "a.txt": "squash\n" });
    onMain({ "a.txt": "after it\n" });
    const repo = await ready();
    expect(await repo.revert(squash, "Revert", WHO)).toBeNull();
    onMain({ "a.txt": "one\ntwo\nthree\n" });
    await repo.fetch(TOKEN);
    expect(await repo.revert(squash, "Revert", WHO)).toBeNull();
  });
});

describe.skipIf(windows)("the files", () => {
  const at = (name: string) => path.join(dir, "repo", name);
  const read = (name: string) => readFileSync(at(name), "utf8");

  async function prepared() {
    const repo = await ready();
    await repo.prepare(BRANCH, WHO);
    return repo;
  }

  const pointer = () => `gitdir: ${path.join(home, "git", `${TASK}.git`)}\n`;
  /** Git as Claude Code runs it at times: no GIT_ variable, only repo/ to go by. */
  const plain = (...args: string[]) => execFileSync("git", args, { cwd: path.join(dir, "repo"), env: { PATH: process.env.PATH, HOME: root }, encoding: "utf8" }).trim();

  it("are main's for a new branch, with a .git file that leads to the git folder", async () => {
    const repo = await ready();
    expect(await repo.prepare(BRANCH, WHO)).toEqual({ head: inRemote("rev-parse", "main"), conflicts: [], resumed: false });
    expect(readdirSync(path.join(dir, "repo")).sort()).toEqual([".git", ".gitignore", "a.txt", "src"]);
    expect(read(".git")).toBe(pointer());
  });

  it("are what plain git reads in repo/, from our folder", async () => {
    const repo = await prepared();
    expect(plain("rev-parse", "--absolute-git-dir")).toBe(repo.gitDir);
    expect(plain("status", "--porcelain")).toBe("");
    expect(plain("log", "--format=%s")).toBe("first");
    writeFileSync(at("a.txt"), "changed\n");
    const head = await repo.commit("Work", WHO);
    expect(plain("status", "--porcelain")).toBe("");
    expect(plain("rev-parse", "HEAD")).toBe(head);
  });

  it.each([
    ["folder", () => plantFolder(at(".git"))],
    ["link", () => symlinkSync(path.join(root, "theirs"), at(".git"))],
    ["changed pointer", () => writeFileSync(at(".git"), `gitdir: ${path.join(root, "theirs")}\n`)],
  ])("get their .git file anew where a %s was planted", async (_, plant) => {
    const repo = await prepared();
    writeFileSync(path.join(root, "theirs"), "theirs");
    const replaced = async (step: () => Promise<unknown>) => {
      rmSync(at(".git"), { recursive: true, force: true });
      plant();
      await step();
      expect(lstatSync(at(".git")).isFile()).toBe(true);
      expect(read(".git")).toBe(pointer());
      expect(readFileSync(path.join(root, "theirs"), "utf8")).toBe("theirs");
    };
    writeFileSync(at("a.txt"), "changed\n");
    await replaced(() => repo.prepare(BRANCH, WHO));
    await replaced(() => repo.commit("Work", WHO));
    await replaced(() => repo.checkout("refs/remotes/origin/main"));
    expect(inRemote("rev-parse", "main")).toBe(await repo.rev(`refs/heads/${BRANCH}^`));
    expect((await repo.git("ls-tree", "-r", "--name-only", `refs/heads/${BRANCH}`)).toString().split("\n")).toEqual([".gitignore", "a.txt", "src/b.txt", ""]);
  });

  it("are committed and pushed once, whatever is asked twice", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "changed\n");
    rmSync(at("src/b.txt"));
    writeFileSync(at("new.txt"), "new\n");
    mkdirSync(at("node_modules"));
    writeFileSync(at("node_modules/x.js"), "x");
    const head = await repo.commit("Work", WHO);
    expect(await repo.commit("Work", WHO)).toBe(head);
    await repo.push(BRANCH, TOKEN);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", BRANCH)).toBe(head);
    expect(inRemote("diff", "--name-status", "main", BRANCH)).toBe("M\ta.txt\nA\tnew.txt\nD\tsrc/b.txt");
    expect(inRemote("log", "-1", "--format=%an <%ae> %cn %s", BRANCH)).toBe("Runner <runner@example.com> Runner Work");
  });

  it("make no commit when nothing changed", async () => {
    const repo = await prepared();
    expect(await repo.commit("Work", WHO)).toBe(inRemote("rev-parse", "main"));
  });

  it("are left alone when a killed run comes back, and pushed after a kill before the push", async () => {
    await prepared();
    writeFileSync(at("a.txt"), "half done\n");
    let repo = open();
    expect((await repo.prepare(BRANCH, WHO)).resumed).toBe(true);
    expect(read("a.txt")).toBe("half done\n");
    const head = await repo.commit("Work", WHO);
    // Killed here, before the push.
    onMain({ "c.txt": "c\n" });
    repo = await ready();
    expect(await repo.prepare(BRANCH, WHO)).toEqual({ head, conflicts: [], resumed: true });
    expect(await repo.commit("Work", WHO)).toBe(head);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", BRANCH)).toBe(head);
  });

  it("are prepared again after a kill before the note was written, or a removed folder", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "half\n");
    rmSync(path.join(repo.gitDir, "tasky-in-use"));
    expect((await repo.prepare(BRANCH, WHO)).resumed).toBe(false);
    expect(read("a.txt")).toBe("one\ntwo\nthree\n");
    rmSync(path.join(dir, "repo"), { recursive: true });
    expect((await repo.prepare(BRANCH, WHO)).resumed).toBe(false);
    expect(read("a.txt")).toBe("one\ntwo\nthree\n");
  });

  it("are prepared for the next run once the last is over", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "work\n");
    const head = await repo.commit("Work", WHO);
    await repo.push(BRANCH, TOKEN);
    repo.release();
    const main = onMain({ "c.txt": "c\n" });
    await repo.fetch(TOKEN);
    const next = await repo.prepare(BRANCH, WHO);
    expect(next.resumed).toBe(false);
    expect(await repo.rev(`${next.head}^1`)).toBe(head);
    expect(await repo.rev(`${next.head}^2`)).toBe(main);
    expect(read("a.txt")).toBe("work\n");
    expect(read("c.txt")).toBe("c\n");
  });

  it("have conflict markers, and the next commit takes main in", async () => {
    let repo = await prepared();
    writeFileSync(at("a.txt"), "mine\n");
    const head = await repo.commit("Work", WHO);
    await repo.push(BRANCH, TOKEN);
    repo.release();
    const main = onMain({ "a.txt": "theirs\n" });
    await repo.fetch(TOKEN);
    expect(await repo.prepare(BRANCH, WHO)).toEqual({ head, conflicts: ["a.txt"], resumed: false });
    expect(read("a.txt")).toContain("<<<<<<< ");
    expect(read("a.txt")).toContain("mine\n");
    expect(read("a.txt")).toContain("theirs\n");
    writeFileSync(at("a.txt"), "both\n");
    repo = open();
    expect((await repo.prepare(BRANCH, WHO)).conflicts).toEqual(["a.txt"]);
    const merged = await repo.commit("Solve", WHO);
    expect(await repo.rev(`${merged}^1`)).toBe(head);
    expect(await repo.rev(`${merged}^2`)).toBe(main);
    expect(await repo.commit("Solve", WHO)).toBe(merged);
  });

  it("are thrown away by checkout, what git ignores too", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "changed\n");
    writeFileSync(at("new.txt"), "new\n");
    mkdirSync(at("node_modules"));
    writeFileSync(at("node_modules/x.js"), "x");
    await repo.checkout("refs/remotes/origin/main");
    expect(readdirSync(path.join(dir, "repo")).sort()).toEqual([".git", ".gitignore", "a.txt", "src"]);
    expect(read("a.txt")).toBe("one\ntwo\nthree\n");
    await expect(repo.commit("Work", WHO)).rejects.toThrow("not prepared");
  });

  it("run nothing that was planted in them", async () => {
    const repo = await prepared();
    // Visible here if it ran, also from inside the sandbox.
    const ran = at("ran");
    const script = `#!/bin/sh\ntouch '${ran}'\ncat\n`;
    const plant = (gitFolder: string) => plantFolder(gitFolder, script);
    rmSync(at(".git"));
    plant(at(".git"));
    plant(at("src/.git"));
    plant(at("closed/.git"));
    chmodSync(at("closed"), 0);
    writeFileSync(at(".gitattributes"), "* filter=evil\n");
    writeFileSync(at("src/new.txt"), "new\n");
    for (const hook of ["post-checkout", "pre-commit", "post-index-change", "reference-transaction"]) {
      mkdirSync(path.join(repo.gitDir, "hooks"), { recursive: true });
      writeFileSync(path.join(repo.gitDir, "hooks", hook), script, { mode: 0o755 });
    }
    expect((await repo.prepare(BRANCH, WHO)).resumed).toBe(true);
    const head = await repo.commit("Work", WHO);
    await repo.push(BRANCH, TOKEN);
    await repo.checkout(head);
    expect(existsSync(ran)).toBe(false);
    expect(read(".git")).toBe(pointer());
    expect(existsSync(at("src/.git"))).toBe(false);
    expect(inRemote("ls-tree", "-r", "--name-only", BRANCH).split("\n")).toEqual([".gitattributes", ".gitignore", "a.txt", "src/b.txt", "src/new.txt"]);
  });

  it("change nothing outside through a link in place of repo/, outputs/ or a folder in them", async () => {
    const outside = path.join(root, "outside");
    mkdirSync(path.join(outside, ".git"), { recursive: true });
    writeFileSync(path.join(outside, "b.txt"), "theirs\n");
    const untouched = () => {
      expect(readdirSync(outside).sort()).toEqual([".git", "b.txt"]);
      expect(readFileSync(path.join(outside, "b.txt"), "utf8")).toBe("theirs\n");
      expect(statSync(outside).isDirectory()).toBe(true);
    };

    symlinkSync(outside, path.join(dir, "repo"));
    const repo = await ready();
    await repo.prepare(BRANCH, WHO);
    untouched();
    expect(read("src/b.txt")).toBe("b\n");

    rmSync(at("src"), { recursive: true });
    symlinkSync(outside, at("src"));
    rmSync(path.join(dir, "outputs"), { recursive: true });
    symlinkSync(outside, path.join(dir, "outputs"));
    await repo.commit("Work", WHO);
    untouched();
    await repo.checkout("refs/remotes/origin/main");
    untouched();
    expect(read("src/b.txt")).toBe("b\n");
  });
});
