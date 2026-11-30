import type { IncomingMessage, ServerResponse } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type pg from "pg";

// /healthz: liveness for the host's health check. Runs `select 1` and reports
// the event-loop lag. /readyz: 200 only once the first DB connection has
// succeeded (architecture.md §11).

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();

let ready = false;

export const isReady = () => ready;

const ms = (ns: number) => Math.round((ns / 1e6) * 10) / 10;

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

/** Lag since the last call: mean, p99 and max of the event-loop delay, in ms. */
function eventLoopLag() {
  const lag = { meanMs: ms(loop.mean), p99Ms: ms(loop.percentile(99)), maxMs: ms(loop.max) };
  loop.reset();
  return lag;
}

/** Tries the DB until the first connection works, then marks the process ready. */
export async function waitForDatabase(pool: pg.Pool | null, onError: (code: string) => void): Promise<void> {
  if (!pool) return;
  for (let attempt = 0; !ready; attempt++) {
    try {
      await pool.query("select 1");
      ready = true;
    } catch (error) {
      onError((error as { code?: string }).code ?? "unknown");
      await new Promise((r) => setTimeout(r, Math.min(5_000, 250 * 2 ** attempt)));
    }
  }
}

export async function handleHealth(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  pool: pg.Pool | null,
): Promise<boolean> {
  if (path !== "/healthz" && path !== "/readyz") return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end();
    return true;
  }
  if (path === "/readyz") {
    send(res, ready ? 200 : 503, { ready });
    return true;
  }
  const eventLoop = eventLoopLag();
  if (!pool) {
    send(res, 503, { ok: false, db: "not configured", eventLoop });
    return true;
  }
  try {
    const started = process.hrtime.bigint();
    await pool.query("select 1");
    const dbMs = ms(Number(process.hrtime.bigint() - started));
    send(res, 200, { ok: true, db: "ok", dbMs, eventLoop });
  } catch (error) {
    send(res, 503, { ok: false, db: (error as { code?: string }).code ?? "error", eventLoop });
  }
  return true;
}
