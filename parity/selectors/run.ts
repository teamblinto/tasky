// pnpm parity:selectors — runs every case in cases.ts and prints a JSON diff.
// Exits 1 on any mismatch. With DATABASE_URL the new-app side reads the
// seeded rows from Postgres (run `pnpm db:seed` first) and the task-screen
// cases read each persona's real scoped snapshot (server/snapshot.ts), as
// the client store holds it; without it, only the row cases run, from the
// seed mapping, and the snapshot cases are reported as skipped.
import { readFileSync } from "node:fs";
import path from "node:path";
import { prototypeRenderVals } from "./prototype-vals.ts";
import { SELECTOR_CASES, SNAPSHOT_CASES } from "./cases.ts";
import { SEED_WORKSPACE_ID, seedToRows, type Rows, type SeedFile } from "../../db/seed/mapping.ts";
import type { Snapshot } from "../../server/snapshot.ts";

const hasDb = !!process.env.DATABASE_URL;
const seedFile = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../fixtures/seed.json"), "utf8")) as SeedFile;

async function loadRows(): Promise<{ rows: Rows; source: string }> {
  if (hasDb) {
    const { getDb } = await import("../../db/client.ts");
    const { readRows } = await import("../../db/seed/db.ts");
    const rows = await readRows(getDb(), SEED_WORKSPACE_ID);
    if (!rows.workspaces.length) throw new Error("the seed workspace isn't in the database: run pnpm db:seed first");
    return { rows, source: "postgres" };
  }
  return { rows: seedToRows(seedFile).rows, source: "seed mapping" };
}

const snapshots = new Map<string, Snapshot>();
async function snapshotFor(uid: string): Promise<Snapshot> {
  if (!snapshots.has(uid)) {
    const { membershipFor } = await import("../../server/policy.ts");
    const { buildSnapshot } = await import("../../server/snapshot.ts");
    const ctx = await membershipFor(uid, seedFile.workspace.slug);
    if (!ctx) throw new Error(`${uid} isn't an active member of the seed workspace`);
    snapshots.set(uid, await buildSnapshot(ctx));
  }
  return snapshots.get(uid)!;
}

const { rows, source } = await loadRows();
const results = [];
for (const c of SELECTOR_CASES) {
  const vals = await prototypeRenderVals({ uid: c.uid, page: c.view });
  const prototype = vals[c.field];
  const app = c.select(rows, c.uid);
  results.push({ view: c.view, uid: c.uid, field: c.field, prototype, app, equal: JSON.stringify(prototype) === JSON.stringify(app) });
}
const today = seedFile.frozenNow.slice(0, 10);
let skipped = 0;
for (const c of SNAPSHOT_CASES) {
  if (!hasDb) {
    skipped++;
    continue;
  }
  const snap = await snapshotFor(c.uid);
  const vals = await prototypeRenderVals({ uid: c.uid, patch: c.patch(snap) });
  const prototype = c.proto(vals);
  const app = c.select(snap, today);
  results.push({ view: c.label, uid: c.uid, field: c.field, prototype, app, equal: JSON.stringify(prototype) === JSON.stringify(app) });
}
if (hasDb) await (await import("../../db/client.ts")).closePool();
const failed = results.filter((r) => !r.equal);
// Exit (the prototype keeps timers) only after stdout has flushed: on a pipe
// the write is asynchronous. Matching cases print without their values.
const report = results.map((r) => (r.equal ? { view: r.view, uid: r.uid, field: r.field, equal: true } : r));
process.stdout.write(JSON.stringify({ source, cases: results.length, skipped, failed: failed.length, results: report }, null, 1) + "\n", () =>
  process.exit(failed.length || (process.env.REQUIRE_DB === "1" && skipped) ? 1 : 0),
);
