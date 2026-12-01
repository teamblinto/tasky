// GET /api/w/:ws/snapshot: the scoped snapshot (architecture.md §5.1).
// ?only=places returns just the hierarchy part (with the caller's own
// membership: Priority List, prefs), the refetch for space, folder, project
// and favourite events (architecture.md §6): built by the same
// buildSnapshot without its task slice, so the same policy scopes it.
// Read-only: no side effects on GET (SEC-9).
import { HttpError, requireMember } from "@/server/policy";
import { buildSnapshot } from "@/server/snapshot";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/snapshot">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireMember(request.headers, ws);
    const placesOnly = new URL(request.url).searchParams.get("only") === "places";
    const s = await buildSnapshot(member, undefined, { tasks: !placesOnly });
    const body = placesOnly
      ? { spaces: s.spaces, folders: s.folders, projects: s.projects, placeAccess: s.placeAccess, favorites: s.favorites, projectStats: s.projectStats, projectMembers: s.projectMembers, membership: s.membership }
      : s;
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
