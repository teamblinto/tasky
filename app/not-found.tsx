// 404 (prototype app/not-found.jsx), copy verbatim.
import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessMessage } from "@/app/AccessMessage";

export const metadata: Metadata = { title: "Page not found · Tasky" };

export default async function NotFound() {
  // Rendered per request: the CSP nonce only reaches dynamically rendered pages (security.md §8.8).
  await connection();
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
