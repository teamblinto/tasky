// GET /api/w/:ws/snapshot: the scoped snapshot (architecture.md §5.1).
// ?only=places returns just the hierarchy part, the refetch for space,
// folder, project and favourite events (architecture.md §6): built by the
// same buildSnapshot, so the same policy scopes it.
// Read-only: no side effects on GET (SEC-9).
import { HttpError, requireMember } from "@/server/policy";
import { buildSnapshot } from "@/server/snapshot";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/snapshot">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireMember(request.headers, ws);
    const s = await buildSnapshot(member);
    // shortcut: builds the whole snapshot and sends a part; give places its own query when snapshots get heavy (spike S8).
    const body =
      new URL(request.url).searchParams.get("only") === "places"
        ? { spaces: s.spaces, folders: s.folders, projects: s.projects, placeAccess: s.placeAccess, favorites: s.favorites, projectStats: s.projectStats }
        : s;
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
