// GET /api/w/:ws/exports: Settings → Imports / Exports, the History and each
// visible project's comment count (the Export dialog). Owners and managers
// get them; anyone else an empty list. A session or a read token
// (requireReader). Read-only (SEC-9): exporting is the export.run mutation.
import { requireReader } from "@/server/apiTokens";
import { listImports } from "@/server/exports";
import { HttpError } from "@/server/policy";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/exports">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    return Response.json(await listImports(member), { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
