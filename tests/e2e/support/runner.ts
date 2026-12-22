// Plays the AI runner through its API (lib/runner.ts), for the run panel's
// E2E tests. One run at a time, of the task the test made: a claim takes
// whatever is queued, so `claim` ends what other tests left there.
import { expect, type APIRequestContext } from "@playwright/test";
import type { ClaimReply, FinishBody, RunJob, RunState } from "../../../lib/runner";
import { RUNNER_TOKEN } from "./runner-token.mjs";

export function fakeRunner(request: APIRequestContext, base: string) {
  const headers = (run?: RunJob) => ({ authorization: `Bearer ${RUNNER_TOKEN}`, ...(run ? { "x-lease-token": run.lease } : {}) });
  const report = async (want: number, ok = true): Promise<ClaimReply> => {
    const res = await request.post(`${base}/api/runner/claim`, { headers: headers(), data: { version: "e2e", want, login: { ok, endsAt: null }, usage: null } });
    expect(res.status(), "claim").toBe(200);
    return (await res.json()) as ClaimReply;
  };
  let seq = 0;
  return {
    /** Reports how the runner is, asking for no run. */
    health: (login: boolean) => report(0, login),
    async claim(taskId: string): Promise<RunJob> {
      let { run } = await report(1);
      for (let left = 0; run && run.taskId !== taskId && left < 20; left++) {
        await this.finish(run, { outcome: "failed", code: "claude_error", message: "Left by another test.", retryable: false });
        ({ run } = await report(1));
      }
      expect(run?.taskId, "the claimed run's task").toBe(taskId);
      seq = run!.nextSeq;
      return run!;
    },
    async say(run: RunJob, ...texts: string[]) {
      const events = texts.map((text) => ({ seq: seq++, kind: "message", payload: { text } }));
      const res = await request.post(`${base}/api/runner/runs/${run.id}/events`, { headers: headers(run), data: { events } });
      expect(res.status(), "events").toBe(200);
    },
    /** Saves an output file and returns its id. */
    async file(run: RunJob, name: string, text: string): Promise<string> {
      const id = Math.random().toString(36).slice(2, 12).padEnd(10, "0");
      const res = await request.post(`${base}/api/runner/runs/${run.id}/files?${new URLSearchParams({ id, name })}`, { headers: headers(run), data: Buffer.from(text) });
      expect(res.status(), "file").toBe(201);
      return id;
    },
    async finish(run: RunJob, body: FinishBody): Promise<RunState> {
      const res = await request.post(`${base}/api/runner/runs/${run.id}/finish`, { headers: headers(run), data: body });
      expect(res.status(), "finish").toBe(200);
      return ((await res.json()) as { state: RunState }).state;
    },
  };
}
