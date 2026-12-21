// Web Push subscriptions: which browsers get a person's notifications, and
// the queue of pushes to them (server/pushSend.ts sends it). A browser is
// tied to the session that turned push on, so signing out ends it.
import { and, eq, ne, or } from "drizzle-orm";
import { z } from "zod";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { getSessionInfo } from "./auth.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { HttpError } from "./policy.ts";

/** This deployment's public VAPID key, or null while push isn't set up (docs/deploy.md): then nothing is queued. */
export const pushKey = (): string | null => (process.env.VAPID_PRIVATE_KEY && process.env.VAPID_PUBLIC_KEY) || null;

/** The browsers' own push services. The server POSTs to a subscription's URL, so no other host is taken (SSRF). */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|jmt17\.google\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)$/;
export function isPushEndpoint(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PUSH_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

const endpoint = z.string().max(2048).refine(isPushEndpoint);
/** base64url of exactly `bytes` bytes. */
const key = (bytes: number) => z.string().regex(/^[A-Za-z0-9_-]+$/).refine((s) => Buffer.from(s, "base64url").length === bytes);

/** Turns push on for the caller's browser, or confirms it (sent on every load). One browser per session. */
const pushSubscribe = defineMutation({
  name: "push.subscribe",
  scope: "account",
  schema: z.object({ endpoint, p256dh: key(65), auth: key(16) }).strict(),
  run: async ({ ctx, input, tx, headers }) => {
    if (!pushKey()) throw new HttpError(503, "push_off");
    const session = await getSessionInfo(headers);
    if (!session) throw new HttpError(401, "unauthenticated");
    const t = schema.pushSubscriptions;
    const same = and(eq(t.endpoint, input.endpoint), eq(t.userId, ctx.userId), eq(t.sessionId, session.sessionId), eq(t.p256dh, input.p256dh), eq(t.auth, input.auth));
    const [kept] = await tx.select({ id: t.id }).from(t).where(same);
    // Someone else's row for this browser goes too, with its waiting pushes: they signed out of it.
    await tx.delete(t).where(and(or(eq(t.sessionId, session.sessionId), eq(t.endpoint, input.endpoint)), kept ? ne(t.id, kept.id) : undefined));
    // Two tabs confirming at once: one row.
    if (!kept) await tx.insert(t).values({ id: createId(), userId: ctx.userId, sessionId: session.sessionId, ...input }).onConflictDoNothing();
  },
});

/** Turns push off for one of the caller's browsers. */
const pushUnsubscribe = defineMutation({
  name: "push.unsubscribe",
  scope: "account",
  schema: z.object({ endpoint: z.string().max(2048) }).strict(),
  run: async ({ ctx, input, tx }) => {
    await tx.delete(schema.pushSubscriptions).where(and(eq(schema.pushSubscriptions.endpoint, input.endpoint), eq(schema.pushSubscriptions.userId, ctx.userId)));
  },
});

export const PUSH_MUTATIONS = [pushSubscribe, pushUnsubscribe];

/** Queues a new notification for each of its recipient's browsers, in the transaction that makes it. */
export async function queuePush(tx: Tx, recipientId: string, notificationId: string): Promise<void> {
  if (!pushKey()) return;
  const subs = await tx.select({ id: schema.pushSubscriptions.id }).from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, recipientId));
  if (subs.length) await tx.insert(schema.pushDeliveries).values(subs.map((s) => ({ subscriptionId: s.id, recipientId, notificationId })));
}
