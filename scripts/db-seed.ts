// pnpm db:seed [fixtures/seed.json] [--reset]
//
// Maps the parity seed (the prototype's saved state) into Postgres with the
// same IDs (db/seed/mapping.ts, documented in db/seed/MAPPING.md). Run
// migrations first. --reset deletes the seed workspace before inserting.
//
// On a deployed host (TASKY_DEPLOYED=1) it runs only where TASKY_ALLOW_SEED=1
// is set: the preview service, whose database holds seed data only (O15).
// Production never sets it.
import { readFileSync } from "node:fs";
import { closePool, getDb } from "../db/client.ts";
import { deleteWorkspace, insertRows, uploadSeedFiles } from "../db/seed/db.ts";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "../db/seed/mapping.ts";
import { storage } from "../server/bucket.ts";

if (process.env.TASKY_DEPLOYED === "1" && process.env.TASKY_ALLOW_SEED !== "1") {
  console.error("db-seed: refusing to seed a deployed database without TASKY_ALLOW_SEED=1 (preview only)");
  process.exit(1);
}

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--")) ?? "fixtures/seed.json";
const reset = args.includes("--reset");

const seed = JSON.parse(readFileSync(file, "utf8")) as SeedFile;
// With a bucket (S3_*), the seed's data-URL images and attachments become
// files (R7); without one, they're skipped and reported, as in Phase 1.
const files = !!storage();
const { rows, skippedImages, uploads } = seedToRows(seed, { files });
const db = getDb();
try {
  if (reset) await deleteWorkspace(db, SEED_WORKSPACE_ID);
  await uploadSeedFiles(uploads);
  await insertRows(db, rows);
  const counts = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length]).filter(([, n]) => n));
  console.log(JSON.stringify({ seeded: file, workspace: SEED_WORKSPACE_ID, counts }));
  // R7: data URLs never go into new columns. Without a bucket, or when a
  // file isn't allowed (type, size), they're skipped and listed here.
  console.log(JSON.stringify({ bucket: files, uploadedFiles: uploads.length, skippedDataUrls: skippedImages.length, skipped: skippedImages }));
} finally {
  await closePool();
}
