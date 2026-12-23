import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunJob } from "../../lib/runner.ts";
import { bridgeState, connectRemote } from "../src/remote.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const MINUTE = 60_000;
const link = (n: number) => ({ session_url: `https://claude.ai/code/session_${n}`, bridge_session_id: `cse_${n}`, keeps_session_on_exit: true });
const connected = (n: number) => ({ state: "connected", sessionId: `cse_${n}`, url: `https://claude.ai/code/session_${n}` });

/** `answers`: what each call gets. An error is thrown, null never comes. The last one counts for all later calls. */
async function setup(answers: unknown[], remoteSessionId: string | null = null) {
  const calls: { at: number; args: unknown[] }[] = [];
  const states: unknown[] = [];
  const began = performance.now();
  const enableRemoteControl = (...args: unknown[]) => {
    calls.push({ at: performance.now() - began, args });
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    if (answer instanceof Promise) return answer;
    return answer === null ? new Promise(() => {}) : answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const remote = connectRemote({ enableRemoteControl } as unknown as Query, { name: "Homepage copy · Plan", remoteSessionId } as RunJob, (state) => states.push(state));
  await pass(0);
  return { remote, calls, states, reattached: () => calls.map((c) => (c.args[2] as { reattachSessionId?: string }).reattachSessionId) };
}

describe("the connection to the Claude app", () => {
  it("gives the session a name, keeps it after the end and tells the link", async () => {
    const t = await setup([link(1)]);
    expect(t.calls[0].args).toEqual([true, "Homepage copy · Plan", { keepSessionOnExit: true, reattachSessionId: undefined }]);
    expect(t.states).toEqual([connected(1)]);
    t.remote.changed("ready");
    t.remote.changed("connected");
    await pass(60 * MINUTE);
    expect([t.calls.length, t.states.length]).toEqual([1, 1]);
  });

  it("goes on in the session that the app already has", async () => {
    const t = await setup([link(1)], "cse_1");
    expect(t.reattached()).toEqual(["cse_1"]);
  });

  it("begins a new one if that fails", async () => {
    const t = await setup([new Error("gone"), link(2)], "cse_1");
    expect(t.reattached()).toEqual(["cse_1", undefined]);
    expect(t.states).toEqual([connected(2)]);
  });

  it("is unavailable after 30 s without an answer, and tries again after 1, 5 and 15 minutes", async () => {
    const t = await setup([null]);
    await pass(29_999);
    expect(t.states).toEqual([]);
    await pass(1);
    expect(t.states).toEqual([{ state: "unavailable" }]);
    await pass(120 * MINUTE);
    expect(t.calls.map((c) => c.at)).toEqual([0, 1.5, 7, 22.5].map((m) => m * MINUTE));
    expect(t.states.length).toBe(1);
  });

  it("takes an answer that comes late", async () => {
    let answer: (link: unknown) => void = () => {};
    const t = await setup([new Promise((done) => (answer = done))]);
    await pass(40_000);
    answer(link(1));
    await pass(60 * MINUTE);
    expect(t.states).toEqual([{ state: "unavailable" }, connected(1)]);
    expect(t.calls.length).toBe(1);
  });

  it("connects when a later try works", async () => {
    const t = await setup([new Error("offline"), link(1)]);
    expect(t.states).toEqual([{ state: "unavailable" }]);
    await pass(MINUTE);
    expect(t.states).toEqual([{ state: "unavailable" }, connected(1)]);
  });

  it("tells when it drops, and goes on in the same session", async () => {
    const t = await setup([link(1)]);
    t.remote.changed("connected");
    t.remote.changed("failed");
    t.remote.changed("reconnecting");
    expect(t.states).toEqual([connected(1), { ...connected(1), state: "unavailable" }]);
    await pass(MINUTE);
    expect(t.reattached()).toEqual([undefined, "cse_1"]);
    expect(t.states.at(-1)).toEqual(connected(1));
    expect(t.states.length).toBe(3);
  });

  it("tells the new session's link, also when its connection is reported before the answer", async () => {
    let answer: (link: unknown) => void = () => {};
    const t = await setup([link(1), new Error("gone"), new Promise((done) => (answer = done))]);
    t.remote.changed("failed");
    await pass(MINUTE);
    expect(t.reattached()).toEqual([undefined, "cse_1", undefined]);
    t.remote.changed("connected");
    answer(link(2));
    await pass(0);
    expect(t.states.at(-1)).toEqual(connected(2));
  });

  it("makes no try if Claude Code reconnects by itself", async () => {
    const t = await setup([link(1)]);
    t.remote.changed("reconnecting");
    t.remote.changed("connected");
    await pass(60 * MINUTE);
    expect([t.calls.length, t.states.at(-1)]).toEqual([1, connected(1)]);
  });

  it("waits longer each time if it drops at once again and again", async () => {
    const t = await setup([link(1)]);
    for (const wait of [1, 5, 15]) {
      t.remote.changed("failed");
      await pass(wait * MINUTE);
    }
    t.remote.changed("failed");
    await pass(120 * MINUTE);
    expect(t.calls.map((c) => c.at)).toEqual([0, 1, 6, 21].map((m) => m * MINUTE));
  });

  it.each([{}, undefined, { ...link(1), session_url: "https://evil.example/x" }, { ...link(1), bridge_session_id: 5 }])("counts an answer without a link to the app as none: %j", async (answer) => {
    const t = await setup([answer]);
    expect(t.states).toEqual([{ state: "unavailable" }]);
  });

  it("is unavailable, and that's all, when the SDK can't do it", async () => {
    const states: unknown[] = [];
    connectRemote({} as Query, { name: "x", remoteSessionId: null } as RunJob, (state) => states.push(state));
    await pass(60 * MINUTE);
    expect(states).toEqual([{ state: "unavailable" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is unavailable when the SDK throws at once", async () => {
    const states: unknown[] = [];
    const enableRemoteControl = () => {
      throw new Error("closed");
    };
    connectRemote({ enableRemoteControl } as unknown as Query, { name: "x", remoteSessionId: null } as RunJob, (state) => states.push(state)).stop();
    await pass(60 * MINUTE);
    expect(states.length).toBeLessThan(2);
  });

  it("says and does nothing more once it is stopped", async () => {
    let answer: (link: unknown) => void = () => {};
    const t = await setup([new Promise((done) => (answer = done))]);
    t.remote.stop();
    answer(link(1));
    t.remote.changed("failed");
    await pass(60 * MINUTE);
    expect([t.states, t.calls.length, vi.getTimerCount()]).toEqual([[], 1, 0]);
  });

  it("knows its messages", () => {
    expect(bridgeState({ type: "system", subtype: "bridge_state", state: "connected" } as unknown as SDKMessage)).toBe("connected");
    expect(bridgeState({ type: "system", subtype: "init" } as unknown as SDKMessage)).toBeUndefined();
  });
});
