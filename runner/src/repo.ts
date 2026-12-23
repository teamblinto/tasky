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
export class PushRefused extends GitError {
  /** GitHub's branch is not what ours goes on from. Otherwise a rule refused what ours holds. */
  readonly newer: boolean;
  constructor(message: string, newer: boolean) {
    super(message);
    this.newer = newer;
  }
}

/** The name and address on the runner's commits. */
export type Who = { name: string; email: string };

const MAIN = "refs/remotes/origin/main";
/** In the git folder: the files are being worked on, and which `main` the next commit takes in. */
const NOTE = "tasky-in-use";
const TIME = 10 * 60_000;
const MAX_OUTPUT = 256 * 1024 ** 2;
/** Git knows it without having it. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Of the paths that git could not add, those that are named. */
const MAX_NAMES = 20;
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

type Done = { code: number; out: Buffer; err: string };

/** Without a shell. An exit code that isn't in `ok` throws, with git's words and without `secrets`. */
function run(name: string, command: string, args: string[], env: Record<string, string>, ok = [0], secrets: string[] = [], cwd?: string): Promise<Done> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, encoding: "buffer", timeout: TIME, maxBuffer: MAX_OUTPUT }, (error, out, err) => {
      const code = error ? error.code : 0;
      if (typeof code === "number" && ok.includes(code)) return resolve({ code, out, err: err.toString() });
      let said = err.toString().trim() || (error?.code ?? error?.signal ?? "").toString();
      for (const secret of secrets) said = said.replaceAll(secret, "[redacted]");
      reject(new GitError(`git ${name} failed: ${said.slice(-500)}`));
    });
  });
}

/** `before`: the head before the first `commit` that isn't pushed. `refused`: why the last try was not pushed. */
type Note = { branch: string; merge: string | null; conflicts: string[]; dropped: string | null; before?: string; refused?: string };

type Task = { home?: string; dir: string; taskId: string };

/**
 * `dir` is the task's folder as `prepareFolder` gives it, `repo` the
 * repository as `owner/name`. The caller checks it against the allowed ones,
 * and uses one task's git from one place at a time.
 */
export function openRepo({ repo, ...task }: Task & { repo: string }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[\w.-]+$/.test(repo)) throw new Error("The repository must be owner/name");
  return openRepoAt(`https://github.com/${repo}.git`, task);
}

/** For the tests, which have their remote in a folder. */
export function openRepoAt(url: string, { home = homedir(), dir, taskId }: Task) {
  if (!isValidId(taskId)) throw new Error("The task has no valid id");
  const gitDir = path.join(realpathSync(home), "git", `${taskId}.git`);
  const files = path.join(dir, REPO_FOLDER);
  // Left by a git that was killed. One task's git is used from one place at a time, so none is running now.
  if (existsSync(gitDir)) {
    for (const name of readdirSync(gitDir, { recursive: true, encoding: "utf8" })) if (name.endsWith(".lock")) rmSync(path.join(gitDir, name), { force: true });
  }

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
    // As one argument it can't hold a NUL, and may not be long.
    (await exec(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", message.replaceAll("\0", "").slice(0, 10_000)], { env })).out.toString().trim();

  /** A merge in the git folder. The tree has conflict markers where `conflicts` names a file. */
  async function mergeTree(ours: string, theirs: string, base?: string): Promise<{ tree: string; conflicts: string[] }> {
    const done = await exec(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ...(base ? [`--merge-base=${base}`] : []), ours, theirs], { ok: [0, 1] });
    const [tree, ...names] = done.out.toString().split("\0").filter(Boolean);
    return { tree, conflicts: [...new Set(names)] };
  }

  /** Only the runner's own branches are moved by name or pushed. */
  function own(branch: string): void {
    if (!branch.startsWith("tasky/")) throw new GitError("Only a tasky/ branch can be moved or pushed");
  }

  /** GitHub's head, as of the last fetch, if ours holds it and it holds `since`. */
  async function pushed(branch: string, since: string | null): Promise<string | null> {
    const theirs = await find(`refs/remotes/origin/${branch}`);
    return theirs && (await contains(`refs/heads/${branch}`, theirs)) && (!since || (await contains(theirs, since))) ? theirs : null;
  }

  /** Keeps a commit that leaves the branch. */
  const keep = (branch: string, commit: string) => git("update-ref", `refs/tasky/dropped/${branch}/${commit}`, commit);

  /**
   * Moves the branch to where it goes on: GitHub's, unless ours is ahead of it,
   * and main without either. Where GitHub no longer has what it had, a person
   * took commits or the branch away, so ours is not ahead: it would bring them
   * back. `dropped` is a commit of ours that GitHub never had and that is left
   * out; it stays in refs/tasky/dropped/<branch>/.
   */
  async function branchHead(branch: string): Promise<{ head: string; dropped: string | null }> {
    const last = `refs/tasky/seen/${branch}`;
    const [ours, theirs, seen] = [await find(`refs/heads/${branch}`), await find(`refs/remotes/origin/${branch}`), await find(last)];
    const rewound = seen !== null && !(theirs && (await contains(theirs, seen)));
    const head = !rewound && ours && (!theirs || (await contains(ours, theirs))) ? ours : (theirs ?? (await rev(MAIN)));
    const dropped = ours && ours !== seen && !(await contains(head, ours)) ? ours : null;
    if (dropped) await keep(branch, dropped);
    await git("update-ref", `refs/heads/${branch}`, head);
    if (theirs) await git("update-ref", last, theirs);
    else if (seen) await git("update-ref", "-d", last);
    return { head, dropped };
  }

  /** The branch with main in it. On a conflict it stays without. */
  async function merge(branch: string, who: Who) {
    const { head: start, dropped } = await branchHead(branch);
    let head = start;
    const main = await rev(MAIN);
    if (await contains(head, main)) return { head, dropped, main, tree: null, conflicts: [] as string[] };
    const { tree, conflicts } = await mergeTree(`refs/heads/${branch}`, MAIN);
    if (!conflicts.length) {
      head = await commitTree(tree, [head, main], `Merge main into ${branch}`, by(who));
      await git("update-ref", `refs/heads/${branch}`, head);
    }
    return { head, dropped, main, tree, conflicts };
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
  const onFiles = (...args: string[]) => sandboxed(args.find((arg) => !arg.startsWith("-"))!, "git", [`--git-dir=${gitDir}`, `--work-tree=${files}`, ...CONFIG, ...args]);

  /** Makes repo/ a folder git can work in. Only while no process of a run is left. Every use of the files goes through here first. */
  async function openFiles(): Promise<void> {
    const there = lstatSync(files, { throwIfNoEntry: false });
    // A link in its place goes, not what it leads to.
    if (there && !there.isDirectory()) rmSync(files);
    mkdirSync(files, { recursive: true, mode: 0o700 });
    // A folder or file Claude closed would stop git, and hide a .git from the next line.
    // -execdir: a path may be too long to be given whole.
    // Folders one by one, before find goes into them. Files many at a time: there can be thousands.
    await sandboxed("find", "find", [files, "-type", "d", "!", "-perm", "-700", "-execdir", "chmod", "u+rwx", "{}", ";"]);
    // Before that, what the sandbox of a killed command left where Claude Code allows no file:
    // empty and 0444, which no file has by itself. One that Claude made just like that goes too.
    await sandboxed("find", "find", [files, "-mindepth", "1", "-maxdepth", "2", "-path", `${files}/.*`, "-type", "f", "-empty", "-perm", "0444", "-delete"]);
    await sandboxed("find", "find", [files, "-type", "f", "!", "-perm", "-600", "-execdir", "chmod", "u+rw", "{}", "+"]);
    // Git would take a folder with a .git for a repository, and follow its config.
    // repo/'s own goes too: whatever is there now is neither followed nor kept.
    await sandboxed("find", "find", [files, "-depth", "(", "-name", ".git", "-o", "-path", "*/.git/*", ")", "-delete"]);
    writeFileSync(path.join(files, ".git"), `gitdir: ${gitDir}\n`, { flag: "wx", mode: 0o600 });
  }

  /** Git leaves a path it can't open out, and still ends well. */
  const LEFT_OUT = /^warning: (?:could not open directory|unable to access) .*/gm;

  /** Adds what git can add, and names what it can't. */
  async function addSome(): Promise<string[]> {
    const add = (...before: string[]) => onFiles(...before, "add", "--all", "--ignore-errors").then((done) => done.err, (error: unknown) => {
      if (error instanceof GitError) return null;
      throw error;
    });
    // An attribute such as a wrong encoding ends it before anything is added. So once more without those of the files.
    const said = (await add()) ?? (await add(`--attr-source=${EMPTY_TREE}`)) ?? "";
    const names = await onFiles("ls-files", "--others", "--modified", "--exclude-standard", "-z").then(
      (done) => [...new Set(done.out.toString().split("\0").filter(Boolean))].map((name) => JSON.stringify(name)),
      () => ["some that git can't list"],
    );
    return [...names, ...(said.match(LEFT_OUT) ?? []).map((line) => line.slice(0, 200))];
  }

  /** The commit that takes in what was added, or `head` alone if that is nothing new. The branch isn't moved. `always`: for its message. */
  async function commitAdded(note: Note, message: string, who: Who, always = false): Promise<{ head: string; commit: string | null }> {
    const tree = await text("write-tree");
    const head = await rev(`refs/heads/${note.branch}`);
    const taken = note.merge && !(await contains(head, note.merge)) ? [note.merge] : [];
    if (!always && !taken.length && tree === (await rev(`${head}^{tree}`))) return { head, commit: null };
    return { head, commit: await commitTree(tree, [head, ...taken], message, by(who)) };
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
    // Emptied first: git would leave a pipe, and stop at a path that is too long.
    await sandboxed("find", "find", [files, "-mindepth", "1", "!", "-name", ".git", "-delete"]);
    await onFiles("checkout", "--quiet", "--force", "--detach", await rev(`${commit}^{commit}`));
  }

  return {
    gitDir,
    files,
    /** Git on the git folder only, for what reads commits. It never sees the files. */
    git,
    rev,
    release,
    checkout,

    /**
     * Before the files are used for something else than `branch`: keeps the work
     * in them that GitHub doesn't have in refs/tasky/dropped/<its branch>/.
     * Gives what git could not add, which the body of the commit's message
     * names too: it is gone after the next `checkout`.
     */
    async setAside(who: Who, branch?: string): Promise<string[]> {
      const note = readNote();
      if (!note || note.branch === branch || !lstatSync(files, { throwIfNoEntry: false })?.isDirectory()) return [];
      await openFiles();
      const left = await addSome();
      const names = [...left.slice(0, MAX_NAMES), ...(left.length > MAX_NAMES ? [`and ${left.length - MAX_NAMES} more`] : [])].join(", ");
      const { head, commit } = await commitAdded(note, names ? `Unfinished work\n\n${names}` : "Unfinished work", who, left.length > 0);
      const last = commit ?? head;
      const known = [MAIN, `refs/remotes/origin/${note.branch}`, `refs/tasky/seen/${note.branch}`];
      for (const ref of known) if ((await find(ref)) && (await contains(ref, last))) return left;
      await keep(note.branch, last);
      return left;
    },

    /** Keeps why the files must not be pushed as they are, for the run that goes on with them. Before `undo`: a kill in between loses nothing then. */
    refused(why: string): void {
      const note = readNote();
      if (note) writeNote({ ...note, refused: why });
    },

    /**
     * For a commit that must not be pushed: puts the branch back to `to`, by
     * default to before the first `commit` that isn't pushed, and leaves the
     * files as they are. Gives the head it took back, which is kept in
     * refs/tasky/dropped/<branch>/, or null if the branch lost nothing. Without
     * a `prepare` there is no default: the caller gives the head from before.
     */
    async undo(branch: string, to?: string): Promise<string | null> {
      own(branch);
      const note = readNote();
      let target = to ?? (note?.branch === branch ? note.before : undefined);
      // A kill can come after GitHub took a push and before that was noted. What GitHub has stays.
      if (!to && target) target = (await pushed(branch, target)) ?? target;
      if (!target) throw new GitError("Nothing to undo: there is no commit that isn't pushed");
      const commit = await rev(`${target}^{commit}`);
      const old = await find(`refs/heads/${branch}`);
      const taken = old && !(await contains(commit, old)) ? old : null;
      if (taken) await keep(branch, taken);
      await git("update-ref", `refs/heads/${branch}`, commit);
      if (note?.branch === branch) await git("update-ref", "--no-deref", "HEAD", commit);
      return taken;
    },

    /**
     * What the branch has that GitHub doesn't: the commits, whose messages go
     * with a push, and every file one of them adds or changes, also one that a
     * later commit removes again.
     */
    async unpushed(branch: string): Promise<{ commits: string[]; files: { commit: string; path: string; blob: string }[] }> {
      const commits = (await text("rev-list", `refs/heads/${branch}`, "--not", "--remotes=origin", "--")).split("\n").filter(Boolean);
      const changed: { commit: string; path: string; blob: string }[] = [];
      for (const commit of commits) {
        // -c: of a merge only what differs from every parent. The rest is in one of them.
        const raw = (await text("diff-tree", "-r", "-z", "-c", "--no-renames", "--no-commit-id", commit)).split("\0");
        for (let i = 0; i + 1 < raw.length; i += 2) {
          // One colon and mode and id per parent, then those of the result.
          const parents = raw[i].lastIndexOf(":") + 1;
          const fields = raw[i].slice(parents).split(" ");
          if (!["000000", "160000"].includes(fields[parents])) changed.push({ commit, path: raw[i + 1], blob: fields[2 * parents + 1] });
        }
      }
      return { commits, files: changed };
    },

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
    async prepare(branch: string, who: Who): Promise<{ head: string; conflicts: string[]; resumed: boolean; dropped: string | null; refused?: string }> {
      const note = readNote();
      if (note?.branch === branch && lstatSync(files, { throwIfNoEntry: false })?.isDirectory()) {
        await openFiles();
        return { head: await rev(`refs/heads/${branch}`), conflicts: note.conflicts, resumed: true, dropped: note.dropped, refused: note.refused };
      }
      release();
      const { head, dropped, main, tree, conflicts } = await merge(branch, who);
      await checkout(head);
      if (conflicts.length) await onFiles("read-tree", "--reset", "-u", tree!);
      writeNote({ branch, merge: conflicts.length ? main : null, conflicts, dropped });
      return { head, conflicts, resumed: false, dropped };
    },

    /**
     * Commits the files to the prepared branch and gives its head. Without a change
     * there is no commit. The message goes to GitHub: the caller cleans it first.
     */
    async commit(message: string, who: Who): Promise<string> {
      const note = readNote();
      if (!note) throw new GitError("The files are not prepared");
      await openFiles();
      const [left] = (await onFiles("add", "--all")).err.match(LEFT_OUT) ?? [];
      if (left) throw new GitError(`git add failed: a path was left out. ${left.slice(0, 500)}`);
      const { head, commit } = await commitAdded(note, message, who);
      if (!commit) return head;
      // Written first, so that `undo` finds it after a kill.
      writeNote({ ...note, before: note.before ?? head });
      await git("update-ref", `refs/heads/${note.branch}`, commit, head);
      // So that `git status` in Claude's shell starts from it.
      await git("update-ref", "--no-deref", "HEAD", commit);
      return commit;
    },

    /** Merges main into the branch without files. With conflicts main stays out. */
    async mergeMain(branch: string, who: Who): Promise<{ head: string; conflicts: string[]; dropped: string | null }> {
      own(branch);
      const { head, conflicts, dropped } = await merge(branch, who);
      return { head, conflicts, dropped };
    },

    /**
     * Pushes the branch, never over someone else's commits, and gives its head.
     * GitHub takes it only while its branch is where the runner last saw it, and
     * only forward from there, so nothing a person removed goes out again.
     * It looks at no content: every caller first checks all of `unpushed`, not
     * only the diff to main, and calls `undo` where something must not go out.
     */
    async push(branch: string, token: string): Promise<string> {
      own(branch);
      const commit = await rev(`refs/heads/${branch}`);
      const last = await find(`refs/tasky/seen/${branch}`);
      // Not noted yet if a kill came right after a push.
      const seen = (await pushed(branch, last)) ?? last;
      // The lease below would let git overwrite what was seen. This keeps it a fast-forward.
      if (seen && !(await contains(commit, seen))) throw new PushRefused("git push was refused: the branch doesn't hold what GitHub had", true);
      const lease = `--force-with-lease=refs/heads/${branch}:${seen ?? ""}`;
      const done = await withToken(token, ["push", "--porcelain", "--no-recurse-submodules", lease, url, `${commit}:refs/heads/${branch}`], [0, 1]);
      if (done.code) {
        const why = done.out.toString().split("\n").find((line) => line.startsWith("!"))?.split("\t").pop() ?? "";
        // A newer branch or a rule won't change by itself. Anything else GitHub's side says is worth another try.
        const newer = why.startsWith("[rejected]");
        if (newer || /declined|refusing|denied|protected|rule|too large|exceeds/i.test(why)) throw new PushRefused(`git push was refused: ${why}`, newer);
        throw new GitError(`git push failed: ${why}`);
      }
      await git("update-ref", `refs/remotes/origin/${branch}`, commit);
      await git("update-ref", `refs/tasky/seen/${branch}`, commit);
      const note = readNote();
      if (note?.branch === branch) writeNote({ ...note, before: undefined });
      return commit;
    },

    /** The hash of what `commit` changes against main: the same as long as main changes other files only. */
    async changeHash(commit: string): Promise<string> {
      const diff = await git("diff", "--no-renames", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=none", "--end-of-options", `${MAIN}...${commit}`);
      return createHash("sha256").update(diff).digest("hex");
    },

    /**
     * Whether `head`, which holds `commit` in its history, has none of its change any more.
     * shortcut: false if the same lines were changed again after that, since that is also how a fix looks.
     */
    async undone(commit: string, head: string): Promise<boolean> {
      const [before, after, now] = await Promise.all([`${commit}^`, commit, head].map((of) => rev(`${of}^{tree}`)));
      const { tree, conflicts } = await mergeTree(head, `${commit}^`, commit);
      return before !== after && !conflicts.length && tree === now;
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

export type Repo = ReturnType<typeof openRepoAt>;
