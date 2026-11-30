// pnpm parity:selectors — runs every case in cases.ts and prints a JSON diff.
// Exits 1 on any mismatch. With DATABASE_URL the new-app side reads the
// seeded rows from Postgres (run `pnpm db:seed` first); without it, rows come
// straight from the seed mapping.
import { readFileSync } from "node:fs";
import path from "node:path";
import { prototypeRenderVals } from "./prototype-vals.ts";
import { SELECTOR_CASES } from "./cases.ts";
import { SEED_WORKSPACE_ID, seedToRows, type Rows, type SeedFile } from "../../db/seed/mapping.ts";

async function loadRows(): Promise<{ rows: Rows; source: string }> {
  if (process.env.DATABASE_URL) {
    const { getDb, closePool } = await import("../../db/client.ts");
    const { readRows } = await import("../../db/seed/db.ts");
    const rows = await readRows(getDb(), SEED_WORKSPACE_ID);
    await closePool();
    if (!rows.workspaces.length) throw new Error("the seed workspace isn't in the database: run pnpm db:seed first");
    return { rows, source: "postgres" };
  }
  const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../fixtures/seed.json"), "utf8")) as SeedFile;
  return { rows: seedToRows(seed).rows, source: "seed mapping" };
}

const { rows, source } = await loadRows();
const results = [];
for (const c of SELECTOR_CASES) {
  const vals = await prototypeRenderVals({ uid: c.uid, page: c.view });
  const prototype = vals[c.field];
  const app = c.select(rows, c.uid);
  results.push({ view: c.view, uid: c.uid, field: c.field, prototype, app, equal: JSON.stringify(prototype) === JSON.stringify(app) });
}
const failed = results.filter((r) => !r.equal);
// Exit (the prototype keeps timers) only after stdout has flushed: on a pipe
// the write is asynchronous.
process.stdout.write(JSON.stringify({ source, cases: results.length, failed: failed.length, results }, null, 1) + "\n", () =>
  process.exit(failed.length ? 1 : 0),
);
