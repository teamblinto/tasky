// Reads what Claude sends while a run works: makes events of what people may
// see, and keeps what the end of the run is judged by.
import { homedir } from "node:os";
import type { SDKAssistantMessageError, SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { toolLabel } from "./labels.ts";
import type { Outbox } from "./outbox.ts";
import type { NewEvent } from "./tasky.ts";

export type Reader = ReturnType<typeof createReader>;

/** `clean`: from `cleaner`. `own`: the UUID of the message that Claude is given here. */
export function createReader({ dir, clean, outbox, own }: { dir: string; clean: (text: string) => string; own: string | undefined; outbox: Pick<Outbox, "add" | "open" | "session"> }) {
  const state = {
    /** When the first and the last message came, by performance.now(). */
    began: undefined as number | undefined,
    last: 0,
    initialised: undefined as number | undefined,
    sessionId: undefined as string | undefined,
    /** Tasky's tools are there. */
    tools: false,
    /** The tool calls that have no answer yet. */
    open: new Set<string>(),
    /** Claude's own answers, the unit of `maxTurns`. A result's `num_turns` counts something else. */
    turns: 0,
    result: undefined as SDKResultMessage | undefined,
    refused: undefined as SDKAssistantMessageError | undefined,
    resetsAt: undefined as number | undefined,
    retrying: false,
  };
  /** Calls that make no event: `post_progress` makes one of its own. */
  const quiet = new Set<string>();
  let lastTurn = "";
  /** The people's messages that are known: Claude Code repeats them, ours too. */
  const heard = new Set<string | undefined>([own]);

  const say = (kind: "message" | "thinking" | "human", raw: string) => {
    const text = clean(raw);
    if (text.trim()) outbox.add({ kind, payload: { text } } satisfies NewEvent);
  };

  function assistant(message: Extract<SDKMessage, { type: "assistant" }>): void {
    // Subagents have no tool that starts them here.
    if (message.parent_tool_use_id) return;
    if (message.error) {
      // Written by Claude Code, not by Claude. It can hold the time a limit resets, which isn't for guests.
      state.refused = message.error;
      return;
    }
    state.refused = state.resetsAt = undefined;
    state.retrying = false;
    outbox.open();
    // One answer comes as a message for each of its parts.
    if (message.message.id !== lastTurn) state.turns++;
    lastTurn = message.message.id;
    for (const block of message.message.content) {
      if (block.type === "text") say("message", block.text);
      if (block.type === "thinking") say("thinking", block.thinking);
      if (block.type !== "tool_use") continue;
      state.open.add(block.id);
      if (block.name.startsWith("mcp__tasky__")) state.tools = true;
      if (block.name === "mcp__tasky__post_progress") {
        quiet.add(block.id);
        continue;
      }
      const { label, detail } = toolLabel(block.name, block.input, dir);
      outbox.add({ kind: "tool", payload: { toolId: block.id, label: clean(label), detail: clean(detail), state: "started" } });
    }
  }

  function toolAnswers(message: Extract<SDKMessage, { type: "user" }>): void {
    const { content } = message.message;
    if (message.parent_tool_use_id || typeof content === "string") return;
    for (const block of content) {
      if (block.type !== "tool_result" || !state.open.delete(block.tool_use_id) || quiet.delete(block.tool_use_id)) continue;
      // Not why it failed: guests see this, and the words are for Claude. Empty texts keep the ones there are.
      outbox.add({ kind: "tool", payload: { toolId: block.tool_use_id, label: "", detail: "", state: block.is_error ? "failed" : "done" } });
    }
  }

  /** What a person typed in the Claude app. Claude Code writes messages of its own too, which aren't repeated or are marked. */
  function person(message: Extract<SDKMessage, { type: "user" }>): void {
    const { uuid, origin, isSynthetic, parent_tool_use_id } = message;
    const typed = origin ? origin.kind === "human" : "isReplay" in message && message.isReplay;
    if (!typed || !uuid || isSynthetic || parent_tool_use_id || heard.has(uuid)) return;
    heard.add(uuid);
    const { content } = message.message;
    const text = typeof content === "string" ? content : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
    // What a command of Claude Code answers comes like a person's message, and the command itself in tags.
    if (text.startsWith("<local-command-")) return;
    const command = /^<command-name>(.*?)<\/command-name>.*<command-args>(.*)<\/command-args>$/s.exec(text);
    say("human", command ? `${command[1]} ${command[2]}`.trim() : text);
  }

  function read(message: SDKMessage): void {
    state.last = performance.now();
    state.began ??= state.last;
    switch (message.type) {
      case "assistant":
        return assistant(message);
      case "user":
        person(message);
        return toolAnswers(message);
      case "result":
        // A second one could only be the answer to an interrupt that came too late.
        state.result ??= message;
        return;
      case "rate_limit_event": {
        const { status, resetsAt } = message.rate_limit_info;
        state.resetsAt = status === "rejected" ? (resetsAt ?? 0) : undefined;
        return;
      }
      case "system":
        if (message.subtype === "init") {
          state.initialised ??= state.last;
          state.tools ||= message.mcp_servers.some((s) => s.name === "tasky" && s.status === "connected");
          if (message.session_id !== state.sessionId) outbox.session((state.sessionId = message.session_id));
        }
        if (message.subtype === "api_retry") state.retrying = message.error_status === null || message.error_status >= 500;
    }
  }

  return { read, state };
}

/**
 * Makes a text fit to be seen: progress lines in their last state, no colour
 * codes, no path of this server, no secret. Secrets go last, when nothing can
 * split one any more. The client cuts texts that are too long after that.
 */
export function cleaner(redact: (text: string) => string, dir: string, home = homedir()): (text: string) => string {
  const paths = [[`${dir}/`, ""], [dir, "the task's folder"], ...(home.length > 1 ? [[home, "~"]] : [])];
  return (raw) => {
    let text = raw
      .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)?|[@-Z\\^_])/g, "")
      .replace(/\r+\n/g, "\n")
      .replace(/^[^\n]*\r(?=[^\r\n])/gm, "")
      .replaceAll("\r", "");
    for (const [path, instead] of paths) text = text.replaceAll(path, instead);
    return redact(text);
  };
}
