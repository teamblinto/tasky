// Every page inside a workspace (/{workspace}/...). Server-side: the slug,
// the session and the membership are checked here (architecture.md §3.3),
// then the client app starts from the scoped snapshot, so first paint needs
// no second round trip.
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { isValidWorkspaceSlug } from "@/lib/routes";
import { getSessionUser } from "@/server/auth";
import { membershipFor } from "@/server/policy";
import { buildSnapshot } from "@/server/snapshot";
import { AccessMessage } from "@/app/AccessMessage";
import { SignInRedirect } from "./SignInRedirect";
import { WorkspaceClient } from "./WorkspaceClient";

export default async function WorkspaceLayout({ children, params }: LayoutProps<"/[workspace]">) {
  const { workspace } = await params;
  const slug = workspace.toLowerCase();
  if (!isValidWorkspaceSlug(slug)) notFound();
  // /Noor-Studio/... : the page redirects to the lowercase link.
  if (slug !== workspace) return children;
  const user = await getSessionUser(await headers());
  if (!user) return <SignInRedirect workspace={workspace} />;
  const member = await membershipFor(user.id, slug);
  if (!member) {
    return (
      <AccessMessage
        title="You don't have access to this workspace"
        message="This workspace doesn't exist, or you haven't been added to it."
        actionLabel="Go to your workspace"
        actionHref="/"
        note="Ask the workspace owner to add your email address."
      />
    );
  }
  const snapshot = await buildSnapshot(member);
  return (
    <>
      <WorkspaceClient snapshot={snapshot} />
      {children}
    </>
  );
}
