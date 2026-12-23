import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createSdkMcpServer, type HookCallback, type Options, type SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunJob } from "../../lib/runner.ts";
import { queryOptions, RESULT_SCHEMA, resultSchema, TASKY_TOOLS } from "../src/claude.ts";
import { createGate } from "../src/guard.ts";
import { claudeEnv } from "../src/launch.ts";
import { instructions } from "../src/prompt.ts";

let dir: string;
beforeAll(() => void (dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-claude-")))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const job = (o: { network?: "restricted" | "open"; sessionId?: string | null } = {}): RunJob => ({
  id: "r000000001", lease: "l", attempt: 1, nextSeq: 1, workspaceId: "w000000001", projectId: "p000000001", taskId: "t000000001", name: "n", sessionId: o.sessionId ?? null, remoteSessionId: null, used: { turns: 0, seconds: 0, usd: 0 },
  config: { stage: { id: "s1", name: "Plan" }, projectInstruction: "P", stageInstruction: "S", model: "haiku", limits: { turns: 7, minutes: 3, usd: 1.5 }, approveAfter: false, network: o.network ?? "restricted", shell: false },
  next: { kind: "start", text: "" },
});
const deps = (webDomains: string[] = ["example.com"]) => ({
  env: { PATH: "/usr/bin" },
  spawnClaudeCodeProcess: () => ({}) as SpawnedProcess,
  stderr: () => {},
  tasky: createSdkMcpServer({ name: "tasky", tools: [] }),
  webDomains,
});
const FILES = ["Read", "Write", "Edit", "Glob", "Grep"];
const MCP = ["get_task", "list_comments", "read_attachment", "post_progress", "save_output"].map((t) => `mcp__tasky__${t}`);

describe("queryOptions", () => {
  it("is exactly this for a new session", () => {
    const d = deps();
    const { hooks, ...options } = queryOptions(job(), dir, d);
    expect(options).toEqual({
      cwd: dir,
      env: { PATH: "/usr/bin" },
      spawnClaudeCodeProcess: d.spawnClaudeCodeProcess,
      stderr: d.stderr,
      permissionMode: "dontAsk",
      settingSources: [],
      strictMcpConfig: true,
      verbatimPrompts: true,
      tools: [...FILES, "WebSearch", "WebFetch"],
      allowedTools: [...FILES, "WebSearch", "WebFetch", ...MCP],
      mcpServers: { tasky: d.tasky },
      settings: { permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true, disableBypassPermissionsMode: "disable" }, cleanupPeriodDays: 365 },
      settingsDelivery: "initialize",
      model: "haiku",
      maxTurns: 7,
      maxBudgetUsd: 1.5,
      outputFormat: { type: "json_schema", schema: RESULT_SCHEMA },
      systemPrompt: { type: "preset", preset: "claude_code", append: instructions(job()), snapshot: false },
      extraArgs: { "replay-user-messages": null },
    });
    expect(hooks).toEqual({ PreToolUse: [{ onFailure: "block", hooks: [expect.any(Function)] }] });
    expect(TASKY_TOOLS.map((t) => `mcp__tasky__${t}`)).toEqual(MCP);
  });
  it("keeps every limit when it resumes, and waits for the Tasky tools", () => {
    const { resume, env, ...rest } = queryOptions(job({ sessionId: "abc" }), dir, deps());
    expect(resume).toBe("abc");
    expect(env).toEqual({ PATH: "/usr/bin", MCP_CONNECTION_NONBLOCKING: "0" });
    expect(rest).not.toHaveProperty("sessionId");
    expect(rest).toMatchObject({ verbatimPrompts: true, strictMcpConfig: true, settings: { permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true } }, hooks: { PreToolUse: [{ onFailure: "block" }] } });
  });
  it("has the web tools only where the network rule allows them", () => {
    const tools = (network: "restricted" | "open", domains: string[]) => {
      const o = queryOptions(job({ network }), dir, deps(domains));
      expect(o.allowedTools).toEqual([...(o.tools as string[]), ...MCP]);
      return o.tools;
    };
    expect(tools("restricted", [])).toEqual(FILES);
    expect(tools("open", [])).toEqual([...FILES, "WebSearch", "WebFetch"]);
  });
  it("asks for a result with every field", () => {
    expect(RESULT_SCHEMA).toEqual({
      type: "object",
      properties: { outcome: { type: "string", enum: ["completed", "needs_input", "failed"] }, summary: { type: "string" }, questions: { type: "array", items: { type: "string" } }, files: { type: "array", items: { type: "string" } } },
      required: ["outcome", "summary", "questions", "files"],
      additionalProperties: false,
    });
  });

  it("calls the guard with this folder, these tools and these domains", async () => {
    const call = async (o: ReturnType<typeof queryOptions>, tool_name: string, tool_input: object) => {
      const hook: HookCallback = o.hooks!.PreToolUse![0].hooks[0];
      const out = await hook({ hook_event_name: "PreToolUse", session_id: "s", transcript_path: "/x/s.jsonl", cwd: dir, tool_use_id: "t", tool_name, tool_input }, "t", { signal: new AbortController().signal });
      return "hookSpecificOutput" in out ? out.hookSpecificOutput : "passed";
    };
    const deny = expect.objectContaining({ permissionDecision: "deny" });
    const restricted = queryOptions(job(), dir, deps());
    expect(await call(restricted, "Read", { file_path: `${dir}/a.txt` })).toBe("passed");
    expect(await call(restricted, "Read", { file_path: "/etc/passwd" })).toEqual(deny);
    expect(await call(restricted, "Bash", { command: "ls" })).toEqual(deny);
    expect(await call(restricted, "WebFetch", { url: "https://example.org/", prompt: "" })).toEqual(deny);
    expect(await call(restricted, "WebSearch", { query: "x" })).toMatchObject({ updatedInput: { allowed_domains: ["example.com"] } });
    for (const t of MCP) expect(await call(restricted, t, {})).toBe("passed");
    expect(await call(restricted, "mcp__tasky__other", {})).toEqual(deny);
    expect(await call(queryOptions(job(), dir, deps([])), "WebSearch", { query: "x" })).toEqual(deny);
    const open = queryOptions(job({ network: "open" }), dir, deps([]));
    expect(await call(open, "WebFetch", { url: "https://example.org/", prompt: "" })).toBe("passed");
    expect(await call(open, "WebFetch", { url: "http://127.0.0.1/", prompt: "" })).toEqual(deny);
  });
});

describe("queryOptions in a repository", () => {
  const repoJob = (shell: boolean, step: "code" | "review" | null = "code"): RunJob => {
    const j = job({ network: "open" });
    return { ...j, config: { ...j.config, shell, repo: { url: "https://github.com/acme/app", step } } };
  };
  const repo = { gitDir: "/home/x/git/t000000001.git", agents: "Use tabs." };
  const gate = () => createGate(() => async () => {}, () => {});
  const omit = (options: Options, ...keys: (keyof Options)[]) => Object.fromEntries(Object.entries(options).filter(([key]) => !keys.includes(key as keyof Options))) as Options;

  it("is exactly this without a shell: other folders and another answer, the rest as ever", () => {
    const d = { ...deps(), repo };
    const j = repoJob(false);
    const { hooks, ...options } = queryOptions(j, dir, d);
    const before = omit(queryOptions(job({ network: "open" }), dir, d), "hooks");
    expect(options).toEqual({
      ...before,
      cwd: `${dir}/repo`,
      additionalDirectories: [`${dir}/outputs`, `${dir}/tmp`],
      settings: { ...(before.settings as object), permissions: { ...(before.settings as { permissions: object }).permissions, blockReadsExemptPaths: [`${dir}/inputs`] } },
      outputFormat: { type: "json_schema", schema: resultSchema("code") },
      systemPrompt: { type: "preset", preset: "claude_code", append: instructions(j, { dir, agents: "Use tabs." }), snapshot: false },
    });
    expect(hooks).toEqual({ PreToolUse: [{ onFailure: "block", hooks: [expect.any(Function)] }] });
  });

  it("adds exactly this for the shell", () => {
    const d = { ...deps(), repo };
    const { hooks, ...rest } = queryOptions(repoJob(true), dir, { ...d, gate: gate() });
    const options = omit(rest, "systemPrompt");
    const without = omit(queryOptions(repoJob(false), dir, d), "hooks", "systemPrompt");
    expect(options).toEqual({
      ...without,
      tools: [...(without.tools as string[]), "Bash"],
      // Not in allowedTools: only a sandboxed command is approved.
      allowedTools: without.allowedTools,
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        autoAllowBashIfSandboxed: true,
        filesystem: { allowWrite: [`${dir}/repo`, `${dir}/outputs`, `${dir}/tmp`], denyRead: [realpathSync(homedir()), "/run/user"], allowRead: [dir, repo.gitDir] },
        network: { allowedDomains: ["registry.npmjs.org"], strictAllowlist: true, allowAllUnixSockets: false },
      },
    });
    expect(options.allowedTools).not.toContain("Bash");
    const one = [{ hooks: [expect.any(Function)] }];
    expect(hooks).toEqual({ PreToolUse: [{ onFailure: "block", hooks: [expect.any(Function)] }], PostToolUse: one, PostToolUseFailure: one, PermissionDenied: one });
  });

  it("keeps commands from the folder of the sandbox's own temporary files", () => {
    const { sandbox } = queryOptions(repoJob(true), dir, { ...deps(), repo, gate: gate() });
    const { TMPDIR } = claudeEnv({}, dir, { gitDir: repo.gitDir, shell: true });
    for (const folder of sandbox!.filesystem!.allowWrite!) expect(path.relative(folder, TMPDIR!)).toMatch(/^\.\./);
  });

  it("gives no shell without a repository, and starts nothing where a part is missing", () => {
    const j = job();
    const options = omit(queryOptions({ ...j, config: { ...j.config, shell: true } }, dir, { ...deps(), gate: gate() }), "hooks");
    const before = omit(queryOptions(j, dir, deps()), "hooks");
    expect({ ...options, stderr: 0, spawnClaudeCodeProcess: 0, mcpServers: 0 }).toEqual({ ...before, stderr: 0, spawnClaudeCodeProcess: 0, mcpServers: 0 });
    expect(() => queryOptions(repoJob(false), dir, deps())).toThrow("repository");
    expect(() => queryOptions(repoJob(true), dir, { ...deps(), repo })).toThrow("shell");
  });

  it.each(["PostToolUse", "PostToolUseFailure", "PermissionDenied"] as const)("%s frees the gate", async (event) => {
    mkdirSync(path.join(dir, "repo"), { recursive: true });
    const { hooks } = queryOptions(repoJob(true), dir, { ...deps(), repo, gate: gate() });
    const call = (name: keyof NonNullable<typeof hooks>, tool_name: string, tool_input: object, id: string) =>
      (hooks![name]![0].hooks[0] as HookCallback)({ hook_event_name: name, session_id: "s", transcript_path: "/t", cwd: dir, tool_name, tool_input, tool_use_id: id } as never, id, { signal: new AbortController().signal });
    expect(await call("PreToolUse", "Bash", { command: "ls" }, "c")).toEqual({});
    expect(await call("PreToolUse", "Glob", { pattern: "*", path: dir }, "f")).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    await call(event, "Bash", {}, "c");
    expect(await call("PreToolUse", "Glob", { pattern: "*", path: dir }, "f")).toEqual({});
  });

  it("asks each step for its own answer", () => {
    const names = (step: "code" | "review" | null) => Object.keys(resultSchema(step).properties);
    expect([names("code"), names("review"), names(null)]).toEqual([["outcome", "summary", "files", "title"], ["outcome", "summary", "files", "review"], ["outcome", "summary", "files"]]);
    for (const step of ["code", "review", null] as const) {
      expect(resultSchema(step)).toMatchObject({ required: names(step), additionalProperties: false, properties: { outcome: { enum: ["completed", "blocked", "failed"] } } });
    }
  });
});
