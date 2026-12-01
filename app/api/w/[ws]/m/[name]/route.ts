// POST /api/w/:ws/m/:name: every workspace mutation, through runMutation
// (Origin, JSON, membership, zod .strict(), one transaction, events after
// commit). Unknown names are 404.
import { runMutation } from "@/server/mutation";
import { MUTATIONS } from "@/server/mutations";

export async function POST(request: Request, ctx: RouteContext<"/api/w/[ws]/m/[name]">): Promise<Response> {
  const { ws, name } = await ctx.params;
  const def = Object.hasOwn(MUTATIONS, name) ? MUTATIONS[name] : undefined;
  if (!def || def.scope !== "workspace") return Response.json({ error: "not_found" }, { status: 404 });
  return runMutation(def, request, ws);
}
