// GET /api/w/:ws/projects/:id/workflow: a project's workflow settings, for
// those who may change them (owners and managers). Session only, no API
// tokens. Read-only (SEC-9).
import { getDb } from "@/db/client";
import { canPlace, HttpError, loadAccessData, requireMember } from "@/server/policy";
import { actorOf, loadWorld } from "@/server/tasks";
import { loadWorkflow } from "@/server/workflow";
import { openToGuest } from "@/server/runState";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/projects/[id]/workflow">): Promise<Response> {
  const { ws, id } = await ctx.params;
  try {
    const member = await requireMember(request.headers, ws);
    const data = await loadAccessData(member.workspaceId, getDb());
    if (!canPlace(actorOf(member), "statuses", { type: "project", id }, data)) throw new HttpError(404, "not_found");
    const workflow = await loadWorkflow(getDb(), id);
    // Why a repository can't be saved and nothing runs: the editor says so.
    const world = workflow?.project.repoUrl ? await getDb().transaction((tx) => loadWorld(tx, member)) : null;
    const guest = !!world && openToGuest(world.roles, world.data, id);
    return Response.json({ workflow, ...(guest && { guest }) }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
