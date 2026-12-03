// GET /api/w/:ws/inbox: the caller's own notifications (server/inbox.ts),
// re-checked for access as they are read (security.md §6.7). A scoped read,
// never part of the snapshot; refetched on the caller's `inbox` events. Read-only (SEC-9).
import { HttpError } from "@/server/policy";
import { requireReader } from "@/server/apiTokens";
import { loadInbox } from "@/server/inbox";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/inbox">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    const inbox = await loadInbox(undefined, member);
    return Response.json({ inbox }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
