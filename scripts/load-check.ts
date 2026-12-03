// Phase 17 load check (implementation-plan §4 Phase 17): 100 SSE connections
// and 20 concurrent collaboration documents against one server process, and
// that process's event-loop delay p95 under it (target < 50 ms).
//
//   pnpm build:test && E2E_DATABASE_URL=… pnpm exec tsx scripts/load-check.ts
//
// It starts its own server (the test build, dist/server.js, LOAD_PORT or 3400)
// with scripts/lib/lag-probe.mjs preloaded, signs in through the test-only
// route, and for LOAD_SECONDS (30):
//   - 100 SSE streams (/api/events), split over two people;
//   - 20 documents (task descriptions), one socket each, each typing a
//     paragraph every 500 ms (40 updates/s);
//   - a comment every 500 ms, so each one fans out to all 100 streams.
// WRITES to the database (comments, descriptions): point it at a disposable
// one (the E2E database is re-seeded when its test server starts).
import { spawn } from "node:child_process";
import { request as httpRequest, type ClientRequest } from "node:http";
import { HocuspocusProvider } from "@hocuspocus/provider";
import pg from "pg";
import * as Y from "yjs";
import { SEED_WORKSPACE_ID } from "../db/seed/mapping";

const DATABASE_URL = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("set E2E_DATABASE_URL (a disposable, seeded database)");
const PORT = Number(process.env.LOAD_PORT || 3400);
const BASE = `http://127.0.0.1:${PORT}`;
const SECONDS = Number(process.env.LOAD_SECONDS || 30);
const SSE = 100;
const DOCS = 20;
const SLUG = "noor-studio";
const PEOPLE = ["owner", "manager"] as const;

const server = spawn(process.execPath, ["--import", "./scripts/lib/lag-probe.mjs", "dist/server.js"], {
  stdio: ["ignore", "ignore", "inherit", "ipc"],
  env: {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(PORT),
    DATABASE_URL,
    TASKY_TEST_BUILD: "1",
    TASKY_JOBS: "off",
    NEXT_TELEMETRY_DISABLED: "1",
    BETTER_AUTH_SECRET: "load-only-secret-0123456789abcdef0123456789abcdef",
    BETTER_AUTH_URL: BASE,
    GOOGLE_CLIENT_ID: "load",
    GOOGLE_CLIENT_SECRET: "load",
  },
});
const lag = (): Promise<Record<string, number>> =>
  new Promise((resolve) => {
    server.once("message", (m) => resolve((m as { lag: Record<string, number> }).lag));
    server.send("lag:read");
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const id10 = () => Array.from({ length: 10 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);

async function main() {
  for (let i = 0; ; i++) {
    if (i > 120) throw new Error("the server did not start");
    if (await fetch(`${BASE}/healthz`).then((r) => r.ok, () => false)) break;
    await sleep(500);
  }
  const cookie: Record<string, string> = {};
  for (const as of PEOPLE) {
    const res = await fetch(`${BASE}/api/test-auth/sign-in`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ as }) });
    if (!res.ok) throw new Error(`sign-in as ${as}: ${res.status}`);
    cookie[as] = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  }

  // Tasks both people can open: from the manager's snapshot.
  const snap = (await (await fetch(`${BASE}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookie.manager } })).json()) as { tasks: Record<string, unknown> };
  const taskIds = Object.keys(snap.tasks);
  if (taskIds.length < DOCS + 1) throw new Error(`need ${DOCS + 1} tasks, the snapshot has ${taskIds.length}`);
  const [commentTask, ...docTasks] = taskIds;

  // 100 SSE streams.
  let events = 0;
  const streams: ClientRequest[] = [];
  const open = await Promise.all(
    Array.from({ length: SSE }, (_, i) =>
      new Promise<boolean>((resolve) => {
        const req = httpRequest(`${BASE}/api/events?ws=${SLUG}`, { headers: { cookie: cookie[PEOPLE[i % 2]], accept: "text/event-stream" } }, (res) => {
          resolve(res.statusCode === 200);
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => void (events += chunk.split("data: ").length - 1));
        });
        req.on("error", () => resolve(false));
        req.end();
        streams.push(req);
      }),
    ),
  );
  const sseOpen = open.filter(Boolean).length;

  // 20 documents, one socket each (10 per person: the per-user socket limit).
  const docs = docTasks.slice(0, DOCS).map((task, i) => {
    const who = PEOPLE[i % 2];
    const doc = new Y.Doc();
    const headers = { origin: BASE, cookie: cookie[who] };
    let synced!: () => void;
    const ready = new Promise<void>((r) => (synced = r));
    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${PORT}/api/collab`,
      name: `ws:${SEED_WORKSPACE_ID}:task:${task}`,
      document: doc,
      WebSocketPolyfill: class extends WebSocket {
        constructor(url: string | URL) {
          super(url, { headers } as unknown as string[]);
        }
      },
      onSynced: () => synced(),
    } as ConstructorParameters<typeof HocuspocusProvider>[0]);
    return { doc, provider, ready };
  });
  const syncedDocs = (await Promise.all(docs.map((d) => Promise.race([d.ready.then(() => true), sleep(15_000).then(() => false)])))).filter(Boolean).length;

  // Load.
  await sleep(1000);
  server.send("lag:reset");
  const comments: string[] = [];
  const mutationMs: number[] = [];
  let updates = 0;
  const stopAt = Date.now() + SECONDS * 1000;
  const typing = setInterval(() => {
    for (const d of docs) {
      const p = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      t.insert(0, `load ${updates}`);
      p.insert(0, [t]);
      const frag = d.doc.getXmlFragment("body");
      frag.insert(frag.length, [p]);
      updates++;
    }
  }, 500);
  const commenting = (async () => {
    while (Date.now() < stopAt) {
      const id = id10();
      const t0 = performance.now();
      const res = await fetch(`${BASE}/api/w/${SLUG}/m/comment.create`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, cookie: cookie.owner },
        body: JSON.stringify({ id, taskId: commentTask, html: "<p>load check</p>" }),
      });
      mutationMs.push(performance.now() - t0);
      if (res.ok) comments.push(id);
      await sleep(500);
    }
  })();
  await commenting;
  clearInterval(typing);
  const under = await lag();

  for (const d of docs) d.provider.destroy();
  for (const s of streams) s.destroy();
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query("delete from comments where id = any($1)", [comments]).finally(() => db.end());

  const report = {
    seconds: SECONDS,
    sse: { requested: SSE, open: sseOpen, eventsReceived: events },
    collab: { requested: DOCS, synced: syncedDocs, updatesSent: updates },
    comments: { sent: mutationMs.length, ok: comments.length, p95ms: Math.round(pct(mutationMs, 95)) },
    eventLoopDelayMs: under,
    target: "p95 < 50 ms",
    pass: sseOpen === SSE && syncedDocs === DOCS && under.p95 < 50,
  };
  console.log(JSON.stringify(report, null, 2));
  return report.pass;
}

main()
  .then((pass) => {
    server.kill();
    process.exit(pass ? 0 : 1);
  })
  .catch((error: unknown) => {
    console.error(error);
    server.kill();
    process.exit(1);
  });
