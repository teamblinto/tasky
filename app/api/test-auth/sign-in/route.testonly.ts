// TEST-ONLY sign-in (implementation-plan §4 Phase 1, risk 11). This file is
// compiled only into test builds (TASKY_TEST_BUILD=1 → next.config.ts
// pageExtensions), so a production build has no such route: it 404s, and an
// E2E test asserts that against a real production build.
//
// POST { "as": "owner" | "manager" | "member" | "guest" | <seed uid>, "workspace"?: slug }
// → 200 { userId, email, role, workspace } for an active member, else 404.
// Phase 2 makes it issue a real Better Auth session for that user.
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, user, workspaces } from "@/db/schema";

const PERSONAS: Record<string, string> = {
  owner: "demo-omar",
  manager: "demo-amina",
  member: "demo-yusuf",
  guest: "demo-ibrahim",
};

export async function POST(request: Request): Promise<Response> {
  let body: { as?: unknown; workspace?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "expected JSON" }, { status: 400 });
  }
  const as = typeof body.as === "string" ? body.as : "";
  const uid = PERSONAS[as] ?? as;
  const slug = typeof body.workspace === "string" ? body.workspace : "noor-studio";
  if (!uid) return Response.json({ error: "missing `as`" }, { status: 400 });

  const rows = await getDb()
    .select({ userId: user.id, email: user.email, role: memberships.role, status: memberships.status, workspace: workspaces.slug })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(and(eq(memberships.userId, uid), eq(workspaces.slug, slug)));
  const member = rows.find((r) => r.status === "active");
  if (!member) return Response.json({ error: "not an active member" }, { status: 404 });
  return Response.json({ userId: member.userId, email: member.email, role: member.role, workspace: member.workspace });
}
