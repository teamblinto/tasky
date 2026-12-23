// Calls to Tasky's runner API (docs/ai-workflow-implementation-plan.md §6.2).
// Network errors, 408, 429, 5xx and a 4xx that isn't Tasky's (a proxy's) are
// tried again until the caller's signal aborts or the run's lease turns out to
// be lost. A file is given up after a while. Nothing here writes a log, and no
// error holds the address, the token or anything that was sent.
//
// What the callers must do themselves: remove secrets from a text before it
// gets here, since this cuts texts that are too long.
import { FEEDBACK_MAX, type ClaimBody, type ClaimReply, type EventsBody, type EventsReply, type FinishBody, type FinishReply, type RepoList, type RepoReply, type RepoReport, type RunEvent, type TaskForRun, type UsageReport, type UsedReport } from "../../lib/runner.ts";

const TIMEOUT = 30_000;
/** For a file's bytes: 25 MiB, Tasky's limit, takes 210 s at 1 Mbit/s. */
const FILE_TIMEOUT = 300_000;
/**
 * For how long a file is tried again. Longer for an upload: a deploy of Tasky
 * must not cost a result. A `retry-after` that is longer than what is left ends
 * the tries at once.
 */
const DOWNLOAD_PATIENCE = 120_000;
const UPLOAD_PATIENCE = 600_000;
const MAX_WAIT = 30_000;
/** A `retry-after` is obeyed up to this. */
const MAX_RETRY_AFTER = 300_000;
const MAX_BODY = 1024 * 1024;

/** A 2xx answer that isn't Tasky's: a sign-in page, another site. Tried again like a 5xx. */
class BadAnswer extends Error {}

/** The run isn't this runner's any more. Send nothing more for it. After a finish: there is nothing left to do. */
export class LeaseLost extends Error {
  constructor() {
    super("The run's lease is lost");
  }
}
/**
 * The run was cancelled, or given up, and its lease still holds: Tasky gives
 * and takes nothing for it any more, but still waits for a finish with
 * `canceled`. Only the calls for the task and its files throw this;
 * `sendEvents` answers `cancel` instead.
 */
export class RunCanceled extends Error {
  constructor() {
    super("The run is cancelled");
  }
}
/** A file was tried for long enough. */
export class Unreachable extends Error {
  constructor() {
    super("Tasky could not give or take the file");
  }
}
export class BadToken extends Error {
  constructor() {
    super("Tasky refused the token");
  }
}
/** Any other refusal. `code` is Tasky's error code. */
export class TaskyError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`Tasky answered ${status} (${code})`);
    this.status = status;
    this.code = code;
  }
}

type Unnumbered<E> = E extends RunEvent ? Omit<E, "seq"> : never;
/** Without secrets: they are removed before `fitEvent` cuts a text. */
export type NewEvent = Unnumbered<RunEvent>;

export type Tasky = ReturnType<typeof createTasky>;

type Call = {
  method?: "POST";
  lease?: string;
  body?: string | Uint8Array<ArrayBuffer>;
  type?: string;
  /** Of one try, the answer's body included. */
  timeout?: number;
  /** Ends the call: the request on its way and any further try. */
  signal?: AbortSignal;
  /** Ends further tries only. */
  stop?: AbortSignal;
  /** `lease_lost` doesn't mean here that the run is gone (`held`). */
  maybe?: boolean;
  /** A try got no clear answer, so Tasky may have done it all the same. */
  unsure?: () => void;
  /** No further try that would begin later than this. Without it, tries never end. */
  patience?: number;
};

export function createTasky(o: { url: string; token: string; fetch?: typeof fetch; onRetry?: (call: string, why: string) => void }) {
  // ponytail: one entry per lost lease until the runner restarts.
  const lost = new Set<string>();

  async function call<T>(name: string, path: string, c: Call, read: (res: Response) => Promise<T>): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${o.token}` };
    if (c.lease) headers["x-lease-token"] = c.lease;
    if (c.type) headers["content-type"] = c.type;
    // A call has one of the two. No AbortSignal.any: Node keeps a little of every
    // composite for as long as its source lives, and `stop` lives as long as the process.
    const either = c.signal ?? c.stop ?? new AbortController().signal;

    const began = performance.now();
    for (let tries = 0; ; tries++) {
      if (c.lease && lost.has(c.lease)) throw new LeaseLost();
      c.signal?.throwIfAborted();
      let wait = Math.min(1000 * 2 ** tries, MAX_WAIT);
      let why: string;
      // Not AbortSignal.timeout: tests can't move its clock.
      const attempt = new AbortController();
      const timer = setTimeout(() => attempt.abort(), c.timeout ?? TIMEOUT);
      const abort = () => attempt.abort(c.signal?.reason);
      c.signal?.addEventListener("abort", abort);
      try {
        const res = await (o.fetch ?? fetch)(`${o.url}/api/runner/${path}`, {
          method: c.method ?? "GET",
          headers,
          body: c.body,
          // Followed, the token would go wherever it points.
          redirect: "manual",
          signal: attempt.signal,
        });
        if (res.ok) return await read(res);
        const code = await errorCode(res);
        // Only Tasky's own refusal is final: a proxy's 4xx must not drop a finish.
        const temporary = res.status === 408 || res.status === 429 || res.status >= 500 || (res.status >= 400 && code === "unknown");
        if (!temporary) {
          if (res.status === 401) throw new BadToken();
          if (c.lease && code === "lease_lost") {
            if (!c.maybe) lost.add(c.lease);
            throw new LeaseLost();
          }
          throw new TaskyError(res.status, code);
        }
        wait = Math.max(wait, retryAfter(res));
        why = `HTTP ${res.status}`;
      } catch (error) {
        if (error instanceof LeaseLost || error instanceof BadToken || error instanceof TaskyError) throw error;
        c.signal?.throwIfAborted();
        why = error instanceof BadAnswer ? "bad answer" : networkCode(error);
      } finally {
        clearTimeout(timer);
        c.signal?.removeEventListener("abort", abort);
      }
      c.unsure?.();
      either.throwIfAborted();
      if (c.patience !== undefined && performance.now() - began + wait > c.patience) throw new Unreachable();
      o.onRetry?.(name, why);
      await sleep(wait, either);
      either.throwIfAborted();
    }
  }

  const post = <T>(name: string, path: string, body: unknown, is: (answer: Partial<T>) => boolean, c: Call = {}) =>
    call(name, path, { ...c, method: "POST", type: "application/json", body: typeof body === "string" ? body : JSON.stringify(body) }, answer<T>(is));

  const runPath = (run: string, what: string) => `runs/${encodeURIComponent(run)}/${what}`;

  const events = (run: string, lease: string, body: unknown, c: Pick<Call, "signal" | "patience">) =>
    post<EventsReply>("events", runPath(run, "events"), body, (a) => typeof a.cancel === "boolean", { ...c, lease });

  /**
   * For the task and its files. Tasky refuses them for a run it has requeued,
   * until events take the run back, and for a cancelled one, which can still be
   * finished. Only the answer to events tells these apart from a lost lease.
   */
  async function held<T>(run: string, lease: string, c: Call, go: (c: Call) => Promise<T>): Promise<T> {
    const own = { ...c, lease, maybe: true };
    // Throws LeaseLost if it is lost.
    const ask = async (refused: unknown) => {
      if (!(refused instanceof LeaseLost) || lost.has(lease)) throw refused;
      if ((await events(run, lease, { events: [] }, { signal: c.signal, patience: c.patience })).cancel) throw new RunCanceled();
    };
    try {
      return await go(own);
    } catch (error) {
      await ask(error);
    }
    try {
      return await go(own);
    } catch (error) {
      // Cancelled just now, maybe.
      await ask(error);
      throw error;
    }
  }

  return {
    /** `stop` ends the retrying only: a claim on its way may come back with a run. */
    claim: (body: ClaimBody, stop?: AbortSignal) => post<ClaimReply>("claim", "claim", fitClaim(body), (a) => Array.isArray(a.remove), { stop }),

    /** Sent in as many calls as their number and size need. An empty list renews the lease. */
    async sendEvents(run: string, lease: string, body: EventsBody, signal?: AbortSignal): Promise<EventsReply> {
      const send = (b: unknown) => events(run, lease, b, { signal });
      let cancel = false;
      for (const batch of batches(fitEvents(body))) {
        const sent = JSON.stringify(batch);
        try {
          cancel = (await send(sent)).cancel || cancel;
        } catch (error) {
          if (!(error instanceof TaskyError && error.status === 400)) throw error;
          // Never the same body again. What was refused is dropped, and a note says so.
          const [first] = batch.events;
          const note = { text: `Tasky refused ${batch.events.length} events, so they are missing here.` };
          const instead = JSON.stringify({ events: first ? [{ seq: first.seq, kind: "note", payload: note }] : [] });
          if (instead === sent) throw error;
          try {
            cancel = (await send(instead)).cancel || cancel;
          } catch (refused) {
            // The note goes too, and the other batches are still sent.
            if (!first || !(refused instanceof TaskyError && refused.status === 400)) throw refused;
          }
        }
      }
      return { cancel };
    },

    /** Tried until Tasky has it: a lost result means the run is paid for again. */
    async finish(run: string, lease: string, body: FinishBody, signal?: AbortSignal): Promise<FinishReply> {
      const send = (b: string) => post<FinishReply>("finish", runPath(run, "finish"), b, (a) => typeof a.state === "string", { lease, signal });
      const full = fitFinish(body);
      const bare: FinishBody = { ...full, usage: undefined, sessionId: undefined, used: undefined, ...(full.outcome === "completed" || full.outcome === "blocked" ? { files: [] } : {}) };
      const failed: FinishBody = { outcome: "failed", code: "bad_result", message: "Tasky refused the result of this run.", retryable: false };
      let refused: unknown;
      // Never the same body again after a 400: a finished run must not be repeated.
      for (const b of new Set([full, bare, failed].map((x) => JSON.stringify(x)))) {
        try {
          return await send(b);
        } catch (error) {
          if (!(error instanceof TaskyError && error.status === 400)) throw error;
          refused = error;
        }
      }
      throw refused;
    },

    /** The new state of a change in the repository. Without a lease: a change outlives its run. */
    report: (body: RepoReport, signal?: AbortSignal) => post<RepoReply>("report", "repo", body, (a) => typeof a.answer === "string", { signal }),

    /** The changes that wait for a person or have no run, and the pull requests to close. */
    changes: (signal?: AbortSignal) => call("changes", "repo", { signal }, answer<RepoList>((a) => Array.isArray(a.watch) && Array.isArray(a.close))),

    getTask: (run: string, lease: string, signal?: AbortSignal) =>
      held(run, lease, { signal }, (c) => call("task", runPath(run, "task"), c, answer<TaskForRun>((a) => typeof a.name === "string"))),

    getFile: (run: string, lease: string, id: string, signal?: AbortSignal) =>
      held(run, lease, { signal, timeout: FILE_TIMEOUT, patience: DOWNLOAD_PATIENCE }, (c) => call("file", runPath(run, `files?${new URLSearchParams({ id })}`), c, async (res) => new Uint8Array(await res.arrayBuffer()))),

    /** True when Tasky had a file with this id before this call sent one. */
    async putFile(run: string, lease: string, file: { id: string; name: string; data: Uint8Array<ArrayBuffer> }, signal?: AbortSignal): Promise<boolean> {
      const path = runPath(run, `files?${new URLSearchParams({ id: file.id, name: file.name })}`);
      let unsure = false;
      try {
        const c: Call = { method: "POST", signal, type: "application/octet-stream", body: file.data, timeout: FILE_TIMEOUT, patience: UPLOAD_PATIENCE, unsure: () => (unsure = true) };
        await held(run, lease, c, (own) => call("upload", path, own, answer<{ id: string }>((a) => typeof a.id === "string")));
      } catch (error) {
        // The runner chose the id, so this file is already there.
        if (!(error instanceof TaskyError && error.code === "id_conflict")) throw error;
        return !unsure;
      }
      return false;
    },
  };
}

/** Waits `ms`, less when `signal` aborts. Not node:timers/promises, whose clock tests can't move. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) return done();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
  });
}

/** Reads a 2xx answer's JSON, and throws BadAnswer unless it `is` what this call gets from Tasky. */
const answer =
  <T>(is: (body: Partial<T>) => boolean) =>
  async (res: Response): Promise<T> => {
    const body = (await res.json().catch((error: unknown) => {
      // Anything else is the connection, not the answer.
      throw error instanceof SyntaxError ? new BadAnswer() : error;
    })) as Partial<T> | null;
    if (!body || !is(body)) throw new BadAnswer();
    return body as T;
  };

/** Tasky's error code, and nothing else that an answer may hold. */
async function errorCode(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? body.error : "unknown";
}

function retryAfter(res: Response): number {
  const value = res.headers.get("retry-after") ?? "";
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.min(ms, MAX_RETRY_AFTER) : 0;
}

/** Such as ECONNREFUSED. Never the message of a failed fetch: it can hold the address. */
function networkCode(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "network error";
}

// What Tasky would answer 400 to (§6.2, "Sizes"), brought within its limit.

const isWord = (value: string | undefined, max: number): value is string => !!value && value.length <= max && /^[\x20-\x7e]+$/.test(value);
const start = (text: string, max: number) => text.slice(0, max);

function fitClaim(body: ClaimBody): ClaimBody {
  return {
    ...body,
    usage: body.usage && body.usage.filter((w) => isWord(w.window, 64)).slice(0, 20),
    folders: body.folders?.slice(0, 1000),
    repos: body.repos?.filter((name) => isWord(name, 140)).slice(0, 20),
  };
}

const fitUsage = (usage: UsageReport | undefined) => (usage && isWord(usage.sessionId, 200) ? usage : undefined);

const fitUsed = ({ turns, seconds }: UsedReport): UsedReport => ({ turns: Math.round(turns), seconds: Math.round(seconds) });

/** Also for an event that has no number yet. */
export function fitEvent<E extends NewEvent>(event: E): E;
export function fitEvent(event: NewEvent): NewEvent {
  if (event.kind === "tool") {
    const { toolId, label, detail, state } = event.payload;
    const id = toolId.replace(/[^\x20-\x7e]/g, "?").slice(0, 200) || "?";
    return { ...event, payload: { toolId: id, label: start(label, 200), detail: start(detail, 2000), state } };
  }
  if (event.kind === "file") {
    const { name, fileId, reason } = event.payload;
    return { ...event, payload: { name: start(name, 500), fileId: isWord(fileId ?? undefined, 64) ? fileId : null, reason: reason && start(reason, 500) } };
  }
  return { ...event, payload: { text: start(event.payload.text, 20_000) } };
}

function fitEvents({ events, sessionId, remote, usage, used }: EventsBody): EventsBody {
  return {
    events: events.map(fitEvent),
    sessionId: isWord(sessionId, 200) ? sessionId : undefined,
    remote: remote && {
      state: remote.state,
      sessionId: isWord(remote.sessionId, 200) ? remote.sessionId : undefined,
      url: remote.url?.startsWith("https://") && remote.url.length <= 2000 ? remote.url : undefined,
    },
    usage: fitUsage(usage),
    used: used && fitUsed(used),
  };
}

/** At most 64 events and 1 MiB each. The session, link and usage go with the first. */
function batches({ events, ...rest }: EventsBody): EventsBody[] {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const all: EventsBody[] = [{ ...rest, events: [] }];
  let bytes = size(all[0]);
  for (const event of events) {
    const add = size(event) + 1;
    let batch = all[all.length - 1];
    if (batch.events.length === 64 || (batch.events.length && bytes + add > MAX_BODY)) {
      all.push((batch = { events: [] }));
      bytes = size(batch);
    }
    batch.events.push(event);
    bytes += add;
  }
  return all;
}

/** Also for the file: only what fits is worth keeping. */
export function fitFinish(body: FinishBody): FinishBody {
  const ending = { usage: fitUsage(body.usage), sessionId: isWord(body.sessionId, 200) ? body.sessionId : undefined, used: body.used && fitUsed(body.used) };
  switch (body.outcome) {
    case "completed":
      return { ...body, ...ending, summary: start(body.summary, 20_000), files: body.files.filter((id) => isWord(id, 64)).slice(0, 50) };
    case "needs_input":
      if (!body.questions.length) return { ...ending, outcome: "failed", code: "bad_result", message: "Claude asked for input without a question.", retryable: false };
      return { ...body, ...ending, summary: start(body.summary, 20_000), questions: body.questions.slice(0, 10).map((q) => start(q, 2000)) };
    case "changes":
      return { ...body, ...ending, summary: start(body.summary, 20_000), feedback: start(body.feedback, FEEDBACK_MAX) };
    case "blocked":
      return { ...body, ...ending, summary: start(body.summary, 20_000), reason: start(body.reason, 2000), files: body.files.filter((id) => isWord(id, 64)).slice(0, 50) };
    case "failed":
      // Of an error output the end says what happened.
      return { ...body, ...ending, message: body.message.slice(-2000) };
    default:
      return { ...body, ...ending };
  }
}
