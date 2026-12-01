// Matches /{workspace} and every page inside it. The layout renders the app,
// which opens the page for the current URL (lib/routes.ts). Uppercase links
// redirect to lowercase (prototype [[...path]]/page.jsx).
import { redirect } from "next/navigation";

export default async function WorkspacePage({ params, searchParams }: PageProps<"/[workspace]/[[...path]]">) {
  const { workspace, path = [] } = await params;
  if (workspace !== workspace.toLowerCase()) {
    const query = new URLSearchParams(Object.entries(await searchParams).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : v === undefined ? [] : [[k, v]]))).toString();
    const rest = path.map(encodeURIComponent);
    redirect(`/${[workspace.toLowerCase(), ...rest].join("/")}${query ? `?${query}` : ""}`);
  }
  return null;
}
