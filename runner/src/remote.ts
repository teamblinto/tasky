// Shows a run's session in the Claude app (Remote Control), where the owner of
// the login can read it, write to it and stop it. A run never waits for this and
// never fails because of it: every problem only ends in "unavailable".
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { EventsBody, RunJob } from "../../lib/runner.ts";

export type Remote = NonNullable<EventsBody["remote"]>;

/** In ms. `again`: after each failure in a row, or a drop. */
export const REMOTE_TIMES = { answer: 30_000, again: [60_000, 5 * 60_000, 15 * 60_000] };

/** The SDK has it, but not in its types. */
type RemoteQuery = Query & {
  enableRemoteControl?: (on: boolean, name: string, o: { keepSessionOnExit: boolean; reattachSessionId?: string }) => Promise<{ bridge_session_id?: unknown; session_url?: unknown } | undefined>;
};

/** The state in a message about the connection. The SDK's types don't have it either. */
export function bridgeState(message: SDKMessage): string | undefined {
  const { type, subtype, state } = message as { type: string; subtype?: string; state?: unknown };
  return type === "system" && subtype === "bridge_state" ? String(state) : undefined;
}

/**
 * Call it once the session has begun. `onState` hears of each change, with the
 * link once there is one. `changed` takes what `bridgeState` finds, `stop` ends it.
 */
export function connectRemote(q: Query, job: Pick<RunJob, "name" | "remoteSessionId">, onState: (remote: Remote) => void, times = REMOTE_TIMES) {
  let over = false;
  let told = "";
  /** The app's session, to go on in. */
  let id = job.remoteSessionId ?? undefined;
  let link: Omit<Remote, "state"> | undefined;
  /** Only the newest call's answer counts, also a late one. */
  let calls = 0;
  let failures = 0;
  let timer: NodeJS.Timeout | undefined;

  function tell(state: Remote["state"]): void {
    if (over || state === told) return;
    told = state;
    onState({ state, ...link });
  }

  function connected(): void {
    clearTimeout(timer);
    timer = undefined;
    tell("connected");
  }

  function lost(): void {
    tell("unavailable");
    if (over || timer || failures >= times.again.length) return;
    timer = setTimeout(() => {
      timer = undefined;
      void connect(id);
    }, times.again[failures++]);
    timer.unref();
  }

  async function connect(reattachSessionId: string | undefined): Promise<void> {
    const call = ++calls;
    const current = () => !over && call === calls;
    /** Without its old session, if that was the problem. */
    const failed = () => void (current() && (reattachSessionId ? connect(undefined) : lost()));
    const late = setTimeout(failed, times.answer);
    late.unref();
    try {
      const answer = await (q as RemoteQuery).enableRemoteControl!(true, job.name, { keepSessionOnExit: true, reattachSessionId });
      const { bridge_session_id: sessionId, session_url: url } = answer ?? {};
      if (typeof sessionId !== "string" || typeof url !== "string" || !url.startsWith("https://claude.ai/")) throw new Error("no link");
      if (!current()) return;
      // "connected" can come before this answer, and was then told with the link of the old session.
      if (sessionId !== link?.sessionId || url !== link?.url) told = "";
      id = sessionId;
      link = { sessionId, url };
      connected();
    } catch {
      failed();
    } finally {
      clearTimeout(late);
    }
  }

  if (typeof (q as RemoteQuery).enableRemoteControl === "function") void connect(id);
  else tell("unavailable");

  return {
    changed(state: string): void {
      // Comes before "connected".
      if (over || state === "ready") return;
      if (state !== "connected") return lost();
      failures = 0;
      // Before the first answer there is no link to tell.
      if (link) connected();
    },
    stop(): void {
      over = true;
      clearTimeout(timer);
    },
  };
}
