// /create-workspace (prototype app/create-workspace + CreateWorkspacePage):
// approved creators only; anyone else goes home, the signed-out to /login.
import type { Metadata } from "next";
import { asc, and, eq, isNull } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { memberships, workspaces } from "@/db/schema";
import { getSessionUser } from "@/server/auth";
import { canCreateWorkspace, homeFor } from "@/server/policy";
import { CreateWorkspacePage } from "./CreateWorkspacePage";

export const metadata: Metadata = { title: "Create your workspace · Tasky" };

export default async function Page() {
  const user = await getSessionUser(await headers());
  if (!user) redirect(`/login?next=${encodeURIComponent("/create-workspace")}`);
  if (!(await canCreateWorkspace(user.email))) redirect(await homeFor(user.id, user.email));
  const [back] = await getDb()
    .select({ slug: workspaces.slug, name: workspaces.name })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active"), isNull(workspaces.deletedAt)))
    .orderBy(asc(memberships.seq))
    .limit(1);
  return <CreateWorkspacePage email={user.email} photo={user.image ?? ""} back={back ?? null} />;
}
