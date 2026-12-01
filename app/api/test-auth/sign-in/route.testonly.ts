// TEST-ONLY sign-in (implementation-plan §4 Phase 1, risk 11). This file is
// compiled only into test builds (TASKY_TEST_BUILD=1 → next.config.ts
// pageExtensions), so a production build has no such route: it 404s, and an
// E2E test asserts that against a real production build.
//
// POST { "as": "owner" | "manager" | "member" | "guest" | <seed uid>, "workspace"?: slug }
// → 200 { userId, role, workspace } and a real Better Auth session cookie for
// an active member, else 404. The session goes through Better Auth's own
// createSession, so the invite gate's session hook still applies.
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, workspaces } from "@/db/schema";
import { getAuth } from "@/server/auth";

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
    .select({ userId: memberships.userId, role: memberships.role, status: memberships.status, workspace: workspaces.slug })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(and(eq(memberships.userId, uid), eq(workspaces.slug, slug)));
  const member = rows.find((r) => r.status === "active");
  if (!member?.userId) return Response.json({ error: "not an active member" }, { status: 404 });

  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(member.userId);
  if (!session) return Response.json({ error: "session refused" }, { status: 403 });
  const { name, attributes } = ctx.authCookies.sessionToken;
  const value = `${session.token}.${await makeSignature(session.token, ctx.secret)}`;
  const cookie = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${attributes.path ?? "/"}`,
    `Max-Age=${attributes.maxAge ?? 604800}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(attributes.secure ? ["Secure"] : []),
  ].join("; ");
  return Response.json(
    { userId: member.userId, role: member.role, workspace: member.workspace },
    { headers: { "set-cookie": cookie } },
  );
}
