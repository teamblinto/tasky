// Parity fixtures: the same data in both apps (implementation-plan §5.1).
//   "seed"         fixtures/seed.json as it is.
//   "empty"        the seed's people, roles and settings, with no spaces,
//                  projects, tasks, inbox, notes, favourites or timer: the
//                  empty-workspace shell (Phase 2 captures).
//   "empty-2ws"    "empty", plus a second workspace owned by the owner
//                  persona, so the workspace switcher is a dropdown.
//   "files"        "seed" plus attachments on a task and a comment, and an
//                  image inside that comment (fixtures/files.ts). The new
//                  app's copy goes through db/seed with a bucket (S3_*).
// The prototype gets the state through localStorage; the new app through
// the DB, mapped by db/seed (the same code as `pnpm db:seed`).
import { eq } from "drizzle-orm";
import { getDb } from "../../../db/client";
import * as schema from "../../../db/schema";
import { deleteWorkspace, insertRows, uploadSeedFiles } from "../../../db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "../../../db/seed/mapping";
import { withFiles } from "../../../fixtures/files";
import { storage } from "../../../server/bucket";
import { seed } from "./harness";

export type Fixture = "seed" | "empty" | "empty-2ws" | "files";

export const SECOND_WORKSPACE = { id: "secondws01", slug: "second-studio", name: "Second Studio" };

type State = Record<string, unknown> & { accountStates?: Record<string, Record<string, unknown>> };

/** Per-person and workspace-wide keys holding content, cleared for "empty". */
const EMPTY: Record<string, unknown> = {
  spaces: [], tasks: {}, taskMetadata: {}, taskActivity: {}, taskComments: {}, notes: [], nState: {}, demoNotifications: [],
  pnotes: [], projNotes: {}, sprints: {}, trash: [], favs: {}, favPlaces: [], order: [], timer: null, closed: {}, likes: {}, followed: {},
};
const EMPTY_ACCOUNT_KEYS = ["order", "favs", "favPlaces", "pnotes", "notes", "nState", "likes", "followed", "timer"];

export function stateFor(fixture: Fixture): State {
  const state = structuredClone((seed.data as { state: State }).state);
  if (fixture === "seed") return state;
  if (fixture === "files") return withFiles(state, seed.frozenNow);
  Object.assign(state, structuredClone(EMPTY));
  for (const account of Object.values(state.accountStates ?? {})) {
    for (const key of EMPTY_ACCOUNT_KEYS) if (key in account) account[key] = structuredClone(EMPTY[key] ?? null);
  }
  return state;
}

/** localStorage entries for the prototype (DemoStore.js:379, workspaces.js REGISTRY_KEY). */
export function prototypeStorage(fixture: Fixture): Record<string, string> {
  const entries: Record<string, string> = { [seed.storage.dataKey]: JSON.stringify({ ...(seed.data as object), state: stateFor(fixture) }) };
  if (fixture === "empty-2ws") {
    entries["tasky-demo-workspaces-v1"] = JSON.stringify([{ slug: SECOND_WORKSPACE.slug, name: SECOND_WORKSPACE.name, ownerUid: seed.personas.owner, createdAt: Date.parse(seed.frozenNow) }]);
  }
  return entries;
}

let loaded: Fixture | null = null;

/**
 * Puts `fixture` into the new app's database (skipped when it's already
 * there, unless `force`: a script that changes data reloads it first).
 * `mutates`: the caller is about to change it, so the next caller loads it again.
 */
export async function loadAppFixture(fixture: Fixture, { force = false, mutates = false } = {}): Promise<void> {
  if (loaded === fixture && !force && !mutates) return;
  const db = getDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.id, SECOND_WORKSPACE.id));
  await deleteWorkspace(db, SEED_WORKSPACE_ID);
  const file = { ...(seed as unknown as SeedFile), data: { ...(seed.data as object), state: stateFor(fixture) } } as SeedFile;
  const { rows, uploads } = seedToRows(file, { files: fixture === "files" });
  if (uploads.length) {
    if (!storage()) throw new Error('the "files" fixture needs a bucket: set S3_* (docker compose up -d minio)');
    await uploadSeedFiles(uploads);
  }
  await insertRows(db, rows);
  if (fixture === "empty-2ws") {
    await db.insert(schema.workspaces).values({ ...SECOND_WORKSPACE, ownerId: seed.personas.owner, settings: { company: SECOND_WORKSPACE.name } });
    await db.insert(schema.memberships).values({ workspaceId: SECOND_WORKSPACE.id, email: "omar@example.com", userId: seed.personas.owner, role: "owner", status: "active" });
  }
  loaded = mutates ? null : fixture;
}

