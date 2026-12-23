// The real program with a stand-in for Claude, to be killed: `start` from
// src/main.ts, its folders in HOME, its units in a slice of the tests.
import path from "node:path";
import { launchClaude } from "../src/launch.ts";
import { loadConfig } from "../src/config.ts";
import { start, stopOnSignals } from "../src/main.ts";

const { TEST_SLICE: slice, ...env } = process.env;
const log = (line: string) => console.log(line);
await start(loadConfig(env), {
  stop: stopOnSignals(process, process.exit, log),
  log,
  slice,
  readLogin: async () => ({ ok: true, endsAt: null }),
  deps: {
    scope: (job) => `tasky-test-${job.id}-${job.attempt}`,
    launch: (o, ...rest) =>
      launchClaude({ ...o, command: "/usr/bin/env", args: [`FAKE_CLAUDE=${env.FAKE_CLAUDE}`, `FAKE_LOG=${env.FAKE_LOG}`, process.execPath, path.join(import.meta.dirname, "fake-claude.mjs"), ...o.args] }, ...rest),
  },
});
process.exit(0);
