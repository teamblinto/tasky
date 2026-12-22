// Sends the queued pushes (server/push.ts). server.ts kicks it after each
// commit that made a notification, and the job ticker every minute for
// retries and anything a restart left. Each row is leased before it is sent,
// so two processes never send the same one at once; a crash mid-send repeats
// it, and the browser shows it once (its tag is the notification's id).
// Logs carry counts and status codes only, never an endpoint.
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { sendNotification } from "web-push";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { formatDate } from "../lib/dateFormat.ts";
import { workspaceUrl } from "../lib/routes.ts";
import { personalOf } from "../lib/settings.ts";
import { AI_NAME } from "../lib/taskDetail.ts";
import { logLine } from "./log.ts";
import { activeRoles, loadAccessData, notificationRecipient, type PlaceData, type Role } from "./policy.ts";
import { pushKey } from "./push.ts";

const BATCH = 20;
const LEASE = sql`now() + interval '2 minutes'`;
const MAX_ATTEMPTS = 6;
/** Older than this, a push is no longer news. */
const TTL_SECONDS = 24 * 3600;

/** What the service worker shows (public/sw.js). `ws` and `id` mark it read on click. */
export type PushPayload = { title: string; body: string; url: string; id: string; ws: string; at: number };
export type Target = { endpoint: string; p256dh: string; auth: string };
/** Resolves on a 2xx; rejects with web-push's `statusCode` and `headers`. */
export type Sender = (to: Target, payload: PushPayload) => Promise<unknown>;

/** Who to contact about this server's pushes (RFC 8292): VAPID_SUBJECT, else the app's own https URL. */
const subject = () => process.env.VAPID_SUBJECT || (process.env.BETTER_AUTH_URL?.startsWith("https://") ? process.env.BETTER_AUTH_URL : "mailto:push@example.com");

const send: Sender = (to, payload) =>
  sendNotification({ endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } }, JSON.stringify(payload), {
    vapidDetails: { subject: subject(), publicKey: process.env.VAPID_PUBLIC_KEY!, privateKey: process.env.VAPID_PRIVATE_KEY! },
    TTL: TTL_SECONDS,
    urgency: "high",
    timeout: 10_000,
  });

const d = schema.pushDeliveries;
const n = schema.notifications;

/** Leases up to BATCH due rows and reads what each needs to be shown. */
async function claim() {
  const db = getDb();
  const due = db
    .select({ s: d.subscriptionId, n: d.notificationId })
    .from(d)
    .where(lt(d.nextAt, sql`now()`))
    .orderBy(d.nextAt)
    .limit(BATCH)
    .for("update", { skipLocked: true });
  const leased = await db
    .update(d)
    .set({ attempts: sql`${d.attempts} + 1`, nextAt: LEASE })
    .where(sql`(${d.subscriptionId}, ${d.notificationId}) in ${due}`)
    .returning();
  if (!leased.length) return { leased, rows: [] };
  const rows = await db
    .select({ sub: schema.pushSubscriptions, note: n, slug: schema.workspaces.slug, taskName: schema.tasks.name, projectId: schema.tasks.projectId })
    .from(n)
    .innerJoin(schema.pushSubscriptions, eq(schema.pushSubscriptions.userId, n.recipientId))
    .innerJoin(schema.session, and(eq(schema.session.id, schema.pushSubscriptions.sessionId), gt(schema.session.expiresAt, new Date())))
    .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, n.workspaceId), isNull(schema.workspaces.deletedAt)))
    .leftJoin(schema.tasks, and(eq(schema.tasks.id, n.taskId), isNull(schema.tasks.deletedAt)))
    .where(
      and(
        inArray(schema.pushSubscriptions.id, leased.map((r) => r.subscriptionId)),
        inArray(n.id, leased.map((r) => r.notificationId)),
        isNull(n.readAt),
        isNull(n.clearedAt),
        gt(n.createdAt, new Date(Date.now() - TTL_SECONDS * 1000)),
      ),
    );
  return { leased, rows };
}

type Row = Awaited<ReturnType<typeof claim>>["rows"][number];
/** A workspace's access rules now, its people's names and formats, and its sprints. */
type World = { data: PlaceData; roles: Map<string, Role>; people: Map<string, ReturnType<typeof personalOf>>; sprints: Map<string, string> };

async function loadPushWorld(workspaceId: string): Promise<World> {
  const db = getDb();
  const [data, roles, members, sprints] = await Promise.all([
    loadAccessData(workspaceId),
    activeRoles(workspaceId),
    db.select({ id: schema.user.id, name: schema.user.name, profile: schema.memberships.profile }).from(schema.memberships).innerJoin(schema.user, eq(schema.user.id, schema.memberships.userId)).where(eq(schema.memberships.workspaceId, workspaceId)),
    db.select({ id: schema.sprints.id, name: schema.sprints.name }).from(schema.sprints).where(eq(schema.sprints.workspaceId, workspaceId)),
  ]);
  return { data, roles, people: new Map(members.map((m) => [m.id, personalOf(m.profile, { name: m.name })])), sprints: new Map(sprints.map((s) => [s.id, s.name])) };
}

/** The push for a notification, or null when its recipient may no longer see it (security.md F10, as the Inbox re-checks). */
function payloadOf(r: Row, w: World): PushPayload | null {
  const role = w.roles.get(r.sub.userId);
  const p = (r.note.parts ?? {}) as Record<string, string | undefined>;
  const base = { id: r.note.id, ws: r.slug, at: r.note.createdAt.getTime() };
  const actor = p.ai ? AI_NAME : w.people.get(r.note.actorId ?? "")?.name || "Someone";
  if (r.note.kind === "runner") return role ? { ...base, title: "Tasky AI", body: p.pre ?? "", url: workspaceUrl(r.slug, "/inbox") } : null;
  if (p.sprintId) {
    const name = w.sprints.get(p.sprintId);
    return role && name ? { ...base, title: name, body: `${actor} ${p.pre ?? ""}`, url: workspaceUrl(r.slug, "/sprints") } : null;
  }
  if (!r.taskName || !r.projectId || !notificationRecipient(role, r.sub.userId, r.projectId, w.data)) return null;
  const hl = p.hlDate ? formatDate(p.hlDate, w.people.get(r.sub.userId)) : (p.hl ?? "");
  const said = `${p.pre ?? ""}${hl}${p.post ?? ""}`;
  // A plain comment has no "did something" words before its text.
  const body = p.reminder ? said.charAt(0).toUpperCase() + said.slice(1) : p.pre || p.hl ? `${actor} ${said}` : `${actor}: ${said}`;
  return { ...base, title: r.taskName, body, url: workspaceUrl(r.slug, `/tasks/${encodeURIComponent(r.note.taskId!)}`) };
}

/** Sends every due push. Returns counts for the log. */
export async function sendPushes(sender: Sender = send): Promise<{ sent: number; dropped: number; retry: number; gone: number }> {
  const db = getDb();
  const counts = { sent: 0, dropped: 0, retry: 0, gone: 0 };
  for (;;) {
    const { leased, rows } = await claim();
    if (!leased.length) return counts;
    const worlds = new Map<string, World>();
    for (const id of new Set(rows.map((r) => r.note.workspaceId))) worlds.set(id, await loadPushWorld(id));
    await Promise.all(
      leased.map(async (l) => {
        const own = and(eq(d.subscriptionId, l.subscriptionId), eq(d.notificationId, l.notificationId));
        const r = rows.find((x) => x.sub.id === l.subscriptionId && x.note.id === l.notificationId && x.note.recipientId === l.recipientId);
        const payload = r && payloadOf(r, worlds.get(r.note.workspaceId)!);
        if (!r || !payload) {
          counts.dropped++;
          await db.delete(d).where(own);
          return;
        }
        try {
          await sender(r.sub, payload);
          counts.sent++;
          await db.delete(d).where(own);
        } catch (error) {
          const e = error as { statusCode?: number; headers?: Record<string, string | undefined> };
          // The browser dropped the subscription (turned off, uninstalled, data cleared).
          if (e.statusCode === 404 || e.statusCode === 410) {
            counts.gone++;
            await db.delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, r.sub.id));
            return;
          }
          const passing = !e.statusCode || e.statusCode === 429 || e.statusCode >= 500;
          if (!passing || l.attempts >= MAX_ATTEMPTS) {
            counts.dropped++;
            logLine({ level: "error", msg: "push refused", status: e.statusCode ?? null, name: (error as Error)?.name ?? "Error", attempts: l.attempts });
            await db.delete(d).where(own);
            return;
          }
          counts.retry++;
          const wait = Math.min(Math.max(Number(e.headers?.["retry-after"]) || 0, 30 * 2 ** l.attempts), 6 * 3600);
          await db.update(d).set({ nextAt: sql`now() + make_interval(secs => ${wait})` }).where(own);
        }
      }),
    );
  }
}

let running: Promise<void> | null = null;
let again = false;

/** Sends what is queued now; called while it runs, it runs once more. */
export function kickPush(): void {
  if (!pushKey()) return;
  if (running) {
    again = true;
    return;
  }
  running = sendPushes()
    .then((c) => {
      if (Object.values(c).some(Boolean)) logLine({ level: "info", msg: "push", ...c });
    })
    .catch((error: unknown) => logLine({ level: "error", msg: "push failed", name: (error as Error)?.name ?? "Error" }))
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        kickPush();
      }
    });
}
