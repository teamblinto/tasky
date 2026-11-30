// pnpm db:seed [fixtures/seed.json] [--reset]
//
// Maps the parity seed (the prototype's saved state) into Postgres with the
// same IDs (db/seed/mapping.ts, documented in db/seed/MAPPING.md). Run
// migrations first. --reset deletes the seed workspace before inserting.
import { readFileSync } from "node:fs";
import { closePool, getDb } from "../db/client.ts";
import { deleteWorkspace, insertRows } from "../db/seed/db.ts";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "../db/seed/mapping.ts";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--")) ?? "fixtures/seed.json";
const reset = args.includes("--reset");

const seed = JSON.parse(readFileSync(file, "utf8")) as SeedFile;
const { rows, skippedImages } = seedToRows(seed);
const db = getDb();
try {
  if (reset) await deleteWorkspace(db, SEED_WORKSPACE_ID);
  await insertRows(db, rows);
  const counts = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length]).filter(([, n]) => n));
  console.log(JSON.stringify({ seeded: file, workspace: SEED_WORKSPACE_ID, counts }));
  // R7: data-URL images never go into new columns. With no bucket wired yet
  // (Phase 7), any found are skipped and listed here.
  console.log(JSON.stringify({ skippedDataUrlImages: skippedImages.length, skipped: skippedImages }));
} finally {
  await closePool();
}
