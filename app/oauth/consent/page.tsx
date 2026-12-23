// /oauth/consent: an AI app asks to connect to the signed-in person's Tasky
// account (MCP, docs/mcp.md). The authorization server sends the browser
// here with a signed query; answering posts that query back, and a changed
// or expired one is refused there. Nothing in it is trusted for more than display.
import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { oauthClient } from "@/db/schema";
import { redirectHost, WRITE_SCOPE } from "@/lib/mcp";
import { getSessionUser } from "@/server/auth";
import { AccessMessage } from "@/app/AccessMessage";
import { ConsentScreen } from "./ConsentScreen";

export const metadata: Metadata = { title: "Connect an app · Tasky" };

export default async function Page({ searchParams }: PageProps<"/oauth/consent">) {
  const query = await searchParams;
  const user = await getSessionUser(await headers());
  if (!user) redirect("/login");
  const one = (key: string) => (typeof query[key] === "string" ? query[key] : "");
  const [client] = one("sig") ? await getDb().select().from(oauthClient).where(eq(oauthClient.clientId, one("client_id"))).limit(1) : [];
  if (!client || client.disabled) {
    return <AccessMessage title="This link doesn't work" message="Start connecting again from your AI app." actionLabel="Go to Tasky" actionHref="/" />;
  }
  return (
    <ConsentScreen
      name={(client.name || "An unnamed app").slice(0, 80)}
      host={redirectHost(one("redirect_uri"))}
      email={user.email}
      asksWrite={one("scope").split(" ").includes(WRITE_SCOPE)}
    />
  );
}
