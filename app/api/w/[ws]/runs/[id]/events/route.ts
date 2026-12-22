// GET /api/w/:ws/runs/:id/events?after=<seq>: what an AI run did after event
// `after`, at most 500 events. Members and above who can open its task's
// project; 404 for everyone else. Session only, no API tokens. Read-only (SEC-9).
import { HttpError, requireMember } from "@/server/policy";
import { loadRunEvents } from "@/server/runs";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/runs/[id]/events">): Promise<Response> {
  const { ws, id } = await ctx.params;
  try {
    const member = await requireMember(request.headers, ws);
    const after = new URL(request.url).searchParams.get("after") ?? "0";
    if (!/^\d{1,10}$/.test(after) || Number(after) > 2_147_483_647) throw new HttpError(400, "invalid");
    const page = await loadRunEvents(member, id, Number(after));
    if (!page) throw new HttpError(404, "not_found");
    return Response.json(page, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
