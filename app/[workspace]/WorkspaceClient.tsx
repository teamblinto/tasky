"use client";

// Everything under /{workspace}/ (prototype WorkspaceClient.jsx): the app
// runs in the browser only, with the prototype's LoadingScreen meanwhile. It
// stays mounted while the URL changes between pages; another workspace
// starts afresh (key).
import dynamic from "next/dynamic";
import type { Snapshot } from "@/server/snapshot";
import { LoadingScreen } from "@/app/LoadingScreen";

const WorkspaceApp = dynamic(() => import("@/ui/shell/WorkspaceApp").then((m) => m.WorkspaceApp), {
  ssr: false,
  loading: () => <LoadingScreen message="Loading your workspace…" />,
});

export function WorkspaceClient({ snapshot }: { snapshot: Snapshot }) {
  return <WorkspaceApp key={snapshot.workspace.slug} snapshot={snapshot} />;
}
