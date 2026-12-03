// Preloaded into the server by scripts/load-check.ts (node --import): the
// server's own event-loop delay, read over the IPC channel. Not part of the app.
import { monitorEventLoopDelay } from "node:perf_hooks";

const h = monitorEventLoopDelay({ resolution: 10 });
h.enable();
const ms = (ns) => Math.round(ns / 1e4) / 100;

process.on("message", (m) => {
  if (m === "lag:reset") h.reset();
  else if (m === "lag:read") process.send?.({ lag: { p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), p99: ms(h.percentile(99)), max: ms(h.max), samples: h.count } });
});
// The IPC channel must not keep the server alive on its own.
process.channel?.unref();
