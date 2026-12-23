import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSdkMcpServer, type HookCallback, type SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunJob } from "../../lib/runner.ts";
import { queryOptions, RESULT_SCHEMA, TASKY_TOOLS } from "../src/claude.ts";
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
