// The git of a task: a bare clone in ~/git/<task>.git, outside the task's folder,
// and the files in <task>/repo/, with a .git file that only names that clone, for
// the git Claude Code runs without GIT_DIR. Claude can write those files, so
// git that reads or writes them runs in bwrap, without the home folder, the
// network or a token. The git with the token never sees them.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isValidId } from "../../lib/ids.ts";
import { REPO_FOLDER } from "./workspace.ts";

export class GitError extends Error {}
/** GitHub took nothing: the branch there has what ours hasn't, or a rule refused. */
export class PushRefused extends GitError {}

/** The name and address on the runner's commits. */
export type Who = { name: string; email: string };

const MAIN = "refs/remotes/origin/main";
/** In the git folder: the files are being worked on, and which `main` the next commit takes in. */
const NOTE = "tasky-in-use";
const TIME = 10 * 60_000;
const MAX_OUTPUT = 256 * 1024 ** 2;
/** Nothing that runs a program, whatever the files or the git folder say. */
const CONFIG = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.attributesFile=/dev/null",
  "core.excludesFile=/dev/null",
  "core.autocrlf=false",
  // Off for a bare repository, which ours is but for core.bare.
  "core.logAllRefUpdates=false",
  "submodule.recurse=false",
  "credential.helper=",
  "gc.auto=0",
].flatMap((setting) => ["-c", setting]);

/** Nothing of the runner's own environment: no GIT_ variable, no token, no config of the user or the machine. */
const environment = (more: Record<string, string> = {}) => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  LC_ALL: "C",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  ...more,
});

type Done = { code: number; out: Buffer };

/** Without a shell. An exit code that isn't in `ok` throws, with git's words and without `secrets`. */
function run(name: string, command: string, args: string[], env: Record<string, string>, ok = [0], secrets: string[] = [], cwd?: string): Promise<Done> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, encoding: "buffer", timeout: TIME, maxBuffer: MAX_OUTPUT }, (error, out, err) => {
      const code = error ? error.code : 0;
      if (typeof code === "number" && ok.includes(code)) return resolve({ code, out });
      let said = err.toString().trim() || (error?.code ?? error?.signal ?? "").toString();
      for (const secret of secrets) said = said.replaceAll(secret, "[redacted]");
      reject(new GitError(`git ${name} failed: ${said.slice(-500)}`));
    });
  });
}

type Note = { branch: string; merge: string | null; conflicts: string[] };
/** Git folders this process has used: the locks in one it hasn't were left by a killed runner. */
const seen = new Set<string>();

/**
 * `dir` is the task's folder as `prepareFolder` gives it, `url` the repository.
 * The caller checks the repository against the allowed ones, and uses one task's
 * git from one place at a time.
 */
export function openRepo({ home = homedir(), dir, taskId, url }: { home?: string; dir: string; taskId: string; url: string }) {
  if (!isValidId(taskId)) throw new Error("The task has no valid id");
  const gitDir = path.join(realpathSync(home), "git", `${taskId}.git`);
  const files = path.join(dir, REPO_FOLDER);
  if (!seen.has(gitDir) && existsSync(gitDir)) {
    for (const name of readdirSync(gitDir, { recursive: true, encoding: "utf8" })) if (name.endsWith(".lock")) rmSync(path.join(gitDir, name), { force: true });
  }
  seen.add(gitDir);

  /** Git in the git folder only. It runs there too: with core.bare=false the folder it is in would count as the files. */
  const exec = (args: string[], o: { env?: Record<string, string>; ok?: number[]; secrets?: string[] } = {}) =>
    run(args[0], "git", [`--git-dir=${gitDir}`, ...CONFIG, ...args], environment(o.env), o.ok, o.secrets, gitDir);
  const git = async (...args: string[]) => (await exec(args)).out;
  const text = async (...args: string[]) => (await git(...args)).toString().trim();

  /** The commit or tree `ref` names, or null. */
  async function find(ref: string): Promise<string | null> {
    const done = await exec(["rev-parse", "--verify", "--quiet", "--end-of-options", ref], { ok: [0, 1] });
    return done.code === 0 ? done.out.toString().trim() : null;
  }
  async function rev(ref: string): Promise<string> {
    const found = await find(ref);
    if (!found) throw new GitError(`git has no ${ref}`);
    return found;
  }
  const contains = async (commit: string, other: string) => (await exec(["merge-base", "--is-ancestor", other, commit], { ok: [0, 1] })).code === 0;

  const by = (who: Who, date?: string) => ({
    GIT_AUTHOR_NAME: who.name,
    GIT_AUTHOR_EMAIL: who.email,
    GIT_COMMITTER_NAME: who.name,
    GIT_COMMITTER_EMAIL: who.email,
    ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
  });
  const commitTree = async (tree: string, parents: string[], message: string, env: Record<string, string>) =>
    (await exec(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", message], { env })).out.toString().trim();

  /** A merge in the git folder. The tree has conflict markers where `conflicts` names a file. */
  async function mergeTree(ours: string, theirs: string, base?: string): Promise<{ tree: string; conflicts: string[] }> {
    const done = await exec(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ...(base ? [`--merge-base=${base}`] : []), ours, theirs], { ok: [0, 1] });
    const [tree, ...names] = done.out.toString().split("\0").filter(Boolean);
    return { tree, conflicts: [...new Set(names)] };
  }

  /** Where the branch goes on: GitHub's, unless ours is ahead of it. Without either, main. */
  async function branchHead(branch: string): Promise<string> {
    const [ours, theirs] = [await find(`refs/heads/${branch}`), await find(`refs/remotes/origin/${branch}`)];
    if (ours && theirs) return (await contains(ours, theirs)) ? ours : theirs;
    return ours ?? theirs ?? rev(MAIN);
  }

  /** The branch with main in it. On a conflict it stays as it was. */
  async function merge(branch: string, who: Who) {
    let head = await branchHead(branch);
    await git("update-ref", `refs/heads/${branch}`, head);
    const main = await rev(MAIN);
    if (await contains(head, main)) return { head, main, tree: null, conflicts: [] as string[] };
    const { tree, conflicts } = await mergeTree(`refs/heads/${branch}`, MAIN);
    if (!conflicts.length) {
      head = await commitTree(tree, [head, main], `Merge main into ${branch}`, by(who));
      await git("update-ref", `refs/heads/${branch}`, head);
    }
    return { head, main, tree, conflicts };
  }

  /** Runs where only the files and the git folder are: no home folder, no network. */
  const sandboxed = (name: string, command: string, args: string[]) =>
    run(
      name,
      "bwrap",
      [
        ...["--unshare-all", "--die-with-parent", "--new-session", "--ro-bind", "/usr", "/usr"],
        ...["bin", "lib", "lib64"].flatMap((folder) => ["--symlink", `usr/${folder}`, `/${folder}`]),
        ...["--proc", "/proc", "--dev", "/dev", "--bind", gitDir, gitDir, "--bind", files, files, "--chdir", files],
        command,
        ...args,
      ],
      environment(),
    );
  const onFiles = (...args: string[]) => sandboxed(args[0], "git", [`--git-dir=${gitDir}`, `--work-tree=${files}`, ...CONFIG, ...args]);

  /** Makes repo/ a folder git can work in. Only while no process of a run is left. */
  async function openFiles(): Promise<void> {
    const there = lstatSync(files, { throwIfNoEntry: false });
    // A link in its place goes, not what it leads to.
    if (there && !there.isDirectory()) rmSync(files);
    mkdirSync(files, { recursive: true, mode: 0o700 });
    // A folder Claude closed would stop git, and hide a .git from the next line.
    await sandboxed("find", "find", [files, "-type", "d", "!", "-perm", "-700", "-exec", "chmod", "u+rwx", "{}", ";"]);
    // Git would take a folder with a .git for a repository, and follow its config.
    // repo/'s own goes too: whatever is there now is neither followed nor kept.
    await sandboxed("find", "find", [files, "-name", ".git", "-prune", "-exec", "rm", "-rf", "{}", "+"]);
    writeFileSync(path.join(files, ".git"), `gitdir: ${gitDir}\n`, { flag: "wx", mode: 0o600 });
  }

  const notePath = path.join(gitDir, NOTE);
  const readNote = (): Note | null => (existsSync(notePath) ? (JSON.parse(readFileSync(notePath, "utf8")) as Note) : null);
  function writeNote(note: Note): void {
    writeFileSync(`${notePath}.new`, JSON.stringify(note), { mode: 0o600 });
    renameSync(`${notePath}.new`, notePath);
  }
  /** The run is over: the next `prepare` starts from the branch again. */
  const release = () => rmSync(notePath, { force: true });

  /** Makes the files exactly those of `commit`. What differs is thrown away, ignored files too. */
  async function checkout(commit: string): Promise<void> {
    release();
    await openFiles();
    await onFiles("checkout", "--quiet", "--force", "--detach", await rev(`${commit}^{commit}`));
    await onFiles("clean", "--quiet", "-ffdx");
  }

  return {
    gitDir,
    files,
    /** Git on the git folder only, for what reads commits. It never sees the files. */
    git,
    rev,
    release,
    checkout,

    /** Makes the clone if there is none, and brings GitHub's branches up to date. */
    async fetch(token: string): Promise<void> {
      mkdirSync(path.dirname(gitDir), { recursive: true, mode: 0o700 });
      // Again after a killed first time: init completes what is there.
      await run("init", "git", [...CONFIG, "init", "--quiet", "--bare", "--template=", gitDir], environment());
      // For the .git file in repo/: a bare repository has no files there. init sets true each time.
      await git("config", "core.bare", "false");
      await withToken(token, ["fetch", "--quiet", "--prune", "--no-tags", "--no-recurse-submodules", url, "+refs/heads/*:refs/remotes/origin/*"]);
    },

    /**
     * The files for a code run: the branch with main in it, with conflict markers
     * where that fails. A run that was stopped finds its files as they were.
     */
    async prepare(branch: string, who: Who): Promise<{ head: string; conflicts: string[]; resumed: boolean }> {
      const note = readNote();
      if (note?.branch === branch && lstatSync(files, { throwIfNoEntry: false })?.isDirectory()) {
        await openFiles();
        return { head: await rev(`refs/heads/${branch}`), conflicts: note.conflicts, resumed: true };
      }
      release();
      const { head, main, tree, conflicts } = await merge(branch, who);
      await checkout(head);
      if (conflicts.length) await onFiles("read-tree", "--reset", "-u", tree!);
      writeNote({ branch, merge: conflicts.length ? main : null, conflicts });
      return { head, conflicts, resumed: false };
    },

    /** Commits the files to the prepared branch and gives its head. Without a change there is no commit. */
    async commit(message: string, who: Who): Promise<string> {
      const note = readNote();
      if (!note) throw new GitError("The files are not prepared");
      await openFiles();
      await onFiles("add", "--all");
      const tree = await text("write-tree");
      const head = await rev(`refs/heads/${note.branch}`);
      const taken = note.merge && !(await contains(head, note.merge)) ? [note.merge] : [];
      if (!taken.length && tree === (await rev(`${head}^{tree}`))) return head;
      const commit = await commitTree(tree, [head, ...taken], message, by(who));
      await git("update-ref", `refs/heads/${note.branch}`, commit, head);
      // So that `git status` in Claude's shell starts from it.
      await git("update-ref", "--no-deref", "HEAD", commit);
      return commit;
    },

    /** Merges main into the branch without files. With conflicts the branch is left alone. */
    async mergeMain(branch: string, who: Who): Promise<{ head: string; conflicts: string[] }> {
      const { head, conflicts } = await merge(branch, who);
      return { head, conflicts };
    },

    /** Pushes the branch, never over someone else's commits, and gives its head. */
    async push(branch: string, token: string): Promise<string> {
      const commit = await rev(`refs/heads/${branch}`);
      const done = await withToken(token, ["push", "--porcelain", "--no-recurse-submodules", url, `${commit}:refs/heads/${branch}`], [0, 1]);
      if (done.code) {
        const refused = done.out.toString().split("\n").find((line) => line.startsWith("!"));
        if (refused) throw new PushRefused(`git push was refused: ${refused.split("\t").pop()}`);
        throw new GitError("git push failed");
      }
      await git("update-ref", `refs/remotes/origin/${branch}`, commit);
      return commit;
    },

    /** The hash of what `commit` changes against main: the same as long as main changes other files only. */
    async changeHash(commit: string): Promise<string> {
      const diff = await git("diff", "--no-renames", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--end-of-options", `${MAIN}...${commit}`);
      return createHash("sha256").update(diff).digest("hex");
    },

    /**
     * A commit on main that takes exactly `squash` back, the same one each time
     * for the same main. Null where that conflicts or changes nothing.
     */
    async revert(squash: string, message: string, who: Who): Promise<string | null> {
      const main = await rev(MAIN);
      const { tree, conflicts } = await mergeTree(main, `${squash}^`, squash);
      if (conflicts.length || tree === (await rev(`${main}^{tree}`))) return null;
      return commitTree(tree, [main], message, by(who, await text("show", "--no-patch", "--format=%cI", squash)));
    },
  };

  /** The one git with the token: it goes in the environment of this command, for this address. */
  function withToken(token: string, args: string[], ok?: number[]): Promise<Done> {
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` };
    return exec(args, { env, ok, secrets: [token, basic] });
  }
}

export type Repo = ReturnType<typeof openRepo>;
