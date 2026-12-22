// POST /api/runner/runs/:id/finish: the AI runner says how a run ended; Tasky
// saves it once and moves the task on (server/runs.ts). Its own token and the
// run's lease token only, never a session. Neither the lease nor any text is
// logged.
import { isValidId } from "@/lib/ids";
import { finishBody } from "@/lib/runner";
import { logLine } from "@/server/log";
import { HttpError } from "@/server/policy";
import { requireRunner } from "@/server/runnerAuth";
import { failed, readBody } from "@/server/runnerRoute";
import { finishRun } from "@/server/runs";

const MAX_BODY = 1024 * 1024;

export async function POST(request: Request, ctx: RouteContext<"/api/runner/runs/[id]/finish">): Promise<Response> {
  const started = Date.now();
  const { id } = await ctx.params;
  try {
    requireRunner(request);
    if (!isValidId(id)) throw new HttpError(404, "not_found");
    const body = await readBody(request, MAX_BODY, finishBody);
    const reply = await finishRun(id, request.headers.get("x-lease-token") ?? "", body);
    logLine({ level: "info", msg: "run finished", run: id, state: reply.state, ms: Date.now() - started });
    return Response.json(reply, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return failed(error, "run finish", started, { run: id });
  }
}
