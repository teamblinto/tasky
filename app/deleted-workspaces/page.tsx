// /deleted-workspaces: the signed-in person's deleted workspaces (the ones
// they own) that can still be restored, with when each is purged. Nobody
// else sees a deleted workspace at all (server/workspaces.ts).
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth";
import { homeFor } from "@/server/policy";
import { deletedWorkspacesOf } from "@/server/workspaces";
import { DeletedWorkspaces } from "./DeletedWorkspaces";

export const metadata: Metadata = { title: "Deleted workspaces · Tasky" };

export default async function Page() {
  const user = await getSessionUser(await headers());
  if (!user) redirect(`/login?next=${encodeURIComponent("/deleted-workspaces")}`);
  const [list, home] = await Promise.all([deletedWorkspacesOf(user.id), homeFor(user.id, user.email)]);
  return <DeletedWorkspaces list={list} home={home === "/deleted-workspaces" ? null : home} />;
}
