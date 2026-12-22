// Settings → Imports / Exports on the server (security.md §8.5, F17;
// feature-inventory B3 §13). export.run and export.download build the CSV
// here from the caller's scoped snapshot (so only what they can open),
// formula-neutralised (lib/integrations.ts csvCell) and audited. Owners and
// managers only, as in the prototype (Model:819-825). Imports have no server
// side: the UI stops at its "available in the full version" toast.
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { formatDuration } from "../lib/estimates.ts";
import { createId } from "../lib/ids.ts";
import { EXTRA_PARTS, exportCsv, exportPlaces, partsOf, placeNames, projectIdOf, projectKey, type ExportRows, type ImportView } from "../lib/integrations.ts";
import { richTextToPlain } from "../lib/richText.ts";
import { AI_NAME } from "../lib/taskDetail.ts";
import { DEFAULT_STATUSES, type Status } from "../lib/tasks.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { HttpError, visibleProjectIds, type MemberCtx } from "./policy.ts";
import { buildSnapshot } from "./snapshot.ts";

const canExport = (ctx: MemberCtx) => ctx.role === "owner" || ctx.role === "manager";

async function audit(tx: Tx, ctx: MemberCtx, action: string, targetType: string, targetId: string, details: Record<string, unknown>) {
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: ctx.via, action, targetType, targetId, details });
}

const importView = (r: typeof schema.imports.$inferSelect): ImportView => {
  const meta = (r.meta ?? {}) as { parts?: unknown; places?: unknown; projects?: unknown };
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);
  return {
    id: r.id,
    kind: r.kind,
    by: r.by,
    at: r.at.toISOString(),
    status: r.status,
    total: r.total,
    done: r.done,
    failed: r.failed,
    error: r.error,
    ...(strings(meta.parts) && { parts: strings(meta.parts) }),
    ...(strings(meta.places) && { places: strings(meta.places) }),
    ...(strings(meta.projects) && { projects: strings(meta.projects) }),
  };
};

/**
 * Settings → Imports / Exports: the history, newest first, and how many live
 * comments each visible project holds (the Export dialog's count). Owners and
 * managers only; anyone else gets nothing.
 */
export async function listImports(ctx: MemberCtx, db = getDb()): Promise<{ history: ImportView[]; comments: Record<string, number> }> {
  if (!canExport(ctx)) return { history: [], comments: {} };
  const rows = await db.select().from(schema.imports).where(eq(schema.imports.workspaceId, ctx.workspaceId)).orderBy(desc(schema.imports.at));
  const visible = [...(await visibleProjectIds(ctx, db))];
  const counts = visible.length
    ? await db
        .select({ id: schema.tasks.projectId, n: count() })
        .from(schema.comments)
        .innerJoin(schema.tasks, eq(schema.tasks.id, schema.comments.taskId))
        .where(and(inArray(schema.tasks.projectId, visible), isNull(schema.tasks.deletedAt), isNull(schema.comments.deletedAt)))
        .groupBy(schema.tasks.projectId)
    : [];
  return { history: rows.map(importView), comments: Object.fromEntries(counts.map((c) => [c.id, c.n])) };
}

/**
 * The export of `projectIds` as `ctx` sees them now: the projects they can't
 * open are dropped, and the rows come from their own scoped snapshot, so a
 * guest's export (or a manager's taken off a project) holds only what they
 * can open. Tasks always; time entries and comments as `extras` says.
 */
export async function buildExport(ctx: MemberCtx, projectIds: readonly string[], extras: readonly string[], db = getDb()) {
  const snap = await buildSnapshot(ctx, db, { tasks: true, notes: false });
  const places = exportPlaces(snap.spaces, snap.folders, snap.projects);
  const allowed = new Set(snap.projects.filter((p) => projectIds.includes(p.id)).map((p) => p.id));
  const keys = snap.projects.filter((p) => allowed.has(p.id)).map((p) => projectKey(p.id));
  const parts = partsOf(extras);
  const projectName = new Map(snap.projects.map((p) => [p.id, p.name]));
  const person = new Map(snap.people.map((p) => [p.id, p.name]));
  const statusName = new Map<string, string>();
  const lists: (Status[] | null)[] = [snap.workspace.statuses ?? DEFAULT_STATUSES, ...snap.spaces.map((s) => s.statuses), ...snap.folders.map((f) => f.statuses), ...snap.projects.map((p) => p.statuses)];
  for (const s of lists.flatMap((l) => l ?? [])) if (!statusName.has(s.id)) statusName.set(s.id, s.name);

  const tasks = Object.values(snap.tasks).filter((t) => allowed.has(t.projectId));
  const rows: ExportRows = { tasks: [], time: [], comments: [] };
  for (const t of tasks) {
    rows.tasks.push({ name: t.name, project: projectName.get(t.projectId) ?? "", status: statusName.get(t.status) ?? t.status, assignee: person.get(t.assignee) ?? "", due: t.due, priority: t.priority });
  }
  if (parts.includes("time")) {
    const byTask = new Map(tasks.map((t) => [t.id, t]));
    for (const e of Object.values(snap.time.entries)) {
      const t = byTask.get(e.taskId);
      if (t) rows.time.push({ task: t.name, project: projectName.get(t.projectId) ?? "", person: person.get(e.who) ?? "", date: e.date, duration: formatDuration(e.workMins ?? e.mins), note: e.note });
    }
  }
  if (parts.includes("comments") && tasks.length) {
    const byTask = new Map(tasks.map((t) => [t.id, t]));
    const list = await db
      .select({ taskId: schema.comments.taskId, who: schema.comments.authorId, runId: schema.comments.runId, html: schema.comments.html, at: schema.comments.createdAt })
      .from(schema.comments)
      .where(and(inArray(schema.comments.taskId, [...byTask.keys()]), isNull(schema.comments.deletedAt)))
      .orderBy(asc(schema.comments.createdAt));
    for (const c of list) {
      const t = byTask.get(c.taskId)!;
      rows.comments.push({ task: t.name, project: projectName.get(t.projectId) ?? "", person: c.who ? (person.get(c.who) ?? "") : c.runId ? AI_NAME : "", date: c.at.toISOString(), text: richTextToPlain(c.html).trim() });
    }
  }
  return { rows, keys, parts, places: placeNames(places, keys), allKeys: snap.projects.map((p) => projectKey(p.id)) };
}

const total = (rows: ExportRows) => rows.tasks.length + rows.time.length + rows.comments.length;

const extrasSchema = z.array(z.enum(EXTRA_PARTS)).max(EXTRA_PARTS.length);

/** Export: the CSV of the picked projects, a History row, and an audit row. Returns the file. */
const exportRun = defineMutation({
  name: "export.run",
  scope: "workspace",
  schema: z.object({ projects: z.array(z.string().min(1).max(64)).min(1).max(5000), extras: extrasSchema }).strict(),
  run: async ({ ctx, input, tx }) => {
    if (!canExport(ctx)) throw new HttpError(403, "forbidden");
    const out = await buildExport(ctx, input.projects, input.extras);
    if (!out.keys.length) throw new HttpError(403, "forbidden");
    const at = new Date();
    const id = createId();
    const entry = { id, workspaceId: ctx.workspaceId, kind: "export", by: ctx.userId, at, status: "done", total: total(out.rows), meta: { parts: out.parts, places: out.places, projects: out.keys } };
    const [row] = await tx.insert(schema.imports).values(entry).returning();
    await audit(tx, ctx, "export.run", "import", id, { projects: out.keys.length, parts: out.parts, rows: entry.total });
    return { ...exportCsv(out.rows, at), entry: importView(row) };
  },
});

/** A History row's Download: today's data of the same places, those still open to the caller. Audited. */
const exportDownload = defineMutation({
  name: "export.download",
  scope: "workspace",
  schema: z.object({ id: z.string().min(1).max(64) }).strict(),
  run: async ({ ctx, input, tx }) => {
    if (!canExport(ctx)) throw new HttpError(403, "forbidden");
    const [row] = await tx
      .select()
      .from(schema.imports)
      .where(and(eq(schema.imports.id, input.id), eq(schema.imports.workspaceId, ctx.workspaceId), eq(schema.imports.kind, "export"), eq(schema.imports.status, "done")));
    if (!row) throw new HttpError(404, "not_found");
    const view = importView(row);
    // Older exports kept no places: they were of everything (integrations.js:226).
    const ids = view.projects ? view.projects.map(projectIdOf) : [...(await visibleProjectIds(ctx))];
    const out = await buildExport(ctx, ids, view.parts ?? []);
    if (!out.keys.length) throw new HttpError(403, "forbidden");
    await audit(tx, ctx, "export.download", "import", row.id, { projects: out.keys.length, parts: out.parts, rows: total(out.rows) });
    return exportCsv(out.rows, row.at);
  },
});

export const EXPORT_MUTATIONS = [exportRun, exportDownload];
