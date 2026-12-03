// GET /api/w/:ws/trash: Settings → Trash (architecture.md §5.1 lazy read).
// Only the entries the caller may manage (canManageTrash): a personal note's
// entry reaches its owner alone (security.md F7). Read-only (SEC-9).
import { getDb } from "@/db/client";
import { HttpError } from "@/server/policy";
import { requireReader } from "@/server/apiTokens";
import { listTrash } from "@/server/trash";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/trash">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    return Response.json({ entries: await listTrash(getDb(), member) }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
