import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import type { NewEvent } from "../src/tasky.ts";
import { cleaner, createReader } from "../src/reader.ts";

const DIR = "/home/u/projects/project123/tasks/task123456";
const ESC = "\u001b";

function setup() {
  const events: NewEvent[] = [];
  const outbox = { add: (e: NewEvent) => void events.push(e), open: vi.fn(), session: vi.fn() };
  const { read, state } = createReader({ dir: DIR, clean: cleaner((t) => t.replaceAll("tskr_secret", "[removed]"), DIR, "/home/u"), outbox, own: "our-uuid" });
  return { events, outbox, state, read: (m: unknown) => read(m as SDKMessage) };
}
const assistant = (id: string, content: unknown[], more: object = {}) => ({ type: "assistant", parent_tool_use_id: null, message: { id, content }, ...more });
const use = (id: string, name: string, input: object = {}) => ({ type: "tool_use", id, name, input });
const answer = (id: string, more: object = {}) => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `failed in ${DIR}`, ...more }] } });

describe("the reader", () => {
  it("makes events of what Claude says and does", () => {
    const t = setup();
    t.read(assistant("m1", [{ type: "thinking", thinking: "Hm." }]));
    t.read(assistant("m1", [{ type: "text", text: `I read ${DIR}/inputs/a.md with tskr_secret` }, { type: "text", text: " \n" }]));
    t.read(assistant("m1", [use("t1", "Read", { file_path: `${DIR}/inputs/a.md` })]));
    expect([...t.state.open]).toEqual(["t1"]);
    t.read(answer("t1"));
    t.read(assistant("m2", [use("t2", "Read", {})]));
    t.read(answer("t2", { is_error: true }));
    expect(t.events).toEqual([
      { kind: "thinking", payload: { text: "Hm." } },
      { kind: "message", payload: { text: "I read inputs/a.md with [removed]" } },
      { kind: "tool", payload: { toolId: "t1", label: "Read inputs/a.md", detail: "", state: "started" } },
      { kind: "tool", payload: { toolId: "t1", label: "", detail: "", state: "done" } },
      { kind: "tool", payload: { toolId: "t2", label: "Read a file", detail: "", state: "started" } },
      { kind: "tool", payload: { toolId: "t2", label: "", detail: "", state: "failed" } },
    ]);
    expect([t.state.turns, t.state.open.size]).toEqual([2, 0]);
  });

  it("counts the message as accepted with Claude's first own words", () => {
    const t = setup();
    t.read({ type: "system", subtype: "init", session_id: "s1", mcp_servers: [{ name: "tasky", status: "pending" }] });
    t.read({ type: "user", isReplay: true, parent_tool_use_id: null, message: { role: "user", content: "the task" } });
    t.read(assistant("m0", [{ type: "text", text: "You've hit your limit, resets 3pm" }], { error: "rate_limit" }));
    expect(t.outbox.open).not.toHaveBeenCalled();
    expect([t.events, t.state.turns, t.state.refused, t.state.tools]).toEqual([[], 0, "rate_limit", false]);
    expect(t.outbox.session.mock.calls).toEqual([["s1"]]);
    t.read(assistant("m1", [{ type: "text", text: "Hello" }]));
    expect(t.outbox.open).toHaveBeenCalled();
    expect(t.state.refused).toBeUndefined();
  });

  it("makes no second event for an update that Claude posts, and knows the tools work", () => {
    const t = setup();
    t.read(assistant("m1", [use("t1", "mcp__tasky__post_progress", { text: "x" })]));
    expect(t.state.open.size).toBe(1);
    t.read(answer("t1"));
    expect([t.events, t.state.open.size, t.state.tools]).toEqual([[], 0, true]);
  });

  it("makes an event of what a person types in the Claude app, once, and of nothing else that looks like it", () => {
    const t = setup();
    const said = (uuid: string, content: unknown, more: object = {}) => t.read({ type: "user", parent_tool_use_id: null, uuid, isReplay: true, message: { role: "user", content }, ...more });
    said("our-uuid", "the task");
    said("u1", `Look at ${DIR}/a.md, tskr_secret`);
    said("u1", "again");
    said("u2", [{ type: "text", text: "And" }, { type: "image" }, { type: "text", text: "this" }], { isReplay: undefined, origin: { kind: "human" } });
    // Claude Code's own.
    said("u3", "[Request interrupted by user]", { isReplay: undefined });
    said("u4", "Give the result now", { isSynthetic: true });
    said("u5", "for a subagent", { parent_tool_use_id: "t1" });
    said("u6", "a task ended", { origin: { kind: "task-notification" } });
    said("u7", [{ type: "tool_result", tool_use_id: "t9", content: "x" }]);
    said("u8", [{ type: "image" }]);
    said("u9", "<local-command-stdout>Compacted </local-command-stdout>");
    // As Claude Code repeats a command.
    said("u10", "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args>keep the plan</command-args>");
    said("u11", "<command-name>/context</command-name>\n            <command-message>context</command-message>\n            <command-args></command-args>");
    expect(t.events).toEqual([
      { kind: "human", payload: { text: "Look at a.md, [removed]" } },
      { kind: "human", payload: { text: "And\nthis" } },
      { kind: "human", payload: { text: "/compact keep the plan" } },
      { kind: "human", payload: { text: "/context" } },
    ]);
    // Only Claude's own words show that it took the task.
    expect(t.outbox.open).not.toHaveBeenCalled();
  });

  it("remembers a limit or a lost connection until Claude speaks again", () => {
    const t = setup();
    t.read({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 5 } });
    t.read({ type: "system", subtype: "api_retry", error_status: null });
    expect([t.state.resetsAt, t.state.retrying]).toEqual([5, true]);
    t.read(assistant("m1", [{ type: "text", text: "Hello" }]));
    expect([t.state.resetsAt, t.state.retrying]).toEqual([undefined, false]);
    t.read({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: 5 } });
    t.read({ type: "system", subtype: "api_retry", error_status: 400 });
    expect([t.state.resetsAt, t.state.retrying]).toEqual([undefined, false]);
  });

  it("keeps the first result", () => {
    const t = setup();
    t.read({ type: "result", subtype: "success" });
    t.read({ type: "result", subtype: "error_during_execution" });
    expect(t.state.result?.subtype).toBe("success");
  });
});

describe("cleaner", () => {
  const clean = cleaner((t) => t.replaceAll("SECRETVALUE", "[removed]"), DIR, "/home/u");
  it.each([
    ["10%\r50%\r100%\nnext", "100%\nnext"],
    ["one\r\ntwo\r\n", "one\ntwo\n"],
    ["done\r", "done"],
    [`${ESC}[31mred${ESC}[0m ${ESC}[1;38;5;10mgreen`, "red green"],
    [`${ESC}]8;;https://x.example${ESC}\\link${ESC}]8;;${ESC}\\`, "link"],
    [`${ESC}]0;a title without an end\nThe text`, "\nThe text"],
    [`SECRET${ESC}[0mVALUE`, "[removed]"],
    [`cwd is ${DIR}.`, "cwd is the task's folder."],
    ["see /home/u/.claude/x", "see ~/.claude/x"],
  ])("%j becomes %j", (raw, text) => expect(clean(raw)).toBe(text));
});
