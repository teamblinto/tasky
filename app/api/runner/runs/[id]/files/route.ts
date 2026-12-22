// GET and POST /api/runner/runs/:id/files: the AI runner reads a file of the
// run's task, or saves an output there (server/files.ts). Its own token and
// the run's lease token only, never a session. A raw streamed body, not JSON.
import { handleRunDownload, handleRunUpload } from "@/server/files";

export async function GET(request: Request, ctx: RouteContext<"/api/runner/runs/[id]/files">): Promise<Response> {
  const { id } = await ctx.params;
  return handleRunDownload(request, id);
}

export async function POST(request: Request, ctx: RouteContext<"/api/runner/runs/[id]/files">): Promise<Response> {
  const { id } = await ctx.params;
  return handleRunUpload(request, id);
}
