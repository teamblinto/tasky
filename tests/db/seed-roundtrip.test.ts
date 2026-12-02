import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_UI_STATE } from "@prototype/model/defaults.js";
import { closePool, getDb } from "@/db/client";
import { FILES_COMMENT, FILES_TASK, withFiles } from "@/fixtures/files";
import { deleteWorkspace, insertRows, readRows, uploadSeedFiles } from "@/db/seed/db";
import { rowsToState, SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { checkRoundTrip, TRANSFORMS } from "@/db/seed/transforms";

// seed → Postgres → JSON, compared with seed.json field by field through the
// documented mapping (db/seed/transforms.ts, db/seed/MAPPING.md).
// Needs DATABASE_URL pointing at a migrated database. CI sets REQUIRE_DB=1,
// so a missing database fails there instead of skipping.
const hasDb = !!process.env.DATABASE_URL;
const hasS3 = !!process.env.S3_ENDPOINT;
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

  // Phase 7: the "files" parity fixture (attachments on a task and a comment,
  // an image inside the comment), with a bucket: every data URL is uploaded,
  // and the only differences are the documented rewrites to /api/files/<id>.
  it.skipIf(!hasS3)("with files: data URLs go to the bucket and the round-trip is lossless under the mapping", async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    const state = withFiles(seed.data.state, seed.frozenNow);
    const file = { ...seed, data: { ...seed.data, state } };
    const { rows: seedRows, uploads, skippedImages } = seedToRows(file, { files: true });
    expect(skippedImages).toEqual([]);
    expect(uploads).toHaveLength(5);
    const db = getDb();
    await deleteWorkspace(db, SEED_WORKSPACE_ID);
    await uploadSeedFiles(uploads);
    await insertRows(db, seedRows);

    const rows = await readRows(db, SEED_WORKSPACE_ID);
    expect(rows.files.map((f) => [f.id, f.ownerType, f.ownerId, f.inline]).sort()).toEqual(
      [
        ["fabrief001", "task", FILES_TASK, false],
        ["famockup01", "task", FILES_TASK, false],
        ["fcnotes001", "comment", FILES_COMMENT, false],
        ["fcwire0001", "comment", FILES_COMMENT, false],
        [expect.stringMatching(/^[a-z0-9]{10}$/), "comment", FILES_COMMENT, true],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    // The bucket holds the seed's bytes.
    const { getObject } = await import("@/server/bucket");
    const mockup = state.tasks[FILES_TASK].attachments[1].url as string;
    const object = await getObject(`ws/${SEED_WORKSPACE_ID}/famockup01`);
    expect(Buffer.from(await object!.arrayBuffer()).toString("base64")).toBe(mockup.slice(mockup.indexOf(",") + 1));

    const exported = JSON.parse(JSON.stringify(rowsToState(rows, state.currentUid)));
    expect(JSON.stringify(exported)).not.toMatch(/data:/);
    const report = checkRoundTrip(state, exported, { defaultUiState: DEFAULT_UI_STATE });
    expect(report.unexplained).toEqual([]);
    expect(report.failedChecks).toEqual([]);
    for (const rule of ["tasks.*.attachments.*.url", "taskComments.*.*.attachments.*.url", "taskComments.*.*.text"]) expect(report.applied.get(rule), rule).toBeGreaterThan(0);
  }, 60_000);

  it("without a bucket: as in Phase 1, data URLs are reported, not imported", () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    const file = { ...seed, data: { ...seed.data, state: withFiles(seed.data.state, seed.frozenNow) } };
    const { rows, uploads, skippedImages } = seedToRows(file);
    expect(uploads).toEqual([]);
    expect(rows.files).toEqual([]);
    expect(skippedImages.map((s) => s.where).sort()).toEqual(
      [
        `taskComments.${FILES_TASK}.${FILES_COMMENT}`,
        `taskComments.${FILES_TASK}.${FILES_COMMENT}.attachments.fcnotes001`,
        `taskComments.${FILES_TASK}.${FILES_COMMENT}.attachments.fcwire0001`,
        `tasks.${FILES_TASK}.attachments.fabrief001`,
        `tasks.${FILES_TASK}.attachments.famockup01`,
      ].sort(),
    );
  });
});
