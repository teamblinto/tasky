# Tasky AI runner

A program that carries out Tasky's AI runs with Claude, on a server of its own. Tasky's image does not include it.

It is not complete: today it checks its settings and reports to Tasky, and it claims no run. Don't start it against a live Tasky yet: Tasky would show it as fine, though it takes no run.

## Requirements

- Node 22.18 or later. It runs the TypeScript as it is, so there is no build step.
- A user that is not root, signed in to Claude.
- Linux with systemd 254 or later, and a systemd manager for that user that is always there (`loginctl enable-linger`). Without one the runner refuses to start, and to start a run if the manager goes away later.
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

A run gets a short, fixed list of environment variables (`src/launch.ts`). It can read all of them: never add one that holds a secret.

## What a run may do

`src/claude.ts` sets the options of every session, `src/guard.ts` decides on every tool call before it happens. A run has the file tools in its own task folder, Tasky's tools, and the web tools if the project's network setting allows them. It has no shell. A tool, or an input of a tool, that `src/guard.ts` doesn't know is refused.

The project's and the stage's instructions go into the system prompt. The task itself is passed as data, with everything that people wrote marked as such, and each part has a maximum length (`src/prompt.ts`).

## Updating the Claude Agent SDK

Dependabot leaves `@anthropic-ai/claude-agent-sdk` alone: its version is changed by hand. Set the exact version in `package.json`, check the peer versions it asks for, run `pnpm install`, then the tests, the type check and `pnpm audit --prod`. Compare the inputs of the tools with the list in `src/guard.ts`, in a real run too: the SDK's types don't name them all. Before it goes to a server, try a run with it, Remote Control included.

## Test

```sh
pnpm test
pnpm typecheck
```

The tests that need systemd are left out where `systemd-run --user` doesn't work. `REQUIRE_SYSTEMD=1` makes that a failure.
