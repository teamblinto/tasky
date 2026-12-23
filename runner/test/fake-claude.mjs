// Speaks Claude Code's line protocol, as far as the SDK needs it, and plays the
// scenario in FAKE_CLAUDE: a list of steps such as ["say", "Hello"]. What it was
// started with and what it was told goes to FAKE_LOG, one JSON value a line.
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const steps = JSON.parse(process.env.FAKE_CLAUDE);
const has = (name) => steps.some(([step]) => step === name);
const note = (value) => appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(value)}\n`);
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const session_id = option("resume") ?? process.argv[process.argv.indexOf("--resume") + 1 || Infinity] ?? randomUUID();

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const emit = (message) => send({ uuid: randomUUID(), session_id, ...message });
const reply = (request_id, response) => send({ type: "control_response", response: { subtype: "success", request_id, response } });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

note({ start: process.pid, args: process.argv.slice(2), session_id, cwd: process.cwd(), env: process.env });

const asked = new Map();
function ask(request) {
  const request_id = randomUUID();
  send({ type: "control_request", request_id, request });
  return new Promise((done) => asked.set(request_id, done));
}

let turns = 0;
const assistant = (content, more = {}) => emit({ type: "assistant", parent_tool_use_id: null, message: { id: `msg_${++turns}`, type: "message", role: "assistant", model: "fake", content, stop_reason: null, stop_sequence: null, usage: {} }, ...more });
const answer = (tool_use_id, text, is_error) => emit({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id, content: text, is_error }] } });

const usage = { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40, webSearchRequests: 0, costUSD: 0.5, contextWindow: 1, maxOutputTokens: 1 };
const result = (more) => emit({ type: "result", subtype: "success", is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 99, result: "", stop_reason: null, total_cost_usd: 0.5, usage: {}, modelUsage: { fake: usage }, permission_denials: [], ...more });
const failed = (more) => result({ subtype: "error_during_execution", is_error: true, errors: [], ...more });

let interrupted = false;
const play = {
  say: (text) => assistant([{ type: "text", text }]),
  think: (thinking) => assistant([{ type: "thinking", thinking, signature: "" }]),
  use: (id, name, input) => assistant([{ type: "tool_use", id, name, input }]),
  answer: (id, is_error = false) => answer(id, "ok", is_error),
  /** Calls one of Tasky's tools through the SDK. */
  async tasky(name, args) {
    const id = `toolu_${randomUUID()}`;
    assistant([{ type: "tool_use", id, name: `mcp__tasky__${name}`, input: args }]);
    const { mcp_response } = await ask({ subtype: "mcp_message", server_name: "tasky", message: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } } });
    note({ tool: name, answer: mcp_response.result });
    answer(id, mcp_response.result?.content ?? "", !!mcp_response.result?.isError);
  },
  /** A tool call that the hooks decide on. If it may, a command's script really runs, for `ms`; no hook tells its end. */
  async call(id, name, input, ms = 100) {
    assistant([{ type: "tool_use", id, name, input }]);
    const [{ hookCallbackIds }] = hooks.PreToolUse;
    const { hookSpecificOutput: { permissionDecision = "allow" } = {} } = await ask({ subtype: "hook_callback", callback_id: hookCallbackIds[0], tool_use_id: id, input: { hook_event_name: "PreToolUse", session_id, transcript_path: "/none", cwd: process.cwd(), tool_name: name, tool_input: input, tool_use_id: id } });
    note({ call: id, decision: permissionDecision });
    if (permissionDecision === "allow" && name === "Bash") {
      spawn("setsid", ["sh", "-c", input.command], { stdio: "ignore" });
      await sleep(ms);
    }
    answer(id, "ok", permissionDecision !== "allow");
  },
  /** The same, without waiting for the answer. */
  ask: (name, args) => void play.tasky(name, args),
  write: (path, text) => writeFileSync(path, text),
  refused: (error, text = "") => assistant([{ type: "text", text }], { error }),
  limit: (rate_limit_info) => emit({ type: "rate_limit_event", rate_limit_info }),
  retry: (error_status) => emit({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 1, error_status, error: "server_error" }),
  /** The state of the connection to the Claude app. */
  bridge: (state) => emit({ type: "system", subtype: "bridge_state", state }),
  /** What a person typed there. */
  human: (text, more = {}) => emit({ type: "user", parent_tool_use_id: null, message: { role: "user", content: text }, isReplay: true, ...more }),
  sleep,
  done: (structured_output = {}) => result({ structured_output: { outcome: "completed", summary: "All done.", questions: [], files: [], ...structured_output } }),
  result,
  failed,
  stderr: (text) => process.stderr.write(text),
  exit: (code) => process.stdout.write("", () => process.exit(code)),
  hang: () => new Promise(() => {}),
  // Flags, looked for with `has`.
  silent: () => {},
  /** The answers to Remote Control, one a call: "ok", "fail" or "silent". The last counts for all later ones. */
  remote: () => {},
  noTools: () => {},
  stubborn: () => {},
};

async function begin(message) {
  if (has("silent")) return;
  emit({ type: "system", subtype: "init", cwd: process.cwd(), tools: [], mcp_servers: [{ name: "tasky", status: has("noTools") ? "pending" : "connected" }], model: "fake", permissionMode: "dontAsk", slash_commands: [], output_style: "default", skills: [], plugins: [], apiKeySource: "none", claude_code_version: "0" });
  emit({ ...message, type: "user", isReplay: true });
  for (const [step, ...args] of steps) {
    if (interrupted) return;
    await play[step](...args);
  }
}

if (has("stubborn")) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
}

let hooks = {};
let begun = false;
let connects = 0;
createInterface({ input: process.stdin })
  .on("line", (text) => {
    const message = JSON.parse(text);
    if (message.type === "user") {
      note({ message: message.message.content });
      // Claude Code ends with this before it says anything else.
      const [only, more] = steps[0];
      if (only === "gone" && option("resume") !== undefined) {
        failed({ num_turns: 0, total_cost_usd: 0, modelUsage: {}, errors: [`No conversation found with session ID: ${session_id}`], startup_failure_reason: "resume_target_not_found", ...more });
        return process.stdout.write("", () => process.exit(1));
      }
      if (only === "gone") steps.shift();
      if (!begun) void begin(message);
      begun = true;
    }
    if (message.type === "control_response") {
      asked.get(message.response.request_id)?.(message.response.response);
      asked.delete(message.response.request_id);
    }
    if (message.type !== "control_request") return;
    const { request_id, request } = message;
    if (request.subtype === "interrupt") {
      note("interrupt");
      if (has("stubborn")) return;
      interrupted = true;
      reply(request_id, { still_queued: [] });
      failed({ terminal_reason: "aborted_streaming" });
    } else if (request.subtype === "initialize") {
      hooks = request.hooks ?? {};
      note({ instructions: request.appendSystemPrompt });
      reply(request_id, { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [], account: {}, hook_on_failure_supported: true, hooks_applied: true, settings_applied: true });
    } else if (request.subtype === "mcp_status") {
      reply(request_id, { mcpServers: [{ name: "tasky", status: has("noTools") ? "pending" : "connected" }] });
    } else if (request.subtype === "remote_control") {
      note({ remote: request });
      const answers = steps.find(([step]) => step === "remote")?.slice(1) ?? ["ok"];
      const how = answers[Math.min(connects++, answers.length - 1)];
      const id = request.reattach_session_id ?? `cse_${connects}`;
      if (how === "ok") reply(request_id, { session_url: `https://claude.ai/code/${id.replace("cse_", "session_")}`, bridge_session_id: id, keeps_session_on_exit: true });
      if (how === "fail") send({ type: "control_response", response: { subtype: "error", request_id, error: "no connection from /home/x" } });
    } else {
      reply(request_id, {});
    }
  })
  .on("close", () => {
    note("stdin closed");
    if (!has("stubborn")) process.exit(0);
  });
