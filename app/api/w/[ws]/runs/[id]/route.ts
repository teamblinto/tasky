// GET /api/w/:ws/runs/:id: one AI run (lib/workflow.ts RunView), for whoever
// can open its task's project; guests get less. 404 for a run the caller
// can't read. Session only, no API tokens. Read-only (SEC-9).
import { HttpError, requireMember } from "@/server/policy";
import { loadRun } from "@/server/runs";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/runs/[id]">): Promise<Response> {
  const { ws, id } = await ctx.params;
  try {
    const run = await loadRun(await requireMember(request.headers, ws), id);
    if (!run) throw new HttpError(404, "not_found");
    return Response.json({ run }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
