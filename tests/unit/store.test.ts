// The client store (R1): optimistic apply, rollback on failure with
// Retry/Discard, pending changes re-applied over a new snapshot, and the
// R3 id conflict (409 → regenerate the id, retry once).
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { httpTransport, Store, type Mutation, type SendResult, type Transport } from "@/lib/store";
import { applyTaskPatch, TASK_APPLY } from "@/lib/taskMutations";
import { SyncNotice } from "@/ui/shell/SyncNotice";

type S = { names: Record<string, string> };
type Call = { name: string; args: Record<string, unknown>; resolve: (r: SendResult) => void };

/** A transport whose answers the test gives by hand. */
function manualTransport() {
  const calls: Call[] = [];
  const send: Transport = (name, args) => new Promise((resolve) => calls.push({ name, args, resolve }));
  return { calls, send };
}

const rename = (id: string, name: string): Mutation<S> => ({
  name: "thing.rename",
  args: { id, name },
  apply: (s) => ({ names: { ...s.names, [id]: name } }),
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("Store", () => {
  it("applies at once, keeps it after the server commits", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: { a: "old" } }, {}, t.send);
    let renders = 0;
    store.subscribe(() => renders++);
    const done = store.mutate(rename("a", "new"));
    expect(store.getView().server.names.a).toBe("new");
    expect(store.getView().sync.pending).toBe(1);
    t.calls[0].resolve({ ok: true, result: null });
    expect(await done).toBe(true);
    expect(store.getView().server.names.a).toBe("new");
    expect(store.getView().sync).toEqual({ error: null, errorSource: undefined, pending: 0 });
    expect(renders).toBeGreaterThanOrEqual(2);
  });

  it("tells of each change the server took, also one sent again with Retry", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const saved: string[] = [];
    const stop = store.onCommit((name) => void saved.push(name));
    const answer = async (done: Promise<boolean>, ok: boolean) => {
      t.calls.at(-1)!.resolve(ok ? { ok: true, result: null } : { ok: false, status: 500, error: "server_error" });
      await done;
    };
    await answer(store.mutate(rename("a", "x")), false);
    expect(saved).toEqual([]);
    await answer(store.retry(), true);
    expect(saved).toEqual([rename("a", "x").name]);
    stop();
    await answer(store.mutate(rename("a", "y")), true);
    expect(saved).toHaveLength(1);
  });

  it("returns the same view object until something changes", () => {
    const store = new Store<S, { x: number }>({ names: {} }, { x: 1 }, manualTransport().send);
    expect(store.getView()).toBe(store.getView());
    store.setUi({ x: 2 });
    expect(store.getView().ui.x).toBe(2);
  });

  it("rolls back a refused change and shows the notice; Retry re-sends, Discard drops", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: { a: "old" } }, {}, t.send);
    const first = store.mutate(rename("a", "new"));
    t.calls[0].resolve({ ok: false, status: 500, error: "server_error" });
    expect(await first).toBe(false);
    expect(store.getView().server.names.a).toBe("old");
    expect(store.getView().sync.error).toMatch(/couldn’t be saved/);
    expect(store.getView().sync.pending).toBe(1);
    expect(store.hasUnsaved()).toBe(true);

    const retried = store.retry();
    expect(store.getView().server.names.a).toBe("new");
    t.calls[1].resolve({ ok: true, result: null });
    expect(await retried).toBe(true);
    expect(store.getView().server.names.a).toBe("new");
    expect(store.getView().sync.error).toBeNull();

    const second = store.mutate(rename("a", "newer"));
    t.calls[2].resolve({ ok: false, status: 0, error: "network" });
    await second;
    store.discard();
    expect(store.getView().server.names.a).toBe("new");
    expect(store.getView().sync).toMatchObject({ error: null, pending: 0 });
  });

  it("a network error counts as a failure", async () => {
    const store = new Store<S, object>({ names: {} }, {}, () => Promise.reject(new Error("offline")));
    expect(await store.mutate(rename("a", "x"))).toBe(false);
    expect(store.getView().sync.error).not.toBeNull();
  });

  it("pending changes stay on top of a new snapshot", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: { a: "old", b: "b" } }, {}, t.send);
    void store.mutate(rename("a", "mine"));
    store.hydrate({ names: { a: "theirs", b: "b2" } });
    expect(store.getView().server.names).toEqual({ a: "mine", b: "b2" });
    t.calls[0].resolve({ ok: true, result: null });
    await tick();
    expect(store.getView().server.names).toEqual({ a: "mine", b: "b2" });
  });

  it("R3: a 409 id conflict regenerates the id and retries once", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    let n = 0;
    const create = (id: string): Mutation<S> => ({
      name: "thing.create",
      args: { id, name: "x" },
      apply: (s) => ({ names: { ...s.names, [id]: "x" } }),
      regenerate: () => create(`fresh${++n}`),
    });
    const done = store.mutate(create("taken1"));
    expect(Object.keys(store.getView().server.names)).toEqual(["taken1"]);
    t.calls[0].resolve({ ok: false, status: 409, error: "id_conflict" });
    await tick();
    expect(t.calls[1].args.id).toBe("fresh1");
    expect(Object.keys(store.getView().server.names)).toEqual(["fresh1"]);
    t.calls[1].resolve({ ok: true, result: null });
    expect(await done).toBe(true);
    expect(store.getView().server.names).toEqual({ fresh1: "x" });
  });

  it("R3: a second conflict is a failure, not a loop", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const create = (id: string): Mutation<S> => ({ name: "c", args: { id }, apply: (s) => s, regenerate: () => create(id + "x") });
    const done = store.mutate(create("a"));
    t.calls[0].resolve({ ok: false, status: 409, error: "id_conflict" });
    await tick();
    t.calls[1].resolve({ ok: false, status: 409, error: "id_conflict" });
    expect(await done).toBe(false);
    expect(t.calls).toHaveLength(2);
    expect(store.getView().sync.error).not.toBeNull();
  });

  it("commit merges what the server returned", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const done = store.mutate({ ...rename("a", "typed"), commit: (s, r) => ({ names: { ...s.names, a: String(r) } }) });
    t.calls[0].resolve({ ok: true, result: "Typed (server)" });
    await done;
    expect(store.getView().server.names.a).toBe("Typed (server)");
  });

  it("dropOnFail: a refusal rolls back and is not kept for Retry (the caller shows its own error)", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: { a: "old" } }, {}, t.send);
    const done = store.mutate({ ...rename("a", "new"), dropOnFail: true });
    expect(store.getView().server.names.a).toBe("new");
    t.calls[0].resolve({ ok: false, status: 500, error: "server_error" });
    expect(await done).toBe(false);
    expect(store.getView().server.names.a).toBe("old");
    expect(store.getView().sync).toMatchObject({ error: null, pending: 0 });
    expect(store.hasFailed()).toBe(false);
  });
});

describe("Store: back online", () => {
  /** A server with one task and names; `network` says which sends get no answer. */
  function world(network: boolean[] = []) {
    const server: Record<string, string> = { priority: "High" };
    const sent: string[] = [];
    let n = 0;
    const send: Transport = async (name, args) => {
      const patch = (args.patch ?? { [args.id as string]: args.name }) as Record<string, string>;
      const ok = network[n++] ?? true;
      sent.push(`${ok ? "saved" : "fail"} ${Object.values(patch)}`);
      if (!ok) return { ok: false, status: 0, error: "network" };
      Object.assign(server, patch);
      return { ok: true, result: null };
    };
    const store = new Store<S, object>({ names: {} }, {}, send);
    const update = (patch: Record<string, string>) =>
      store.mutate({ name: "task.update", args: { id: "t", patch }, apply: (s) => ({ names: { ...s.names, ...patch } }) });
    return { store, server, sent, update };
  }

  it("keeps trying a change that still can't be sent, until it saves", async () => {
    const w = world([false, false, false]);
    await w.update({ priority: "Low" });
    await w.store.reconnected([0, 0, 0]);
    expect(w.sent).toHaveLength(4);
    expect(w.store.hasUnsaved()).toBe(false);
    expect(w.server.priority).toBe("Low");
  });

  it("gives up after the last delay and keeps the change for Retry", async () => {
    const w = world([false, false, false, false]);
    await w.update({ priority: "Low" });
    await w.store.reconnected([0, 0]);
    expect(w.sent).toHaveLength(4);
    expect(w.store.hasFailed()).toBe(true);
  });

  it("never sends an old pick over a newer one that was saved during the wait", async () => {
    vi.useFakeTimers();
    const w = world([false, false]);
    await w.update({ priority: "Low" });
    const back = w.store.reconnected([1000]);
    await vi.advanceTimersByTimeAsync(10);
    await w.update({ priority: "Urgent" });
    await vi.advanceTimersByTimeAsync(2000);
    await back;
    vi.useRealTimers();
    expect(w.server.priority).toBe("Urgent");
    expect(w.store.getView().server.names.priority).toBe("Urgent");
    expect(w.store.hasUnsaved()).toBe(false);
  });

  it("of two offline picks of one field, only the last is sent", async () => {
    const w = world([false, false, false]);
    await w.update({ priority: "Low" });
    await w.update({ priority: "Urgent" });
    await w.store.reconnected([0, 0]);
    expect(w.sent).toEqual(["fail Low", "fail Urgent", "fail Urgent", "saved Urgent"]);
    expect(w.server.priority).toBe("Urgent");
  });

  it("drops an old change that fails only after a newer one of the field was saved", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const pick = (priority: string) => store.mutate({ name: "task.update", args: { id: "t", patch: { priority } }, apply: (s) => s });
    const old = pick("Low");
    const newer = pick("Urgent");
    t.calls[1].resolve({ ok: true, result: null });
    await newer;
    t.calls[0].resolve({ ok: false, status: 0, error: "network" });
    await old;
    expect(store.hasUnsaved()).toBe(false);
  });

  it("sends offline changes one at a time, oldest first, and stops at the first that can't be sent", async () => {
    const w = world([false, false, false]);
    await w.update({ priority: "Low" });
    await w.update({ due: "2026-12-24" });
    await w.store.reconnected([0]);
    expect(w.sent.slice(2)).toEqual(["fail Low", "saved Low", "saved 2026-12-24"]);
  });

  it("leaves what isn't safe to send twice to Retry: a create, and completing a task", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    for (const [name, args] of [["project.create", { id: "p1", name: "A" }], ["task.update", { id: "t", patch: { status: "done" } }]] as const) {
      const saved = store.mutate({ name, args, apply: (s) => s });
      t.calls.at(-1)!.resolve({ ok: false, status: 0, error: "network" });
      await saved;
    }
    await store.reconnected([0]);
    expect(t.calls).toHaveLength(2);
    expect(store.hasFailed()).toBe(true);
  });

  it("leaves a status change that may have reached the server to Retry, but sends one made offline or another field", async () => {
    for (const [patch, error, sends] of [
      [{ status: "progress" }, "network", 1],
      [{ status: "progress" }, "offline", 2],
      [{ priority: "Low" }, "network", 2],
    ] as const) {
      const t = manualTransport();
      const store = new Store<S, object>({ names: {} }, {}, t.send);
      const saved = store.mutate({ name: "task.update", args: { id: "t", patch }, apply: (s) => s });
      t.calls[0].resolve({ ok: false, status: 0, error });
      await saved;
      const back = store.reconnected([0]);
      t.calls[1]?.resolve({ ok: true, result: null });
      await back;
      expect(t.calls, `${Object.values(patch)} ${error}`).toHaveLength(sends);
      expect(store.hasFailed()).toBe(sends === 1);
    }
  });

  it("tries a gateway error again, but not a refusal", async () => {
    for (const [status, sends] of [[503, 3], [403, 1]] as const) {
      let sent = 0;
      const store = new Store<S, object>({ names: {} }, {}, async () => (sent++, { ok: false, status, error: "x" }));
      await store.mutate({ name: "project.rename", args: { id: "p", name: "A" }, apply: (s) => s });
      await store.reconnected([0]);
      expect(sent).toBe(sends);
    }
  });

  it("Retry saving waits for a change being sent again, so it can't report it saved early", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const saved = store.mutate({ name: "project.rename", args: { id: "p", name: "A" }, apply: (s) => s });
    t.calls[0].resolve({ ok: false, status: 0, error: "network" });
    await saved;
    void store.reconnected([]);
    let done: boolean | undefined;
    const retried = store.retry().then((ok) => (done = ok));
    await tick();
    expect(done).toBeUndefined();
    t.calls[1].resolve({ ok: false, status: 0, error: "network" });
    await tick();
    t.calls[2].resolve({ ok: true, result: null });
    await retried;
    expect(done).toBe(true);
  });
  it("Retry saving waits for every change being sent again, not just the first", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    for (const id of ["a", "b"]) {
      const saved = store.mutate({ name: "project.rename", args: { id, name: id }, apply: (s) => s });
      t.calls.at(-1)!.resolve({ ok: false, status: 0, error: "network" });
      await saved;
    }
    void store.reconnected([]);
    let done = false;
    void store.retry().then(() => (done = true));
    t.calls[2].resolve({ ok: true, result: null });
    await tick();
    expect(done).toBe(false);
    t.calls[3].resolve({ ok: true, result: null });
    await tick();
    expect(done).toBe(true);
  });

  const lost = { ok: false, status: 0, error: "network" } as const;
  const neverLeft = { ok: false, status: 0, error: "offline" } as const;
  const create = { name: "task.create", args: { id: "n" }, apply: (x: S) => x };

  it("sends a change made while offline once when back, a create too", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const made = store.mutate(create);
    t.calls[0].resolve(neverLeft);
    await made;
    const back = store.reconnected([0]);
    t.calls[1].resolve({ ok: true, result: null });
    await back;
    expect(store.hasUnsaved()).toBe(false);
  });

  it("does not repeat a create once it has left and no answer came", async () => {
    let sent = 0;
    const store = new Store<S, object>({ names: {} }, {}, async () => (sent++ ? lost : neverLeft));
    await store.mutate(create);
    await store.reconnected([0, 0]);
    await store.reconnected([0]);
    expect(sent).toBe(2);
    expect(store.hasFailed()).toBe(true);
  });

  it("sends a duplicate again after a lost answer, with the same new id: the server makes one copy", async () => {
    const sent: unknown[] = [];
    const store = new Store<S, object>({ names: {} }, {}, async (_name, args) => (sent.push(args) === 1 ? { ok: false, status: 0, error: "network" } : { ok: true, result: null }));
    await store.mutate({ name: "task.duplicate", args: { id: "t", newId: "copy" }, apply: (s) => s });
    await store.reconnected([]);
    expect(sent).toEqual([{ id: "t", newId: "copy" }, { id: "t", newId: "copy" }]);
    expect(store.hasFailed()).toBe(false);
  });

  it("sends a partly replaced change before the newer one, so the last pick stays", async () => {
    const w = world([false, false]);
    await w.update({ start: "S1", due: "D1" });
    await w.update({ due: "D2" });
    await w.store.reconnected([0]);
    expect(w.server).toMatchObject({ start: "S1", due: "D2" });
    expect(w.store.hasUnsaved()).toBe(false);
  });

  it("Retry saving sends the oldest first after a resend failed", async () => {
    const w = world([false, false, false]);
    await w.update({ start: "S1", due: "D1" });
    await w.update({ due: "D2" });
    await w.store.reconnected([]);
    await w.store.retry();
    expect(w.server).toMatchObject({ start: "S1", due: "D2" });
    expect(w.store.hasUnsaved()).toBe(false);
  });

  it("still counts as unsaved, and stays discarded, while a change is being sent again", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const saved = store.mutate({ name: "project.rename", args: { id: "p", name: "A" }, apply: (x) => x });
    t.calls[0].resolve(lost);
    await saved;
    const back = store.reconnected([0]);
    expect(store.hasFailed()).toBe(true);
    store.discard();
    t.calls[1].resolve(lost);
    await back;
    expect(t.calls).toHaveLength(2);
    expect(store.hasUnsaved()).toBe(false);
  });
});

describe("Store: a task that has moved since (409 conflict)", () => {
  const status = (id = "t"): Mutation<S> => ({ name: "task.update", args: { id, patch: { status: "review" }, from: "todo" }, apply: (s) => s });
  const failing = async (...changes: [Mutation<S>, number, string][]) => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    for (const [change, code, error] of changes) {
      const done = store.mutate(change);
      t.calls.at(-1)!.resolve({ ok: false, status: code, error });
      await done;
    }
    return { t, store, html: () => renderToStaticMarkup(createElement(SyncNotice, { sync: store.getView().sync, retry: () => {}, discard: () => {} })) };
  };

  it("the notice says so and offers only Discard", async () => {
    const { t, store, html } = await failing([status(), 409, "conflict"]);
    expect(store.getView().sync).toMatchObject({ error: expect.stringMatching(/moved since/), errorSource: "save", moved: true, pending: 1 });
    expect(html()).toContain("Discard changes");
    expect(html()).not.toMatch(/Retry saving|connection/);
    // "Save" in the unsaved-changes prompt doesn't send it either.
    expect(await store.retry()).toBe(false);
    expect(t.calls).toHaveLength(1);
    expect(store.hasFailed()).toBe(true);
    store.discard();
    expect(html()).toBe("");
  });

  it.each<[string, Mutation<S>, number, string]>([
    ["conflict of a new task", { name: "task.create", args: { id: "n" }, apply: (s) => s }, 409, "conflict"],
    ["conflict of a sprint", { name: "sprint.start", args: { id: "s" }, apply: (s) => s }, 409, "conflict"],
    ["too_deep", { name: "task.setParent", args: { id: "t", parent: "p" }, apply: (s) => s }, 409, "too_deep"],
    ["another 409 of a status change", status(), 409, "id_conflict"],
    ["a status change that got no answer", status(), 0, "network"],
  ])("%s keeps the usual text and Retry", async (_what, change, code, error) => {
    const { store, html } = await failing([change, code, error]);
    expect(store.getView().sync.error).toMatch(/Check your connection/);
    expect(html()).toContain("Retry saving");
    expect(html()).toContain("Discard changes");
  });

  it("with another change that can be saved, Retry sends only that one, and then the notice is about the task", async () => {
    const { t, store, html } = await failing([status(), 409, "conflict"], [rename("a", "new"), 0, "network"]);
    expect(html()).toContain("Retry saving");
    const done = store.retry();
    expect(t.calls.slice(2).map((c) => c.name)).toEqual(["thing.rename"]);
    t.calls[2].resolve({ ok: true, result: null });
    expect(await done).toBe(false);
    expect(store.getView().sync).toMatchObject({ moved: true, pending: 1 });
  });

  it("a load failure keeps its own notice", async () => {
    const { store, html } = await failing([status(), 409, "conflict"]);
    store.setLoadError("Offline");
    expect(html()).toContain("Reload workspace");
  });
});

describe("Store: tasks to read again", () => {
  const change = (name: string, id = "t"): Mutation<S> => ({ name, args: name === "task.update" ? { id, patch: { status: "review" }, from: "todo" } : { id }, apply: (s) => s });
  function setup() {
    const t = manualTransport();
    const store = new Store<S, object>({ names: {} }, {}, t.send);
    const stale: string[] = [];
    store.onStale((ids) => void stale.push(...ids));
    const answer = async (m: Mutation<S>, status: number, error: string) => {
      const done = store.mutate(m);
      t.calls.at(-1)!.resolve({ ok: false, status, error });
      await done;
    };
    return { t, store, stale, answer };
  }

  it("a task whose status change was refused because it has moved, at once", async () => {
    const { stale, answer } = setup();
    await answer(change("task.update"), 409, "conflict");
    expect(stale).toEqual(["t"]);
  });

  it("none for another refusal", async () => {
    const { stale, answer } = setup();
    await answer(change("task.update"), 500, "server_error");
    await answer(change("task.update", "u"), 0, "network");
    await answer(change("task.move", "v"), 409, "conflict");
    expect(stale).toEqual([]);
  });

  it("every task with a discarded change, once each, as it may have arrived", async () => {
    const { store, stale, answer } = setup();
    await answer(change("task.update"), 0, "network");
    await answer(change("task.setParent"), 0, "network");
    await answer(change("task.delete", "u"), 500, "server_error");
    await answer(rename("x", "new"), 0, "network");
    store.discard();
    expect(stale).toEqual(["t", "u"]);
    store.discard();
    expect(stale).toEqual(["t", "u"]);
  });

  it("a discarded duplicate's copy too, as the server may have made it", async () => {
    const { store, stale, answer } = setup();
    await answer({ name: "task.duplicate", args: { id: "t", newId: "copy" }, apply: (s) => s }, 0, "network");
    store.discard();
    expect(stale).toEqual(["t", "copy"]);
  });

  it("one that is being sent again when it is discarded too", async () => {
    const { t, store, stale, answer } = setup();
    await answer({ name: "task.setText", args: { id: "t", field: "desc" }, apply: (s) => s }, 0, "network");
    void store.reconnected([]);
    await tick();
    expect(t.calls).toHaveLength(2);
    store.discard();
    expect(stale).toEqual(["t"]);
  });
});

describe("Store.reread", () => {
  it("reads again when a change committed during the read", async () => {
    const t = manualTransport();
    const store = new Store<S, object>({ names: { a: "old" } }, {}, t.send);
    const reads: ((name: string) => void)[] = [];
    const done = store.reread(() => new Promise((resolve) => reads.push((name) => resolve(() => ({ names: { a: name } })))));
    const saved = store.mutate(rename("a", "new"));
    t.calls[0].resolve({ ok: true, result: null });
    await saved;
    reads[0]("old");
    await tick();
    expect(store.getView().server.names.a).toBe("new");
    reads[1]("new, from the server");
    await done;
    expect(store.getView().server.names.a).toBe("new, from the server");
  });
});

describe("httpTransport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [false, "offline"],
    [true, "network"],
  ])("with navigator.onLine %s, a request that got no answer is \"%s\"", async (onLine, error) => {
    vi.stubGlobal("navigator", { onLine });
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await httpTransport("w", "t")("task.create", {}, "1")).toEqual({ ok: false, status: 0, error });
  });
});

describe("a task's run state", () => {
  type S = Parameters<typeof applyTaskPatch>[0];
  const run = { id: "r1", state: "running", wait: null, until: null };
  const s = { tasks: { t1: { id: "t1", projectId: "p1", parent: "", name: "A", status: "todo", estimate: {}, repeat: null, sprintId: "", outOfSprint: "", run } }, projects: [], spaces: [], folders: [], workspace: { statuses: null }, sprints: [], projectStats: {} } as unknown as S;
  const patch = (p: Record<string, unknown>) => applyTaskPatch(s, { id: "t1", patch: p } as Parameters<typeof applyTaskPatch>[1]).tasks.t1;

  it("goes when the status changes, so an old state doesn't flash", () => {
    expect("run" in patch({ status: "progress" })).toBe(false);
  });
  it("stays on any other change, a refused status included", () => {
    expect(patch({ name: "B" }).run).toEqual(run);
    expect(patch({ status: "todo" }).run).toEqual(run);
    expect(patch({ status: "nope" }).run).toEqual(run);
  });
  it("goes when the task moves project, or its status is deleted", () => {
    const moved = TASK_APPLY["task.move"](s, { id: "t1", projectId: "p2" } as never).tasks.t1;
    expect("run" in moved).toBe(false);
    const gone = TASK_APPLY["statuses.set"]({ ...s, tasks: { t1: { ...s.tasks.t1, status: "gone" } }, projects: [{ id: "p1", statuses: null }] } as unknown as S, { placeType: "project", placeId: "p1", statuses: null } as never).tasks.t1;
    expect(gone.status).toBe("todo");
    expect("run" in gone).toBe(false);
  });
});
