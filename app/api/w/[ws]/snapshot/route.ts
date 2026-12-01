// GET /api/w/:ws/snapshot: the scoped snapshot (architecture.md §5.1).
// Read-only: no side effects on GET (SEC-9).
import { HttpError, requireMember } from "@/server/policy";
import { buildSnapshot } from "@/server/snapshot";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/snapshot">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireMember(request.headers, ws);
    return Response.json(await buildSnapshot(member), { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
