import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, chmodSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openRepo, openRepoAt, PushRefused } from "../src/repo.ts";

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
  // rm: a test leaves folders whose paths are too long for rmSync.
  if (windows) rmSync(root, { recursive: true, force: true });
  else execFileSync("rm", ["-rf", root]);
});

const open = () => openRepoAt(remote, { home, dir, taskId: TASK });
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

  it("drops the locks a killed git left, at every opening", async () => {
    await ready();
    const gitDir = path.join(home, "git", `${TASK}.git`);
    mkdirSync(path.join(gitDir, "refs/remotes/origin"), { recursive: true });
    writeFileSync(path.join(gitDir, "index.lock"), "");
    writeFileSync(path.join(gitDir, "refs/remotes/origin/main.lock"), "");
    onMain({ "c.txt": "c\n" });
    await (await ready()).git("status", "--porcelain").catch(() => {});
    expect(existsSync(path.join(gitDir, "index.lock"))).toBe(false);
  });

  it.each(["octo", "octo/demo/more", "../demo", "octo/..", "https://example.com/octo/demo", "octo/de mo", "-o/demo"])("takes owner/name only, not %j", (repo) => {
    expect(() => openRepo({ home, dir, taskId: TASK, repo })).toThrow("owner/name");
  });
});

/** A commit on the task's branch, pushed to the remote as a person would. */
function onBranch(files: Record<string, string | null>): string {
  git(seed, "fetch", "--quiet", "origin");
  const there = git(seed, "branch", "-r", "--list", `origin/${BRANCH}`);
  git(seed, "checkout", "--quiet", "--detach", there ? `origin/${BRANCH}` : "origin/main");
  return pushFrom(files, BRANCH, "work");
}
/** A person moves the branch on the remote, or with null deletes it. */
const forceBranch = (to: string | null) => inRemote("update-ref", ...(to ? [`refs/heads/${BRANCH}`, to] : ["-d", `refs/heads/${BRANCH}`]));

describe("merging main, pushing, hashes and reverts", () => {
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
    expect(await repo.mergeMain(BRANCH, WHO)).toEqual({ head: work, conflicts: ["a.txt"], dropped: null });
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

  it("knows whether a later commit took one back whole", async () => {
    const squash = onMain({ "a.txt": "ONE\ntwo\nthree\n", "new.txt": "new\n" }, "squash");
    const other = onMain({ "a.txt": "ONE\ntwo\nTHREE\n" });
    const part = onMain({ "a.txt": "one\ntwo\nTHREE\n" });
    const whole = onMain({ "a.txt": "one\ntwo\nTHREE\n", "new.txt": null });
    const rewritten = onMain({ "a.txt": "1\ntwo\nTHREE\n" });
    const repo = await ready();
    expect(await Promise.all([squash, other, part, whole, rewritten].map((head) => repo.undone(squash, head)))).toEqual([false, false, false, true, false]);
    // Nothing in it that could be taken back.
    git(seed, "commit", "--quiet", "--allow-empty", "-m", "empty");
    git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    const empty = git(seed, "rev-parse", "HEAD");
    await repo.fetch(TOKEN);
    expect(await repo.undone(empty, empty)).toBe(false);
  });

  it("refuses a branch that isn't the runner's", async () => {
    const repo = await ready();
    const main = inRemote("rev-parse", "main");
    await repo.git("update-ref", "refs/heads/main", main);
    await expect(repo.push("main", TOKEN)).rejects.toThrow("tasky/");
    await expect(repo.undo("main", main)).rejects.toThrow("tasky/");
  });

  it("takes a rule's refusal for good, and a passing fault not", async () => {
    onBranch({ "a.txt": "work\n" });
    onMain({ "c.txt": "c\n" });
    const repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    const lock = path.join(remote, "refs/heads", `${BRANCH}.lock`);
    writeFileSync(lock, "");
    const passing = await repo.push(BRANCH, TOKEN).then(() => null, (e: Error) => e);
    expect(passing?.message).toMatch(/push/);
    expect(passing).not.toBeInstanceOf(PushRefused);
    rmSync(lock);
    writeFileSync(path.join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const rule = await repo.push(BRANCH, TOKEN).then(() => null, (e: Error) => e);
    expect(rule).toBeInstanceOf(PushRefused);
    expect(rule).toMatchObject({ newer: false });
  });

  it("doesn't bring back what a person took off the branch, or the branch itself", async () => {
    const first = onBranch({ "a.txt": "first\n" });
    onBranch({ "private.txt": "must not come back\n" });
    let repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    await repo.push(BRANCH, TOKEN);
    forceBranch(first);
    repo = await ready();
    expect(await repo.mergeMain(BRANCH, WHO)).toEqual({ head: first, conflicts: [], dropped: null });
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", BRANCH)).toBe(first);
    forceBranch(null);
    repo = await ready();
    expect((await repo.mergeMain(BRANCH, WHO)).head).toBe(inRemote("rev-parse", "main"));
  });

  it("drops an unpushed commit on a branch a person rewound, and says so", async () => {
    const first = onBranch({ "a.txt": "first\n" });
    onBranch({ "private.txt": "must not come back\n" });
    let repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    onMain({ "c.txt": "c\n" });
    await repo.fetch(TOKEN);
    const unpushed = (await repo.mergeMain(BRANCH, WHO)).head;
    forceBranch(first);
    repo = await ready();
    const merged = await repo.mergeMain(BRANCH, WHO);
    expect(merged.dropped).toBe(unpushed);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("ls-tree", "--name-only", BRANCH)).not.toContain("private.txt");
    // Only once, and what comes after it is kept.
    expect(await repo.mergeMain(BRANCH, WHO)).toEqual({ head: merged.head, conflicts: [], dropped: null });
  });

  it.each(["moved back", "deleted"])("doesn't push again what was %s since the files were last prepared", async (how) => {
    const first = onBranch({ "a.txt": "first\n" });
    onBranch({ "private.txt": "must not come back\n" });
    const repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    onMain({ "c.txt": "c\n" });
    await repo.fetch(TOKEN);
    await repo.mergeMain(BRANCH, WHO);
    forceBranch(how === "deleted" ? null : first);
    await repo.fetch(TOKEN);
    const refused = await repo.push(BRANCH, TOKEN).then(() => null, (e: Error) => e);
    expect(refused).toBeInstanceOf(PushRefused);
    expect(refused).toMatchObject({ newer: true });
    expect(inRemote("branch", "--list", BRANCH) && inRemote("rev-parse", BRANCH)).toBe(how === "deleted" ? "" : first);
  });

  it("pushes nothing over a branch that doesn't hold what GitHub last had", async () => {
    const work = onBranch({ "a.txt": "work\n" });
    const repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    await repo.git("update-ref", `refs/heads/${BRANCH}`, inRemote("rev-parse", "main"));
    await expect(repo.push(BRANCH, TOKEN)).rejects.toMatchObject({ newer: true });
    expect(inRemote("rev-parse", BRANCH)).toBe(work);
  });

  it("pushes a further commit after a kill that came before the last push was noted", async () => {
    const repo = await ready();
    await repo.mergeMain(BRANCH, WHO);
    onMain({ "c.txt": "c\n" });
    await repo.push(BRANCH, TOKEN);
    // As if killed once GitHub had it.
    await repo.git("update-ref", "-d", `refs/tasky/seen/${BRANCH}`);
    await repo.fetch(TOKEN);
    const next = (await repo.mergeMain(BRANCH, WHO)).head;
    await repo.git("update-ref", "-d", `refs/tasky/seen/${BRANCH}`);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", BRANCH)).toBe(next);
  });

  it("says which commit it dropped for GitHub's, and keeps it", async () => {
    onBranch({ "a.txt": "work\n" });
    onMain({ "c.txt": "c\n" });
    const repo = await ready();
    const ours = (await repo.mergeMain(BRANCH, WHO)).head;
    const theirs = onBranch({ "d.txt": "d\n" });
    await repo.fetch(TOKEN);
    expect((await repo.mergeMain(BRANCH, WHO)).dropped).toBe(ours);
    expect(await repo.rev(`refs/tasky/dropped/${BRANCH}/${ours}`)).toBe(ours);
    expect(await repo.rev(`${BRANCH}^1`)).toBe(theirs);
  });

  it("cuts a long commit message and takes out what git can't", async () => {
    const squash = onMain({ "a.txt": "squash\n" });
    const repo = await ready();
    const commit = await repo.revert(squash, `Revert\0 ${"x".repeat(200_000)}`, WHO);
    expect((await repo.git("show", "--no-patch", "--format=%B", commit!)).toString().trimEnd()).toBe(`Revert ${"x".repeat(9993)}`);
  });

  it("hashes the diff of section 3, a renamed file as two", async () => {
    git(seed, "fetch", "--quiet", "origin");
    const work = onBranch({ "a.txt": null, "renamed.txt": "one\ntwo\nthree\n" });
    const repo = await ready();
    const diff = execFileSync("git", ["diff", "--no-renames", "--full-index", `main...${work}`], { cwd: remote, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    expect(await repo.changeHash(work)).toBe(createHash("sha256").update(diff).digest("hex"));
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
    expect(await repo.prepare(BRANCH, WHO)).toEqual({ head: inRemote("rev-parse", "main"), conflicts: [], resumed: false, dropped: null });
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
    expect(await repo.prepare(BRANCH, WHO)).toEqual({ head, conflicts: [], resumed: true, dropped: null });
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
    expect(await repo.prepare(BRANCH, WHO)).toEqual({ head, conflicts: ["a.txt"], resumed: false, dropped: null });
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

  /** Folders until the path is too long for one call to the system. */
  const deep = (then: string) => execFileSync("sh", ["-c", `cd '${path.join(dir, "repo")}' && i=0 && while [ $i -lt 450 ]; do mkdir dddddddddd && cd -P dddddddddd || exit 1; i=$((i+1)); done && ${then}`]);

  it("are undone to an earlier commit, and stay as they are", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "work\n");
    const before = await repo.commit("Work", WHO);
    writeFileSync(at("secret.txt"), "secret\n");
    await repo.commit("More", WHO);
    const bad = await repo.rev(`refs/heads/${BRANCH}`);
    expect(await repo.undo(BRANCH, before)).toBe(bad);
    expect(await repo.rev(`refs/tasky/dropped/${BRANCH}/${bad}`)).toBe(bad);
    expect(await repo.undo(BRANCH, before)).toBeNull();
    expect(read("secret.txt")).toBe("secret\n");
    expect(plain("rev-parse", "HEAD")).toBe(before);
    expect((await repo.mergeMain(BRANCH, WHO)).head).toBe(before);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-list", "--objects", "--all")).not.toContain("secret.txt");
  });

  it("are undone, after a kill too, to where they were before what isn't pushed", async () => {
    let repo = await prepared();
    const start = await repo.rev(`refs/heads/${BRANCH}`);
    writeFileSync(at("a.txt"), "work\n");
    await repo.commit("Work", WHO);
    // Killed here. The run comes back and commits once more, then once without a change.
    repo = open();
    await repo.prepare(BRANCH, WHO);
    writeFileSync(at("secret.txt"), "secret\n");
    const bad = await repo.commit("More", WHO);
    await repo.commit("More", WHO);
    expect(await repo.undo(BRANCH)).toBe(bad);
    expect(await repo.rev(`refs/heads/${BRANCH}`)).toBe(start);
    expect(read("secret.txt")).toBe("secret\n");
    rmSync(at("secret.txt"));
    const good = await repo.commit("Again", WHO);
    await repo.push(BRANCH, TOKEN);
    // What is pushed stays. The next commit starts its own way back.
    await expect(repo.undo(BRANCH)).rejects.toThrow("Nothing to undo");
    writeFileSync(at("a.txt"), "later\n");
    await repo.commit("Later", WHO);
    await repo.undo(BRANCH);
    expect(await repo.rev(`refs/heads/${BRANCH}`)).toBe(good);
  });

  it("are undone to what GitHub has, after a kill that came before the push was noted", async () => {
    let repo = await prepared();
    const note = path.join(repo.gitDir, "tasky-in-use");
    writeFileSync(at("a.txt"), "work\n");
    const pushed = await repo.commit("Work", WHO);
    const before = readFileSync(note);
    await repo.push(BRANCH, TOKEN);
    writeFileSync(note, before);
    await repo.git("update-ref", "-d", `refs/tasky/seen/${BRANCH}`);
    repo = await ready();
    await repo.prepare(BRANCH, WHO);
    writeFileSync(at("secret.txt"), "secret\n");
    const bad = await repo.commit("More", WHO);
    expect(await repo.undo(BRANCH)).toBe(bad);
    expect(await repo.rev(`refs/heads/${BRANCH}`)).toBe(pushed);
    rmSync(at("secret.txt"));
    writeFileSync(at("a.txt"), "again\n");
    const good = await repo.commit("Again", WHO);
    await repo.push(BRANCH, TOKEN);
    expect(inRemote("rev-parse", BRANCH)).toBe(good);
  });

  it("know the way back also when the commit was made but the branch not yet moved", async () => {
    let repo = await prepared();
    const start = await repo.rev(`refs/heads/${BRANCH}`);
    // The branch can't be moved, as if killed right before.
    const lock = path.join(repo.gitDir, `refs/heads/${BRANCH}.lock`);
    writeFileSync(lock, "");
    writeFileSync(at("a.txt"), "work\n");
    await expect(repo.commit("Work", WHO)).rejects.toThrow("update-ref");
    expect(JSON.parse(readFileSync(path.join(repo.gitDir, "tasky-in-use"), "utf8"))).toMatchObject({ before: start });
    repo = open();
    await repo.prepare(BRANCH, WHO);
    const head = await repo.commit("Work", WHO);
    expect(await repo.undo(BRANCH)).toBe(head);
    expect(await repo.rev(`refs/heads/${BRANCH}`)).toBe(start);
  });

  it("come back with why they were refused, until a push", async () => {
    let repo = await prepared();
    writeFileSync(at("a.txt"), "work\n");
    await repo.commit("Work", WHO);
    repo.refused("a secret");
    await repo.undo(BRANCH);
    repo = open();
    expect(await repo.prepare(BRANCH, WHO)).toMatchObject({ resumed: true, refused: "a secret" });
    await repo.commit("Work", WHO);
    await repo.push(BRANCH, TOKEN);
    repo.release();
    expect((await repo.prepare(BRANCH, WHO)).refused).toBeUndefined();
  });

  it("are set aside with what GitHub doesn't have, unless the branch is the same", async () => {
    const repo = await prepared();
    const kept = async () => (await repo.git("for-each-ref", "--format=%(objectname)", "refs/tasky/dropped/")).toString().split("\n").filter(Boolean);
    await repo.setAside(WHO);
    expect(await kept()).toEqual([]);
    writeFileSync(at("a.txt"), "half\n");
    await repo.setAside(WHO, BRANCH);
    expect(await kept()).toEqual([]);
    const head = await repo.rev(`refs/heads/${BRANCH}`);
    await repo.setAside(WHO);
    const [commit] = await kept();
    expect((await repo.git("show", `${commit}:a.txt`)).toString()).toBe("half\n");
    expect([await repo.rev(`refs/heads/${BRANCH}`), read("a.txt")]).toEqual([head, "half\n"]);
    // Without files there is nothing to keep, and no commit that removes all.
    rmSync(repo.files, { recursive: true });
    await repo.setAside(WHO);
    expect(await kept()).toEqual([commit]);
  });

  it("are set aside as far as git can add them, and the rest is named", async () => {
    const repo = await prepared();
    writeFileSync(at("good.txt"), "good\n");
    rmSync(at("a.txt"));
    execFileSync("mkfifo", [at("a.txt")]);
    mkdirSync(at("sub/.GIT"), { recursive: true });
    writeFileSync(at("sub/.GIT/x"), "x\n");
    // Alone it stops git before it added anything.
    writeFileSync(at(".gitattributes"), "u.txt working-tree-encoding=UTF-16\n");
    writeFileSync(at("u.txt"), "odd");
    await expect(repo.commit("Work", WHO)).rejects.toThrow("git add failed");
    expect((await repo.setAside(WHO)).sort()).toEqual(['"a.txt"', '"sub/.GIT/x"']);
    const [commit] = (await repo.git("for-each-ref", "--format=%(objectname)", "refs/tasky/dropped/")).toString().split("\n");
    const show = async (what: string) => (await repo.git("show", `${commit}:${what}`)).toString();
    expect([await show("good.txt"), await show("u.txt")]).toEqual(["good\n", "odd"]);
    expect((await repo.git("show", "--no-patch", "--format=%B", commit)).toString()).toContain('"a.txt"');
  });

  it("lose the empty files of a killed command's sandbox, and no others", async () => {
    const repo = await prepared();
    const put = (name: string, text: string, mode: number) => {
      mkdirSync(path.dirname(at(name)), { recursive: true });
      writeFileSync(at(name), text);
      chmodSync(at(name), mode);
    };
    for (const name of [".bashrc", ".vscode", ".claude/skills", ".claude/settings.json"]) put(name, "", 0o444);
    const kept: [string, string, number][] = [[".nojekyll", "", 0o644], [".private", "", 0o600], [".closed", "", 0o400], [".mcp.json", "{}", 0o444], [".github/x/.gitkeep", "", 0o444], ["public/empty", "", 0o444], ["empty", "", 0o444]];
    for (const file of kept) put(...file);
    const head = await repo.commit("Work", WHO);
    const names = (await repo.git("diff", "--name-only", "refs/remotes/origin/main", head)).toString().trim().split("\n");
    expect(names.sort()).toEqual(kept.map(([name]) => name).sort());
  });

  it("open thousands of closed files in good time", async () => {
    const repo = await prepared();
    mkdirSync(at("node_modules"));
    for (let n = 0; n < 3000; n++) writeFileSync(at(`node_modules/${n}`), "x", { mode: 0o400 });
    await repo.commit("Work", WHO);
  });

  it("are not committed with git's warning, which the error passes on", async () => {
    const repo = await prepared();
    rmSync(at(".gitignore"));
    symlinkSync("a.txt", at(".gitignore"));
    await expect(repo.commit("Work", WHO)).rejects.toThrow(".gitignore");
  });

  it("list every commit and file GitHub doesn't have, also what a later commit removed", async () => {
    const repo = await prepared();
    writeFileSync(at("gone.txt"), "gone\n");
    const first = await repo.commit("Add", WHO);
    rmSync(at("gone.txt"));
    writeFileSync(at("copy.txt"), "one\ntwo\nthree\n");
    const second = await repo.commit("Remove", WHO);
    onMain({ "c.txt": "c\n" });
    await repo.fetch(TOKEN);
    const { head } = await repo.mergeMain(BRANCH, WHO);
    const found = await repo.unpushed(BRANCH);
    expect([...found.commits].sort()).toEqual([first, second, head].sort());
    // copy.txt holds what GitHub has already, under a new name. c.txt is main's.
    expect(found.files.map((f) => `${f.commit === first ? 1 : 2} ${f.path}`).sort()).toEqual(["1 gone.txt", "2 copy.txt"]);
    const gone = found.files.find((f) => f.path === "gone.txt")!;
    expect((await repo.git("cat-file", "blob", gone.blob)).toString()).toBe("gone\n");
    await repo.push(BRANCH, TOKEN);
    expect(await repo.unpushed(BRANCH)).toEqual({ commits: [], files: [] });
  });

  it("say which commit they dropped for GitHub's, also after a resume", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "work\n");
    const ours = await repo.commit("Work", WHO);
    repo.release();
    onBranch({ "d.txt": "d\n" });
    await repo.fetch(TOKEN);
    expect(await repo.prepare(BRANCH, WHO)).toMatchObject({ dropped: ours, resumed: false });
    expect(await repo.prepare(BRANCH, WHO)).toMatchObject({ dropped: ours, resumed: true });
  });

  it("start afresh for another branch, whatever the note says", async () => {
    const repo = await prepared();
    writeFileSync(at("a.txt"), "half\n");
    expect((await repo.prepare(`tasky/${TASK}-2`, WHO)).resumed).toBe(false);
    expect(read("a.txt")).toBe("one\ntwo\nthree\n");
  });

  it("are left with nothing by checkout that the commit hasn't, a pipe or a very deep folder", async () => {
    const repo = await prepared();
    execFileSync("mkfifo", [at("pipe")]);
    deep("echo x > f");
    await repo.checkout("refs/remotes/origin/main");
    expect(readdirSync(path.join(dir, "repo")).sort()).toEqual([".git", ".gitignore", "a.txt", "src"]);
    expect(read("a.txt")).toBe("one\ntwo\nthree\n");
  });

  it("are committed with a file that was closed, and not without one whose path is too long", async () => {
    const repo = await prepared();
    writeFileSync(at("closed.txt"), "closed\n", { mode: 0 });
    await repo.commit("Work", WHO);
    expect((await repo.git("show", `${BRANCH}:closed.txt`)).toString()).toBe("closed\n");
    deep("echo x > f");
    await expect(repo.commit("Deep", WHO)).rejects.toThrow("left out");
  });

  it("are handled with exactly these programs, arguments and environments", async () => {
    const log = path.join(root, "log");
    const bin = path.join(root, "bin");
    mkdirSync(log);
    mkdirSync(bin);
    for (const name of ["git", "bwrap"]) {
      const real = execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
      // A stand-in that writes down its call. It never goes to GitHub: it fails and prints what it got.
      writeFileSync(path.join(bin, name), `#!/bin/sh\nn=$(mktemp '${log}/${name}.XXXXXX')\ncat /proc/$$/environ > "$n.env"\nprintf '%s\\0' "$@" > "$n"\ncase "$*" in *github.com*) echo "got $GIT_CONFIG_VALUE_0" >&2; exit 128;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    }
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.RUNNER_SECRET = "the runner's own";

    const gitHub = openRepo({ home, dir, taskId: TASK, repo: "octo/demo" });
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    const error = await gitHub.fetch(TOKEN).then(() => null, (e: Error) => e);
    expect(error?.message).toContain("got Authorization: Basic [redacted]");
    expect(error?.message).not.toContain(basic);

    const repo = await ready();
    await repo.prepare(BRANCH, WHO);
    writeFileSync(at("a.txt"), "work\n");
    const head = await repo.commit("Work", WHO);
    await repo.push(BRANCH, TOKEN);
    await repo.changeHash(head);

    const config = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "core.attributesFile=/dev/null", "core.excludesFile=/dev/null", "core.autocrlf=false", "core.logAllRefUpdates=false", "submodule.recurse=false", "credential.helper=", "gc.auto=0"].flatMap((c) => ["-c", c]);
    const gitDir = `--git-dir=${repo.gitDir}`;
    const env = { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    const authorEnv = { ...env, GIT_AUTHOR_NAME: WHO.name, GIT_AUTHOR_EMAIL: WHO.email, GIT_COMMITTER_NAME: WHO.name, GIT_COMMITTER_EMAIL: WHO.email };
    const tokenEnv = (url: string) => ({ ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` });
    const calls = readdirSync(log)
      .filter((f) => !f.endsWith(".env"))
      .map((f) => ({
        name: f.split(".")[0],
        args: readFileSync(path.join(log, f), "utf8").split("\0").slice(0, -1),
        env: Object.fromEntries(readFileSync(path.join(log, `${f}.env`), "utf8").split("\0").filter(Boolean).map((v) => [v.slice(0, v.indexOf("=")), v.slice(v.indexOf("=") + 1)])),
      }));

    const commands = new Set<string>();
    for (const call of calls.filter((c) => c.name === "git")) {
      const lead = call.args.includes("init") ? config : [gitDir, ...config];
      expect(call.args.slice(0, lead.length)).toEqual(lead);
      const command = call.args[lead.length];
      commands.add(command);
      const url = call.args.find((a) => a === remote || a.startsWith("https:"));
      expect(call.env).toEqual(command === "fetch" || command === "push" ? tokenEnv(url!) : command === "commit-tree" ? authorEnv : env);
      if (command === "diff") expect(call.args.slice(lead.length)).toEqual(["diff", "--no-renames", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=none", "--end-of-options", `refs/remotes/origin/main...${head}`]);
    }
    expect([...commands]).toEqual(expect.arrayContaining(["init", "fetch", "commit-tree", "push", "diff", "write-tree"]));
    expect(calls.filter((c) => c.args.includes("fetch")).map((c) => c.args[c.args.indexOf("fetch") + 5]).sort()).toEqual([remote, "https://github.com/octo/demo.git"].sort());

    const files = path.join(dir, "repo");
    const box = ["--unshare-all", "--die-with-parent", "--new-session", "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "--bind", repo.gitDir, repo.gitDir, "--bind", files, files, "--chdir", files];
    const boxed = calls.filter((c) => c.name === "bwrap");
    expect(boxed.length).toBeGreaterThan(3);
    for (const call of boxed) {
      expect(call.args.slice(0, box.length)).toEqual(box);
      expect(call.env).toEqual(env);
      expect(["find", "git"]).toContain(call.args[box.length]);
      const lead = [gitDir, `--work-tree=${files}`, ...config];
      if (call.args[box.length] === "git") expect(call.args.slice(box.length + 1, box.length + 1 + lead.length)).toEqual(lead);
    }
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
