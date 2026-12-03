// Phase 14 A against real Postgres and the parity seed: the header search
// runs over the caller's scoped snapshot only (architecture.md §3.6), so a
// guest's search never returns a task, project or note that isn't shared
// with them, for any word in the whole workspace.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { richTextToPlain } from "@/lib/richText";
import { searchSnapshot } from "@/lib/search";
import type { Snapshot } from "@/server/snapshot";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

const ORIGIN = "https://tasky.test";
Object.assign(process.env, {
  BETTER_AUTH_URL: ORIGIN,
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");

const SLUG = "noor-studio";
const GUEST = "demo-ibrahim";

async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}

describe.skipIf(!hasDb)("Phase 14 A: a guest's search (scoped snapshot only)", () => {
  const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
  const { rows } = seedToRows(seed);
  let snap: Snapshot;
  beforeAll(async () => {
    await deleteWorkspace(getDb(), SEED_WORKSPACE_ID);
    await insertRows(getDb(), rows);
    const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: await cookieFor(GUEST) } }), {
      params: Promise.resolve({ ws: SLUG }),
    });
    expect(res.status).toBe(200);
    snap = (await res.json()) as Snapshot;
  });
  afterAll(() => closePool());

  it("never returns an unshared task, project or note, for any word in the workspace", () => {
    // What is shared with the guest, from the seed itself (the prototype's projectGuestIds).
    const state = (seed as unknown as { data: { state: { spaces: { projects: { id: string; memberIds?: string[] }[] }[] } } }).data.state;
    const shared = new Set(state.spaces.flatMap((sp) => sp.projects.filter((p) => (p.memberIds || []).includes(GUEST)).map((p) => p.id)));
    expect(shared.size).toBeGreaterThan(0);
    expect(shared.size).toBeLessThan(rows.projects.length);
    const taskProject = new Map(rows.tasks.map((t) => [t.id as string, t.projectId as string]));
    const note = new Map(rows.notes.map((n) => [n.id as string, n]));
    const allowed = (kind: string, id: string): boolean => {
      if (kind === "Task") return shared.has(taskProject.get(id)!);
      if (kind === "Project") return shared.has(id);
      const n = note.get(id)!;
      return n.kind === "personal" ? n.ownerId === GUEST : shared.has(n.projectId as string);
    };

    const words = new Set<string>(["a", "e", "o", "s"]);
    const add = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).forEach((w) => w.length > 1 && words.add(w));
    for (const t of rows.tasks) add(String(t.name));
    for (const p of rows.projects) add(String(p.name));
    for (const sp of rows.spaces) add(String(sp.name));
    for (const n of rows.notes) add(`${n.title} ${richTextToPlain(String(n.bodyHtml ?? ""))}`);

    let found = 0;
    for (const q of words) {
      for (const row of searchSnapshot(snap, q).flatMap((g) => g.rows)) {
        found++;
        expect(allowed(row.kind, row.id), `${q}: ${row.kind} ${row.title}`).toBe(true);
      }
    }
    expect(found).toBeGreaterThan(0);
    // Unshared things by name: Campaign's tasks and the project itself, others' personal notes.
    expect(searchSnapshot(snap, "campaign").flatMap((g) => g.rows)).toEqual([]);
    expect(searchSnapshot(snap, "Launch checklist").flatMap((g) => g.rows).map((r) => r.id)).toEqual(
      rows.notes.filter((n) => n.kind === "personal" && n.ownerId === GUEST && n.title === "Launch checklist").map((n) => n.id),
    );
  });
});
