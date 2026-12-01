// /no-access (prototype app/no-access/page.jsx), copy verbatim.
import type { Metadata } from "next";
import { AccessMessage } from "@/ui/AccessMessage";

export const metadata: Metadata = { title: "No workspace · Tasky" };

export default function Page() {
  return (
    <AccessMessage
      title="You're not part of a workspace yet"
      message="Your Google account hasn't been added to a Tasky workspace."
      actionLabel="Sign in with a different account"
      actionHref="/login"
      googleAction
      note="Ask your agency owner to add your email address, then sign in again."
    />
  );
}
