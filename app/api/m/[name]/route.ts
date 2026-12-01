// POST /api/m/:name: account-level mutations (no workspace yet, e.g.
// workspace.create), through the same runMutation wrapper.
import { runMutation } from "@/server/mutation";
import { MUTATIONS } from "@/server/mutations";

export async function POST(request: Request, ctx: RouteContext<"/api/m/[name]">): Promise<Response> {
  const { name } = await ctx.params;
  const def = Object.hasOwn(MUTATIONS, name) ? MUTATIONS[name] : undefined;
  if (!def || def.scope !== "account") return Response.json({ error: "not_found" }, { status: 404 });
  return runMutation(def, request);
}
