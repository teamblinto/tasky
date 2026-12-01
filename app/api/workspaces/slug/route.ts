// GET /api/workspaces/slug?slug=a,b,c → { taken: string[] }: which of these
// links are in use, for the create form's live check (prototype isTaken).
// Signed-in approved creators only; read-only. Slugs aren't secret
// (security.md §3), but strangers can't enumerate them.
import { inArray } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "@/db/client";
import { workspaces } from "@/db/schema";
import { SLUG_PATTERN } from "@/lib/routes";
import { getSessionUser } from "@/server/auth";
import { canCreateWorkspace } from "@/server/policy";

export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(await headers());
  if (!user) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (!(await canCreateWorkspace(user.email))) return Response.json({ error: "forbidden" }, { status: 403 });
  const slugs = (new URL(request.url).searchParams.get("slug") ?? "").split(",").filter((s) => SLUG_PATTERN.test(s)).slice(0, 100);
  if (!slugs.length) return Response.json({ taken: [] });
  const rows = await getDb().select({ slug: workspaces.slug }).from(workspaces).where(inArray(workspaces.slug, slugs));
  return Response.json({ taken: rows.map((r) => r.slug) });
}
