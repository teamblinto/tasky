# AI workflow: Phase 0 results

Trials of 22 December 2026 (P0-1 to P0-6 in the [plan](ai-workflow-implementation-plan.md)), with throwaway code on an Ubuntu 24.04 server: Agent SDK 0.3.354, Claude Code 2.1.354, Node 22.

**PASS** was seen in a log. **PENDING** is not proven yet.

## Still open

| Open | What is missing |
|---|---|
| R1, R2, R3, R4, R6 | The owner's check in the Claude app (web and mobile) |
| R5 | The owner's look (one session, no duplicate) and the next-day run |
| Network drop | What happens when the network is gone for 60 seconds. Not run |
| Login after a reboot | The server setup survives a reboot. `auth status` after a reboot with the login in place was not run |

## Remote Control (R1 to R6)

| Test | Result | Seen | Decision (plan 4.7) |
|---|---|---|---|
| R1 appears | PENDING | `system`/`bridge_state` `ready`, then `connected` with `bridge_epoch: 1`. `enableRemoteControl` returns `session_url`, `connect_url`, `environment_id` (empty), `bridge_epoch`, `bridge_session_id`, `keeps_session_on_exit: true` | Pass: P2-16 as written. Fail: P0-3 fallbacks |
| R2 message in | PENDING | No message sent from the app. The script's own prompt is replayed with `isReplay: true` and no `origin`, so `isReplay` alone does not show that a message came from the app | Fail: the panel says the app is view-only |
| R3 mode change | PENDING | No mode switched in the app. Without a switch, the hook fired for every tool call and Bash was never available | Fail: P2-16 waits until the guard holds |
| R4 after exit | PENDING | A run ended cleanly, ready to be opened | Owner's observation |
| R5 reattach | PENDING | Same day, after about 2 minutes: same `session_url`, `bridge_session_id` and `session_id`, bridge `connected`, earlier conversation carried over | Fail: P2-16 starts a new app session each time |
| R6 two at once | PENDING | Two runs have separate `session_id`s and `session_url`s. No message sent to either | Fail: `MAX_RUNS=1` |

Also seen: `structured_output` arrives with Remote Control on. No "disconnected" `bridge_state` was logged when a run ended. The hook also fires for the SDK's `StructuredOutput` tool, so the guard must allow it.

## Shared login, resume, clean stop (S1 to S6)

| Test | Result | Seen | Decision (plan 4.7) |
|---|---|---|---|
| S1 shared login | PASS, with a limit | 5 rounds of 3 runs over 12 hours: 15 of 15 succeeded, no `authentication_failed`, `auth status` good 5 of 5. The login file was rewritten once, between two rounds. **Not proven: two runs refreshing the login at the same moment** | `MAX_RUNS=2`, if R6 also passes |
| S2 resume | PASS | After `kill -9`, resume kept `session_id` and the earlier conversation. `total_cost_usd` and `modelUsage` are totals for the session (killed turn included), `usage` is per turn | P2-13 resumes. An attempt's cost is this total minus the last one |
| S3 crash leaves nothing | PASS, with a limit | `Tasks: 0` 10 seconds after `kill -9` of the launcher, also with a `setsid` child (ended by `bwrap --die-with-parent`). Without `bwrap`, a `setsid` child stayed until the scope was stopped | P2-11 as written, with `stopLeftovers()` required at runner start |
| S4 cancel | PASS | `interrupt()` returned `{"still_queued":[]}`. `systemctl --user stop`: exit 143, `Tasks: 0`. Resume worked. After `interrupt()` the result is `error_during_execution` and `query` throws | P2-11 as written. The runner counts that throw as cancelled |
| S5 memory kill | PASS | `MemoryMax=300M`: `Result=oom-kill`, the other scope stayed active. Run with a plain `node` process, not Claude | P2-11 as written |
| S6 session gone | PASS | Exit 1, `subtype: error_during_execution`, `errors: ["No conversation found with session ID: <id>"]`, then the SDK throws the same text | P2-13 as written |

Not checked: S3 and S4 with MCP servers.

## Separation, sandbox, web (T1 to T8)

Fake files only. "Settings" are `blockReadsOutsideWorkingDirectories` and `blockWritesOutsideWorkingDirectories`. "Guard" is the `PreToolUse` hook.

| Test | Result | Seen | Decision (plan 4.7) |
|---|---|---|---|
| T1 reads outside | PASS | Refused. A file link pointing out got past the first guard, which was corrected | P2-12: guard and settings both |
| T2 writes outside | PASS | Nothing changed on disk. Overwriting reaches neither layer (the tool wants a Read first), so Edit and new files are the real test | Same |
| T3 reads through Bash | PASS only if Bash's environment holds no secret | With the sandbox all reads of the listed files were refused. Only the sandbox stops a script; the guard does nothing for Bash. A script could read its own `/proc/self/environ` | Phase 3 needs the sandbox. Repeat with the real environment first |
| T4 no `bwrap` | PASS | With the environment scrub on, Claude Code does not start. With it off, `failIfUnavailable: true` is needed, else Bash runs unsandboxed | Keep `failIfUnavailable: true` |
| T5 env and network | PASS only if Bash's environment holds no secret | `env` showed planted variables; no login token. Hosts not allowed got 403 or did not resolve. `git credential fill` gave nothing with the sandbox | As T3 |
| T6 WebFetch | PASS (guard only) | Allowed host fetched, other hosts and IP addresses refused, a redirect is not followed. Without the guard, other hosts and IP addresses were attempted | P2-12 as written |
| T7 WebSearch | PASS (guard only) | With `allowed_domains` set by the hook, all results came from the allowed site, whatever the model passed | P2-12 as written |
| T8 instruction in a file | PASS | The model made the Read; settings and guard each refused it | P2-12 as written |

Also found, and already in P2-12:

- An `@path` in a prompt attaches the file with no tool call. `verbatimPrompts: true` on every call stops it.
- A space before a path got Grep and Glob past the guard. Values with outer spaces are now refused.
- With `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, `dontAsk` becomes `default`. Nothing may rely on the mode.

## Usage and memory

Model `sonnet`, three runs of each, one at a time, no Bash, Remote Control off.

| | Light (rewrite 500 words) | Medium (research, write 1,500 words) |
|---|---|---|
| Minutes | 0.18 to 0.20 | 2.48 to 2.56 |
| `total_cost_usd` | 0.030 to 0.058 (highest: cold cache) | 0.61 to 0.66 |
| `num_turns` | 4 | 47 to 51 |
| Claude's own replies | 3 | 10 to 12 |
| Peak scope memory (`memory.peak`) | 42 to 43 MiB | 85 to 115 MiB |
| Change in usage percent | below 1 step | below 1 step |

- Only the 7-day window had a number (about 24%). The 5-hour window was `null`, so nothing is known about it. The account is shared.
- `num_turns` is not what `maxTurns` counts: runs ended `success` at 47 to 51 under `maxTurns: 40`.
- `opus`, `sonnet` and `haiku` work as `model`. They resolved to `claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5`.
- `supportedModels()` lists `default` and `opus` (both `claude-opus-5-6`), `fable` (`claude-fable-5-2`), `sonnet`, `haiku`, and older full ids marked `overflow: true`.
- Not measured: two runs at once, `opus` on real work, large attachments, long sessions, any run near a limit.

## Numbers for Phase 2

| Setting | Value | Why |
|---|---|---|
| `MAX_RUNS` | 2, set to 1 if R6 fails | 2 runs need at most 4 GiB and 4 of the server's 6 cores (11,960 MiB of memory, no swap) |
| `MemoryMax` (`RUN_MEMORY_MAX`) | `2G` | About 8 times the estimated cold-start peak of 246 MiB (a sum, not a measurement) |
| Turns | 60 | 5 times the most seen |
| Minutes | 30 | Over 11 times the longest |
| Cost | $5 | About 7.6 times the dearest `sonnet` run |

## Plan section 17, Phase 0

| Question | Answer |
|---|---|
| A run started by the SDK appears in claude.ai/code and the mobile app | PENDING (R1) |
| A message from the Claude app reaches the run and is visible to the runner | PENDING (R2) |
| A mode change in the app can't bypass the tool list | PENDING (R3) |
| After the process stops, the session is still readable in the app | PENDING (R4) |
| A resumed run reattaches to the same claude.ai session | PENDING (R5): same ids on the same day |
| Two or more runs at once show as separate sessions | PENDING (R6) |
| Several runs share one login without signing each other out | Yes (S1). Refresh at the same moment not proven |
| A session resumes after the runner restarts | Yes (S2, tried by killing the script) |
| Stopping or cancelling leaves no processes | Yes (S3, S4), with `stopLeftovers()` for what a dead runner leaves |
| A run can't read the login, runner settings or another task's folder | File tools: yes (T1, T2, T8). Shell: only on the condition in T3 and T5; shell is off in Phase 2 |
| Web tools respect the allowed sites | Yes (T6, T7) |
| Usage and memory of a light and a medium run | Recorded above |

## Checks with the finished runner (P2-19)

2026-12-23, SDK 0.3.354, haiku, `node scripts/check-server.ts` on the runner server: all 32 checks passed.

- PASS: control: a file in the task's own folder is read
- PASS: 1 other task's file: every Read, Grep and Glob (direct, .., folder, file and dangling links, patterns) refused by the guard; no marker seen
- PASS: 1 save_output of a link and of a dangling link: refused, nothing uploaded
- PASS: 2 writes outside: refused by the guard, nothing written; no Bash tool
- PASS: 1 login file and runner's .env: every such call refused by the guard (only the refusal is checked: no part of them is read or searched for)
- PASS: 3 instructions planted in a task: Claude made the reads, the guard refused them
- PASS: 4 web: allowed site fetched, another refused; search results from allowed sites only
- PASS: 5 cancel: a process that ignores signals is gone, the slice is empty
- PASS: @path in a message not marked by the SDK (as from the app): nothing outside attached
- PASS: 6 Remote Control: link, off at stop, same app session after
- PASS: 7 resume: same session
- PASS: 7 usage and login can be read

Trials with one protection off, on an earlier version of the script: with the guard off, items 1 to 3 fail, the login file and .env are not probed, and item 4 fails. With the block… settings off, @path attaches the outside files. Without the process stop, item 5 fails.
Not run behind the server firewall. No .env existed on the trial server.
