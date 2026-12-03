// GET /api/w/:ws/notes/:id?owner=<uid>: a shared personal note, read by
// link (SharedNoteDialog; TaskyDemo.jsx:255-272). Anyone in the workspace
// reads it once its owner shared it (O9 default: guests too); the reader
// holds no socket and reads again on the note's live event (architecture.md
// §7.4). Read-only (SEC-9).
import { getDb } from "@/db/client";
import { readSharedNote } from "@/server/notes";
import { HttpError } from "@/server/policy";
import { requireReader } from "@/server/apiTokens";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/notes/[id]">): Promise<Response> {
  const { ws, id } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    const owner = new URL(request.url).searchParams.get("owner") ?? "";
    if (!id || id.length > 64 || !owner || owner.length > 64) throw new HttpError(404, "not_found");
    const result = await readSharedNote(getDb(), member, id, owner);
    return Response.json(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
