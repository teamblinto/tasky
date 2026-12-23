// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its ClaudeAdapterV2.ts, at 2d4fe89052.
//
// The options of a run's Claude session, new or resumed. Everything that limits
// a run is set here on every call: a resumed session keeps none of it.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { HookInput, McpSdkServerConfigWithInstance, Options, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import type { RepoStep, RunJob } from "../../lib/runner.ts";
import { guard, WRITABLE, type Gate, type GuardContext } from "./guard.ts";
import { instructions } from "./prompt.ts";

/** The tools of the `tasky` MCP server. A new one works only once it is here. */
export const TASKY_TOOLS = ["get_task", "list_comments", "read_attachment", "post_progress", "save_output"] as const;

const strings = { type: "array", items: { type: "string" } };
export const RESULT_SCHEMA = {
  type: "object",
  properties: { outcome: { type: "string", enum: ["completed", "needs_input", "failed"] }, summary: { type: "string" }, questions: strings, files: strings },
  required: ["outcome", "summary", "questions", "files"],
  additionalProperties: false,
};

/** The same for a run with a repository, which `repoAnswer` reads. */
export function resultSchema(step: RepoStep | null) {
  const properties = {
    ...{ outcome: { type: "string", enum: ["completed", "blocked", "failed"] }, summary: { type: "string" }, files: strings },
    ...(step === "code" && { title: { type: "string" } }),
    ...(step === "review" && { review: { type: "string", enum: ["ready", "changes"] } }),
  };
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

export type ClaudeDeps = {
  env: Record<string, string>;
  spawnClaudeCodeProcess: NonNullable<Options["spawnClaudeCodeProcess"]>;
  stderr: NonNullable<Options["stderr"]>;
  tasky: McpSdkServerConfigWithInstance;
  /** `WEB_ALLOWED_DOMAINS`, for "Restricted". */
  webDomains: string[];
  /** For a run with a repository. `agents`: the AGENTS.md of its `main`, or "". */
  repo?: { gitDir: string; agents: string };
  /** For a run with a shell. Its caller also releases the calls whose answer it reads: an interrupted one gets no hook. */
  gate?: Gate;
};

/** Whether the run has a shell: only with a repository, whatever the config says. */
export const hasShell = ({ config }: RunJob) => config.shell && !!config.repo;

/** `dir` is the task's folder. */
export function queryOptions(job: RunJob, dir: string, deps: ClaudeDeps): Options {
  const { config, sessionId } = job;
  const domains = config.network === "open" ? "any" : deps.webDomains;
  const tools = ["Read", "Write", "Edit", "Glob", "Grep", ...(domains === "any" || domains.length ? ["WebSearch", "WebFetch"] : [])];
  const allowed = [...tools, ...TASKY_TOOLS.map((name) => `mcp__tasky__${name}`)];
  const { repo, gate } = deps;
  if (config.repo && !repo) throw new Error("The run's repository is missing");
  const shell = hasShell(job) ? gate : undefined;
  if (hasShell(job) && !shell) throw new Error("The gate for the run's shell is missing");
  const [files, outputs, tmp] = WRITABLE.map((name) => path.join(dir, name));
  const ctx: GuardContext = { dir, tools: new Set([...allowed, ...(shell ? ["Bash"] : [])]), domains, ...(config.repo && { repo: files }) };
  const release = {
    hooks: [
      async (input: HookInput) => {
        if ("tool_use_id" in input && input.tool_use_id) shell?.release(input.tool_use_id);
        return {};
      },
    ],
  };

  return {
    // Not a further folder for inputs/: a command could then write there.
    ...(config.repo ? { cwd: files, additionalDirectories: [outputs, tmp] } : { cwd: dir }),
    // Resumed, Claude would otherwise start before the Tasky tools are there.
    env: { ...deps.env, ...(sessionId ? { MCP_CONNECTION_NONBLOCKING: "0" } : {}) },
    spawnClaudeCodeProcess: deps.spawnClaudeCodeProcess,
    stderr: deps.stderr,
    // Claude Code runs as "default" instead while it scrubs the environment of what it starts. It may
    // then ask someone in the Claude app for what isn't allowed. The guard refuses that all the same.
    permissionMode: "dontAsk",
    settingSources: [],
    strictMcpConfig: true,
    // Else an @path in a message attaches that file, with no tool call that the guard could refuse.
    verbatimPrompts: true,
    // `tools` is what there is, `allowedTools` what needs no permission. Bash is only in the first: `sandbox` approves what runs in it.
    tools: shell ? [...tools, "Bash"] : tools,
    allowedTools: allowed,
    mcpServers: { tasky: deps.tasky },
    // Without `onFailure` a hook that throws lets the call through.
    hooks: {
      PreToolUse: [{ onFailure: "block", hooks: [async (input) => (shell ? shell.check(input as PreToolUseHookInput, ctx) : guard(input as PreToolUseHookInput, ctx))] }],
      ...(shell && { PostToolUse: [release], PostToolUseFailure: [release], PermissionDenied: [release] }),
    },
    ...(shell && {
      sandbox: {
        ...{ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true },
        filesystem: { allowWrite: [files, outputs, tmp], denyRead: [realpathSync(homedir()), "/run/user"], allowRead: [dir, repo!.gitDir] },
        // Never a WebFetch(domain:…) rule in the settings: Claude Code would open that site to the shell too.
        network: { allowedDomains: ["registry.npmjs.org"], strictAllowlist: true, allowAllUnixSockets: false },
      },
    }),
    settings: {
      // `verbatimPrompts` marks only what is sent from here. These alone keep an @path that someone types in the Claude app in the folder.
      permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true, disableBypassPermissionsMode: "disable", ...(config.repo && { blockReadsExemptPaths: [path.join(dir, "inputs")] }) },
      cleanupPeriodDays: 365,
    },
    settingsDelivery: "initialize",
    model: config.model,
    maxTurns: config.limits.turns,
    maxBudgetUsd: config.limits.usd,
    outputFormat: { type: "json_schema", schema: config.repo ? resultSchema(config.repo.step) : RESULT_SCHEMA },
    // Recorded, the default, a resumed session would keep its first instructions: a retry after
    // someone corrected them would still follow the old ones.
    systemPrompt: { type: "preset", preset: "claude_code", append: instructions(job, repo && { dir, agents: repo.agents }), snapshot: false },
    // Never `sessionId` beside it.
    ...(sessionId ? { resume: sessionId } : {}),
    extraArgs: { "replay-user-messages": null },
  };
}
