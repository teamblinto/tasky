// 404 (prototype app/not-found.jsx), copy verbatim.
import type { Metadata } from "next";
import { AccessMessage } from "@/ui/AccessMessage";

export const metadata: Metadata = { title: "Page not found · Tasky" };

export default function NotFound() {
  return (
    <AccessMessage
      title="Page not found"
      message="This link doesn't lead anywhere in Tasky."
      actionLabel="Go to your workspace"
      actionHref="/"
      note="If someone shared this link, check that it was copied in full."
    />
  );
}
