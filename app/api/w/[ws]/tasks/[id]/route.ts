// GET /api/w/:ws/tasks/:id: the task detail read (lib/taskDetail.ts) when a
// task opens, and again on its live events. Same policy as the task list
// read: 404 for a task the caller can't open, so its id is never confirmed
// (security.md §6.5). Read-only (SEC-9).
import { HttpError } from "@/server/policy";
import { requireReader } from "@/server/apiTokens";
import { loadTaskDetail } from "@/server/taskDetail";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/tasks/[id]">): Promise<Response> {
  const { ws, id } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    if (!id || id.length > 64) throw new HttpError(404, "not_found");
    const detail = await loadTaskDetail(undefined, member, id);
    if (!detail) throw new HttpError(404, "not_found");
    return Response.json({ detail }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
