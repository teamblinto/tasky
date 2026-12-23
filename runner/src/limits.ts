// What Tasky is told about Claude's usage windows and the login, in its claim.
// A wrong value here holds every run back, so what isn't known isn't made up.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import type { Query, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ClaimBody, UsageWindow } from "../../lib/runner.ts";
import { claudeEnv } from "./launch.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;
/** The longest window is a week: a reset further off is wrong, and would hold the runs until then. */
const MAX_RESET = 8 * 86_400_000;
const WAIT_FOR_USAGE = 5_000;
/** Before the second look at a login that seems lost. */
const LOOK_AGAIN = 5_000;

/**
 * The windows that hold for every run. Tasky starts none while one of them is
 * nearly full, so the ones of a single model stay out: a run that hits one
 * waits by itself.
 */
const WINDOWS = ["five_hour", "seven_day"] as const;
const isShared = (name: unknown): name is (typeof WINDOWS)[number] => WINDOWS.includes(name as (typeof WINDOWS)[number]);

const passed = (w: UsageWindow, now: number): UsageWindow => (w.resetsAt && Date.parse(w.resetsAt) <= now ? { ...w, percent: 0 } : w);

/** `percent` is 0-100, `resetsAt` in ms. */
function usageWindow(window: string, percent: number | null | undefined, resetsAt: number, now: number): UsageWindow {
  return passed(
    {
      window,
      percent: Number.isFinite(percent) ? Math.round(Math.min(Math.max(percent!, 0), 100) * 10) / 10 : null,
      resetsAt: resetsAt > 0 && resetsAt - now <= MAX_RESET ? new Date(resetsAt).toISOString() : null,
    },
    now,
  );
}

/** The windows as Claude Code has them for the account, or null when it doesn't say. */
export async function readUsage(q: Query, now = Date.now()): Promise<UsageWindow[] | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const answer = await Promise.race([
      // Without the scan of the local sessions, which takes long and isn't used.
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise<null>((done) => void (timer = setTimeout(done, WAIT_FOR_USAGE, null))),
    ]);
    const windows = WINDOWS.flatMap((name) => {
      const w = answer?.rate_limits?.[name];
      return w ? [usageWindow(name, w.utilization, Date.parse(w.resets_at ?? ""), now)] : [];
    });
    return windows.length ? windows : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Why the login is unknown, in words of the runner's own that may be logged. */
class NoAnswer extends Error {}

/** What `claude auth status` prints, also when it ends with 1 because nobody is signed in. It holds the account's email: never log it. */
export function authStatus(command?: string, timeout = 30_000): Promise<string> {
  // As a run gets it: without the runner's token.
  const env = claudeEnv(process.env, homedir());
  delete env.TMPDIR;
  // SIGKILL: the claims wait for this, so it must end.
  return new Promise((done, fail) =>
    execFile(command ?? claudeProgram(), ["auth", "status"], { env, timeout, killSignal: "SIGKILL" }, (error, stdout) => {
      // Signed out ends with 1 and prints the answer. Only the code: the error's words hold the output.
      if (error && !stdout.trimStart().startsWith("{")) fail(new NoAnswer(`claude auth status failed (${error.signal ?? error.code})`));
      else done(stdout);
    }),
  );
}

/** The Claude Code that the SDK brings, which runs use. */
function claudeProgram(): string {
  const sdk = createRequire(createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk"));
  const name = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  try {
    return sdk.resolve(`${name}/claude`);
  } catch {
    return sdk.resolve(`${name}-musl/claude`);
  }
}

const status = z.object({ loggedIn: z.boolean(), loginExpiresAt: z.string().nullish() });

/**
 * Whether Claude is signed in, and until when at the latest. Throws when that
 * can't be told: calling it lost would stop every run.
 */
export async function readLogin(run: () => Promise<string> = () => authStatus()): Promise<ClaimBody["login"]> {
  const out = await run();
  let answer: z.infer<typeof status>;
  try {
    answer = status.parse(JSON.parse(out));
  } catch {
    // Not the parser's words: they quote the answer.
    throw new NoAnswer("no answer from claude auth status");
  }
  const ends = Date.parse(answer.loginExpiresAt ?? "");
  return { ok: answer.loggedIn, endsAt: Number.isNaN(ends) ? null : new Date(ends).toISOString() };
}

export type Meter = ReturnType<typeof createMeter>;

/** One window of a `rate_limit_event`: 0 to 1, and seconds. */
type Reported = { utilization?: number; resetsAt?: number; status?: string };

/** Keeps the last of both between runs and claims. */
export function createMeter(o: { log?: (line: string) => void; now?: () => number; readLogin?: typeof readLogin; wait?: (ms: number) => Promise<unknown> } = {}) {
  const { log = () => {}, now = Date.now, readLogin: read = readLogin, wait = (ms) => new Promise((done) => setTimeout(done, ms)) } = o;
  const windows = new Map<string, UsageWindow>();

  /** A report may leave out the percentage or the reset: what is known of the same window stays. */
  function put(next: UsageWindow): void {
    const old = windows.get(next.window);
    const held = old?.resetsAt && Date.parse(old.resetsAt) > now() ? old : undefined;
    const resetsAt = next.resetsAt ?? held?.resetsAt ?? null;
    const same = held && Math.abs(Date.parse(resetsAt!) - Date.parse(held.resetsAt!)) < MINUTE;
    windows.set(next.window, { window: next.window, percent: next.percent ?? (same ? held.percent : null), resetsAt });
  }

  let login: ClaimBody["login"] = { ok: true, endsAt: null };
  let due = -Infinity;
  let refusals = 0;
  /** How many of them a check has seen. */
  let checked = 0;
  let unread = false;

  return {
    /** A `rate_limit_event`. The percentages are mostly in `unifiedWindows`, which the SDK's types don't name. */
    event(info: SDKRateLimitInfo & { unifiedWindows?: Record<string, Reported | null> }): void {
      const take = (window: string, { utilization, resetsAt, status }: Reported) => {
        const percent = typeof utilization === "number" ? utilization * 100 : status === "rejected" ? 100 : null;
        put(usageWindow(window, percent, (resetsAt ?? NaN) * 1000, now()));
      };
      if (isShared(info.rateLimitType)) take(info.rateLimitType, info);
      for (const name of WINDOWS) {
        const w = info.unifiedWindows?.[name];
        if (w) take(name, w);
      }
    },
    /** Asks a session that is still open. Never rejects. */
    async read(q: Query): Promise<void> {
      (await readUsage(q, now()))?.forEach(put);
    },
    usage: (): UsageWindow[] | null => (windows.size ? [...windows.values()].map((w) => passed(w, now())) : null),
    /** The last login, checked again first if that is due. Never rejects. */
    async login(): Promise<ClaimBody["login"]> {
      const began = now();
      if (began < due) return login;
      const before = refusals;
      const refused = before !== checked;
      checked = before;
      try {
        let next = await read();
        // The login file may just be being written again. After a refusal there is no doubt.
        if (!next.ok && login.ok && !refused) {
          await wait(LOOK_AGAIN);
          next = await read();
        }
        if (next.ok !== login.ok) log(next.ok ? "Claude is signed in again" : "Claude is not signed in");
        login = next;
        unread = false;
        due = began + (login.ok ? HOUR : MINUTE);
      } catch (error) {
        if (!unread) log(`the login could not be checked (${error instanceof NoAnswer ? error.message : (error as Error).name})`);
        unread = true;
        due = began + MINUTE;
      }
      // Claude refused it while this checked.
      if (refusals !== before) due = -Infinity;
      return login;
    },
    /** Claude refused the login: it is checked before the next claim. */
    refused(): void {
      refusals++;
      due = -Infinity;
    },
  };
}
