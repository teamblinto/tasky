// GET /api/w/:ws/tasks?ids=a,b,c: the live-update refetch for task events
// (architecture.md §3.4, §6). Returns those tasks the caller can open now;
// every other requested id is listed in `missing` (deleted, moved out of
// reach, or never visible), so the client drops it. A hidden task's fields
// are never returned (security.md §6.5). Read-only (SEC-9).
import { z } from "zod";
import { HttpError, visibleProjectIds } from "@/server/policy";
import { requireReader } from "@/server/apiTokens";
import { loadTasks } from "@/server/snapshot";

const query = z.object({ ids: z.string().max(64 * 500).transform((s) => [...new Set(s.split(",").filter(Boolean))]).pipe(z.array(z.string().min(1).max(64)).min(1).max(500)) }).strict();

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/tasks">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new HttpError(400, "invalid");
    const ids = parsed.data.ids;
    const tasks = await loadTasks(undefined, member.workspaceId, [...(await visibleProjectIds(member))], ids);
    return Response.json({ tasks, missing: ids.filter((id) => !tasks[id]) }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
