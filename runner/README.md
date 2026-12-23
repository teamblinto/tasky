# Tasky AI runner

A program that carries out Tasky's AI runs with Claude, on a server of its own. Tasky's image does not include it.

It claims runs and carries them out, but it is not ready for a real server yet. Don't start it against a live Tasky before it has these:

- It always reports the login as fine and no usage, so Tasky neither warns before the login ends nor waits when the usage limit is near.
- Runs can't be opened in the Claude app (Remote Control).
- There is no service file, firewall or setup for the server, and no complete trial there.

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
| `RUNNER_ALLOW_NO_SCOPE` | off | **Unsafe, for development and tests only.** `1` lets it run without a systemd user manager. Runs then have no memory, CPU or process limit, and stopping a run can miss processes that left its process group |

It refuses to start when one of these is set, also to nothing:

- `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`: runs use the user's own Claude login only.
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `CLAUDE_CODE_DISABLE_FEATURE_FLAGS`, `DISABLE_GROWTHBOOK`: they break Remote Control.

## Processes

Each run is a systemd scope of its own, `tasky-run-<run id>-<attempt>.scope` in `tasky-runs.slice`, with limits for memory, CPU and processes. When a run ends, everything in its scope is killed. If the runner itself is killed, a run's process that left its process group stays until the runner starts again and empties the slice. So use one runner per user.

## How a run ends

`src/run.ts` carries out a run: folder, Claude, files, finish. However it ends, its scope is stopped first, then all events are sent in order (`src/outbox.ts`), then one finish (`src/deliver.ts`). While Tasky doesn't take these, empty calls keep the lease. If Tasky answers those but not the others for 10 minutes, the runner gives up. If Tasky answers nothing at all, it waits. If Tasky says that the run isn't this runner's any more, nothing is sent. If this runner is then given the same run again because the lease ran out, and nobody has answered or asked for changes since, it sends the end it kept instead of doing the work twice. A run of the same task waits until no process of the one before is left.

`src/result.ts` decides what an ending means. A run ends early when Claude reaches the stage's turns, dollars or minutes, sends nothing for 10 minutes while no tool runs, sends no first message within 5 minutes, or has no Tasky tools after 90 seconds. The limits hold for all attempts together, until a person answers or asks for changes. After a usage limit the run waits until it resets, or 15 minutes if nobody said when.

On SIGTERM the runs are paused: Tasky starts them again with the same session. A result that has come already is still delivered, if saving its files takes no more than 20 seconds. What Tasky hasn't taken 5 seconds after a run has ended waits for the next start.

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

`src/claude.ts` sets the options of every session, `src/guard.ts` decides on every tool call before it happens. A run has the file tools in its own task folder, Tasky's tools, and the web tools if the project's network setting allows them. It has no shell. A tool, or an input of a tool, that `src/guard.ts` doesn't know is refused.

The project's and the stage's instructions go into the system prompt. The task itself is passed as data, with everything that people wrote marked as such, and each part has a maximum length (`src/prompt.ts`).

## Folders and files

A task's folder is `~/projects/<project id>/tasks/<task id>`, for this user only. The files people attached are in `inputs/`, and Claude puts what it delivers in `outputs/`. `src/workspace.ts` follows no link in there. Attached files are downloaded up to 1 GB for a task. The ones that were removed in Tasky are deleted here too. Claude is told which ones are missing. When Tasky says that a folder may go, it is deleted with Claude's sessions of that folder in `~/.claude/projects`, unless the task has a run.

`src/tools.ts` has Tasky's tools for Claude. `save_output` takes one ordinary file in `outputs/`, at most 25 MB.

## Secrets

`src/redact.ts` removes secrets from every text before it leaves: the runner's token, every text of 16 characters or more in `~/.claude/.credentials.json` (not its scopes and the plan's name), also as JSON, in a URL, in hex or in base64, and what looks like a key, a token or a password in an address. If the login file can't be read, that is logged, and the values known so far still count.

A file that holds one is not delivered. Not found is a secret in parts or encoded twice, with a line break in it, or with HTML entities or `\u` escapes for ordinary characters. Nor one inside an image, a PDF or an archive that packs its contents.

## Updating the Claude Agent SDK

Dependabot leaves `@anthropic-ai/claude-agent-sdk` alone: its version is changed by hand. Set the exact version in `package.json`, check the peer versions it asks for, run `pnpm install`, then the tests, the type check and `pnpm audit --prod`. Compare the inputs of the tools with the list in `src/guard.ts`, in a real run too: the SDK's types don't name them all. Before it goes to a server, try a run with it, Remote Control included.

## Test

```sh
pnpm test
pnpm typecheck
```

The tests that need systemd are left out where `systemd-run --user` doesn't work. `REQUIRE_SYSTEMD=1` makes that a failure. `REQUIRE_ZIP=1` does the same for the tests that need `zip`.
