// POST /api/runner/claim: the AI runner reports how it is and asks for the
// next run (server/runs.ts). Its own token only, never a session. The answer
// holds a lease and instructions, so nothing of it is logged but the run's id.
import { claimBody } from "@/lib/runner";
import { logLine } from "@/server/log";
import { HttpError } from "@/server/policy";
import { requireRunner } from "@/server/runnerAuth";
import { claimRun } from "@/server/runs";

const MAX_BODY = 256 * 1024;

export async function POST(request: Request): Promise<Response> {
  const started = Date.now();
  try {
    requireRunner(request);
    const text = await request.text();
    let json: unknown;
    try {
      json = text.length > MAX_BODY ? undefined : JSON.parse(text);
    } catch {
      // Answered below: undefined doesn't match.
    }
    const body = claimBody.safeParse(json);
    if (!body.success) throw new HttpError(400, "invalid");
    const reply = await claimRun(body.data);
    if (reply.run) logLine({ level: "info", msg: "run claimed", run: reply.run.id, attempt: reply.run.attempt, ms: Date.now() - started });
    return Response.json(reply, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    // Never the message: a failed query's holds its parameters, the lease and the instructions among them.
    logLine({ level: "error", msg: "claim failed", error: (error as Error)?.name ?? "Error", code: (error as { cause?: { code?: string } })?.cause?.code ?? null, ms: Date.now() - started });
    return Response.json({ error: "server_error" }, { status: 500 });
  }
}
