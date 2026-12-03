// GET /api/w/:ws/tokens: Settings → Tasky API, the caller's own live tokens
// (id, description, last4 and dates; never a token or its hash). Session
// only: an API token can't read or manage tokens (security.md §8.6).
// Read-only (SEC-9).
import { listTokens } from "@/server/tokens";
import { HttpError, requireMember } from "@/server/policy";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/tokens">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    if (request.headers.has("authorization")) throw new HttpError(403, "forbidden");
    const member = await requireMember(request.headers, ws);
    return Response.json({ tokens: await listTokens(member) }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
