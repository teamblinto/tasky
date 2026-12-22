// POST /api/runner/claim: the AI runner reports how it is and asks for the
// next run (server/runs.ts). Its own token only, never a session. The answer
// holds a lease and instructions, so nothing of it is logged but the run's id.
import { claimBody } from "@/lib/runner";
import { logLine } from "@/server/log";
import { requireRunner } from "@/server/runnerAuth";
import { failed, readBody } from "@/server/runnerRoute";
import { claimRun } from "@/server/runs";

const MAX_BODY = 256 * 1024;

export async function POST(request: Request): Promise<Response> {
  const started = Date.now();
  try {
    requireRunner(request);
    const reply = await claimRun(await readBody(request, MAX_BODY, claimBody));
    if (reply.run) logLine({ level: "info", msg: "run claimed", run: reply.run.id, attempt: reply.run.attempt, ms: Date.now() - started });
    return Response.json(reply, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return failed(error, "claim", started);
  }
}
