// Spike S8 (implementation-plan §3): snapshot size and time with tasks in it.
// Synthesises a workspace of 100 people, 60 projects, 5,000 open tasks and
// 30 days of done tasks (2 per person per working day), builds the scoped
// snapshot for an owner, a member and a guest with server/snapshot.ts, and
// reports server time, JSON and gzip size. The client hydrate is measured in
// Chromium by scripts/spike-s8-hydrate.ts on the JSON this writes.
//   DATABASE_URL=… node scripts/spike-s8.ts [outDir]
// The synthetic workspace (id "s8spike000") is deleted again at the end.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { eq, inArray } from "drizzle-orm";
import { closePool, getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { buildSnapshot } from "../server/snapshot.ts";
import type { MemberCtx, Role } from "../server/policy.ts";

const WS = "s8spike000";
const SLUG = "s8-spike";
const outDir = path.resolve(process.argv[2] ?? ".s8");
mkdirSync(outDir, { recursive: true });

// Deterministic randomness so two runs measure the same data.
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const id = (prefix: string, n: number) => prefix + n.toString(36).padStart(10 - prefix.length, "0");
const day = (offset: number) => new Date(Date.UTC(2026, 11, 1) + offset * 86400000).toISOString().slice(0, 10);

const WORDS = "plan review design build test ship write update fix check draft publish homepage landing pricing checkout banner campaign newsletter onboarding invoice report audit backlog migration".split(" ");
const taskName = () => {
  const n = 3 + Math.floor(rand() * 6);
  const w = Array.from({ length: n }, () => pick(WORDS)).join(" ");
  return w[0].toUpperCase() + w.slice(1);
};

const db = getDb();

async function reset() {
  await db.delete(schema.workspaces).where(eq(schema.workspaces.id, WS));
  await db.delete(schema.user).where(inArray(schema.user.id, Array.from({ length: 100 }, (_, i) => id("s8u", i))));
}

async function synthesise() {
  await reset();
  const users = Array.from({ length: 100 }, (_, i) => ({ id: id("s8u", i), name: `Person ${i}`, email: `s8-person-${i}@example.com`, emailVerified: true }));
  await db.insert(schema.user).values(users);
  const roleOf = (i: number): Role => (i === 0 ? "owner" : i < 10 ? "manager" : i < 90 ? "member" : "guest");
  await db.insert(schema.workspaces).values({ id: WS, slug: SLUG, name: "S8", ownerId: users[0].id, timezone: "UTC", settings: { company: "S8", defPrio: "Normal", depts: [{ name: "Design", color: "purple" }, { name: "Development", color: "blue" }] } });
  await db.insert(schema.memberships).values(users.map((u, i) => ({ workspaceId: WS, email: u.email, userId: u.id, role: roleOf(i), status: "active" as const })));

  const spaces = Array.from({ length: 6 }, (_, i) => ({ id: id("s8s", i), workspaceId: WS, name: `Space ${i}`, position: i }));
  await db.insert(schema.spaces).values(spaces);
  const folders = spaces.flatMap((s, si) => Array.from({ length: 2 }, (_, j) => ({ id: id("s8f", si * 2 + j), workspaceId: WS, spaceId: s.id, name: `Folder ${j}`, position: j })));
  await db.insert(schema.folders).values(folders);
  const projects = Array.from({ length: 60 }, (_, i) => {
    const space = spaces[i % spaces.length];
    const folder = i % 3 === 0 ? null : folders.find((f) => f.spaceId === space.id && f.position === i % 2)!;
    return { id: id("s8p", i), workspaceId: WS, spaceId: space.id, folderId: folder?.id ?? null, name: `Project ${i}`, position: i };
  });
  await db.insert(schema.projects).values(projects);
  // Each guest is given 2 projects.
  await db.insert(schema.placeAccess).values(
    users.slice(90).flatMap((u, gi) => [0, 1].map((k) => ({ workspaceId: WS, placeType: "project" as const, placeId: projects[(gi * 2 + k) % 60].id, userId: u.id, kind: "grant" as const, position: k }))),
  );

  const staff = users.slice(0, 90);
  const STATUSES = ["todo", "todo", "progress", "progress", "review", "blocked"];
  const PRIOS = ["Urgent", "High", "Medium", "Normal", "Normal", "Low"];
  type Row = typeof schema.tasks.$inferInsert;
  const rows: Row[] = [];
  const make = (n: number, done: boolean): Row => {
    const project = pick(projects);
    const siblings = rows.filter((r) => r.projectId === project.id && !r.parentId).slice(-20);
    const parent = rand() < 0.25 && siblings.length ? pick(siblings).id : null;
    const due = rand() < 0.8 ? day(Math.floor(rand() * 120) - 60) : null;
    return {
      id: id(done ? "s8d" : "s8t", n),
      workspaceId: WS,
      projectId: project.id,
      parentId: parent,
      name: taskName(),
      status: done ? "done" : pick(STATUSES),
      priority: pick(PRIOS),
      assigneeId: pick(staff).id,
      pmId: pick(staff.slice(0, 10)).id,
      dept: rand() < 0.5 ? pick(["Design", "Development"]) : "",
      due,
      start: due && rand() < 0.3 ? due : null,
      time: rand() < 0.2 ? "14:00" : "",
      estimate: rand() < 0.5 ? { estimate: "2h" } : {},
      completedAt: done ? day(-Math.floor(rand() * 30)) : null,
      descHtml: "<p>" + "Lorem ipsum dolor sit amet. ".repeat(10) + "</p>",
      createdBy: users[0].id,
    };
  };
  for (let i = 0; i < 5000; i++) rows.push(make(i, false));
  // 30 days × 90 staff × 2 done tasks per working day (≈ 22 days).
  for (let i = 0; i < 22 * 90 * 2; i++) rows.push(make(i, true));
  for (let i = 0; i < rows.length; i += 1000) await db.insert(schema.tasks).values(rows.slice(i, i + 1000));
  return { users, roleOf, open: 5000, done: rows.length - 5000 };
}

const { users, roleOf, open, done } = await synthesise();
const results: Record<string, unknown> = { open, done, total: open + done };
for (const [label, i] of [["owner", 0], ["member", 50], ["guest", 95]] as const) {
  const ctx: MemberCtx = { userId: users[i].id, workspaceId: WS, slug: SLUG, role: roleOf(i), via: "session" };
  await buildSnapshot(ctx); // warm-up
  const times: number[] = [];
  let json = "";
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    const snap = await buildSnapshot(ctx);
    json = JSON.stringify(snap);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const gz = gzipSync(json).length;
  writeFileSync(path.join(outDir, `${label}.json`), json);
  results[label] = { tasks: Object.keys(JSON.parse(json).tasks).length, medianMs: Math.round(times[2]), maxMs: Math.round(times[4]), jsonKB: Math.round(json.length / 1024), gzipKB: Math.round(gz / 1024) };
}
await reset();
await closePool();
process.stdout.write(JSON.stringify(results, null, 1) + "\n", () => process.exit(0));
