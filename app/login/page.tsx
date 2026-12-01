// /login (prototype app/login/page.jsx). A signed-in person goes home; a
// sign-in the invite gate refused goes on to /no-access (spike S2).
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth";
import { homeFor } from "@/server/policy";
import { LoginScreen } from "./LoginScreen";

export const metadata: Metadata = { title: "Log in · Tasky" };

/** Sign-in errors (new copy, architecture.md §3.8 item 5). */
const ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled. Try again when you're ready.",
};

const safeNext = (value: unknown) => (typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : null);

export default async function Page({ searchParams }: PageProps<"/login">) {
  const query = await searchParams;
  const error = typeof query.error === "string" ? query.error : "";
  if (error === "not_invited" || error === "email_not_verified") redirect("/no-access");
  const next = safeNext(query.next);
  const user = await getSessionUser(await headers());
  if (user) {
    const home = await homeFor(user.id, user.email, next);
    if (home !== "/no-access") redirect(home);
  }
  return (
    <LoginScreen
      configured={!!process.env.GOOGLE_CLIENT_ID}
      next={next}
      initialError={error ? (ERRORS[error] ?? "Sign-in didn't work. Try again.") : ""}
    />
  );
}
