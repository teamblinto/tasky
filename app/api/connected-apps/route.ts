// GET /api/connected-apps: the AI apps the caller has connected (session only; never by an app itself).
import { getSessionUser } from "@/server/auth";
import { connectedApps } from "@/server/oauth";

export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(request.headers);
  if (!user) return Response.json({ error: "unauthenticated" }, { status: 401 });
  return Response.json({ apps: await connectedApps(user.id) }, { headers: { "cache-control": "private, no-store" } });
}
