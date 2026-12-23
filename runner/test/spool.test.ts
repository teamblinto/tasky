import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent, RunJob } from "../../lib/runner.ts";
import { createSpool, type Claim } from "../src/spool.ts";
import type { NewEvent } from "../src/tasky.ts";

/** Calls that fail for now, as on a full or failing disk. */
const fails = vi.hoisted(() => ({ read: "", write: "", close: "", readAfterRename: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const fail = (code: string) => {
    if (code) throw Object.assign(new Error(code), { code });
  };
  return {
    ...fs,
    readSync: (...args: Parameters<typeof fs.readSync>) => (fail(fails.read), fs.readSync(...args)),
    writeSync: (...args: Parameters<typeof fs.writeSync>) => (fail(fails.write), fs.writeSync(...args)),
    closeSync: (fd: number) => (fs.closeSync(fd), fail(fails.close)),
    renameSync: (from: string, to: string) => {
      fs.renameSync(from, to);
      fails.read = fails.readAfterRename;
    },
  };
});

const ID = "run1234567";
const USED = { turns: 2, seconds: 3 };
let home: string;
let dir: string;
let lines: string[];
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "tasky-spool-"));
  dir = path.join(home, "runner", "spool");
  lines = [];
});
afterEach(() => {
  Object.assign(fails, { read: "", write: "", close: "", readAfterRename: "" });
  vi.useRealTimers();
  chmodSync(home, 0o700);
  if (existsSync(dir)) chmodSync(dir, 0o700);
  rmSync(home, { recursive: true, force: true });
});

const job = (more: Partial<RunJob> = {}) => ({ id: ID, taskId: "task123456", lease: "secret-lease", attempt: 1, nextSeq: 5, next: { kind: "start", text: "" }, ...more }) as RunJob;
const open = (more: object = {}) => createSpool({ dir, log: (line) => lines.push(line), ...more });
const say = (text: string, kind: "message" | "thinking" | "progress" = "message"): NewEvent => ({ kind, payload: { text } });
const tool = (detail: string, state: "started" | "done" = "started"): NewEvent => ({ kind: "tool", payload: { toolId: "t1", label: "Read a.md", detail, state } });
const file = (n = 1) => path.join(dir, `${ID}.${n}.jsonl`);
const seqs = (events: Iterable<RunEvent>) => [...events].map((e) => e.seq);
const texts = (events: Iterable<RunEvent>) => [...events].map((e) => (e.payload as { text: string }).text);
const done = { outcome: "completed" as const, summary: "Done", files: [] };
/** Everything, batch by batch. */
function drain(claim: Claim): RunEvent[] {
  const all: RunEvent[] = [];
  for (let batch = claim.batch(); batch.length; batch = claim.batch()) {
    all.push(...batch);
    claim.sent();
  }
  return all;
}
/** What the next runner finds. */
const after = (claim: Claim, more: object = {}) => {
  claim.release();
  return open(more).left();
};

describe("the file of a run", () => {
  it("is for this user only, whatever the folder was before", () => {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    open().claim(job());
    expect([statSync(dir).mode & 0o777, statSync(file()).mode & 0o777]).toEqual([0o700, 0o600]);
  });

  it("has every event at once, numbered from the job's", () => {
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    claim.add(say("b"), USED);
    // Without a release: the runner was killed.
    const [left] = open().left();
    expect(left).toMatchObject({ id: ID, taskId: "task123456", lease: "secret-lease", attempt: 1 });
    expect([seqs(left.unsent()), texts(left.unsent()), left.state.used]).toEqual([[5, 6], ["a", "b"], USED]);
  });

  it("gives them in batches of 64 or a MiB, and after a restart only what Tasky hasn't confirmed", () => {
    const claim = open().claim(job());
    for (let n = 0; n < 70; n++) claim.add(say("a"), USED);
    for (let n = 0; n < 60; n++) claim.add(say("x".repeat(20_000)), USED);
    expect(claim.waiting()).toBe(130);
    expect(claim.batch().length).toBe(64);
    claim.sent();
    const second = claim.batch();
    expect(second.length).toBeGreaterThan(50);
    expect(second.length).toBeLessThan(64);
    const [left] = after(claim);
    expect(left.waiting()).toBe(66);
    expect(seqs(drain(left))).toEqual(Array.from({ length: 66 }, (_, n) => n + 5 + 64));
    expect([left.waiting(), left.batch()]).toEqual([0, []]);
  });

  it("keeps what is known of the run", () => {
    const claim = open().claim(job({ next: { kind: "changes", text: "Private words" } }));
    claim.accept();
    claim.begin();
    claim.session("s1");
    claim.stop();
    claim.end(done);
    const [left] = after(claim);
    expect(left.state).toMatchObject({ accepted: true, begun: true, stopping: true, session: "s1", finish: done });
    expect(readFileSync(file(), "utf8")).not.toContain("Private words");
  });

  it.each([
    { outcome: "changes" as const, number: 7, summary: "Two problems", cause: "review" as const, feedback: "Fix them", used: USED },
    { outcome: "blocked" as const, summary: "", reason: "Which one?", files: ["k3m9x2qa7d"] },
  ])("keeps a $outcome end whole, for after a restart", (end) => {
    const claim = open().claim(job());
    claim.end(end);
    const [left] = after(claim);
    expect(left.state.finish).toEqual(end);
    // An end that Tasky isn't asked about again.
    left.settle();
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("goes when it is done", () => {
    const claim = open().claim(job());
    claim.end(done);
    claim.remove();
    claim.add(say("late"), USED);
    expect(readdirSync(dir)).toEqual([]);
    expect(open().left()).toEqual([]);
  });

  it("never has its lease in the log", () => {
    chmodSync(home, 0o500);
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    claim.end(done);
    claim.release();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join()).not.toMatch(/secret-lease|\/tmp/);
  });
});

describe("a file that isn't whole", () => {
  it("loses only its half-written last line, and is written on after it", () => {
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    claim.add(say("b".repeat(300)), USED);
    claim.release();
    truncateSync(file(), statSync(file()).size - 100);
    const [left] = open().left();
    expect(texts(left.unsent())).toEqual(["a"]);
    left.end(done);
    const [again] = after(left);
    expect([texts(again.unsent()), again.state.finish]).toEqual([["a"], done]);
  });

  it("loses only the lines that are damaged, and says so", () => {
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    claim.release();
    appendFileSync(file(), `${"\0".repeat(50)}\n{"event":{"seq":"6"}}\n{"finish":{"outcome":"completed"}}\n[]\n`);
    appendFileSync(file(), `${JSON.stringify({ event: { seq: 7, ...say("c") } })}\n`);
    const [left] = open().left();
    expect([seqs(left.unsent()), left.state.finish]).toEqual([[5, 7], undefined]);
    expect(lines.join()).toContain("4 lines");
  });

  const head = (more: object = {}) => JSON.stringify({ v: 1, id: ID, taskId: "task123456", lease: "l", attempt: 1, nextSeq: 1, decided: false, ...more });
  it.each<[string, () => void]>([
    ["empty", () => writeFileSync(file(), "")],
    ["only half a first line", () => writeFileSync(file(), head().slice(0, 40))],
    ["of an older version", () => writeFileSync(file(), `${head({ v: 0 })}\n`)],
    ["of another run", () => writeFileSync(file(), `${head({ id: "other12345" })}\n`)],
    ["binary", () => writeFileSync(file(), Buffer.alloc(5_000_000, 7))],
    ["a folder", () => mkdirSync(file())],
    ["a link", () => (writeFileSync(path.join(home, "x"), `${head()}\n`), symlinkSync(path.join(home, "x"), file()))],
    ["not readable", () => writeFileSync(file(), `${head()}\n`, { mode: 0 })],
    ["something else", () => writeFileSync(path.join(dir, "notes.txt"), "mine")],
  ])("is left alone when it is %s, and stands in no one's way", (_, make) => {
    mkdirSync(dir, { recursive: true });
    make();
    const before = readdirSync(dir);
    const spool = open();
    expect(spool.left()).toEqual([]);
    expect(readdirSync(dir)).toEqual(before);
    const claim = spool.claim(job());
    claim.add(say("a"), USED);
    expect(open().left().map((c) => texts(c.unsent()))).toEqual([["a"]]);
  });

  it("goes after a week if nothing can be done with it", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file(), `${head({ v: 0 })}\n`);
    writeFileSync(path.join(dir, "notes.txt"), "mine");
    const old = Date.now() / 1000 - 8 * 86_400;
    for (const name of readdirSync(dir)) utimesSync(path.join(dir, name), old, old);
    open();
    expect(readdirSync(dir)).toEqual(["notes.txt"]);
  });
});

describe("a disk that takes nothing", () => {
  it("doesn't stop a run: what can't be written waits in memory and is written later, in order", () => {
    vi.useFakeTimers();
    mkdirSync(path.dirname(dir), { recursive: true });
    chmodSync(path.dirname(dir), 0o500);
    const claim = open().claim(job());
    claim.accept();
    for (let n = 0; n < 5; n++) claim.add(say(`${n}`), USED);
    expect(texts(claim.batch())).toEqual(["0", "1", "2", "3", "4"]);
    chmodSync(path.dirname(dir), 0o700);
    vi.advanceTimersByTime(1500);
    // Those are on their way, so nothing moves yet.
    claim.add(say("5"), USED);
    claim.sent();
    claim.add(say("6"), USED);
    expect(lines).toEqual([expect.stringContaining("the folder for events"), expect.stringMatching(/^run run1234567: .*\(EACCES\)/), expect.stringContaining("again")]);
    const [left] = open().left();
    expect([left.state.accepted, seqs(left.unsent()), texts(left.unsent())]).toEqual([true, [10, 11], ["5", "6"]]);
    expect(texts(drain(claim))).toEqual(["5", "6"]);
  });

  it("holds only so much in memory", () => {
    writeFileSync(path.join(home, "runner"), "in the way");
    const claim = open({ memory: 100_000 }).claim(job());
    for (let n = 0; n < 1000; n++) claim.add(say(`${n} ${"x".repeat(1000)}`), USED);
    claim.end(done);
    const all = texts(drain(claim));
    expect(all.join("").length).toBeLessThan(100_000);
    expect(all.at(-1)).toMatch(/^999 /);
    expect(all.some((t) => t.includes("missing here"))).toBe(true);
    expect(claim.state.finish).toEqual(done);
  });
});

describe("a disk that fails", () => {
  it("loses nothing when the events can't be read for a moment, and sends no later one before them", () => {
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    fails.write = "ENOSPC";
    claim.add(say("b"), USED);
    fails.read = "EMFILE";
    expect([claim.batch(), claim.waiting()]).toEqual([[], 2]);
    fails.read = fails.write = "";
    expect(texts(drain(claim))).toEqual(["a", "b"]);
    claim.release();
  });

  it("goes on without them after a minute, and says so in the run", () => {
    vi.useFakeTimers();
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    claim.add(say("b"), USED);
    fails.read = "EIO";
    claim.batch();
    vi.advanceTimersByTime(59_000);
    expect([claim.batch(), claim.waiting()]).toEqual([[], 2]);
    vi.advanceTimersByTime(2_000);
    claim.batch();
    fails.read = "";
    claim.add(say("c"), USED);
    expect(claim.waiting()).toBe(2);
    const left = drain(claim);
    expect([seqs(left), texts(left)]).toEqual([[7, 8], [expect.stringContaining("2 events"), "c"]]);
    claim.release();
  });

  it("sends that note though the file can still not be read, so the end of the run isn't held up", () => {
    vi.useFakeTimers();
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    fails.read = "EIO";
    claim.batch();
    vi.advanceTimersByTime(61_000);
    expect(texts(claim.batch())).toEqual([expect.stringContaining("1 events")]);
    claim.sent();
    expect([claim.batch(), claim.waiting()]).toEqual([[], 0]);
    claim.release();
  });

  it("says nothing when no event was lost with the lines that can't be read", () => {
    vi.useFakeTimers();
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    drain(claim);
    claim.session("s1");
    fails.read = fails.write = "EIO";
    claim.add(say("b"), USED);
    claim.batch();
    vi.advanceTimersByTime(61_000);
    expect(texts(claim.batch())).toEqual(["b"]);
    claim.release();
  });

  it("still knows what waits when memory gets full while the file can't be read", () => {
    const claim = open({ memory: 20_000 }).claim(job());
    for (let n = 0; n < 5; n++) claim.add(say(`${n}`), USED);
    fails.read = fails.write = "EIO";
    for (let n = 0; n < 60; n++) claim.add(say("x".repeat(1000)), USED);
    fails.read = fails.write = "";
    expect(claim.waiting()).toBe([...claim.unsent()].length);
    expect(texts(drain(claim)).slice(0, 5)).toEqual(["0", "1", "2", "3", "4"]);
    claim.release();
  });

  it("never throws at the one who adds, also right after the file was written anew", () => {
    const claim = open({ limit: 50_000 }).claim(job());
    fails.readAfterRename = "EIO";
    let n = 0;
    while (!fails.read && n < 200) claim.add(say(`${n++} ${"x".repeat(1000)}`), USED);
    expect(fails.read).toBe("EIO");
    fails.read = fails.readAfterRename = "";
    expect(claim.waiting()).toBe([...claim.unsent()].length);
    claim.release();
  });

  it("never throws when a file can't be closed", () => {
    const claim = open().claim(job());
    claim.add(say("a"), USED);
    fails.close = "EIO";
    claim.release();
    expect(texts(claim.batch())).toEqual(["a"]);
    claim.remove();
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("the size limit", () => {
  const limit = 200_000;
  const size = () => statSync(file()).size;

  it("costs nothing while Tasky takes the events", () => {
    const claim = open({ limit }).claim(job());
    const got: string[] = [];
    for (let n = 0; n < 600; n++) {
      claim.add(say(`${n} ${"x".repeat(1000)}`, "thinking"), USED);
      if (n % 10 === 9) got.push(...texts(drain(claim)));
      expect(size()).toBeLessThan(limit + 2000);
    }
    expect(got.map((t) => t.split(" ")[0])).toEqual(Array.from({ length: 600 }, (_, n) => `${n}`));
  });

  it("drops thoughts first, then the details of tools, then the oldest messages, and says so", () => {
    const x = "x".repeat(1000);
    const cases = [
      // Thoughts are enough.
      { thinking: 150, tool: 20, message: 30, left: { thinking: 0, details: 20, message: 30 } },
      { thinking: 60, tool: 100, message: 40, left: { thinking: 0, details: 0, message: 40 } },
    ];
    for (const c of cases) {
      const claim = open({ limit }).claim(job());
      claim.accept();
      for (let n = 0; n < c.message; n++) claim.add(say(`${n} ${x}`), USED);
      for (let n = 0; n < c.tool; n++) claim.add(tool(x), USED);
      for (let n = 0; n < c.thinking; n++) claim.add(say(x, "thinking"), USED);
      claim.add({ kind: "file", payload: { name: "plan.md", fileId: "file123456" } }, USED);
      const [left] = after(claim);
      const events = [...left.unsent()];
      // The ones that came after it was made smaller are there.
      expect(events.filter((e) => e.kind === "thinking").length).toBeLessThan(c.thinking / 2);
      expect(events.filter((e) => e.kind === "tool").length).toBe(c.tool);
      expect(events.filter((e) => e.kind === "tool" && e.payload.detail).length).toBe(c.left.details);
      expect(texts(events.filter((e) => e.kind === "message")).map((t) => t.split(" ")[0])).toEqual(Array.from({ length: c.message }, (_, n) => `${n}`));
      expect(events.at(-1)!.kind).toBe("file");
      const [note] = texts(events.filter((e) => e.kind === "note"));
      expect(note).toMatch(/\d+ thoughts/);
      expect(note.includes("details")).toBe(!c.left.details);
      expect(seqs(events)).toEqual([...new Set(seqs(events))].sort((a, b) => a - b));
      expect(left.state.accepted).toBe(true);
      left.remove();
    }

    const claim = open({ limit }).claim(job());
    for (let n = 0; n < 1000; n++) claim.add(say(`${n} ${x}`), USED);
    const events = texts([...claim.unsent()].filter((e) => e.kind === "message"));
    expect(events.at(-1)).toMatch(/^999 /);
    expect(events.length).toBeGreaterThan(80);
    expect(size()).toBeLessThan(limit + 2000);
    expect(readdirSync(dir).length).toBe(1);
  });

  it("leaves the events alone that are on their way", () => {
    const claim = open({ limit }).claim(job());
    for (let n = 0; n < 20; n++) claim.add(say(`${n}`, "thinking"), USED);
    const first = claim.batch();
    expect(first.length).toBe(20);
    for (let n = 0; n < 300; n++) claim.add(say("x".repeat(1000), "thinking"), USED);
    expect(seqs([...claim.unsent()].slice(0, 20))).toEqual(seqs(first));
    claim.sent();
    expect(claim.batch()[0].seq).toBeGreaterThan(24);
  });
});

describe("an end that Tasky didn't take", () => {
  const kept = (body: Parameters<Claim["end"]>[0] = done, was: Partial<RunJob> = {}) => {
    const claim = open().claim(job(was));
    claim.accept();
    claim.add(say("a"), USED);
    claim.end(body);
    claim.settle();
    return claim;
  };
  const again = (more: Partial<RunJob> = {}) => {
    const spool = open();
    const claim = spool.claim(job({ lease: "new", attempt: 2, next: { kind: "resume", text: "" }, ...more }));
    return { spool, claim, end: spool.earlier(claim) };
  };
  const failed = (retryable: boolean) => ({ outcome: "failed" as const, code: "claude_error" as const, message: "No", retryable });

  it.each([done, { outcome: "needs_input" as const, summary: "", questions: ["Which?"] }, failed(false)])("waits for the next attempt, also after a restart: $outcome", (body) => {
    kept(body);
    // Its lease is lost, so the start has nothing to send.
    expect(open().left()).toEqual([]);
    const { claim, end } = again();
    expect([end?.state.finish, texts(end!.unsent())]).toEqual([body, ["a"]]);
    claim.begin();
    expect(readdirSync(dir)).toEqual([`${ID}.2.jsonl`]);
  });

  it.each([failed(true), { outcome: "paused" as const }, { outcome: "canceled" as const }, { outcome: "waiting" as const, resumesAt: new Date().toISOString() }])("goes at once if the run is tried again anyway: $outcome", (body) => {
    kept(body);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each<[string, Partial<RunJob>]>([
    ["a person answered", { next: { kind: "answer", text: "Blue" } }],
    ["a person asked for changes", { next: { kind: "changes", text: "Blue" } }],
    ["the attempts began again", { attempt: 1 }],
    ["there was an attempt in between", { attempt: 3 }],
  ])("is not used when %s", (_, more) => {
    kept();
    const { claim, end } = again(more);
    expect(end).toBeUndefined();
    claim.begin();
    claim.remove();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is not used after an attempt that did something, even if that one's file is damaged", () => {
    const first = kept();
    const second = open().claim(job({ attempt: 1, next: { kind: "changes", text: "Blue" } }));
    second.release();
    expect(existsSync(first.file)).toBe(true);
    writeFileSync(second.file, "damaged");
    expect(again().end).toBeUndefined();
  });

  it("waits on while the attempt after it hasn't begun", () => {
    kept();
    const { claim } = again();
    const [left, ...more] = after(claim);
    expect([left.state.begun, more, readdirSync(dir).length]).toEqual([undefined, [], 2]);
    left.remove();
    expect(again().end?.state.finish).toEqual(done);
  });

  it.each(["later", "never"])("stays until its copy for the next attempt is on the disk too: %s", (when) => {
    kept();
    const { claim } = again();
    fails.write = "ENOSPC";
    claim.end(done);
    claim.replace();
    expect(readdirSync(dir)).toEqual([`${ID}.1.jsonl`, `${ID}.2.jsonl`]);
    fails.write = "";
    if (when === "later") {
      claim.release();
      expect(readdirSync(dir)).toEqual([`${ID}.2.jsonl`]);
      expect(open().left()[0].state).toMatchObject({ finish: done, begun: true });
    }
    // Tasky has it.
    claim.remove();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("goes after a week", () => {
    const { file: name } = kept();
    const old = Date.now() / 1000 - 8 * 86_400;
    utimesSync(name, old, old);
    open();
    expect(readdirSync(dir)).toEqual([]);
  });
});

it("finds many files, the newest of each run once", () => {
  const spool = open();
  const ids = Array.from({ length: 30 }, (_, n) => `run${String(n).padStart(7, "0")}`);
  for (const id of ids) for (const attempt of [1, 2]) spool.claim(job({ id, attempt })).release();
  expect(open().left().map((c) => [c.id, c.attempt])).toEqual(ids.map((id) => [id, 2]));
  expect(lines).toEqual([]);
});
