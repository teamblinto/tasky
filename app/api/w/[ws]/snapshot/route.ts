// GET /api/w/:ws/snapshot: the scoped snapshot (architecture.md §5.1).
// ?only=places returns just the hierarchy part (with the caller's own
// membership: Priority List, prefs), the refetch for space, folder, project
// and favourite events (architecture.md §6); ?only=notes the notes, the
// refetch for note events (Phase 8; the places refetch carries them too:
// a project leaving the places takes its notes). Both are built by the same
// buildSnapshot without the task slice, so the same policy scopes them.
// Read-only: no side effects on GET (SEC-9).
import { HttpError } from "@/server/policy";
import { requireReader } from "@/server/apiTokens";
import { buildSnapshot } from "@/server/snapshot";

export async function GET(request: Request, ctx: RouteContext<"/api/w/[ws]/snapshot">): Promise<Response> {
  const { ws } = await ctx.params;
  try {
    const member = await requireReader(request, ws);
    const only = new URL(request.url).searchParams.get("only");
    const placesOnly = only === "places";
    const s = await buildSnapshot(member, undefined, { tasks: !placesOnly && only !== "notes", notes: true });
    const body = only === "notes"
      ? { notes: s.notes }
      : placesOnly
      ? { spaces: s.spaces, folders: s.folders, projects: s.projects, placeAccess: s.placeAccess, favorites: s.favorites, projectStats: s.projectStats, projectMembers: s.projectMembers, membership: s.membership, notes: s.notes }
      : s;
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) return error.toResponse();
    throw error;
  }
}
