import { createServer } from "node:http";
import nextModule from "next";
import { closePool, getPool } from "./db/client.ts";
import { setPublisher } from "./server/events.ts";
import { handleHealth, waitForDatabase } from "./server/health.ts";
import { logLine, logRequests, pathOnly } from "./server/log.ts";
import { endAllStreams, handleEvents, publishToBus } from "./server/sse.ts";

// The one entry point (architecture.md §2.1): Next, the health checks,
// /api/events (SSE) and, later, the collaboration WebSocket, all on one port.
//
// Spike S1 has no recorded result (architecture.md §16), so this is the
// fallback from the Phase 1 brief: Next only, plus /healthz and /readyz.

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
setPublisher(publishToBus);

server.on("request", (req, res) => {
  logRequests(req, res);
  const path = pathOnly(req.url);
  const work = path === "/api/events" ? handleEvents(req, res) : handleHealth(req, res, path, pool).then((handled) => (handled ? undefined : handle(req, res)));
  void work
    .catch((error: unknown) => {
      logLine({ level: "error", msg: "unhandled request error", path, name: (error as Error)?.name ?? "Error" });
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
});

// TODO(Phase 8): wrap server.emit so `upgrade` events for /api/collab reach
// only our handler (Origin + session check → Hocuspocus via crossws), and
// Next's own upgrade listener (dev HMR at /_next/hmr) gets everything else.
// See architecture.md §2.2 and spike S1.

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
  // re-snapshot. TODO(Phase 8): flush Hocuspocus.
  endAllStreams();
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
});
void waitForDatabase(pool, (code) => logLine({ level: "warn", msg: "database not reachable yet", code }));
