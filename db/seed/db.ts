// Writes seed rows into Postgres in one transaction, and reads them back.
import { asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { putObject } from "../../server/bucket.ts";
import * as schema from "../schema.ts";
import type { Rows, SeedUpload } from "./mapping.ts";

type Db = NodePgDatabase<typeof schema>;

/** Insert order: parents before children. */
const ORDER: [keyof Rows, (typeof schema)[keyof typeof schema]][] = [
  ["user", schema.user],
  ["workspaces", schema.workspaces],
  ["creatorAllowlist", schema.creatorAllowlist],
  ["memberships", schema.memberships],
  ["spaces", schema.spaces],
  ["folders", schema.folders],
  ["projects", schema.projects],
  ["placeAccess", schema.placeAccess],
  ["sprints", schema.sprints],
  ["trash", schema.trash],
  ["tasks", schema.tasks],
  ["taskFollowers", schema.taskFollowers],
  ["favorites", schema.favorites],
  ["comments", schema.comments],
  ["commentLikes", schema.commentLikes],
  ["timeEntries", schema.timeEntries],
  ["activity", schema.activity],
  ["notes", schema.notes],
  ["notifications", schema.notifications],
  ["imports", schema.imports],
  ["files", schema.files],
];

/** Parents first, so a subtask's parent row exists before it. */
function parentsFirst(tasks: Rows["tasks"]): Rows["tasks"] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Rows["tasks"] = [];
  const seen = new Set<string>();
  const visit = (t: Rows["tasks"][number]) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    const parent = t.parentId ? byId.get(t.parentId) : undefined;
    if (parent) visit(parent);
    out.push(t);
  };
  tasks.forEach(visit);
  return out;
}

/** Inserts every row of the seed. Fails if the workspace already exists. */
export async function insertRows(db: Db, rows: Rows): Promise<void> {
  await db.transaction(async (tx) => {
    // Users can already exist (another workspace); keep the first copy.
    for (const [key, table] of ORDER) {
      let list = rows[key];
      if (!list.length) continue;
      if (key === "tasks") list = parentsFirst(list);
      // Insert in array order, so identity `seq` keeps it; in chunks for size.
      for (let i = 0; i < list.length; i += 200) {
        const q = tx.insert(table as typeof schema.user).values(list.slice(i, i + 200) as (typeof schema.user.$inferInsert)[]);
        if (key === "user" || key === "creatorAllowlist") await q.onConflictDoNothing();
        else await q;
      }
    }
  });
}

/** Puts the seed's files in the bucket (seedToRows with `files`). Overwrites: the keys are the seed's own. */
export async function uploadSeedFiles(uploads: readonly SeedUpload[]): Promise<void> {
  for (const u of uploads) {
    const bytes = Buffer.from(u.data, "base64");
    await putObject(u.key, bytes, bytes.length, u.mime);
  }
}

/** Every row that belongs to one workspace (and its users), for export. */
export async function readRows(db: Db, workspaceId: string): Promise<Rows> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one helper for every workspace table
  const byWs = async (table: any): Promise<Record<string, unknown>[]> =>
    db.select().from(table).where(eq(table.workspaceId, workspaceId));
  const workspaces = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  const memberships = await db.select().from(schema.memberships).where(eq(schema.memberships.workspaceId, workspaceId)).orderBy(asc(schema.memberships.seq));
  const userIds = new Set(memberships.map((m) => m.userId).filter(Boolean));
  const users = (await db.select().from(schema.user)).filter((u) => userIds.has(u.id));
  return {
    user: users,
    workspaces,
    creatorAllowlist: await db.select().from(schema.creatorAllowlist),
    memberships,
    spaces: await byWs(schema.spaces),
    folders: await byWs(schema.folders),
    projects: await byWs(schema.projects),
    placeAccess: await byWs(schema.placeAccess),
    sprints: await byWs(schema.sprints),
    trash: await byWs(schema.trash),
    tasks: await byWs(schema.tasks),
    taskFollowers: await byWs(schema.taskFollowers),
    favorites: await byWs(schema.favorites),
    comments: await byWs(schema.comments),
    commentLikes: await byWs(schema.commentLikes),
    timeEntries: await byWs(schema.timeEntries),
    activity: await byWs(schema.activity),
    notes: await byWs(schema.notes),
    notifications: await byWs(schema.notifications),
    imports: await byWs(schema.imports),
    files: await byWs(schema.files),
  } as Rows;
}

/** Removes the workspace and everything in it (cascade), and its users if nothing else uses them. */
export async function deleteWorkspace(db: Db, workspaceId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const members = await tx.select({ userId: schema.memberships.userId }).from(schema.memberships).where(eq(schema.memberships.workspaceId, workspaceId));
    await tx.delete(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
    for (const { userId } of members) {
      if (!userId) continue;
      const still = await tx.select({ n: schema.memberships.userId }).from(schema.memberships).where(eq(schema.memberships.userId, userId)).limit(1);
      const owns = await tx.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.ownerId, userId)).limit(1);
      if (!still.length && !owns.length) await tx.delete(schema.user).where(eq(schema.user.id, userId));
    }
  });
}
