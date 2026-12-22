// POST /api/runner/runs/:id/events: the AI runner sends what a run did and
// keeps its lease; the answer says whether to stop (server/runs.ts). Its own
// token and the run's lease token only, never a session. Neither the lease
// nor any event text is logged.
import { isValidId } from "@/lib/ids";
import { eventsBody } from "@/lib/runner";
import { HttpError } from "@/server/policy";
import { requireRunner } from "@/server/runnerAuth";
import { failed, readBody } from "@/server/runnerRoute";
import { saveEvents } from "@/server/runs";

const MAX_BODY = 1024 * 1024;

export async function POST(request: Request, ctx: RouteContext<"/api/runner/runs/[id]/events">): Promise<Response> {
  const started = Date.now();
  const { id } = await ctx.params;
  try {
    requireRunner(request);
    if (!isValidId(id)) throw new HttpError(404, "not_found");
    const body = await readBody(request, MAX_BODY, eventsBody);
    const reply = await saveEvents(id, request.headers.get("x-lease-token") ?? "", body);
    return Response.json(reply, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return failed(error, "run events", started, { run: id });
  }
}
