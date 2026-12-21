import { createServer } from "node:http";
import nextModule from "next";
import { closePool, getPool } from "./db/client.ts";
import { createCollab } from "./server/collab/server.ts";
import { setPublisher } from "./server/events.ts";
import { handleHealth, waitForDatabase } from "./server/health.ts";
import { contentSecurityPolicy, cspHeaderName, FIXED_HEADERS } from "./server/headers.ts";
import { startJobs, stopJobs } from "./server/jobs/runner.ts";
import { logLine, logRequests, pathOnly, redactConsole } from "./server/log.ts";
import { kickPush } from "./server/pushSend.ts";
import { endAllStreams, handleEvents, publishToBus } from "./server/sse.ts";

// The one entry point (architecture.md §2.1): Next, the health checks,
// /api/events (SSE) and the collaboration WebSocket (/api/collab), all on
// one port. Spike S1 (architecture.md §16) proved the upgrade routing below.

// Before anything can print: what libraries log is scrubbed too (security.md §8.12).
redactConsole();

const dev = process.env.NODE_ENV !== "production";
const port = Number.parseInt(process.env.PORT || "3000", 10);
const hostname = process.env.HOST || "0.0.0.0";

// A test build (TASKY_TEST_BUILD=1) carries the test-only sign-in route. It
// must never run on a deployed host, whatever else is misconfigured.
if (process.env.TASKY_TEST_BUILD === "1" && process.env.TASKY_DEPLOYED === "1") {
  logLine({ level: "fatal", msg: "refusing to start a test build on a deployed host" });
  process.exit(1);
}

// Under NodeNext the CJS typings put the factory on `.default`; at runtime the
// default import is the factory itself (next/dist/server/next.js).
const next = nextModule as unknown as typeof nextModule.default;

const pool = getPool();
const server = createServer();
const app = next({ dev, dir: process.cwd(), hostname, port, httpServer: server });
const handle = app.getRequestHandler();
// Committed mutations (in the Next bundle) reach the streams through globalThis.
setPublisher((workspaceId, events, tab) => {
  publishToBus(workspaceId, events, tab);
  if (events.some((e) => e.event.type === "inbox" && e.event.op === "new")) kickPush();
});

server.on("request", (req, res) => {
  logRequests(req, res);
  const path = pathOnly(req.url);
  // security.md §8.8 on every response; pages get their nonce policy from proxy.ts.
  for (const [name, value] of Object.entries(FIXED_HEADERS)) res.setHeader(name, value);
  if (path.startsWith("/api/")) res.setHeader(cspHeaderName(), contentSecurityPolicy());
  const work = path === "/api/events" ? handleEvents(req, res) : handleHealth(req, res, path, pool).then((handled) => (handled ? undefined : handle(req, res)));
  void work
    .catch((error: unknown) => {
      logLine({ level: "error", msg: "unhandled request error", path, name: (error as Error)?.name ?? "Error" });
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
});

// Next attaches its own `upgrade` listener on the first request, and it
// socket.end()s any path its routes match, which the [workspace] catch-all
// does for /api/collab (architecture.md §2.2). So `upgrade` events for
// /api/collab go only to ours (Origin + session → Hocuspocus over crossws);
// everything else, dev HMR at /_next/hmr included, reaches Next as before.
const collab = await createCollab();
const emit = server.emit.bind(server) as (event: string, ...args: unknown[]) => boolean;
server.emit = ((event: string, ...args: unknown[]) => {
  if (event === "upgrade" && pathOnly((args[0] as { url?: string }).url) === "/api/collab") {
    if (shuttingDown) (args[1] as { destroy: () => void }).destroy();
    else collab.handleUpgrade(args[0] as never, args[1] as never, args[2] as never);
    return true;
  }
  return emit(event, ...args);
}) as typeof server.emit;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logLine({ level: "info", msg: "shutting down", signal });
  // Give in-flight requests up to 10 s, then exit anyway.
  const force = setTimeout(() => {
    logLine({ level: "warn", msg: "forced exit after drain timeout" });
    process.exit(1);
  }, 10_000);
  force.unref();
  // Stop accepting connections; idle keep-alive sockets close now, busy ones
  // after their response. SSE streams end now; clients reconnect and
  // re-snapshot. Every loaded document is stored, then its sockets close
  // with 1012 and clients resync with the next instance (architecture.md §7.9).
  endAllStreams();
  await stopJobs();
  await collab.shutdown().catch((error: unknown) => logLine({ level: "error", msg: "collab shutdown failed", name: (error as Error)?.name ?? "Error" }));
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  });
  await closePool().catch(() => undefined);
  logLine({ level: "info", msg: "stopped" });
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.prepare();
server.listen(port, hostname, () => {
  logLine({ level: "info", msg: "listening", port, dev });
  startJobs();
});
void waitForDatabase(pool, (code) => logLine({ level: "warn", msg: "database not reachable yet", code }));
