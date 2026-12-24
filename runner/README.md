# Tasky AI runner

A program that carries out Tasky's AI runs with Claude, on a server of its own. Tasky's image does not include it.

It claims runs from a live Tasky and carries them out. To set up its server, see "Server setup"; to stop it, `docs/deploy.md`, "AI runner".

## Requirements

- Node 22.18 or later. It runs the TypeScript as it is, so there is no build step.
- A user that is not root, signed in to Claude.
- Linux with systemd 254 or later, and a systemd manager for that user that is always there (`loginctl enable-linger`). Without one the runner refuses to start, and to start a run if the manager goes away later.
- The `zip` command. Tasky refuses some kinds of files, such as HTML, and a run's files of these kinds are delivered as a zip.
- The root's dependencies installed too (`pnpm install` there): the types shared with Tasky are in `lib/`.

## Run it

```sh
pnpm install --frozen-lockfile   # at the root, then again in runner/
node src/main.ts                 # in runner/
```

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `TASKY_URL` | required | Tasky's address. https, or http for `localhost` and `127.0.0.1` |
| `RUNNER_TOKEN` | required | The runner's token, `tskr_…`. Tasky keeps only its hash |
| `MAX_RUNS` | 2 | Runs at once, 1 to 10 |
| `WEB_ALLOWED_DOMAINS` | empty | Domains for "Restricted" web access, separated by commas. Empty turns the web tools off there. Names of a local network, such as `wiki.internal`, are never fetched |
| `RUN_MEMORY_MAX` | `2G` | Memory limit of a run |
| `GITHUB_APP_ID`, `GITHUB_APP_KEY_FILE`, `REPO_ALLOWLIST`, `REPO_APPROVERS` | empty | For stages that work in a repository. All four or none, see "Repositories" |
| `RUNNER_ALLOW_NO_SCOPE` | off | **Unsafe, for development and tests only.** `1` lets it run without a systemd user manager. Runs then have no memory, CPU or process limit, and stopping a run can miss processes that left its process group |

It refuses to start when one of these is set, also to nothing:

- `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`: runs use the user's own Claude login only.
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `CLAUDE_CODE_DISABLE_FEATURE_FLAGS`, `DISABLE_GROWTHBOOK`: they break Remote Control.

## Processes

Each run is a systemd scope of its own, `tasky-run-<run id>-<attempt>.scope` in `tasky-runs.slice`, with limits for memory, CPU and processes. When a run ends, everything in its scope is killed. If the runner itself is killed, a run's process that left its process group stays until the runner starts again and empties the slice. So use one runner per user. After a merge only one runner on a computer follows the change to its end; another one with the same folder says in its log that it leaves that alone. If the log says "another runner has the lock on ship.json" and there is no other runner, some other program holds the lock's name (`@tasky-ship-…` in `ss -xl`): nothing merges and no change is followed until that program ends. Find it with `ss -xlp | grep tasky-ship`. If it is a runner that was left behind, stop that one. There is no lock file to delete.

## How a run ends

`src/run.ts` carries out a run: folder, Claude, files, finish. However it ends, its scope is stopped first, then all events are sent in order (`src/outbox.ts`), then one finish (`src/deliver.ts`). While Tasky doesn't take these, empty calls keep the lease. If Tasky answers those but not the others for 10 minutes, the runner gives up. If Tasky answers nothing at all, it waits. If Tasky says that the run isn't this runner's any more, nothing is sent. If this runner is then given the same run again because the lease ran out, and nobody has answered or asked for changes since, it sends the end it kept instead of doing the work twice. A run of the same task waits until no process of the one before is left.

`src/result.ts` decides what an ending means. A run ends early when Claude reaches the stage's turns, dollars or minutes, sends nothing for 10 minutes while no tool runs, sends no first message within 5 minutes, or has no Tasky tools after 90 seconds. The limits hold for all attempts together, until a person answers or asks for changes. After a usage limit the run waits until it resets, or 15 minutes if nobody said when.

On SIGTERM the runs are paused: Tasky starts them again with the same session. A result that has come already is still delivered, if saving its files takes no more than 20 seconds. What Tasky hasn't taken 5 seconds after a run has ended waits for the next start.

## The Claude app

Each run is a session in the Claude app (Remote Control, `src/remote.ts`), named after the task and the stage. Whoever has the login can read it there and write to Claude while it works. Members find the link in the task's Claude panel. A paused or answered run goes on in the same session of the app, and after the run it can still be read.

A run never waits for this. If the app gives no connection within 30 seconds, or Claude Code reports that it is lost, Tasky shows that the run is not available there, and the runner tries again after 1, 5 and 15 minutes. Claude Code did not report a network outage of a few minutes in our trials, so Tasky may go on showing the link during one.

Stop in the app ends the run as failed, and it does not start again by itself. Retry in Tasky goes on in the same session. A message sent just as Claude finishes may stay unanswered.

What a person types there becomes an event of the run, without secrets. The rules of a run hold for it too: it can't change the task's status, approve anything or give Claude another tool. `verbatimPrompts` in `src/claude.ts` does not reach these messages. The two `block…OutsideWorkingDirectories` settings there are for them: never remove those.

To turn it off, take out the call of `connectRemote` in `src/run.ts`. To leave out only what people type, take out the call of `person` in `src/reader.ts`.

## Repositories

With these settings Claude can work in a repository, and the runner merges its change into `main` and follows it until it is live. Without them, stages that need a repository don't run.

| Variable | Meaning |
|---|---|
| `GITHUB_APP_ID` | The App's id, a number |
| `GITHUB_APP_KEY_FILE` | The full path of the App's private key (`.pem`). Readable by the runner's user only (`chmod 600`), in that user's home folder, but not in `projects/` or `git/` there |
| `REPO_ALLOWLIST` | The repositories it may work in, as `owner/name`, separated by commas |
| `REPO_APPROVERS` | Who may approve a risky change, as `login:id` of GitHub users, separated by commas. The id is what counts: `gh api users/<login> --jq .id`. An approval counts only with the code from the runner's comment in its text. A new change has a new code |

### Set up

1. On GitHub, a private App with the permissions Contents, Pull requests and Actions (read and write), Checks and Metadata (read), and no others. No webhook. Install it on the one repository.
2. A ruleset for `main` (Settings, Rules, Rulesets). It requires a pull request with **0** approvals (with more, no ordinary change merges by itself), and the three checks of `CI`, each with GitHub Actions as its source, with "Require branches to be up to date". It allows no force push and no deletion. Nobody is on its bypass list, above all not the App: GitHub would then merge what the rules forbid, so the runner refuses every merge unless GitHub tells it that the App may bypass none of the rulesets for `main`. Don't turn on a merge queue: the runner doesn't work with one.
3. The environment `test` limited to `main`: Settings, Environments, `test`, "Deployment branches and tags", "Selected branches and tags", then one rule for the branch `main` and no other. Without it the runner refuses every merge, and the task ends in Blocked.
4. Make a private key in the App's settings and bring the file to the server, as `tasky`:

   ```sh
   install -d -m 0700 ~/.config/tasky
   install -m 0600 /dev/null ~/.config/tasky/github-app.pem
   nano ~/.config/tasky/github-app.pem       # paste the key, then delete the downloaded file
   nano ~/runner/.env                        # GITHUB_APP_ID=<id>
                                             # GITHUB_APP_KEY_FILE=/home/tasky/.config/tasky/github-app.pem
                                             # REPO_ALLOWLIST=<owner>/<repository>
                                             # REPO_APPROVERS=<login>:<id>
                                             # RUN_MEMORY_MAX=2560M
   systemctl --user restart tasky-runner
   ```

   The memory is for this repository's own type check and tests, which need more than the default.
5. Rehearse (below), then turn on the workflow (`docs/deploy.md`, "AI runner").

### What waits for a person

Most changes merge by themselves once CI is green and Claude's review says "ready". These wait for a review by someone in `REPO_APPROVERS` (`src/risk.ts` decides, by file and by content):

- sign-in, access rights (who may change which setting is in `lib/settingsAccess.ts`) and API tokens;
- in `server/`, `app/` and `lib/`, a line that checks access, or uses what a check gave, when it is changed or removed, comes from another file than before, or gets a new condition, block or `return` before it in its function. Also the kind (read, write, danger) of a tool for AI apps;
- every address (`app/api/`, `route.ts`), and `server/snapshot.ts` and `server/exports.ts`, which decide what each person gets to see;
- in `server/` and `app/`: a new use of the tables of sign-in, members, sharing, tokens and AI runs, new raw SQL, and new or changed code that deletes rows for good. Moving to the Trash passes;
- changes of the database, except one new migration that only adds a table, a column that may be empty or has a fixed default, or a plain index;
- packages, and every file in the root of the repository;
- `.github/`, `deploy/`, `ops/`, `scripts/`, `lint/` and other settings;
- the AI workflow's own code, `runner/` first of all;
- removed or skipped tests, and helpers of tests. A database test may begin as they all do, with `describe.skipIf(!hasDb)`: CI sets `REQUIRE_DB`, so there it fails without a database;
- code that reads the environment, runs text as code, starts programs or writes raw HTML, any file in a place the list doesn't know, and text files over 250,000 characters.

The rule reads files and lines, not intentions, and it is no parser. It can't see a missing check in new code, nor what new code does with data it may read: the review is asked to look for that.

### Stop it

Turn the project's workflow off in Tasky, or stop the runner. After either, nothing new merges. A change that is merged already goes live by itself, since GitHub deploys it: without the runner nobody follows that deploy or reverts it, until the runner runs again.

### When a change is stuck

- **`ship.json can't be read, so nothing merges`** in the log. `~/runner/ship.json` holds the one change on its way. See on GitHub whether the last change of the App is merged and its Deploy run has ended well. If the deploy failed, bring `main` in order first. Then stop the runner, delete the file, and start the runner. The runner knows nothing of that change any more, so move its task by hand.
- **The project's workflow is stopped**, after a change that didn't go live or was taken back. No run in the repository starts and nothing merges until the owner or a manager has looked at it and pressed Resume in the project's workflow in Tasky. The approvers find the reason in a comment on the pull request. Look at `main` and the site first: Resume checks neither.
- **A change with a migration didn't go live, or must be taken back.** The runner never reverts a change of `db/`. If you revert it by hand, take back the code and leave `db/` as it is: a migration that ran stays in the database, and one that adds the same table or column again fails, so nothing deploys until it is taken out.
- **Only the task is blocked.** The reason is in the task. Settle it, then move the task back to In Review.
- **A revert because of harmful code.** The revert takes the code away, not what its CI left in GitHub's caches, which later runs use. Delete them all: `gh cache delete --all --repo <owner>/<repository>`. Also look at what the code could reach, and change those secrets.

### Rehearse

`scripts/check-ship.ts` runs this runner with the real GitHub in a throwaway repository, with stand-ins for Tasky and Claude: a change that goes live, one that fails and is reverted, one that needs approval, a restart in between, and what GitHub answers when it refuses. It refuses every repository that isn't named `tasky-rehearsal` and doesn't have the mark that `scripts/rehearsal-repo.sh` puts there. It leaves the folder and the settings of the runner in service alone, and takes no setting from it.

```sh
bash runner/scripts/rehearsal-repo.sh create <owner>/tasky-rehearsal   # where gh is signed in as an admin
```

You need about an hour, a person who may approve (`REHEARSAL_APPROVER`) with a computer and a phone with GitHub's app, and for the last item, `bypass`, an admin with `gh`. Stop the runner in service first (`systemctl --user stop tasky-runner`): both together may need more memory than the server has. Never rehearse twice at the same time: both would move the same `main`.

Install the App on that repository too. Then on the server, as `tasky`, with the code in a folder of its own as in "Updating the Agent SDK":

```sh
cd ~/runner/try/runner
export REHEARSAL_REPO=<owner>/tasky-rehearsal REHEARSAL_APP_ID=<id> REHEARSAL_APPROVER=<login>:<id>
export REHEARSAL_KEY_FILE=/home/tasky/.config/tasky/github-app.pem
node scripts/check-ship.ts                 # or only some items: node scripts/check-ship.ts lease risky
```

Lines with DO NOW say what a person must press on GitHub, within 15 minutes each. Every other line must say PASS. NOT RUN means that nothing is proven: run that item again, unless the line says to look by hand. A rehearsal that passes says nothing about the settings of the real repository: check steps 2 and 3 there by hand.

The script closes its pull requests and deletes its branches. If it was killed, these stay, and so do a folder `tasky-rehearsal-…` in the temporary folder, maybe the App on the bypass list, and a `main` whose deploy failed, with which no item starts any more: delete the repository and make it again. When you are done, take the App off the repository, delete the repository by hand, and start the runner.

## Restarts

Until Tasky has them, a run's events and its end are in a file in `~/runner/spool` (`src/spool.ts`), one for each time a run is claimed: `<run id>.<number>.jsonl`. It is for this user only and holds the run's lease, which is a secret, and texts without the secrets that `src/redact.ts` finds. Each event is in the file before it is sent, so a killed runner loses none. The file is synced to the disk every second, so a power loss costs no more than that. It is deleted when Tasky has taken the end.

When the runner starts, it first ends every process of the runner before. Then it sends what is in the files, for 10 runs at once, and only then asks for new work:

| What the file says | What Tasky gets |
|---|---|
| How the run ended | That end |
| The runner was asked to stop, or the run was still waiting for its turn | `paused`. It costs no attempt, and the run goes on in its session |
| None of these: the runner was killed | `failed` with `runner_lost`. Tasky tries again, and the third failed attempt ends the run |

While Tasky hasn't answered for one of its runs for 30 seconds, the runner asks for no new one: it could get the same run again. Once Tasky answers other calls, that lasts 2 minutes at most.

A file that passes 50 MB is written anew without what Tasky has. If that isn't enough, Claude's thoughts go first, then the details of tool calls, then the oldest messages, and a note in the run says what is missing. If a file can't be written, because the disk is full for example, the run goes on with up to 8 MB in memory, and the log says so. Events that can't be read for a minute are left out, with a note in the run. A file that is damaged or of another version is logged and left alone. That one, and an end that no attempt asked for, are deleted at the first start after a week.

Stop the runner before you delete a file there. Its run then counts as lost.

People see what a run does, guests of the workspace too. So no event or finish holds a path of the server, the words of an internal error or the time a usage limit resets. The log has ids, codes and names of errors only.

## A run's environment

A run gets a short, fixed list of environment variables (`src/launch.ts`). It can read all of them: never add one that holds a secret.

## What a run may do

`src/claude.ts` sets the options of every session, `src/guard.ts` decides on every tool call before it happens. A run has the file tools in its own task folder, Tasky's tools, and the web tools if the project's network setting allows them. It has a shell only in a stage that works in a repository with `shell` on: its commands run in Claude Code's sandbox, never beside a file tool, and all that one leaves is ended before the next call. With less than 10 GB free, no command starts and a running one is ended with its run. A tool, or an input of a tool, that `src/guard.ts` doesn't know is refused.

The project's and the stage's instructions go into the system prompt. The task itself is passed as data, with everything that people wrote marked as such, and each part has a maximum length (`src/prompt.ts`).

## Folders and files

A task's folder is `~/projects/<project id>/tasks/<task id>`, for this user only. The files people attached are in `inputs/`, and Claude puts what it delivers in `outputs/`. With a repository there is also `run/`, for Claude Code's and the sandbox's own files: never make it writable for commands. `src/workspace.ts` follows no link in there. Attached files are downloaded up to 1 GB for a task. The ones that were removed in Tasky are deleted here too. Claude is told which ones are missing. When Tasky says that a folder may go, it is deleted with Claude's sessions of that folder in `~/.claude/projects`, unless the task has a run.

`src/tools.ts` has Tasky's tools for Claude. `save_output` takes one ordinary file in `outputs/`, at most 25 MB.

## Secrets

`src/redact.ts` removes secrets from every text before it leaves: the runner's token, every text of 16 characters or more in `~/.claude/.credentials.json` (not its scopes and the plan's name), also as JSON, in a URL, in hex or in base64, and what looks like a key, a token or a password in an address. If the login file can't be read, that is logged, and the values known so far still count.

A file that holds one is not delivered. Not found is a secret in parts or encoded twice, with a line break in it, or with HTML entities or `\u` escapes for ordinary characters. Nor one inside an image, a PDF or an archive that packs its contents.

## Updating the Agent SDK

Dependabot leaves `@anthropic-ai/claude-agent-sdk` alone: its version is changed by hand, and a new one is checked on the server before it is merged.

1. On a branch, set the exact version in `package.json`, check the peer versions it asks for, and run `pnpm install`, the tests, the type check and `pnpm audit --prod`. Compare the inputs of all tools with the list in `src/guard.ts`, in a real run too: the SDK's types don't name them all, and an input that isn't listed is refused.
2. Push the branch and wait until CI is green.
3. On the server, as `tasky`, check the branch in a folder of its own. The service keeps running the version it has:

   ```sh
   cd ~/runner/app && git fetch origin && git worktree add --detach ~/runner/try origin/<branch>
   cd ~/runner/try && pnpm install --frozen-lockfile && pnpm --dir runner install --frozen-lockfile
   node runner/scripts/check-server.ts
   cd ~/runner/app && git worktree remove --force ~/runner/try
   ```

4. In the Claude app, open one of the sessions "Server check …": the conversation is there.
5. Merge, then update the server (see "Daily work on the server").

`scripts/check-server.ts` runs the runner's own code with the real login and no Tasky: reads and writes outside a task's folder, instructions planted in a task, `@path` in a message, the web tools, a cancel with a process that ignores signals, Remote Control, resume, and reading the usage and the login. It takes a few minutes, uses a little of the subscription and prints a line for each check. Every line must say PASS. For the login file and `.env` only the refusal of each call is checked: the script knows no part of them and searches for none. It points Claude at them only after the guard has refused every call on made-up files. "not tried" means that nothing is proven: Claude didn't make the call (run it again), or the real files were left out because an earlier line about the guard failed. "not by the guard" means that only Claude Code's own settings stopped the call: `src/guard.ts` is not doing its work.

`scripts/check-sandbox.ts` tries the sandbox of the shell in the same way, on made-up files: what a command can read, write and reach, what is left of it when it ends, and this repository's own install, type check, lint and unit tests. Run it like `check-server.ts`, after a new SDK or a change to the firewall. `node runner/scripts/check-sandbox.ts race lock` runs only these items. It doesn't start while a run is active or without enough free memory. Every line must say PASS. NOT RUN means that nothing is proven: run that item again.

## Test

```sh
pnpm test
pnpm typecheck
```

The tests that need systemd are left out where `systemd-run --user` doesn't work. `REQUIRE_SYSTEMD=1` makes that a failure. `REQUIRE_ZIP=1` does the same for the tests that need `zip`.

## Server setup

For a new server with Ubuntu 24.04, about 4 vCPU, 8 GB of memory and 100 GB of disk, used for nothing else. Words in `<...>` are yours to fill in. The files are in `deploy/`. You also need admin rights on the repository (a deploy key, and Tasky's secrets).

`<commit>` is the commit your Tasky runs: the one of the last successful Deploy run on GitHub. The runner and Tasky share types, so keep them on the same one.

### 1. SSH and packages (as root)

Put your public key in `/root/.ssh/authorized_keys` and log in with it once. Keep that session open while you turn passwords off:

```sh
echo 'PasswordAuthentication no' > /etc/ssh/sshd_config.d/10-keys.conf
sshd -t && systemctl reload ssh      # then log in again from a second terminal
```

```sh
apt-get update && apt-get install -y git curl bubblewrap socat zip nftables restic unattended-upgrades systemd-container
curl -fsSL https://deb.nodesource.com/setup_22.x -o /root/node-setup.sh   # read it, then:
bash /root/node-setup.sh && apt-get install -y nodejs
npm install -g pnpm@10.34.9
adduser --disabled-password --gecos "" tasky     # no sudo group, no docker group
loginctl enable-linger tasky
id tasky                                          # only its own group, and "users"
sed -i '/^tasky:/d' /etc/subuid /etc/subgid        # no other user ids, which the firewall would not know
git clone <repository URL> /root/tasky-src        # root's own copy of the files below
git -C /root/tasky-src checkout <commit>
```

Root installs only from `/root/tasky-src`, never from the folders of `tasky`, which runs can reach.

### 2. Sandbox and limits (as root)

Every run needs `bubblewrap`, and Ubuntu 24.04 lets it work only with an AppArmor profile:

```sh
install -m 0644 /root/tasky-src/runner/deploy/apparmor-bwrap /etc/apparmor.d/bwrap
systemctl reload apparmor
runuser -u tasky -- bwrap --ro-bind / / --unshare-net true && echo bwrap ok
```

Check that `tasky` can limit memory, processes and CPU. `machinectl shell tasky@` is how you become `tasky`, here and below; `exit` leaves it.

```sh
machinectl shell tasky@
cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers   # cpu memory pids
systemd-run --user --scope --quiet --property=MemoryMax=100M --property=TasksMax=20 -- true && echo scope ok
exit
```

If `cpu` is missing, create `/etc/systemd/system/user@.service.d/delegate.conf` with the lines `[Service]` and `Delegate=cpu cpuset io memory pids`, run `systemctl daemon-reload` and reboot.

### 3. Firewall (as root)

It drops everything that comes in but SSH (port 22) and what the network itself needs. The user `tasky`, so the runner and every run, reaches DNS and public addresses only: not this server, not private or link-local addresses. One exception: ports 32768 to 60999 on 127.0.0.1, where Claude Code's own proxy for its sandboxed shell listens. Don't run a service there that trusts whoever connects.

```sh
/root/tasky-src/runner/deploy/firewall.sh apply
# Within 3 minutes, in a NEW terminal: log in again, then
/root/tasky-src/runner/deploy/firewall.sh keep
```

Without `keep`, the rules of before come back after 3 minutes (none on a new server), so a mistake can't lock you out. To remove them by hand: `nft delete table inet tasky` and `systemctl disable nftables`.

`nft list table inet tasky` counts what was refused. If a run fails only with the firewall on, and the counter of the `fib daddr type local` line goes up, something needs this server's own addresses: find out what before you loosen that line.

### 4. The runner

Make a key and add its public half to the repository on GitHub: Settings, Deploy keys, Add deploy key, with "Allow write access" left off. Then clone:

```sh
machinectl shell tasky@
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 && cat ~/.ssh/id_ed25519.pub
git clone <SSH address of the repository> ~/runner/app      # check GitHub's host key when asked
```

Make a token and its hash as in `docs/deploy.md`, "AI runner". Keep the hash for step 6. Write the settings (see "Settings" above), readable by `tasky` only:

```sh
install -m 0600 /dev/null ~/runner/.env
nano ~/runner/.env       # TASKY_URL=https://<your Tasky>
                         # RUNNER_TOKEN=tskr_<the token>
```

Claude keeps sessions for 30 days if not told otherwise:

```sh
mkdir -p ~/.claude && echo '{"cleanupPeriodDays": 365}' > ~/.claude/settings.json
```

Then install and start it, with the same command that updates it later:

```sh
~/runner/app/runner/deploy/update.sh <commit>          # ends with "active (running)"
```

### 5. Sign in to Claude (as tasky)

In a real terminal. Runs can be watched in the Claude app of this account only, and they share its usage limit.

```sh
CLAUDE=$(find ~/runner/app/runner/node_modules -path '*linux-x64/*' -name claude -type f | head -1)
"$CLAUDE" auth login                              # open the address in that account, paste the code back
"$CLAUDE" auth status                             # a claude.ai login and an end date
stat -c '%a %U' ~/.claude/.credentials.json       # 600 tasky
cd ~/runner/app && "$CLAUDE"                      # type /remote-control, accept any question, then /exit
```

To sign in again, when the login has ended, run the same `auth login`. Runs that failed for it start again by themselves.

### 6. Turn it on

Set the hash as `RUNNER_TOKEN_HASH` in Tasky and deploy (`docs/deploy.md`, "AI runner"); on a rebuilt server it replaces the old one. The runner's log then says `claim works again`.

To see that a run works, make a test project, apply the "Workflow" status template, open "Stage settings" of the "Plan" status, set it to "AI", and move a test task there. The task shows the run, and it ends with a result.

## Daily work on the server

As `tasky` (`machinectl shell tasky@`):

| Task | How |
|---|---|
| Logs | `journalctl --user -u tasky-runner` (`-f` to follow) |
| State | `systemctl --user status tasky-runner` |
| Update | `~/runner/app/runner/deploy/update.sh <commit>`. Nothing updates by itself |
| Change the token | Follow `docs/deploy.md`, "AI runner", put the new token in `~/runner/.env`, then `systemctl --user restart tasky-runner` |
| Stop, start | `systemctl --user stop tasky-runner`, `systemctl --user start tasky-runner` |

After a change to a file that root installed (the firewall, the AppArmor profile, the backup), update `/root/tasky-src` and install it again.

### When it stops

The service starts again after 5 seconds. After 5 starts within 5 minutes systemd gives up.

1. Read the log. The last lines say what is wrong, such as a setting that is missing, or no systemd user manager (`loginctl enable-linger tasky`, as root).
2. Fix it, then `systemctl --user reset-failed tasky-runner && systemctl --user start tasky-runner`.
3. After an update that broke it, run `update.sh` with the commit that worked.

## Backups

Every night at 03:00 (the server's time) root copies `/home/tasky/projects` and `/home/tasky/.claude`, without the Claude login, `node_modules` and the package stores of tasks, to an S3 bucket with restic, and keeps 14 daily copies. Without a bucket, leave this out: everything else works.

### Turn them on (as root)

1. A private R2 bucket and an API token for that bucket only, Object Read & Write. A token can delete everything in its bucket, so use a bucket of the runner's own, or give the other prefixes of a shared one lock rules (`docs/deploy.md`, "Backup bucket"). No lock or lifecycle rule on `runner/`: restic deletes old data itself.
2. Make the settings file. Keep a copy of the password elsewhere: without it the backup can't be read.

   ```sh
   install -m 0600 /dev/null /etc/tasky-backup.env
   nano /etc/tasky-backup.env
   ```

   ```sh
   RESTIC_REPOSITORY=s3:https://<account id>.r2.cloudflarestorage.com/<bucket>/runner
   RESTIC_PASSWORD=<a long random password, letters and digits>
   AWS_ACCESS_KEY_ID=<key>
   AWS_SECRET_ACCESS_KEY=<secret>
   AWS_DEFAULT_REGION=auto
   ```

3. Install, make the repository, and run it once:

   ```sh
   cd /root/tasky-src/runner/deploy
   install -m 0755 backup.sh /usr/local/sbin/tasky-backup
   install -m 0644 tasky-backup.service tasky-backup.timer /etc/systemd/system/
   (set -a; . /etc/tasky-backup.env; restic init)
   systemctl daemon-reload && systemctl enable --now tasky-backup.timer
   systemctl start tasky-backup.service; journalctl -u tasky-backup -n 20
   ```

`systemctl --failed` shows a backup that failed.

### Restore

As root, into a folder of its own first:

```sh
set -a; . /etc/tasky-backup.env; set +a
restic snapshots
restic restore latest --target /root/restore      # or a snapshot's id
ls /root/restore/home/tasky/projects
```

To put it back, stop the runner and let `tasky` write the files, never root: a link that a run left behind could lead root anywhere.

```sh
tar -C /root/restore/home/tasky -c projects .claude | runuser -u tasky -- tar -C /home/tasky -x
```

Then start the runner and delete `/root/restore`. On a new server, do the setup above first, and sign in again.
