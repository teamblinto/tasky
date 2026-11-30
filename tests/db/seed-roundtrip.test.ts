import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_UI_STATE } from "@prototype/model/defaults.js";
import { closePool, getDb } from "@/db/client";
import { deleteWorkspace, insertRows, readRows } from "@/db/seed/db";
import { rowsToState, SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { checkRoundTrip, TRANSFORMS } from "@/db/seed/transforms";

// seed → Postgres → JSON, compared with seed.json field by field through the
// documented mapping (db/seed/transforms.ts, db/seed/MAPPING.md).
// Needs DATABASE_URL pointing at a migrated database. CI sets REQUIRE_DB=1,
// so a missing database fails there instead of skipping.
const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

describe.skipIf(!hasDb)("seed round-trip through Postgres", () => {
  afterAll(() => closePool());

  it("is lossless under the documented mapping", async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    const db = getDb();
    await deleteWorkspace(db, SEED_WORKSPACE_ID);
    await insertRows(db, seedToRows(seed).rows);

    const rows = await readRows(db, SEED_WORKSPACE_ID);
    const exported = rowsToState(rows, seed.data.state.currentUid);
    // Through JSON, as an export would be written.
    const json = JSON.parse(JSON.stringify(exported));
    const report = checkRoundTrip(seed.data.state, json, { defaultUiState: DEFAULT_UI_STATE });

    expect(report.unexplained).toEqual([]);
    expect(report.failedChecks).toEqual([]);
    // Every rule that applies to this seed was exercised and verified.
    const applied = [...report.applied.keys()];
    expect(applied.length).toBeGreaterThan(0);
    for (const rule of applied) expect(TRANSFORMS.some((t) => t.path === rule)).toBe(true);
  }, 60_000);
});
