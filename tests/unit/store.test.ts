// The client store (R1): optimistic apply, rollback on failure with
// Retry/Discard, pending changes re-applied over a new snapshot, and the
// R3 id conflict (409 → regenerate the id, retry once).
import { describe, expect, it } from "vitest";
import { Store, type Mutation, type SendResult, type Transport } from "@/lib/store";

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
