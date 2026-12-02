// POST /api/w/:ws/files?ownerType=&ownerId=&id=&name=[&inline=1]: an upload,
// the raw body streamed through the server to the private bucket
// (architecture.md §9). Origin, membership, the owner's edit rule, magic
// bytes and size are checked in server/files.ts handleUpload.
import { handleUpload } from "@/server/files";

export async function POST(request: Request, ctx: RouteContext<"/api/w/[ws]/files">): Promise<Response> {
  const { ws } = await ctx.params;
  return handleUpload(request, ws);
}
