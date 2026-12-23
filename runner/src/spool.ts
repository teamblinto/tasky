// What a run did and how it ended, on disk until Tasky has it: a runner that was
// stopped or killed sends the rest when it starts again. One file per claim,
// <run id>.<n>.jsonl, the newest with the highest n. Its first line is the claim
// with the lease, a secret. Every other line is a change: an event, or something
// the runner must still know. A line is only ever added, and the last one that
// says something counts. Only a file that gets too large is written anew.
//
// Each line is written at once, so a killed runner loses none. It is synced to
// the disk within a second, so a power loss costs no more than that.
//
// Nothing here throws. While a file can't be written, its lines wait in memory.
import { chmodSync, closeSync, constants, fdatasync, fdatasyncSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isValidId } from "../../lib/ids.ts";
import type { FailCode, FinishBody, RunEvent, RunJob, UsedReport } from "../../lib/runner.ts";
import type { NewEvent } from "./tasky.ts";

const MiB = 1024 * 1024;
/** Of one file. */
const LIMIT = 50 * MiB;
/** Of what one run may hold in memory while its file can't be written. */
const MEMORY = 8 * MiB;
/** No line of ours comes near this. */
const MAX_LINE = 4 * MiB;
/** For ends that nobody asked for again, and files that nobody can read. */
const KEEP = 7 * 86_400_000;
const SYNC = 1_000;
const TRY_AGAIN = 1_000;
/** For how long events that can't be read hold up the ones after them. */
const UNREADABLE = 60_000;

// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its ProviderCommitBatch.ts, at 2d4fe89052.
export const MAX_EVENTS = 64;
export const MAX_BYTES = MiB;

const { O_RDWR, O_CREAT, O_EXCL, O_TRUNC, O_NOFOLLOW, O_NONBLOCK } = constants;

// Checked again when a file is read: what is damaged must not be sent as
// something else. Tasky has the last word (lib/runner.ts).
const count = z.number().int().nonnegative();
const event = z.discriminatedUnion("kind", [
  z.object({ seq: count, kind: z.enum(["message", "thinking", "note", "human", "progress"]), payload: z.object({ text: z.string() }) }),
  z.object({ seq: count, kind: z.literal("tool"), payload: z.object({ toolId: z.string(), label: z.string(), detail: z.string(), state: z.enum(["started", "done", "failed"]) }) }),
  z.object({ seq: count, kind: z.literal("file"), payload: z.object({ name: z.string(), fileId: z.string().nullable(), reason: z.string().optional() }) }),
]) satisfies z.ZodType<RunEvent>;
const used = z.object({ turns: z.number(), seconds: z.number() });
const ending = {
  usage: z.object({ sessionId: z.string(), usd: z.number(), input: count, output: count, cacheRead: count, cacheWrite: count }).optional(),
  used: used.optional(),
  sessionId: z.string().optional(),
};
const finish = z.discriminatedUnion("outcome", [
  z.object({ ...ending, outcome: z.literal("completed"), summary: z.string(), files: z.array(z.string()) }),
  z.object({ ...ending, outcome: z.literal("needs_input"), summary: z.string(), questions: z.array(z.string()) }),
  z.object({ ...ending, outcome: z.literal("failed"), code: z.string().transform((code) => code as FailCode), message: z.string(), retryable: z.boolean() }),
  z.object({ ...ending, outcome: z.literal("waiting"), resumesAt: z.string() }),
  z.object({ ...ending, outcome: z.literal("paused") }),
  z.object({ ...ending, outcome: z.literal("canceled") }),
]) satisfies z.ZodType<FinishBody>;

const HEAD = z.object({
  v: z.literal(1),
  id: z.string(),
  taskId: z.string(),
  lease: z.string().min(1),
  attempt: count,
  nextSeq: count,
  /** Claude was to hear an answer or a request for changes. */
  decided: z.boolean(),
});
type Head = z.infer<typeof HEAD>;

const STATE = z.object({
  /** The number of the last event that Tasky has. */
  sent: count.optional(),
  used: used.optional(),
  session: z.string().optional(),
  /** Claude has accepted the message it was given: events may be sent. */
  accepted: z.boolean().optional(),
  /** The work on this claim itself has begun, so what an earlier one left is over. */
  begun: z.boolean().optional(),
  /** The runner was asked to stop: no crash. */
  stopping: z.boolean().optional(),
  finish: finish.optional(),
  /** The lease is gone. */
  lost: z.boolean().optional(),
});
type State = z.infer<typeof STATE>;
const LINE = STATE.extend({ event: event.optional() });
type Line = z.infer<typeof LINE>;

function parse<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
const write = (line: object) => `${JSON.stringify(line)}\n`;
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code ?? "Error";

/** The whole lines between two places of a file, each with the place after it. */
function* linesOf(fd: number, from: number, to: number): Generator<{ text: string; end: number }> {
  const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, Math.max(0, to - from)));
  let rest = Buffer.alloc(0);
  let end = from;
  for (let at = from; at < to; ) {
    const n = readSync(fd, chunk, 0, Math.min(chunk.length, to - at), at);
    if (!n) return;
    at += n;
    const data = Buffer.concat([rest, chunk.subarray(0, n)]);
    let start = 0;
    for (let stop = data.indexOf(10); stop >= 0; stop = data.indexOf(10, start)) {
      end += stop + 1 - start;
      yield { text: data.toString("utf8", start, stop), end };
      start = stop + 1;
    }
    rest = data.subarray(start);
    // Not ours: it must not fill the memory.
    if (rest.length > MAX_LINE) {
      end += rest.length;
      rest = Buffer.alloc(0);
      yield { text: "", end };
    }
  }
}

function writeAll(fd: number, data: Buffer, at: number): void {
  for (let done = 0; done < data.length; ) done += writeSync(fd, data, done, data.length - done, at + done);
}

/**
 * Of events that take more than `budget` bytes, the most useful ones: no
 * thoughts, then no details of tools, then no more of the oldest messages. What
 * is left out is counted in `gone` while `keep` is read.
 */
function thin(events: () => Iterable<RunEvent>, budget: number) {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) + 1;
  const detail = (e: RunEvent) => (e.kind === "tool" && e.payload.detail ? size(e.payload.detail) - 3 : 0);
  const gone = { thoughts: 0, details: 0, messages: 0 };
  let [all, thoughts, details] = [0, 0, 0];
  for (const e of events()) {
    all += size(e);
    if (e.kind === "thinking") thoughts += size(e);
    details += detail(e);
  }
  if (all <= budget) return { keep: events(), gone };
  const noDetails = all - thoughts > budget;
  // ponytail: what tools and files did is never dropped, about 150 bytes each.
  let over = all - thoughts - details - budget;
  function* keep(): Generator<RunEvent> {
    for (const e of events()) {
      if (e.kind === "thinking") gone.thoughts++;
      else if (e.kind === "tool" && noDetails && e.payload.detail) {
        gone.details++;
        yield { ...e, payload: { ...e.payload, detail: "" } };
      } else if (over > 0 && (e.kind === "message" || e.kind === "progress")) {
        gone.messages++;
        over -= size(e);
      } else yield e;
    }
  }
  return { keep: keep(), gone };
}

function missing({ thoughts, details, messages }: ReturnType<typeof thin>["gone"]): string {
  const parts = [thoughts && `${thoughts} thoughts`, details && `the details of ${details} tool calls`, messages && `${messages} older messages`].filter(Boolean);
  return parts.length ? `Tasky did not take events for a long time and they became too many, so these are missing here: ${parts.join(", ")}.` : "";
}

/** After these, Tasky doesn't try the run again by itself. */
const isFinal = (end: FinishBody | undefined) => end?.outcome === "completed" || end?.outcome === "needs_input" || (end?.outcome === "failed" && !end.retryable);

type Options = { log: (line: string) => void; limit: number; memory: number; /** The files of earlier claims of the run go. */ dropEarlier: (claim: Claim) => void; onRemove: (claim: Claim) => void };
/** What is in a file that was there: `at` is where the first event is that Tasky doesn't have. */
type Found = { state: State; size: number; at: number; seq: number; unsent: number; bytes: number };

export type Claim = ReturnType<typeof createClaim>;

function createClaim(file: string, n: number, head: Head, o: Options, found?: Found) {
  let state: State = found?.state ?? {};
  let seq = found?.seq ?? head.nextSeq;
  /** Of the events that Tasky doesn't have: their number and bytes. */
  let unsent = found?.unsent ?? 0;
  let bytes = found?.bytes ?? 0;

  let fd: number | undefined;
  /** The file has its first line. */
  let made = !!found;
  let size = found?.size ?? 0;
  let at = found?.at ?? 0;
  let limit = o.limit;
  /** What couldn't be written yet. */
  let tail: { text: string; event: boolean }[] = [];
  let tailBytes = 0;
  let trouble = "";
  let retryAt = 0;
  /** The batch on its way: up to a place in the file, or so many lines of `tail`. */
  let flying: { end: number; lines: number; events: number; bytes: number; last: number } | undefined;
  let removed = false;
  /** Since when the events in the file can't be read. */
  let unreadable: number | undefined;
  /** The earlier claims' files go once this one has everything. */
  let replacing = false;
  const dropReplaced = () => {
    if (!replacing || tail.length) return;
    replacing = false;
    o.dropEarlier(claim);
  };

  let timer: NodeJS.Timeout | undefined;
  let syncing = false;
  /** To be closed when the sync is over: the number may be another file's after that. */
  const toClose: number[] = [];
  const close = (one: number) => {
    try {
      closeSync(one);
    } catch {}
  };
  const shut = (one: number) => (syncing ? void toClose.push(one) : close(one));
  function syncSoon(): void {
    timer ??= setTimeout(() => {
      timer = undefined;
      if (fd === undefined) return;
      if (syncing) return syncSoon();
      syncing = true;
      fdatasync(fd, () => {
        syncing = false;
        for (const one of toClose.splice(0)) close(one);
      });
    }, SYNC).unref();
  }

  function complain(error: unknown): void {
    const now = codeOf(error);
    if (now !== trouble) o.log(`run ${head.id}: its file can't be used (${now}), so a crash may lose what it does`);
    trouble = now;
    retryAt = performance.now() + TRY_AGAIN;
  }

  const top = () => write(head) + write(state);
  function openFile(): number {
    if (fd !== undefined) return fd;
    if (!made) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    return (fd = openSync(file, O_RDWR | O_NOFOLLOW | (made ? 0 : O_CREAT | O_EXCL), 0o600));
  }

  function flush(): void {
    if (!tail.length || flying?.lines || removed || performance.now() < retryAt) return;
    try {
      const to = openFile();
      const first = made ? "" : top();
      const data = Buffer.from(first + tail.map((line) => line.text).join(""));
      writeAll(to, data, size);
      if (!made) at = Buffer.byteLength(first);
      made = true;
      size += data.length;
      tail = [];
      tailBytes = 0;
      if (trouble) o.log(`run ${head.id}: its file can be used again`);
      trouble = "";
      syncSoon();
    } catch (error) {
      complain(error);
      try {
        // Half a line, if the disk is full.
        if (fd !== undefined) ftruncateSync(fd, size);
      } catch {}
      return;
    }
    dropReplaced();
    if (size > limit) compact();
  }

  function put(line: Line): void {
    if (removed) return;
    const text = write(line);
    tail.push({ text, event: !!line.event });
    tailBytes += Buffer.byteLength(text);
    flush();
    if (tailBytes > o.memory) thinTail();
  }

  function* eventsIn(from: number, to: number): Generator<RunEvent> {
    if (from >= to) return;
    for (const { text } of linesOf(openFile(), from, to)) {
      const found = parse(LINE, text)?.event;
      if (found) yield found;
    }
  }
  function* eventsOf(lines: typeof tail): Generator<RunEvent> {
    for (const line of lines) if (line.event) yield (JSON.parse(line.text) as { event: RunEvent }).event;
  }

  function note(gone: Parameters<typeof missing>[0]): void {
    const text = missing(gone);
    if (text) add({ kind: "note", payload: { text } });
  }

  /** Writes the file anew, without what Tasky has, and with half of the limit at most. */
  function compact(): void {
    const part = `${file}.part`;
    let to: number | undefined;
    let gone: Parameters<typeof missing>[0];
    // Counted here: the new file may not be readable just then.
    let [events, length] = [flying?.events ?? 0, flying?.bytes ?? 0];
    try {
      const from = openFile();
      to = openSync(part, O_RDWR | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600);
      let end = 0;
      let waiting: string[] = [];
      let held = 0;
      const out = (text: string, now = false) => {
        waiting.push(text);
        held += text.length;
        if (!now && held < 256 * 1024) return;
        const data = Buffer.from(waiting.join(""));
        writeAll(to!, data, end);
        end += data.length;
        waiting = [];
        held = 0;
      };
      out(top(), true);
      const start = end;
      const onItsWay = flying ? flying.end - at : 0;
      // As it is: `sent` counts on its length.
      for (const { text } of linesOf(from, at, at + onItsWay)) out(`${text}\n`);
      const rest = thin(() => eventsIn(at + onItsWay, size), o.limit / 2 - onItsWay);
      for (const e of rest.keep) {
        const text = write({ event: e });
        events++;
        length += text.length;
        out(text);
      }
      out("", true);
      gone = rest.gone;
      fsyncSync(to);
      renameSync(part, file);
      shut(from);
      fd = to;
      to = undefined;
      size = end;
      at = start;
      if (flying) flying.end = start + onItsWay;
      limit = Math.max(o.limit, size * 2);
    } catch (error) {
      complain(error);
      // Not at every line from now on.
      limit = size + o.limit / 5;
      try {
        if (to !== undefined) closeSync(to);
        unlinkSync(part);
      } catch {}
      return;
    }
    unsent = events;
    bytes = length;
    note(gone);
  }

  function thinTail(): void {
    const kept = tail.slice(0, flying?.lines ?? 0);
    const rest = tail.slice(kept.length);
    const { keep, gone } = thin(() => eventsOf(rest), o.memory / 2);
    // The file needs the state too, if it takes something again.
    tail = [...kept, ...Array.from(keep, (e) => ({ text: write({ event: e }), event: true })), { text: write(state), event: false }];
    const before = tailBytes;
    tailBytes = tail.reduce((sum, line) => sum + Buffer.byteLength(line.text), 0);
    unsent -= gone.thoughts + gone.messages;
    bytes = Math.max(0, bytes - Math.max(0, before - tailBytes));
    note(gone);
  }

  function* all(): Generator<RunEvent> {
    try {
      yield* eventsIn(at, size);
    } catch (error) {
      complain(error);
    }
    yield* eventsOf(tail);
  }

  function add(e: NewEvent, now = state.used): void {
    if (removed) return;
    const next = { ...e, seq: seq++ } as RunEvent;
    unsent++;
    bytes += write({ event: next }).length;
    if (now) state.used = now;
    put({ event: next, used: now });
  }
  function set(change: State): void {
    state = { ...state, ...change };
    put(change);
  }

  const claim = {
    ...head,
    file,
    n,
    get state(): Readonly<State> {
      return state;
    },
    /** How many events Tasky doesn't have, and about how many bytes they are. */
    waiting: () => unsent,
    bytes: () => bytes,
    /** Without secrets. `used`: what the run has used by now. */
    add: (e: NewEvent, now: UsedReport) => add(e, now),
    /** The next events for one call: 64 or 1 MiB at most. Stays the same until `sent`. None though some wait: they can't be read now, so ask again a little later. */
    batch(): RunEvent[] {
      flying = undefined;
      flush();
      const events: RunEvent[] = [];
      let length = 0;
      const fits = (more: number) => events.length < MAX_EVENTS && (!events.length || length + more <= MAX_BYTES);
      const fly = (end: number, lines: number) => {
        flying = { end, lines, events: events.length, bytes: length, last: events[events.length - 1].seq };
        return events;
      };
      let end = at;
      try {
        if (at < size) {
          for (const line of linesOf(openFile(), at, size)) {
            const e = parse(LINE, line.text)?.event;
            if (e && !fits(line.text.length + 1)) break;
            if (e) {
              events.push(e);
              length += line.text.length + 1;
            }
            end = line.end;
          }
        }
        unreadable = undefined;
      } catch (error) {
        complain(error);
        if (!events.length) {
          unreadable ??= performance.now();
          if (performance.now() - unreadable < UNREADABLE) return [];
          // They are lost, but the run isn't.
          unreadable = undefined;
          at = size;
          const rest = tail.filter((line) => line.event);
          const lost = unsent - rest.length;
          unsent = rest.length;
          bytes = rest.reduce((sum, line) => sum + line.text.length, 0);
          if (lost) add({ kind: "note", payload: { text: `The runner could not read ${lost} events of this run from its disk, so they are missing here.` } });
          // The note goes now, from memory: written to this file, it might not be readable either.
          end = at;
        }
      }
      if (events.length) return fly(end, 0);
      at = end;
      let lines = 0;
      for (const line of tail) {
        if (line.event) {
          if (!fits(line.text.length)) break;
          events.push(...eventsOf([line]));
          length += line.text.length;
        }
        lines++;
      }
      if (events.length) return fly(at, lines);
      unsent = bytes = 0;
      return [];
    },
    /** Tasky has the batch, or will never take it. */
    sent(): void {
      if (!flying) return;
      const { end, lines, events, bytes: length, last } = flying;
      flying = undefined;
      at = end;
      tailBytes -= tail.splice(0, lines).reduce((sum, line) => sum + Buffer.byteLength(line.text), 0);
      unsent = Math.max(0, unsent - events);
      bytes = Math.max(0, bytes - length);
      set({ sent: last });
    },
    /** All events that Tasky doesn't have, as far as anyone knows. */
    unsent: all,
    accept: () => set({ accepted: true }),
    session: (id: string) => void (state.session !== id && set({ session: id })),
    /** The runner was asked to stop. */
    stop: () => set({ stopping: true }),
    /** From here on the run's earlier claims are over, and their files go. */
    begin(): void {
      set({ begun: true });
      o.dropEarlier(claim);
    },
    /** The same for an end that was taken over from an earlier claim: that file goes once this one has the end. */
    replace(): void {
      replacing = true;
      set({ begun: true });
      dropReplaced();
    },
    /** Tasky has given the run away. */
    lose: () => set({ lost: true }),
    /** How the run ended. The last word counts. */
    end(body: FinishBody): void {
      retryAt = 0;
      set({ finish: body });
      try {
        if (fd !== undefined) fdatasyncSync(fd);
      } catch {}
    },
    /** No call with this lease can bring anything any more. An end that is worth it waits for the next attempt. */
    settle(): void {
      if (!isFinal(state.finish)) return claim.remove();
      claim.lose();
      claim.release();
    },
    /** Closes the file. It can still be used. */
    release(): void {
      flying = undefined;
      retryAt = 0;
      flush();
      clearTimeout(timer);
      timer = undefined;
      if (fd === undefined) return;
      try {
        fdatasyncSync(fd);
      } catch {}
      shut(fd);
      fd = undefined;
    },
    remove(): void {
      if (removed) return;
      removed = true;
      clearTimeout(timer);
      tail = [];
      unsent = bytes = 0;
      try {
        if (made || fd !== undefined) unlinkSync(file);
      } catch (error) {
        if (codeOf(error) !== "ENOENT") {
          o.log(`run ${head.id}: its file can't be deleted (${codeOf(error)})`);
          // Then nothing in it may be used again.
          try {
            ftruncateSync(openFile(), 0);
          } catch {}
        }
      }
      if (fd !== undefined) shut(fd);
      fd = undefined;
      dropReplaced();
      o.onRemove(claim);
    },
  };
  if (!found) {
    retryAt = 0;
    // Its first line, at once. The folder too, or a power loss could take the name.
    put({});
    if (fd !== undefined) {
      try {
        fdatasyncSync(fd);
        const folder = openSync(path.dirname(file), O_NOFOLLOW);
        try {
          fsyncSync(folder);
        } finally {
          closeSync(folder);
        }
      } catch {}
    }
  }
  return claim;
}

const NAME = /^([a-z0-9]+)\.([1-9]\d{0,8})\.jsonl(\.part)?$/;

export type Spool = ReturnType<typeof createSpool>;

/** Reads what an earlier runner left in `dir`, a folder for this alone. One runner only may use it. */
export function createSpool({ dir, log, limit = LIMIT, memory = MEMORY }: { dir: string; log: (line: string) => void; limit?: number; memory?: number }) {
  let claims: Claim[] = [];
  const o: Options = {
    log,
    limit,
    memory,
    dropEarlier: (claim) => before(claim).forEach((c) => c.remove()),
    onRemove: (claim) => void (claims = claims.filter((c) => c !== claim)),
  };
  /** The run's earlier claims, the newest first. */
  const before = (claim: Pick<Claim, "id" | "n">) => claims.filter((c) => c.id === claim.id && c.n < claim.n).sort((a, b) => b.n - a.n);

  let trouble = "";
  function folder(): { id: string; n: number; name: string; part: boolean }[] {
    let names: string[] = [];
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      names = readdirSync(dir);
      trouble = "";
    } catch (error) {
      if (codeOf(error) !== trouble) log(`the folder for events can't be used (${(trouble = codeOf(error))}), so a crash may lose what runs do`);
    }
    return names.flatMap((name) => {
      const [, id, n, part] = NAME.exec(name) ?? [];
      return id && isValidId(id) ? [{ id, n: Number(n), name, part: !!part }] : [];
    });
  }

  /** Null if it isn't a file of ours, whole enough to be used. */
  function read(file: string, id: string, n: number): Claim | null {
    // A pipe with this name must not hold up the start.
    const fd = openSync(file, O_RDWR | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return null;
      let head: Head | null = null;
      let state: State = {};
      let size = 0;
      let first = 0;
      let bad = 0;
      let seq = 0;
      for (const { text, end } of linesOf(fd, 0, stat.size)) {
        size = end;
        if (!head) {
          head = parse(HEAD, text);
          if (head?.id !== id) return null;
          first = end;
          seq = head.nextSeq;
          continue;
        }
        const line = parse(LINE, text);
        if (!line) bad++;
        else {
          const { event: e, ...change } = line;
          state = { ...state, ...change };
          if (e) seq = Math.max(seq, e.seq + 1);
        }
      }
      if (!head) return null;
      if (bad) log(`run ${id}: ${bad} lines of its file are damaged, so they are left out`);
      // What is behind the last whole line would be in the way of the next one.
      ftruncateSync(fd, size);
      let at = first;
      let [unsent, bytes] = [0, 0];
      for (const { text, end } of linesOf(fd, first, size)) {
        const e = parse(LINE, text)?.event;
        if (e && e.seq <= (state.sent ?? 0)) at = end;
        else if (e) {
          unsent++;
          bytes += text.length + 1;
        }
      }
      return createClaim(file, n, head, o, { state, size, at, seq, unsent, bytes });
    } finally {
      closeSync(fd);
    }
  }

  const unreadable: { id: string; n: number }[] = [];
  for (const { id, n, name, part } of folder()) {
    const file = path.join(dir, name);
    try {
      // Half of a file that was being written anew. The old one is still there.
      if (part) {
        unlinkSync(file);
        continue;
      }
      const old = Date.now() - lstatSync(file).mtimeMs > KEEP;
      let why = "damaged, or of another version";
      let claim: Claim | null = null;
      try {
        claim = read(file, id, n);
      } catch (error) {
        why = codeOf(error);
      }
      if (claim) {
        claims.push(claim);
        if (claim.state.lost && (old || !isFinal(claim.state.finish))) claim.remove();
      } else {
        unreadable.push({ id, n });
        if (old) unlinkSync(file);
        else log(`the event file ${name} can't be used (${why})`);
      }
    } catch (error) {
      log(`the event file ${name} can't be used (${codeOf(error)})`);
    }
  }
  // Nobody knows what that attempt did, so an end from before it may be out of date.
  for (const { id, n } of unreadable) before({ id, n }).filter((c) => c.state.lost).forEach((c) => c.remove());

  return {
    /** Begins the file of a run that was just claimed. */
    claim(job: Pick<RunJob, "id" | "taskId" | "lease" | "attempt" | "nextSeq" | "next">): Claim {
      const { id, taskId, lease, attempt, nextSeq, next } = job;
      const taken = [...folder(), ...claims].filter((c) => c.id === id).map((c) => c.n);
      const n = Math.max(0, ...taken) + 1;
      const claim = createClaim(path.join(dir, `${id}.${n}.jsonl`), n, { v: 1, id, taskId, lease, attempt, nextSeq, decided: next.kind === "answer" || next.kind === "changes" }, o);
      claims.push(claim);
      return claim;
    },
    /** The claims that an earlier runner left and that may still hold: of each run the newest. Ask before the first claim. */
    left(): Claim[] {
      const newest = claims.filter((c) => !claims.some((d) => d.id === c.id && d.n > c.n));
      for (const claim of newest) {
        // A newer claim has taken their lease. Only an end can still be of use, and only until that one began.
        for (const c of before(claim)) if (claim.state.begun || !isFinal(c.state.finish)) c.remove();
      }
      return newest.filter((c) => !c.state.lost);
    },
    /**
     * The end that the attempt before this one had, if Tasky never took it and it
     * is still what is wanted: work that is done must not be done twice. It must
     * belong to this very piece of work. Had Tasky taken it, the run could only
     * come back after a person's decision, with its attempts counted from 0
     * again. One attempt later can still be after a decision, if the first claim
     * since then got lost. Then the job still has the decision, since Claude
     * never heard it. It may read like the one before, so nothing is compared:
     * the work is done again, and never is an old result taken for the new one.
     */
    earlier(claim: Claim): Claim | undefined {
      const [last] = before(claim);
      return last && isFinal(last.state.finish) && last.attempt + 1 === claim.attempt && !claim.decided ? last : undefined;
    },
  };
}
