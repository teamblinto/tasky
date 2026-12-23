# AI workflow: architecture and implementation plan

Status: proposal, written 2026-12-22. Nothing here is built yet.

Labels used in this document:

- **Verified**: read in source code or official documentation.
- **Proposed**: new design.
- **Unproven**: needs a trial in Phase 0 before we rely on it.

T3 Code paths and line numbers refer to `D:\blinto-ai\t3code` at commit `2d4fe89052`. The local checkout has since moved on, and `ClaudeAdapterV2.ts` is now `ClaudeAdapter.ts`. To read the cited version, use `git show 2d4fe89052:<path>`.

## Contents

1. [Summary](#1-summary)
2. [Decisions](#2-decisions)
3. [What exists today](#3-what-exists-today)
4. [System architecture](#4-system-architecture)
5. [Workflow model and default stages](#5-workflow-model-and-default-stages)
6. [Custom workflows and stage settings](#6-custom-workflows-and-stage-settings)
7. [Workflow lifecycle](#7-workflow-lifecycle)
8. [Claude Code orchestration](#8-claude-code-orchestration)
9. [Subscription sign-in and usage limits](#9-subscription-sign-in-and-usage-limits)
10. [Workspaces, processes and sessions](#10-workspaces-processes-and-sessions)
11. [Instructions and human approval](#11-instructions-and-human-approval)
12. [Live updates and session visibility](#12-live-updates-and-session-visibility)
13. [Database and API changes](#13-database-and-api-changes)
14. [Security](#14-security)
15. [Failures, retries and recovery](#15-failures-retries-and-recovery)
16. [T3 Code reuse](#16-t3-code-reuse)
17. [Roadmap](#17-roadmap)
18. [Infrastructure and cost](#18-infrastructure-and-cost)
19. [Risks and what was not checked](#19-risks-and-what-was-not-checked)

---

## 1. Summary

Add a third project view, **Workflow**, beside List and Board. Each project has its own ordered stages. A stage can be manual or run by AI, with its own instruction and optional human approval.

- **Stages are the project's existing statuses.** AI settings and run history go in new tables.
- **Claude Code runs on a separate VPS**, started by a small runner service through the Claude Agent SDK. As in T3 Code, everything runs as one system user, with a folder per task.
- **The runner calls out to Tasky for work.** It opens no inbound port.
- **Tasky's Postgres is the only source of truth** for runs, approvals and history.
- **Claude Code signs in with our Claude subscription**, not an API key.
- **Each run also appears live in the Claude app** through Remote Control. The SDK supports this, but the call is undocumented, so Phase 0 tests it first (section 12).

---

## 2. Decisions

| # | Decision | Answer |
|---|---|---|
| 1 | Seeing sessions in the Claude app | Important. Remote Control is the first choice, and Phase 0 tests it before anything else |
| 2 | Stages also appear as Board columns | Yes. Stages are statuses |
| 3 | Guests may start AI runs | No |
| 4 | How runs are separated on the server | One system user with folders, as in T3 Code |

---

## 3. What exists today

All **verified** in Tasky's code.

| Area | Today | Effect on this plan |
|---|---|---|
| Statuses | Each project can have its own ordered list with stable ids; it inherits from folder, space or workspace otherwise ([lib/tasks.ts](../lib/tasks.ts)) | Ready to use as stages |
| Status templates | Built-in and saved templates for status lists, in progress in the working tree on 2026-12-22 | The default workflow can be one more built-in template |
| Fixed ends | To Do is always first, Complete always last | Matches the workflow requirement |
| Completion | Repeats, sprints and reports depend on `status === "done"` | Another reason not to add a second stage field |
| Status changes | Most go through `taskUpdate` ([server/tasks.ts](../server/tasks.ts)); some paths bypass it | Each path needs an explicit rule (section 7) |
| Views | `"list"` or `"board"`, saved per person and page type ([ui/tasks/ViewSwitch.tsx](../ui/tasks/ViewSwitch.tsx)) | Add `"workflow"`, on project pages only |
| Mutations | One route, strict validation, one transaction, events after commit ([server/mutation.ts](../server/mutation.ts)) | Follow the same pattern |
| Live updates | Server-sent events carrying ids only, with no replay ([server/sse.ts](../server/sse.ts)) | Run events need their own paged read |
| Background work | A 60-second ticker, plus a leased queue for push ([server/pushSend.ts](../server/pushSend.ts)) | The push queue is the model for runs |
| MCP server | 83 tools; needs a person's Google sign-in and grants their full access | Not suitable for the runner |
| AI identity | No bot user; a missing author shows as "Former member" | Needs an explicit AI marker |
| Hosting | One app container (1 GB), Postgres and file storage on one Docker host ([docs/deploy.md](deploy.md)) | The runner goes on another server |

`docs/architecture.md` says there is no separate worker process. This plan changes that, so record it in `docs/differences.md` when work starts.

---

## 4. System architecture

```
Browser ──HTTPS / SSE──> Tasky VPS (existing)
                         Next app + Postgres + file bucket
                         workflow rules, run queue, approvals, history
                                ▲
                                │ outbound HTTPS only: claim, events, finish
                                │
                         Runner VPS (new)
                         one system user: tasky
                         ├─ runner service: Agent SDK, hooks, Tasky tools, git
                         └─ one Claude Code process per run, in its task folder
```

| Component | Responsibility | Must not |
|---|---|---|
| Tasky | Decides what runs, who may approve and where a task goes next | Hold the Claude credential |
| Runner | Claims runs, starts Claude Code, forwards events, moves files, handles git | Make workflow decisions |
| Claude Code process | Does the work of one stage, in one task folder | Change a task's status or approve a run |

The runner polls every 2 seconds. This is simple, needs no inbound port and survives Tasky's deploy gaps.

The runner lives in this repository under `runner/`, with its own `package.json`. It runs as a systemd service on the VPS, not in Docker. It shares the request schemas but adds nothing to Tasky's image.

### Approaches compared

| Approach | For | Against | Verdict |
|---|---|---|---|
| **Agent SDK runner with Remote Control on** | Full control of events, approvals and cancel in Tasky, and the same session live in the Claude app | We build the runner; the SDK's Remote Control call is undocumented | **Recommended** |
| Headless T3 Code | Works now; has an API for outside agents | Its MCP API can't approve permission requests; approvals expire on restart; SQLite becomes a second source of truth; the code changes very fast | Reference only |
| [Self-hosted environments](https://code.claude.com/docs/en/self-hosted-environments) | Real claude.ai sessions on our VPS | Beta, Team and Enterprise only; sign-in at least every 30 days; no documented event stream | Fallback |
| [Remote Control server](https://code.claude.com/docs/en/remote-control) alone (`claude remote-control`) | Documented; sessions live in the Claude app | Sessions are started from the Claude app, not by a script; no result, cost or event data for Tasky | Not enough alone |
| Claude Managed Agents | Hosted agent loop | Not Claude Code | Doesn't meet the requirement |

---

## 5. Workflow model and default stages

**Proposed:** a stage is an entry in the project's status list, plus one settings row.

A fully separate stage field was rejected. A task's position would live in two places and need syncing across every path that changes a status.

The AI settings can't go inside the status list itself. Its validation is strict, unknown keys are removed on save, and the instructions would be sent to every browser with each page load.

### Default workflow

| Stage | Status id | Mode | Approval | Generic instruction |
|---|---|---|---|---|
| To Do | `todo` | Manual | – | – |
| Plan | new | AI | After | Restate the goal. List the steps, assumptions and what "finished" means |
| In Progress | `progress` | AI | None | Do the work in the approved plan. Save the outputs |
| In Review | `review` | AI | After | Check the outputs against the goal. Fix small problems and list the rest |
| Blocked | `blocked` | Off path | – | – |
| Complete | `done` | Final | – | – |

These instructions work for software, design, content, SEO and product work, because they name no specific discipline.

**Why "off path" exists:** Blocked sits between In Review and Complete. A simple "next status" rule would send finished work to Blocked. The next stage is always the next one that is not off path.

---

## 6. Custom workflows and stage settings

Reuse the status editor ([ui/places/StatusEditorDialog.tsx](../ui/places/StatusEditorDialog.tsx)), which already handles create, rename, reorder and remove. Add these settings per stage:

| Setting | Options |
|---|---|
| Mode | AI, manual, off path |
| Instruction | Plain text |
| Approval | Before starting, after finishing, both, none |
| Model | Project default, or a specific model |
| Limits | Optional turn, time and estimated-cost limits |

Settings per project:

- General instruction, used in every AI stage
- Default model
- Daily run limit
- Shell access (off by default)
- Network access: open web (default) or restricted
- Repository URL (Phase 3)

Rules:

- Turning on a workflow gives the project its own status list. Otherwise edits would change every project sharing the parent's list.
- Turning it on starts nothing. Only a later move triggers a run.
- Renaming or reordering keeps tasks in place.
- Removing a stage cancels its runs and sends its tasks to To Do, as today.
- Only people who can edit statuses today (owners and managers) can edit workflows.
- Status templates carry the stages only. "Copy workflow from another project" also copies the AI settings.
- Applying a status template to a project with a workflow follows the same rule as removing stages: runs in removed stages are cancelled.

---

## 7. Workflow lifecycle

```
enter AI stage → queued → running ─┬→ succeeded → next stage
                   ▲               ├→ awaiting_input ─── answer ──────────┐
                   │               ├→ awaiting_approval                   │
                   │               │     ├─ approve → next stage          │
                   │               │     └─ request changes ──────────────┤
                   │               └→ failed / canceled                   │
                   └──────────────────────────────────────────────────────┘

approval before the stage: awaiting_start → approve → queued
```

1. A new task goes to To Do.
2. Someone moves it to Plan. The status change and the queued run are saved in one transaction.
3. The runner claims the run, prepares the task folder and starts Claude Code.
4. Claude returns a structured result: `completed`, `needs_input` or `failed`, with a summary.
5. Tasky checks that the task is still in that stage, then applies the approval rule.
6. The task advances until it reaches an approval, a manual stage or Complete.

### Rules for every way a status can change

| Path | Behaviour |
|---|---|
| Create, update or move into an AI stage | Start a run |
| A guest does the same | Create the run as `awaiting_start`, for a member to approve |
| Person moves a task with an active run | Ask for confirmation, then cancel the run |
| Status deleted (`statuses.set`) | Cancel the run |
| Project or folder moved or deleted (`remapStatuses` in [server/places.ts](../server/places.ts)) | Cancel the run |
| Task deleted | Cancel the run |
| Task restored from Trash | No run |
| Repeating task reopens or copies | No run |
| Subtask enters an AI stage | No run in v1; the parent's run covers its subtasks |

`statuses.set` and `remapStatuses` bypass `taskUpdate`, so they need their own calls.

When the AI advances a task, Tasky re-checks that the person who started the run is still active and can still open the project. If not, the run waits for approval.

---

## 8. Claude Code orchestration

- **Engine:** `@anthropic-ai/claude-agent-sdk`, pinned to one version (0.3.354 at the time of writing). It starts the real Claude Code binary.
- **Process start:** through the SDK's `spawnClaudeCodeProcess` option, using T3 Code's launcher (section 10).
- **Permissions:** `dontAsk` with an explicit tool list. Anything not listed is refused, so nothing waits on a prompt nobody sees. A `PreToolUse` hook in the runner enforces the same list, because someone in the Claude app could switch the permission mode. The hook also refuses any file path outside the task folder.
- **Limits on every run:** `maxTurns`, `maxBudgetUsd` (an estimate, used as a size limit) and a wall-clock limit.
- **Result:** a JSON schema through `outputFormat`, with outcome, summary, questions and output files.
- **Remote Control:** turned on for every run with the SDK's `enableRemoteControl` (section 12).
- **Settings files:** load none by default. Load `project` settings only for software projects, so the repository's `CLAUDE.md` applies.

### Tools Claude can use

| Group | Tools | When |
|---|---|---|
| Files | Read, Write, Edit, Glob, Grep, limited to the task folder | Always |
| Tasky | `get_task`, `list_comments`, `read_attachment`, `post_progress`, `save_output` | Always |
| Web | WebSearch, WebFetch | Per project |
| Shell | Bash | Per project, off by default |

The Tasky tools are served by the runner through the SDK, so Claude never receives a Tasky token. There is deliberately no tool to approve a run or change a status.

---

## 9. Subscription sign-in and usage limits

The runner uses Claude Code with our subscription sign-in. T3 Code already drives Claude Code this way: through the Agent SDK, with the machine's own Claude login. Usage [counts toward the plan's limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-plan).

### Credential handling

Remote Control needs a normal Claude login. It rejects tokens from `claude setup-token`.

- Sign in once on the runner VPS with `claude auth login`. Every run uses this one login, as in T3 Code.
- **Sign in with the account whose Claude app should show the runs.** Sessions appear only in that account.
- Tasky never sees, stores or asks for the login.
- A login expires and using Claude doesn't extend it. Plan to sign in again about every 30 days. The runner reads the end date from `claude auth status` and warns the owner 7 days before.
- Refuse to start if `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or a custom `ANTHROPIC_BASE_URL` is set. They bypass the subscription or turn off Remote Control.

### Working within the allowance

The subscription's usage limit is the real limit, not the server. It is shared with everything else the same account does in Claude.

- Start with 2 runs at once.
- Save the usage status and reset time that the SDK reports, and show them in Tasky.
- Stop claiming new runs at about 85% usage, so running work can finish.
- At the limit, runs show "Waiting for Claude limit, resumes at 14:00" and restart automatically. This doesn't count as a failed attempt.
- Claim by task priority, then by age. Tasky already has a priority field, so no new "urgent" setting is needed.
- Limit runs per project per day, so one project can't use the whole allowance.

---

## 10. Workspaces, processes and sessions

The runner and every Claude Code process run as one system user, `tasky`, with a folder per task. This is T3 Code's model.

```
/home/tasky/
  .claude/                      Claude login and session files, shared by all runs
  runner/                       runner service and its settings
  projects/<projectId>/
    repo.git/                   shared repository (Phase 3)
    tasks/<taskId>/             task folder, kept through all stages
      inputs/                   task attachments
      outputs/                  files Claude wants to deliver
```

### Workspaces

- **Any project type:** projects without a repository use a plain folder.
- **Software projects:** a git worktree per task, as in T3 Code. The runner commits and pushes, with git hooks turned off.
- **Fixed path:** a task's folder never moves, because Claude ties sessions to their folder.
- **Cleanup:** remove a task's folder 30 days after it is completed or deleted, unless it has unpushed work.

### Processes

- The runner is a systemd user service. It restarts by itself and starts with the server.
- Each run gets its own process group and systemd scope. This lets the runner limit its memory and process count, and stop everything it started.
- When the runner starts, it stops any processes left from before.
- The runner updates by finishing or pausing current runs, then restarting.

### Sessions

- **A new Claude session for each stage.** It receives the task, comments, earlier stage summaries and the files. This limits context size and keeps the review independent.
- **Resuming:** answers, change requests and retries continue the same session.
- **Retention:** Claude deletes sessions after 30 days by default, so raise `cleanupPeriodDays`. If a session is missing, start a new one from the saved summaries.
- **Memory:** turn off Claude's automatic memory (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), so notes from one project don't reach another.

### Keeping projects apart

Folders organise the work; the system user can read all of them. These rules keep each run in its own folder:

| Rule | Covers |
|---|---|
| The runner's hook refuses file paths outside the task folder, after resolving links | Read, Write, Edit, Glob, Grep |
| Claude Code's shell sandbox can read and write only the task folder, and read the project's repository | Bash |
| Shell is off unless the project needs it | Bash |

The sandbox uses `bubblewrap`, which must be installed. Set `failIfUnavailable: true` and `allowUnsandboxedCommands: false`, so commands never run without it.

If stronger separation is needed later, only the process launcher has to change.

---

## 11. Instructions and human approval

**Prompt order:** Tasky's fixed rules, project instruction, stage instruction, then the task content marked as untrusted data.

Each run stores the instruction and settings it used, so later edits don't change history.

| Checkpoint | How it works | Phase |
|---|---|---|
| Before a stage | The run waits in `awaiting_start` | 2 |
| After a stage | Approve, request changes, or stop | 2 |
| Claude has a question | It returns `needs_input`; the answer resumes the session | 2 |
| Before one risky tool, such as publishing | The SDK's [`defer` decision](https://code.claude.com/docs/en/hooks) ends the process and resumes after approval | 4 |

The first three hold no process open, so a person can take days to answer.

`defer` has no timeout beyond session retention, but only one call can wait at a time. Resuming it through an SDK hook needs SDK 0.3.339 or later.

Approval rules:

- Members, managers and owners who can open the project may decide. Guests may not.
- Access is checked again at the moment of the decision.
- A conditional update means two clicks can't both count.
- Approval requests appear in the Inbox and as push notifications.

---

## 12. Live updates and session visibility

### In Tasky

1. The runner sends batches of events about once a second.
2. Tasky saves them and sends an id-only `run` ping, at most one per second per run.
3. An open run panel fetches `events?after=<seq>`.

This keeps Tasky's rule that live events never carry content.

**Deployment order matters.** Handle `run` in [lib/live.ts](../lib/live.ts) one release before sending any. Unknown event types make every open tab reload the full workspace.

- **Cards** show the run state. State changes also send the normal `task` event, so cards update through the existing path.
- **The run panel** shows messages, summarised thinking, tool activity, files, usage and Cancel.
- **Comments and activity** by the AI are labelled as AI and name the person who started the run.

### In the Claude app

**Can we use Remote Control? Yes, through the Agent SDK.** The runner keeps its own control of the session and turns Remote Control on for it.

What supports this:

- **Verified:** the SDK has an `enableRemoteControl` call that takes a name and returns the claude.ai session id. It also has options to keep the session after exit and to reattach to it.
- **Verified:** the [SDK changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md) lists fixes for "SDK-hosted Remote Control sessions" (0.3.181, 0.3.200, 0.3.336).
- **Not documented:** the call is missing from the SDK's published types and docs, so it can change without notice.

How it works:

1. The runner starts the session, then turns Remote Control on with a name such as `Homepage copy · Plan`.
2. Tasky stores the claude.ai session id and shows **Open in Claude** on the run.
3. In the Claude app you can follow the run and send messages while it is working.
4. Those messages reach the same session, so they also appear in Tasky's run history.
5. When the stage ends or waits for approval, the process stops and the session goes offline in the Claude app.
6. Resuming the stage reattaches to the same claude.ai session.

Rules:

- **Tasky stays in charge of the workflow.** Stage approvals happen only in Tasky. A message in the Claude app can guide the work, but can't approve a stage or move a task.
- **Remote Control is best effort.** If it fails to connect, the run continues and Tasky shows "Not available in the Claude app".
- **Who can see it:** only the account the runner is signed in with. Everyone else follows the run in Tasky.
- **Data:** while Remote Control is connected, Anthropic stores the session transcript.

If the Phase 0 test fails, try these in order:

| Fallback | Trade-off |
|---|---|
| SDK `bridge` module: the runner forwards messages to claude.ai itself | More code, and marked alpha |
| Interactive `claude --remote-control` in a `tmux` terminal, with hooks reporting to Tasky | Uses a documented flag, but Tasky loses structured results and clean cancel. There are open bug reports about running it without a terminal |
| Self-hosted environments (beta) | Documented and scriptable, but no event stream |

Phase 4 also adds `list_runs` and `get_run` to Tasky's MCP server, so anyone who connects Tasky to Claude can read run history.

---

## 13. Database and API changes

### New tables

| Table | Main columns |
|---|---|
| `project_workflows` | project_id (key), workspace_id, enabled, instruction, model, daily_run_limit, shell, network, repo_url |
| `workflow_stages` | (project_id, status_id) key, mode, instruction, approve_before, approve_after, model, limits |
| `ai_runs` | id, workspace_id, project_id, task_id, status_id, state, started_by, config, session_id, remote_session_id, attempt, lease_token, lease_until, next_at, wait_reason, result, error, usage, timestamps |
| `ai_run_events` | (run_id, seq) key, kind, payload, created_at |
| `ai_run_requests` | id, run_id, kind (start, result, input, tool), payload, state, decided_by, decided_at, response |
| `ai_runner_status` | one row: last_seen, version, sign-in state, usage by window, reset times |

Also add a nullable `run_id` to `comments`, `activity` and `files`, and an `ai` value to the audit `via` list.

Only one run can be active per task:

```sql
CREATE UNIQUE INDEX ai_runs_one_active_per_task ON ai_runs (task_id)
WHERE state IN ('awaiting_start', 'queued', 'running', 'awaiting_input', 'awaiting_approval');
```

### App mutations and reads

| Name | Who |
|---|---|
| `workflow.save` (statuses and stage settings together) | Owners and managers of the project |
| `run.start`, `run.cancel` | Members and above with project access |
| `run.decide` (approve, request changes, stop, answer) | Members and above with project access |
| `GET /api/w/:ws/runs/:id` | Anyone with project access; guests see state and results only |
| `GET /api/w/:ws/runs/:id/events?after=` | Members and above with project access |

### Runner endpoints

These use the runner's service token. Add them to the exempt list in [tests/unit/mutations.test.ts](../tests/unit/mutations.test.ts).

| Endpoint | Purpose |
|---|---|
| `POST /api/runner/claim` | Lease the next run; also reports runner health and usage |
| `POST /api/runner/runs/:id/events` | Save events and renew the lease; the reply can say "cancel" |
| `POST /api/runner/runs/:id/finish` | Submit the result |
| `GET /api/runner/runs/:id/task` | Task, comments and earlier summaries |
| `GET` and `POST /api/runner/runs/:id/files` | Read attachments, save outputs |

Every call for a run must carry its current lease token.

### Main code changes

| File | Change |
|---|---|
| [db/schema.ts](../db/schema.ts) and a migration | New tables and columns |
| `server/runs.ts` (new) | Run rules, queue, decisions |
| [server/tasks.ts](../server/tasks.ts) | Move the status logic of `taskUpdate` into a shared function, so AI moves follow the same rules; call the run trigger |
| [server/places.ts](../server/places.ts) | Cancel runs when statuses are reset |
| [server/policy.ts](../server/policy.ts) | Who may start, cancel and decide |
| [server/notify.ts](../server/notify.ts) | Approval notifications; let AI notifications reach the person who started the run |
| [server/events.ts](../server/events.ts), [lib/live.ts](../lib/live.ts) | The `run` event |
| [server/snapshot.ts](../server/snapshot.ts) | Whether a workflow is on, stage modes, and each task's run state. Not the instructions |
| [ui/tasks/ViewSwitch.tsx](../ui/tasks/ViewSwitch.tsx), [ui/tasks/MyTasksView.tsx](../ui/tasks/MyTasksView.tsx) | The third view |
| [server/jobs/runner.ts](../server/jobs/runner.ts) | Requeue expired leases, delete old events |

The view choice is saved per page type, not per project. A project without a workflow shows a setup screen to managers and falls back to Board for others.

---

## 14. Security

### The Claude login

The login file belongs to the same system user that runs Claude's commands, so these rules protect it:

- **Shell access is off by default.** Content, SEO and planning projects don't need it.
- **Where shell is on,** the sandbox hides `~/.claude`, the runner's settings and other projects' folders.
- **Also set** `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, which removes credentials from the commands Claude runs.
- **File tools** can't open anything outside the task folder.
- **Shell and open web access can't both be on** for the same project.
- **The runner removes the login's token values** from all events, summaries and files.

Claude Code's documentation says the shell sandbox is not a complete security boundary. Phase 0 therefore tests it before any project gets shell access.

### Everything else

| Area | Rule |
|---|---|
| Runner token | Stored as a hash in Tasky, can be rotated, and works only for runs the runner currently holds |
| System user | `tasky` is not root, has no `sudo` and is not in the `docker` group. The VPS runs nothing else |
| Processes | Memory, CPU and process limits per run; environment built from a short allowed list |
| Network | Web access is open by default; "Restricted" limits it to an allowlist of sites. Shell access uses an allowlist. The server's firewall blocks private addresses for the `tasky` user |
| Prompt injection | Assume it will happen. A run's tools are limited to its own task, and it can't approve itself |
| Git | The runner clones, commits and pushes. Git credentials are passed only to those commands and are hidden from Claude's shell |
| Repository URLs | Checked against an allowlist on the runner |
| Output files | Existing upload rules stay ([lib/files.ts](../lib/files.ts)). They refuse `.html`, `.js` and `.svg`, so code goes to git and other web files are zipped |
| Guests | Can't start runs, decide or see raw tool output |
| Logs | Ids, status and timing only, as [docs/security.md](security.md) requires |

---

## 15. Failures, retries and recovery

| Problem | Response |
|---|---|
| Runner or VPS dies | The lease expires after 60 seconds, the run is requeued and the session resumes |
| An old runner reports late | Rejected, because its lease token no longer matches |
| Tasky is deploying | The runner stores events on disk and resends them; `(run_id, seq)` removes duplicates |
| Network error or overload | Up to 3 attempts with increasing delays |
| Usage limit | Wait until the reset time, then resume |
| Login expired or rejected | Stop claiming, keep runs queued and notify the owner to sign in again |
| Remote Control won't connect or drops | The run continues; retry the connection in the background |
| Turn, time or size limit reached | Fail with a clear reason and offer Retry. No automatic retry |
| Cancel | Interrupt, wait 10 seconds, then stop all of the run's processes |
| Processes left after a restart | Stopped when the runner starts |
| A run uses too much memory | Only that run is stopped; it fails with a clear reason |
| Session file missing | Start a new session from the saved summaries |

- A failed task stays in its stage with a Retry button.
- "Request changes" is limited to 5 rounds per stage.
- The workflow only moves forward automatically, so it can't loop.
- Resumed sessions report cumulative usage, so record only the difference.
- A retry can repeat an outside action. Tools that publish or send must always use approval.

---

## 16. T3 Code reuse

T3 Code is MIT licensed. Copied code must keep its copyright notice; its names and logos are not covered. Most modules depend heavily on the Effect library, so expect a few hundred adapted lines rather than whole modules.

The Agent SDK itself is not open source. Use it as a package and don't copy its code.

| T3 file | Use | What to take |
|---|---|---|
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` (lines 438–519) | Copy | Launching Claude Code in its own process group, which stops if the runner dies |
| `packages/shared/src/AgentScope.ts` (from line 118) | Copy | Building the systemd scope command |
| `apps/server/src/process/agentScope.ts` | Adapt | Stopping a run, clearing leftovers, detecting memory kills. T3 limits all agents together; add limits per run |
| `apps/server/src/cloud/bootService.ts` (lines 104–147) | Adapt | Settings for the systemd service |
| `apps/server/src/vcs/GitVcsDriverCore.ts` (from line 8775) | Reference | Creating worktrees safely |
| `apps/server/src/feedback/scrubFeedback.ts` | Copy | Patterns that remove secrets from text |
| `apps/server/src/provider/claudeUsageLimits.ts` | Adapt | Reading usage windows and reset times |
| `apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts` (line 18) | Adapt | Resuming when a limit resets, without retry loops |
| `ClaudeAdapterV2.ts` (lines 5436, 5643) | Adapt | Classifying results and failures |
| Same file (lines 2706, 4445) | Adapt | Query options; tool labels for the run panel |
| Same file (line 16390) | Adapt | Detecting a missing session |
| `apps/server/src/orchestration-v2/EventSink.ts` (line 805) | Adapt | State, events and queued work in one transaction |
| `apps/server/src/orchestration-v2/ProviderCommitBatch.ts` | Adapt | Event batch sizes and back-pressure |
| `apps/server/src/orchestration-v2/RestartContinuation.ts` | Adapt | When it is safe to resume |
| `apps/server/src/provider/ClaudeTurnTokenUsage.ts` | Adapt | Usage accounting |
| `packages/source-control-github/src/server/githubStackRebase.ts` (line 64) | Adapt | Passing git tokens without exposing them |
| Orchestrator, session manager, `workflows/` | Reference | Good ideas, tied to Effect and SQLite |
| Relay, pairing, terminal, SSH, Tailscale | Skip | Solve a different problem |

### Fixes worth inheriting

1. Use a new message UUID for every prompt. Claude silently skips ones it has seen.
2. Use `resume` when a session exists. Reusing `sessionId` fails.
3. A result marked `success` can still be a failure. Check `is_error`, `api_error_status` and `terminal_reason`.
4. Wait for MCP servers to connect when resuming.
5. Don't resume a normal session with an empty prompt. A deferred tool call is the exception.
6. Set our own time limits for startup and MCP connection. The SDK has none.
7. Remove inherited Claude session variables from the environment.
8. Run as a non-root user.
9. Enable lingering for the system user, or systemd stops its services when nobody is logged in.

### What T3 Code doesn't provide

No limit on file access between projects, no global limit on running agents, no approvals that survive a restart, and no claude.ai integration. This plan adds each of them.

---

## 17. Roadmap

Sizes are relative: S, M, L.

| Phase | Scope | Size | Depends on |
|---|---|---|---|
| 0. Prove the risky parts | Trials on a test VPS | S | – |
| 1. Workflow without AI | Tables, stage editor, third view, status rules | M | Design sign-off |
| 2. First useful release | Runner, plain-folder projects, approvals, live panel, Remote Control, usage limits | L | Phases 0 and 1 |
| 3. Software projects | Shell access, git, build tools | M | Phase 2, separation tests from Phase 0 |
| 4. Finer control | Approval for single tools, outside services, run history over MCP | M | Phase 2 |
| 5. Optional | Second runner | S | Phase 2 |

### Phase 0: prove the risky parts

Throwaway code only. Phase 2 starts when each question has an answer:

**First: the Claude app**

- [ ] A run started by the SDK appears in claude.ai/code and the mobile app
- [ ] A message sent from the Claude app reaches the run and is visible to the runner
- [ ] Changing the permission mode in the Claude app can't bypass the runner's tool list
- [ ] After the process stops, the session is still readable in the Claude app
- [ ] A resumed run reattaches to the same claude.ai session
- [ ] Two or more runs at once show as separate sessions

If the first item fails, test the fallbacks in section 12 before going further.

**Then: everything else**

- [ ] Several runs at once share one login without signing each other out
- [ ] A session resumes after the runner restarts
- [ ] Stopping the runner or cancelling a run leaves no processes behind
- [ ] A run can't read the login, the runner's settings or another task's folder, with file tools or shell
- [ ] Web tools respect the allowed sites
- [ ] Usage and memory taken by a light run and a medium run

### Phase 1: workflow without AI

- Tables, `workflow.save`, stage settings in the status editor, Workflow view.
- The rules in section 7, with database tests for each path.
- The `run` event handled by the browser, but not sent yet.

**Done when** a project can define its own stages and use the view, with every stage manual.

### Phase 2: first useful release

- Runner service, queue, leases, run panel, approvals, questions, cancel and retry.
- Remote Control on every run, with **Open in Claude**.
- Usage display, waiting for limits and daily run limits.
- File inputs and outputs. Shell stays off.
- Tests with a fake Claude process for each row in section 15.

**Done when** a content task goes from To Do to Complete with two approvals, and survives a runner restart partway through.

This phase already covers SEO, content, research and planning work.

### Phase 3: software projects

- Worktrees, commit and push; build tools installed on the server; allowlisted package registries.
- Shell access per project, only after the separation tests pass.

### Phase 4: finer control

- Approval for single tools through `defer`.
- Outside services, with approval required for anything that publishes or sends.
- `list_runs` and `get_run` in Tasky's MCP server.

### Fix before Phase 2

These gaps exist today:

- `main` deploys without waiting for tests.
- Database backups are only taken before migrations, and sit on the same disk as the database.

---

## 18. Infrastructure and cost

### Runner VPS

Anthropic suggests [1 GB RAM, 1 CPU and 5 GB disk per agent](https://code.claude.com/docs/en/agent-sdk/hosting) as a starting point. The rest are estimates.

| Server | Runs at once |
|---|---|
| **4 vCPU, 8 GB RAM, 100 GB SSD** | 2 to start, up to 3. **Recommended first** |
| 8 vCPU, 16 GB RAM, 200 GB SSD | 6 light, or about 4 with builds |

Use a recent Linux with systemd, Node 22, git and `bubblewrap`. Docker isn't needed. Turn on automatic security updates, allow SSH keys only, and back up the task folders daily.

### Tasky VPS

No upgrade needed at this scale. Run events add roughly 0.3 GB per 1,000 runs (estimate). Delete raw events after 30 days and keep summaries.

### Claude

Runs use the existing subscription. Phase 0 measures how much of its usage limit a light run and a medium run take.

---

## 19. Risks and what was not checked

| Risk | Reduction |
|---|---|
| An SDK update breaks Remote Control, because the call is undocumented | Pinned version; an automated check before each update; runs continue without it; fallbacks in section 12 |
| A run reads another project's files or the Claude login | Sections 10 and 14; shell off by default; separation tests before Phase 3 |
| Login expires and runs stop | Warning 7 days before; queued runs wait instead of failing |
| Allowance too small for the team | Measure in Phase 0; daily limits; priority order |
| Agent leaks task content through open web access | On by default (the owner's decision); choose "Restricted" for sensitive client work |
| The SDK changes quickly | Pin the version and test before updating |

**Left out on purpose:** branching workflows, templates that include AI settings, several runners, AI runs on subtasks and token-by-token streaming.

**Not checked:**

- No code was run and the live server was not inspected.
- Remote Control through the SDK was confirmed in its code and changelog, not by running it.
- The shell sandbox and credential scrubbing come from documentation and type definitions only.
- T3 Code's behaviour was read from source, not tested.
