// "/" (prototype RootRedirect): last workspace → /create-workspace for an
// approved creator → /no-access; /login when signed out. Server-side now.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth";
import { homeFor } from "@/server/policy";

export default async function Page({ searchParams }: PageProps<"/">) {
  const user = await getSessionUser(await headers());
  if (!user) redirect("/login");
  const next = (await searchParams).next;
  redirect(await homeFor(user.id, user.email, typeof next === "string" ? next : null));
}
