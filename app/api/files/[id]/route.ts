// GET /api/files/:id: a file, streamed from the private bucket after the
// owner's read rule passes on this request (architecture.md §9, security.md
// §8.7). Read-only (SEC-9).
import { handleDownload } from "@/server/files";

export async function GET(request: Request, ctx: RouteContext<"/api/files/[id]">): Promise<Response> {
  const { id } = await ctx.params;
  return handleDownload(request, id);
}
